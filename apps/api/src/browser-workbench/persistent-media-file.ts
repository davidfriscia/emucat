import { createHash } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';

export async function persistentFileDigest(file: FileHandle, size: number, signal?: AbortSignal) {
  const stat = await file.stat();
  if (!stat.isFile() || stat.size !== size) throw new Error('Incorrect persistent media size');
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let position = 0;
  while (position < size) {
    signal?.throwIfAborted();
    const { bytesRead } = await file.read(
      buffer,
      0,
      Math.min(buffer.length, size - position),
      position,
    );
    if (!bytesRead) throw new Error('Unexpected end of persistent media');
    position += bytesRead;
    hash.update(buffer.subarray(0, bytesRead));
  }
  return hash.digest('hex');
}
