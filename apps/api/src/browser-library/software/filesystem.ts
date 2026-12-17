import type { Stats } from 'node:fs';
import { constants } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import {
  lstat,
  mkdir,
  open,
  opendir,
  link,
  rename,
  stat,
  unlink,
  rmdir,
  type FileHandle,
} from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { BROWSER_SOFTWARE_MAX_CONTENT_BYTES, validBrowserOpticalRead } from '@emucat/contracts';
import { SOFTWARE_PROBE_BYTES, detectSoftware } from './detection.js';

export const SOFTWARE_ROOT_MARKER = '.emucat-software-library';
export const SOFTWARE_STABLE_MS = 60_000;
export const SOFTWARE_MAX_SCAN_ENTRIES = 50_000;
export const SOFTWARE_NATURAL_ORDER = new Intl.Collator('en', {
  numeric: true,
  sensitivity: 'base',
});
const markerContents = 'emucat-software-library-v1\n';
const directoryFlags =
  constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0);
const fileFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

export function softwareFsCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}

export class SoftwareFilesystemError extends Error {
  constructor(
    readonly code: string,
    message: string,
    cause?: unknown,
  ) {
    super(message, { cause });
  }
}

export function softwarePathPart(name: string): string {
  if (
    name.length === 0 ||
    name.length > 160 ||
    Buffer.byteLength(name) > 255 ||
    name === '.' ||
    name === '..' ||
    /^[\s.]|[\s.]$/.test(name) ||
    /[<>:"/\\|?*\p{Cc}]/u.test(name) ||
    /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(name)
  )
    throw new SoftwareFilesystemError('invalid_path', 'Unsafe software library path component');
  return name;
}

export function softwarePathParts(relative: string): string[] {
  const parts = relative.split('/').map(softwarePathPart);
  if (parts.length > 5)
    throw new SoftwareFilesystemError('invalid_path', 'Software library path is too deep');
  return parts;
}

export function softwareEntryOrder(a: string, b: string): number {
  return SOFTWARE_NATURAL_ORDER.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

function temporary(name: string): boolean {
  return (
    name.startsWith('.') || /(?:~|\.(?:tmp|temp|part|partial|crdownload|download))$/i.test(name)
  );
}

interface Directory {
  path: string;
  stat: Stats;
}

export interface SoftwareFingerprint {
  size: number;
  modifiedMs: number;
  changedMs: number;
  device: string;
  inode: string;
}

function fingerprint(stat: Stats): SoftwareFingerprint {
  return {
    size: stat.size,
    modifiedMs: stat.mtimeMs,
    changedMs: stat.ctimeMs,
    device: String(stat.dev),
    inode: String(stat.ino),
  };
}

export function sameSoftwareFingerprint(a: SoftwareFingerprint, b: SoftwareFingerprint): boolean {
  return (
    a.size === b.size &&
    a.modifiedMs === b.modifiedMs &&
    a.changedMs === b.changedMs &&
    a.device === b.device &&
    a.inode === b.inode
  );
}

function sameNode(a: Stats, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

export interface SoftwareFile {
  relative: string;
  fingerprint: SoftwareFingerprint;
}

export interface SoftwareInventory {
  files: SoftwareFile[];
  complete: boolean;
  warnings: string[];
  root: SoftwareFingerprint;
}

export class SoftwareFilesystem {
  readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  private async directory<T>(path: string, run: (directory: Directory) => Promise<T>): Promise<T> {
    const before = await lstat(path);
    if (!before.isDirectory())
      throw new SoftwareFilesystemError('unsafe_directory', 'Expected a real library directory');
    if (process.platform !== 'linux') {
      const result = await run({ path, stat: before });
      if (!sameNode(before, await lstat(path)))
        throw new SoftwareFilesystemError('unstable_directory', 'Library directory changed');
      return result;
    }
    // Anchor every descendant lookup to its open parent; a concurrent symlink swap
    // must not redirect reads/writes outside the inspected hierarchy.
    const handle = await open(path, directoryFlags);
    try {
      const stat = await handle.stat();
      if (!sameNode(before, stat))
        throw new SoftwareFilesystemError('unstable_directory', 'Library directory changed');
      const result = await run({ path: `/proc/self/fd/${handle.fd}`, stat });
      if (!sameNode(stat, await lstat(path)))
        throw new SoftwareFilesystemError('unstable_directory', 'Library directory changed');
      return result;
    } finally {
      await handle.close();
    }
  }

  private async checkedRoot<T>(run: (directory: Directory) => Promise<T>): Promise<T> {
    return this.directory(this.root, async (directory) => {
      const marker = join(directory.path, SOFTWARE_ROOT_MARKER);
      const before = await lstat(marker);
      if (!before.isFile() || before.size !== Buffer.byteLength(markerContents))
        throw new SoftwareFilesystemError(
          'invalid_marker',
          'Software library repository marker is invalid',
        );
      const file = await open(marker, fileFlags);
      try {
        const bytes = Buffer.alloc(before.size + 1);
        const { bytesRead } = await file.read(bytes);
        if (
          !sameNode(before, await file.stat()) ||
          bytesRead !== before.size ||
          bytes.subarray(0, bytesRead).toString('utf8') !== markerContents
        )
          throw new SoftwareFilesystemError(
            'invalid_marker',
            'Software library repository marker is invalid',
          );
      } finally {
        await file.close();
      }
      return run(directory);
    });
  }

  async rootFingerprint(): Promise<SoftwareFingerprint> {
    return this.checkedRoot(async ({ stat }) => fingerprint(stat));
  }

  private async below<T>(
    directory: Directory,
    parts: readonly string[],
    make: boolean,
    run: (directory: Directory) => Promise<T>,
  ): Promise<T> {
    const [name, ...rest] = parts;
    if (!name) return run(directory);
    const path = join(directory.path, name);
    if (make) {
      await mkdir(path, { mode: 0o750 }).catch((error: unknown) => {
        if (softwareFsCode(error) !== 'EEXIST') throw error;
      });
    }
    return this.directory(path, (child) => this.below(child, rest, make, run));
  }

  async inventory(): Promise<SoftwareInventory> {
    return this.checkedRoot(async (root) => {
      const result: SoftwareInventory = {
        files: [],
        warnings: [],
        complete: true,
        root: fingerprint(root.stat),
      };
      let entries = 0;
      async function walk(fs: SoftwareFilesystem, directory: Directory, prefix: string[]) {
        const initial = await stat(directory.path);
        for await (const entry of await opendir(directory.path)) {
          if (++entries > SOFTWARE_MAX_SCAN_ENTRIES)
            throw new SoftwareFilesystemError(
              'scan_limit',
              'Software repository exceeds the scan entry limit',
            );
          if (temporary(entry.name)) continue;
          const parts = [...prefix, entry.name];
          const relative = parts.join('/');
          try {
            softwarePathPart(entry.name);
            if (entry.isDirectory() && prefix.length < 4) {
              await fs.directory(join(directory.path, entry.name), (child) =>
                walk(fs, child, parts),
              );
            } else if (entry.isFile() && prefix.length === 4) {
              const stat = await lstat(join(directory.path, entry.name));
              if (!stat.isFile())
                throw new SoftwareFilesystemError(
                  'unstable_file',
                  'File type changed during enumeration',
                );
              result.files.push({ relative, fingerprint: fingerprint(stat) });
            } else {
              if (result.warnings.length < 100)
                result.warnings.push(`Unexpected entry: ${relative}`);
            }
          } catch (error) {
            const code = softwareFsCode(error);
            if (code === 'scan_limit') throw error;
            if (code !== 'invalid_path') result.complete = false;
            if (result.warnings.length < 100)
              result.warnings.push(`${code ?? 'enumeration_failed'}: ${relative}`);
          }
        }
        const current = await stat(directory.path);
        if (initial.mtimeMs !== current.mtimeMs || initial.ctimeMs !== current.ctimeMs) {
          result.complete = false;
          if (result.warnings.length < 100)
            result.warnings.push(`Changed during enumeration: ${prefix.join('/') || '/'}`);
        }
      }
      await walk(this, root, []);
      result.files.sort((a, b) => softwareEntryOrder(a.relative, b.relative));
      return result;
    });
  }

  async fileFingerprint(relative: string): Promise<SoftwareFingerprint> {
    const parts = softwarePathParts(relative);
    if (parts.length !== 5)
      throw new SoftwareFilesystemError('invalid_path', 'Expected a media path');
    return this.checkedRoot((root) =>
      this.below(root, parts.slice(0, -1), false, async ({ path }) => {
        const stat = await lstat(join(path, parts[4]!));
        if (!stat.isFile())
          throw new SoftwareFilesystemError('unsafe_file', 'Expected a regular media file');
        return fingerprint(stat);
      }),
    );
  }

  private async verifiedFile<T>(
    entry: SoftwareFile,
    read: (file: FileHandle) => Promise<T>,
  ): Promise<T> {
    const parts = softwarePathParts(entry.relative);
    if (parts.length !== 5)
      throw new SoftwareFilesystemError('invalid_path', 'Expected a media path');
    return this.checkedRoot((root) =>
      this.below(root, parts.slice(0, -1), false, async (parent) => {
        const path = join(parent.path, parts[4]!);
        const assertStable = (stat: Stats) => {
          if (!stat.isFile() || !sameSoftwareFingerprint(fingerprint(stat), entry.fingerprint))
            throw new SoftwareFilesystemError('unstable_file', 'Media changed during processing');
        };
        assertStable(await lstat(path));
        const file = await open(path, fileFlags);
        try {
          assertStable(await file.stat());
          const result = await read(file);
          assertStable(await file.stat());
          assertStable(await lstat(path));
          return result;
        } finally {
          await file.close();
        }
      }),
    );
  }

  async inspect(entry: SoftwareFile, now = Date.now()) {
    const { size, modifiedMs, changedMs } = entry.fingerprint;
    if (now - Math.max(modifiedMs, changedMs) < SOFTWARE_STABLE_MS)
      throw new SoftwareFilesystemError('unstable_file', 'Media has not settled yet');
    if (size > BROWSER_SOFTWARE_MAX_CONTENT_BYTES)
      throw new SoftwareFilesystemError('file_too_large', 'Media exceeds the scanning size limit');
    return this.verifiedFile(entry, async (file) => {
      const hash = createHash('sha256');
      const probe = Buffer.alloc(Math.min(SOFTWARE_PROBE_BYTES, size));
      const block = Buffer.alloc(128 * 1024);
      let position = 0;
      while (position < size) {
        const { bytesRead } = await file.read(
          block,
          0,
          Math.min(block.length, size - position),
          position,
        );
        if (bytesRead === 0)
          throw new SoftwareFilesystemError(
            'unstable_file',
            'Media was truncated during processing',
          );
        if (position < probe.length)
          block.copy(probe, position, 0, Math.min(bytesRead, probe.length - position));
        hash.update(block.subarray(0, bytesRead));
        position += bytesRead;
      }
      return {
        sha256: hash.digest('hex'),
        detection: detectSoftware(entry.relative, probe, size),
      };
    });
  }

  async readMountable(relative: string, size: number, sha256: string): Promise<Buffer> {
    if (size < 1 || size > 4 * 1024 * 1024)
      throw new SoftwareFilesystemError('invalid_mount_size', 'Media exceeds the mount size limit');
    const identity = await this.fileFingerprint(relative);
    if (identity.size !== size)
      throw new SoftwareFilesystemError('media_changed', 'Media size changed');
    return this.verifiedFile({ relative, fingerprint: identity }, async (file) => {
      const bytes = Buffer.alloc(size);
      let offset = 0;
      while (offset < size) {
        const { bytesRead } = await file.read(bytes, offset, size - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset !== size || createHash('sha256').update(bytes).digest('hex') !== sha256)
        throw new SoftwareFilesystemError('media_changed', 'Media failed integrity verification');
      return bytes;
    });
  }

  async readOptical(entry: SoftwareFile, offset: number, length: number): Promise<Buffer> {
    if (!validBrowserOpticalRead(entry.fingerprint.size, offset, length))
      throw new SoftwareFilesystemError('invalid_optical_read', 'Invalid optical read range');
    return this.verifiedFile(entry, async (file) => {
      const bytes = Buffer.alloc(length);
      let total = 0;
      while (total < length) {
        const { bytesRead } = await file.read(bytes, total, length - total, offset + total);
        if (!bytesRead)
          throw new SoftwareFilesystemError('unstable_file', 'Optical media was truncated');
        total += bytesRead;
      }
      return bytes;
    });
  }

  private async placeFile<T>(
    relative: string,
    write: (file: FileHandle) => Promise<T>,
  ): Promise<{ fingerprint: SoftwareFingerprint; result: T }> {
    const parts = softwarePathParts(relative);
    if (parts.length !== 5 || temporary(parts[4]!))
      throw new SoftwareFilesystemError('invalid_path', 'Expected a non-temporary media path');
    return this.checkedRoot((root) =>
      this.below(root, parts.slice(0, -1), true, async ({ path }) => {
        const staging = join(path, `.emucat-${randomUUID()}.partial`);
        const destination = join(path, parts[4]!);
        const file = await open(staging, 'wx', 0o640);
        let result: T;
        try {
          try {
            result = await write(file);
            await file.sync();
          } finally {
            await file.close();
          }
          // Unlike rename, link cannot replace an existing name. The temporary link
          // is removed immediately; distinct uploads never share physical storage.
          await link(staging, destination);
        } finally {
          await unlink(staging);
        }
        return { fingerprint: fingerprint(await lstat(destination)), result };
      }),
    );
  }

  async place(relative: string, bytes: Buffer): Promise<SoftwareFingerprint> {
    return (await this.placeFile(relative, (file) => file.writeFile(bytes))).fingerprint;
  }

  async placeOptical(relative: string, source: AsyncIterable<Buffer>, size: number) {
    if (!validBrowserOpticalRead(size, 0, 2048))
      throw new SoftwareFilesystemError('invalid_optical_upload', 'Invalid optical image size');
    const { fingerprint: identity, result } = await this.placeFile(relative, async (file) => {
      const digest = createHash('sha256');
      const probe = Buffer.alloc(Math.min(size, SOFTWARE_PROBE_BYTES));
      let total = 0;
      for await (const chunk of source) {
        if (total + chunk.byteLength > size)
          throw new SoftwareFilesystemError(
            'invalid_optical_upload',
            'The optical upload exceeds its declared size',
          );
        if (total < probe.length)
          chunk.copy(probe, total, 0, Math.min(chunk.length, probe.length - total));
        await file.writeFile(chunk);
        digest.update(chunk);
        total += chunk.byteLength;
      }
      const detection = detectSoftware(relative, probe, size);
      if (total !== size || detection.diagnostic !== 'iso9660')
        throw new SoftwareFilesystemError(
          'invalid_optical_upload',
          'Expected a complete ISO 9660 data image',
        );
      return { sha256: digest.digest('hex'), detection };
    });
    return { relative, fingerprint: identity, ...result };
  }

  async pathPresent(relative: string): Promise<boolean> {
    const parts = softwarePathParts(relative);
    return this.checkedRoot(async (root) => {
      try {
        return await this.below(root, parts.slice(0, -1), false, async ({ path }) => {
          await lstat(join(path, parts.at(-1)!));
          return true;
        });
      } catch (error) {
        if (softwareFsCode(error) === 'ENOENT') return false;
        throw error;
      }
    });
  }

  async renameWithinParent(relative: string, newName: string): Promise<boolean> {
    const parts = softwarePathParts(relative);
    softwarePathPart(newName);
    if (temporary(newName))
      throw new SoftwareFilesystemError('invalid_path', 'Temporary names are reserved');
    return this.checkedRoot(async (root) => {
      try {
        return await this.below(root, parts.slice(0, -1), false, async ({ path }) => {
          const before = join(path, parts.at(-1)!);
          const after = join(path, newName);
          const existing = await lstat(before);
          if (!(parts.length === 5 ? existing.isFile() : existing.isDirectory()))
            throw new SoftwareFilesystemError(
              'unsafe_entry',
              'Cannot rename a non-regular library entry',
            );
          try {
            await lstat(after);
            throw new SoftwareFilesystemError('EEXIST', 'The destination already exists');
          } catch (error) {
            if (softwareFsCode(error) !== 'ENOENT') throw error;
          }
          if (parts.length === 5) {
            await link(before, after);
            try {
              await unlink(before);
            } catch (error) {
              await unlink(after);
              throw error;
            }
          } else {
            await rename(before, after);
          }
          return true;
        });
      } catch (error) {
        if (softwareFsCode(error) === 'ENOENT') return false;
        throw error;
      }
    });
  }

  async quarantine(
    relative: string,
    expected: SoftwareFingerprint,
  ): Promise<(restore: boolean) => Promise<void>> {
    const parts = softwarePathParts(relative);
    const hidden = `.emucat-deleted-${randomUUID()}.partial`;
    const file = parts.at(-1)!;
    const usePath = <T>(action: (path: string) => Promise<T>) =>
      this.checkedRoot((root) =>
        this.below(root, parts.slice(0, -1), false, ({ path }) => action(path)),
      );
    await usePath(async (path) => {
      const before = join(path, file);
      const snapshot = await lstat(before);
      if (!snapshot.isFile() || !sameSoftwareFingerprint(fingerprint(snapshot), expected))
        throw new SoftwareFilesystemError('unstable_file', 'Media changed before deletion');
      const quarantined = join(path, hidden);
      await link(before, quarantined);
      try {
        const current = await lstat(before);
        if (
          !current.isFile() ||
          !sameNode(snapshot, current) ||
          current.size !== snapshot.size ||
          current.mtimeMs !== snapshot.mtimeMs
        )
          throw new SoftwareFilesystemError('unstable_file', 'Media changed before deletion');
        await unlink(before);
      } catch (error) {
        await unlink(quarantined);
        throw error;
      }
    });
    return (restore) =>
      usePath(async (path) => {
        const quarantined = join(path, hidden);
        if (restore) await link(quarantined, join(path, file));
        await unlink(quarantined);
      });
  }

  async removeEmptyDirectory(relative: string): Promise<boolean> {
    const parts = softwarePathParts(relative);
    if (parts.length >= 5)
      throw new SoftwareFilesystemError('invalid_path', 'Expected a directory');
    return this.checkedRoot(async (root) => {
      try {
        return await this.below(root, parts.slice(0, -1), false, async ({ path }) => {
          const directory = join(path, parts.at(-1)!);
          if (!(await lstat(directory)).isDirectory())
            throw new SoftwareFilesystemError(
              'unsafe_directory',
              'Expected a real library directory',
            );
          await rmdir(directory);
          return true;
        });
      } catch (error) {
        if (softwareFsCode(error) === 'ENOENT') return false;
        throw error;
      }
    });
  }
}
