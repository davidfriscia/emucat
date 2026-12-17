import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import {
  BROWSER_OPTICAL_UPLOAD_CHUNK_BYTES,
  validBrowserOpticalRead,
  type browserOpticalUploadSchema,
} from '@emucat/contracts';
import type { Pool } from 'mysql2/promise';
import type { z } from 'zod';
import { withTransaction } from '../../db/pool.js';
import { ApiError } from '../../errors.js';
import { registerImage } from './catalog.js';
import { SoftwareFilesystem, softwareFsCode, softwarePathPart } from './filesystem.js';
import { locationById } from './locations.js';
import { lockSet } from './store.js';

type Input = z.output<typeof browserOpticalUploadSchema>;
type Staged = Awaited<ReturnType<SoftwareFilesystem['placeOptical']>>;
type Upload = {
  owner: string;
  set: string;
  revision: number;
  provenance?: string | undefined;
  directory: string;
  stream: PassThrough;
  result: Promise<{ entry: Staged } | { error: unknown }>;
  size: number;
  offset: number;
  busy: boolean;
  timeout?: ReturnType<typeof setTimeout>;
};

const expired = () =>
  new ApiError(404, 'optical_upload_not_found', 'The optical upload is not active');

export class OpticalUploads {
  private readonly uploads = new Map<string, Upload>();

  constructor(
    private readonly pool: Pool,
    private readonly fs: SoftwareFilesystem,
    private readonly serialized: <T>(run: () => Promise<T>) => Promise<T>,
  ) {}

  private active(id: string, owner: string) {
    const upload = this.uploads.get(id);
    if (!upload || upload.owner !== owner) throw expired();
    return upload;
  }

  private retire(id: string, upload: Upload) {
    clearTimeout(upload.timeout);
    this.uploads.delete(id);
    upload.stream.destroy();
  }

  private refresh(id: string, upload: Upload) {
    clearTimeout(upload.timeout);
    upload.timeout = setTimeout(() => this.retire(id, upload), 120_000);
    upload.timeout.unref();
  }

  async start(owner: string, set: string, input: Input) {
    if (!validBrowserOpticalRead(input.size, 0, 2048))
      throw new ApiError(
        422,
        'invalid_optical_upload',
        'An ISO must contain complete 2,048-byte sectors',
      );
    const filename = softwarePathPart(input.filename);
    return this.serialized(async () => {
      if (this.uploads.size >= 2)
        throw new ApiError(409, 'optical_upload_busy', 'Too many optical uploads are active');
      const directory = await withTransaction(this.pool, async (db) => {
        await lockSet(db, set, input.revision, 1);
        const location = await locationById(db, set);
        if (!location)
          throw new ApiError(409, 'software_catalog_inconsistent', 'The set has no path');
        return location.relativePath;
      });
      const id = randomUUID();
      const stream = new PassThrough();
      const upload: Upload = {
        owner,
        set,
        revision: input.revision,
        provenance: input.provenance,
        directory,
        stream,
        result: this.fs.placeOptical(`${directory}/${filename}`, stream, input.size).then(
          (entry) => ({ entry }),
          (error: unknown) => {
            stream.destroy();
            return { error };
          },
        ),
        size: input.size,
        offset: 0,
        busy: false,
      };
      this.uploads.set(id, upload);
      this.refresh(id, upload);
      return { id };
    });
  }

  async append(owner: string, id: string, offset: number, bytes: Buffer) {
    const upload = this.active(id, owner);
    const size = Math.min(BROWSER_OPTICAL_UPLOAD_CHUNK_BYTES, upload.size - upload.offset);
    if (upload.busy || offset !== upload.offset || bytes.byteLength !== size)
      throw new ApiError(409, 'optical_upload_offset', 'Unexpected optical chunk offset or length');
    upload.busy = true;
    this.refresh(id, upload);
    try {
      await new Promise<void>((resolve, reject) => {
        upload.stream.write(bytes, (error?: Error | null) => (error ? reject(error) : resolve()));
      });
      upload.offset += size;
      if (upload.offset < upload.size) return false;
      return await this.serialized(() =>
        withTransaction(this.pool, async (db) => {
          await lockSet(db, upload.set, upload.revision, 1);
          const location = await locationById(db, upload.set);
          if (this.uploads.get(id) !== upload || location?.relativePath !== upload.directory)
            throw new ApiError(
              409,
              'software_media_changed',
              'The optical upload or target set changed',
            );
          upload.stream.end();
          const result = await upload.result;
          if ('error' in result) throw result.error;
          await registerImage(
            db,
            upload.set,
            result.entry,
            upload.provenance
              ? {
                  name: result.entry.relative.split('/').at(-1)!,
                  label: null,
                  provenance: upload.provenance,
                }
              : undefined,
          );
          return true;
        }),
      );
    } catch (error) {
      this.retire(id, upload);
      const result = await upload.result;
      if ('error' in result && softwareFsCode(result.error) === 'invalid_optical_upload')
        throw new ApiError(
          422,
          'invalid_optical_upload',
          'Expected a complete ISO 9660 data image',
        );
      throw error;
    } finally {
      upload.busy = false;
      if (upload.offset === upload.size) this.retire(id, upload);
    }
  }

  async cancel(owner: string, id: string) {
    const upload = this.active(id, owner);
    this.retire(id, upload);
    await upload.result;
  }

  async close() {
    await Promise.all(
      [...this.uploads].map(async ([id, upload]) => {
        this.retire(id, upload);
        await upload.result;
      }),
    );
  }
}
