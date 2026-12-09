import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pcx86Revision, pcx86Sha256, pcx86SourcePath } from '@emucat/contracts';
import type { Pcx86FirmwareBinding } from '@emucat/contracts';
import { z } from 'zod';

export const MAX_XML_BYTES = 128 * 1024;
const repository = 'davidfriscia/pcjs';
export const sha256 = (bytes: Uint8Array | string) =>
  createHash('sha256').update(bytes).digest('hex');
export const sourceRevision = (revision: string) => pcx86Revision.parse(revision);

export interface Pcx86Source {
  readonly revision: string;
  readXml(path: string): Uint8Array | undefined;
  assetMetadata(path: string): Pick<Pcx86FirmwareBinding, 'originalSha256' | 'decoded'> | undefined;
}

export class SourceFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly sourcePath?: string,
  ) {
    super(message);
  }
}

function sourcePath(path: string, xml: boolean) {
  if (
    !pcx86SourcePath.safeParse(path).success ||
    (xml && (!path.startsWith('machines/') || !path.endsWith('.xml')))
  )
    throw new SourceFailure('invalid_source_path', 'Path must be a pinned PCx86 repository path.');
  return path;
}

export function gitPcx86Source(directory: string, revision: string): Pcx86Source {
  sourceRevision(revision);
  const git = (args: string[], maxBuffer = 4096) =>
    execFileSync('git', ['-C', directory, ...args], {
      env: {
        ...process.env,
        GIT_NO_LAZY_FETCH: '1',
        GIT_NO_REPLACE_OBJECTS: '1',
        GIT_OPTIONAL_LOCKS: '0',
        GIT_ALLOW_PROTOCOL: '',
      },
      maxBuffer,
      timeout: 15_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  if (git(['cat-file', '-t', revision]).toString().trim() !== 'commit')
    throw new SourceFailure('invalid_revision', 'The exact revision must be a local Git commit.');
  const entries = new Map<string, string>();
  const tree = git(
    ['ls-tree', '-rz', revision, '--', 'machines/pcx86', 'devices/pcx86'],
    16 * 1024 * 1024,
  );
  for (const entry of tree.toString().split('\0')) {
    const match = /^100(?:644|755) blob ([0-9a-f]{40})\t(.+)$/.exec(entry);
    if (match) entries.set(match[2]!, match[1]!);
  }
  return {
    revision,
    assetMetadata: (path) => (entries.has(sourcePath(path, false)) ? {} : undefined),
    readXml(path) {
      const oid = entries.get(sourcePath(path, true));
      if (!oid) return undefined;
      try {
        const length = Number(git(['cat-file', '-s', oid]).toString().trim());
        if (length > MAX_XML_BYTES)
          throw new SourceFailure('source_size', 'XML input exceeds the byte limit.', path);
        return git(['cat-file', 'blob', oid], MAX_XML_BYTES);
      } catch (error) {
        if (error instanceof SourceFailure) throw error;
        throw new SourceFailure(
          'source_object_unavailable',
          'Pinned XML object is not readable locally.',
          path,
        );
      }
    },
  };
}

export function readBounded(path: string, limit: number): Buffer {
  const file = openSync(
    path,
    constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const stat = fstatSync(file);
    if (!stat.isFile() || stat.size > limit)
      throw new SourceFailure('source_size', 'Snapshot input is not a bounded regular file.');
    const bytes = Buffer.alloc(stat.size + 1);
    let total = 0;
    while (total < bytes.length) {
      const read = readSync(file, bytes, total, bytes.length - total, null);
      if (!read) break;
      total += read;
    }
    if (total !== stat.size)
      throw new SourceFailure('source_changed', 'Snapshot input changed during the read.');
    return bytes.subarray(0, total);
  } finally {
    closeSync(file);
  }
}

const snapshotSchema = z.strictObject({
  repository: z.literal(repository),
  revision: pcx86Revision,
  xml: z.array(z.strictObject({ path: pcx86SourcePath, sha256: pcx86Sha256 })).max(4096),
  assets: z
    .array(
      z.strictObject({
        path: pcx86SourcePath,
        originalSha256: pcx86Sha256.optional(),
        decoded: z
          .strictObject({
            bytes: z
              .number()
              .int()
              .min(1)
              .max(512 * 1024),
            sha256: pcx86Sha256,
          })
          .optional(),
      }),
    )
    .max(4096),
});

export function snapshotPcx86Source(directory: string, revision: string): Pcx86Source {
  const root = realpathSync(directory);
  function inside(path: string) {
    const expected = join(root, path);
    if (realpathSync(expected) !== expected)
      throw new SourceFailure('snapshot_symlink', 'Snapshot files must not traverse links.', path);
    return expected;
  }
  const manifest: unknown = JSON.parse(
    readBounded(inside('pcx86-source.json'), 2 * 1024 * 1024).toString('utf8'),
  );
  const parsed = snapshotSchema.parse(manifest);
  if (parsed.revision !== sourceRevision(revision))
    throw new SourceFailure(
      'invalid_revision',
      'Snapshot manifest revision does not match the requested commit.',
    );
  const entries = new Map(parsed.xml.map(({ path, sha256 }) => [sourcePath(path, true), sha256]));
  const assets = new Map(parsed.assets.map(({ path, ...metadata }) => [path, metadata]));
  if (entries.size !== parsed.xml.length || assets.size !== parsed.assets.length)
    throw new SourceFailure('snapshot_duplicates', 'Snapshot manifest paths must be unique.');
  return {
    revision,
    assetMetadata: (path) => assets.get(sourcePath(path, false)),
    readXml(path) {
      const expected = entries.get(sourcePath(path, true));
      if (!expected) return undefined;
      let bytes: Buffer;
      try {
        bytes = readBounded(inside(path), MAX_XML_BYTES);
      } catch (error) {
        if (error instanceof SourceFailure) throw error;
        throw new SourceFailure(
          'source_object_unavailable',
          'Pinned snapshot XML is not readable.',
          path,
        );
      }
      if (sha256(bytes) !== expected)
        throw new SourceFailure(
          'source_digest_mismatch',
          'Snapshot XML digest does not match.',
          path,
        );
      return bytes;
    },
  };
}
