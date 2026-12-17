import {
  firmwareAssetId,
  firmwareCommitSchema,
  firmwareListQuery,
  firmwareMetadata,
  firmwareMetadataUpdate,
  firmwareScanRequest,
  firmwareScanResult,
  firmwareUploadSchema,
  MAX_FIRMWARE_FILE_BYTES,
  type FirmwareMetadata,
} from '@emucat/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { noStore, requireAdmin, requireSameOrigin, requireSession } from '../auth/guards.js';
import { ApiError } from '../errors.js';
import { FirmwareFormatError } from '../firmware/decoders.js';
import {
  getFirmware,
  ingestFirmware,
  inspectFirmware,
  listFirmware,
  prepareFirmware,
  updateFirmwareMetadata,
} from '../firmware/library.js';
import { scanFirmware } from '../firmware/scan.js';
import { UploadGate } from '../media/uploads.js';
import type { BrowserDependencies } from './browser.js';

const params = z.strictObject({ id: firmwareAssetId });
const bodyLimit = 4 * Math.ceil(MAX_FIRMWARE_FILE_BYTES / 3) + 4096;

export function registerFirmwareLibrary(
  parent: FastifyInstance,
  dependencies: Pick<BrowserDependencies, 'pool' | 'cookie' | 'session' | 'publicOrigin'>,
  root: string,
  staging?: string,
) {
  const gate = new UploadGate(2);
  const scanner = new UploadGate(1);
  const bounded = async <T>(lock: UploadGate, work: () => Promise<T>) => {
    if (!lock.tryEnter())
      throw new ApiError(429, 'firmware_busy', 'Firmware operation is busy; retry later');
    try {
      return await work();
    } catch (error) {
      if (error instanceof FirmwareFormatError)
        throw new ApiError(422, 'firmware_format_invalid', error.message);
      throw error;
    } finally {
      lock.leave();
    }
  };
  const { pool, publicOrigin } = dependencies;
  const fromUpload = (
    { filename, format, data }: z.infer<typeof firmwareUploadSchema>,
    metadata?: FirmwareMetadata,
  ) => {
    const original = Buffer.from(data, 'base64');
    if (original.toString('base64') !== data)
      throw new FirmwareFormatError('Expected canonical base64 upload bytes');
    return prepareFirmware({
      original,
      format,
      source: {
        kind: 'upload',
        label: filename,
        repository: null,
        revision: null,
        runtimeEvidence: 'unverified',
      },
      metadata: metadata ?? firmwareMetadata.parse({ name: filename }),
    });
  };
  parent.register(
    async (api) => {
      api.addHook('onRequest', noStore);
      api.addHook('onRequest', requireSameOrigin(publicOrigin, true));
      api.addHook('onRequest', requireSession(dependencies));
      api.addHook('onRequest', requireAdmin);
      api.get<{ Querystring: z.infer<typeof firmwareListQuery> }>(
        '/',
        { schema: { querystring: firmwareListQuery } },
        ({ query }) => listFirmware(pool, query),
      );
      api.get<{ Params: z.infer<typeof params> }>(
        '/:id',
        { schema: { params } },
        ({ params: { id } }) => getFirmware(pool, id),
      );
      api.patch<{ Params: z.infer<typeof params>; Body: z.infer<typeof firmwareMetadataUpdate> }>(
        '/:id',
        { schema: { params, body: firmwareMetadataUpdate } },
        ({ params: { id }, body }) =>
          updateFirmwareMetadata(pool, id, body.revision, body.metadata),
      );
      api.post<{ Body: z.infer<typeof firmwareUploadSchema> }>(
        '/inspect',
        { schema: { body: firmwareUploadSchema }, bodyLimit },
        ({ body }) => bounded(gate, () => inspectFirmware(pool, fromUpload(body))),
      );
      api.post<{ Body: z.infer<typeof firmwareCommitSchema> }>(
        '/import',
        { schema: { body: firmwareCommitSchema }, bodyLimit },
        ({ body }) =>
          bounded(gate, async () => {
            const input = fromUpload(body, body.metadata);
            if (
              input.representation?.sha256 !== body.expectedOriginalSha256 ||
              input.normalized?.sha256 !== body.expectedDecodedSha256
            )
              throw new ApiError(
                409,
                'firmware_inspection_changed',
                'Uploaded bytes differ from the inspected image',
              );
            await ingestFirmware(pool, root, [input]);
            return getFirmware(pool, input.id);
          }),
      );
      api.post<{ Body: z.infer<typeof firmwareScanRequest> }>(
        '/scan',
        { schema: { body: firmwareScanRequest } },
        ({ body }) =>
          bounded(scanner, async () => {
            if (!staging)
              throw new ApiError(
                503,
                'firmware_staging_unavailable',
                'No firmware inbox is configured',
              );
            const { digest: sha256, rows } = await scanFirmware(staging, root);
            if (body.mode === 'commit' && body.expectedScanSha256 !== sha256)
              throw new ApiError(
                409,
                'firmware_scan_changed',
                'Firmware staging changed; inspect it again',
              );
            const items = [];
            for (const row of rows) {
              items.push(
                'firmware' in row
                  ? {
                      filename: row.filename,
                      status: 'valid',
                      inspection: await inspectFirmware(pool, row.firmware),
                    }
                  : { filename: row.filename, status: 'invalid', reason: row.reason },
              );
            }
            if (body.mode === 'commit')
              await ingestFirmware(
                pool,
                root,
                rows.flatMap((row) => ('firmware' in row ? [row.firmware] : [])),
              );
            return firmwareScanResult.parse({ sha256, items });
          }),
      );
    },
    { prefix: '/admin/firmware-library' },
  );
}
