import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { BROWSER_SOFTWARE_MAX_IMAGE_BYTES, type BrowserSoftwareGeometry } from '@emucat/contracts';

export interface SoftwareAsset {
  sha256: string;
  size: number;
}

export function digest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function floppyCapacity(geometry: BrowserSoftwareGeometry | null): 360 | 1200 | null {
  if (!geometry || geometry.heads !== 2 || geometry.bytesPerSector !== 512) return null;
  if (geometry.cylinders === 40 && geometry.sectorsPerTrack === 9) return 360;
  if (geometry.cylinders === 80 && geometry.sectorsPerTrack === 15) return 1200;
  return null;
}

export function validGeometry(geometry: BrowserSoftwareGeometry | null, size: number): boolean {
  return (
    geometry !== null &&
    geometry.cylinders * geometry.heads * geometry.sectorsPerTrack * geometry.bytesPerSector ===
      size
  );
}

async function location(root: string, asset: SoftwareAsset): Promise<string> {
  if (
    !/^[a-f0-9]{64}$/.test(asset.sha256) ||
    !Number.isSafeInteger(asset.size) ||
    asset.size < 1 ||
    asset.size > BROWSER_SOFTWARE_MAX_IMAGE_BYTES
  ) {
    throw new Error('Invalid software library asset identity');
  }
  const directory = join(root, 'library');
  if (!(await lstat(root)).isDirectory() || !(await lstat(directory)).isDirectory()) {
    throw new Error('Invalid software library directory');
  }
  return join(directory, `${asset.sha256}.bin`);
}

export async function readSoftwareAsset(root: string, asset: SoftwareAsset): Promise<Buffer> {
  const path = await location(root, asset);
  const entry = await lstat(path);
  if (!entry.isFile() || entry.size !== asset.size)
    throw new Error('Software asset is unavailable');
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      stat.dev !== entry.dev ||
      stat.ino !== entry.ino ||
      stat.size !== asset.size
    ) {
      throw new Error('Software asset changed before it could be read');
    }
    const bytes = Buffer.alloc(asset.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    const exact = bytes.subarray(0, asset.size);
    if (offset !== asset.size || digest(exact) !== asset.sha256) {
      throw new Error('Software asset failed integrity verification');
    }
    return exact;
  } finally {
    await file.close();
  }
}

export async function softwareAssetPresent(root: string, asset: SoftwareAsset): Promise<boolean> {
  try {
    const info = await lstat(await location(root, asset));
    return info.isFile() && info.size === asset.size;
  } catch {
    return false;
  }
}

async function syncDirectory(directory: string): Promise<void> {
  if (process.platform === 'win32') return;
  const file = await open(directory, 'r');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

export async function placeSoftwareAsset(
  root: string,
  asset: SoftwareAsset,
  bytes: Buffer,
): Promise<void> {
  if (!(await lstat(root)).isDirectory()) throw new Error('Invalid software library root');
  const directory = join(root, 'library');
  const staging = join(root, 'staging');
  for (const path of [directory, staging]) {
    await mkdir(path, { recursive: true, mode: 0o750 });
    if (!(await lstat(path)).isDirectory()) throw new Error('Invalid software library directory');
  }
  await syncDirectory(root);
  const destination = await location(root, asset);
  try {
    await readSoftwareAsset(root, asset);
    await syncDirectory(directory);
    return;
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  }
  const stage = join(staging, `software-${randomUUID()}.partial`);
  try {
    const file = await open(stage, 'wx', 0o640);
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    try {
      await link(stage, destination);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
    }
    await readSoftwareAsset(root, asset);
    await syncDirectory(directory);
  } finally {
    await rm(stage, { force: true });
  }
}
