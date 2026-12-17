import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { firmwareSha256, MAX_FIRMWARE_FILE_BYTES } from '@emucat/contracts';

export const sha256 = (bytes: Uint8Array | string) =>
  createHash('sha256').update(bytes).digest('hex');

async function directory(path: string, create = false): Promise<string> {
  if (create)
    await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
  if (!(await lstat(path)).isDirectory()) throw new Error('Invalid firmware media directory');
  return path;
}

export async function originalsDirectory(root: string, create = false): Promise<string> {
  await directory(root);
  const firmware = await directory(join(root, 'firmware'), create);
  return directory(join(firmware, 'originals'), create);
}

export async function syncDirectory(path: string): Promise<void> {
  if (process.platform === 'win32') return;
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function readFirmwareFile(path: string, limit = MAX_FIRMWARE_FILE_BYTES) {
  const before = await lstat(path);
  if (!before.isFile() || before.size < 1 || before.size > limit)
    throw new Error('Firmware is not a bounded regular file');
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const same = (after: typeof before) =>
      after.isFile() &&
      [after.dev, after.ino, after.size, after.mtimeMs, after.ctimeMs].every(
        (value, n) =>
          value === [before.dev, before.ino, before.size, before.mtimeMs, before.ctimeMs][n],
      );
    if (!same(await file.stat())) throw new Error('Firmware file changed before reading');
    const bytes = Buffer.alloc(before.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== before.size || !same(await file.stat()) || !same(await lstat(path)))
      throw new Error('Firmware file changed during reading');
    return bytes.subarray(0, offset);
  } finally {
    await file.close();
  }
}

export async function verifyOriginal(directoryPath: string, digest: string, size: number) {
  const bytes = await readFirmwareFile(
    join(directoryPath, firmwareSha256.parse(digest)),
    Math.min(size, MAX_FIRMWARE_FILE_BYTES),
  );
  if (bytes.length !== size || sha256(bytes) !== digest)
    throw new Error(`Firmware original failed integrity: ${digest}`);
  return bytes;
}

export async function installOriginal(directoryPath: string, digest: string, bytes: Buffer) {
  try {
    await verifyOriginal(directoryPath, digest, bytes.length);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const temporary = join(directoryPath, `.staging-${randomUUID()}`);
  const handle = await open(temporary, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await link(temporary, join(directoryPath, digest)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    await verifyOriginal(directoryPath, digest, bytes.length);
  } finally {
    await rm(temporary, { force: true });
  }
}
