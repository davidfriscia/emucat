import { z } from 'zod';

export const BROWSER_OPTICAL_SECTOR_BYTES = 2048;
export const BROWSER_OPTICAL_MAX_BYTES = 1024 ** 3;
export const BROWSER_OPTICAL_MAX_READ_BYTES = 160 * 1024;
export const BROWSER_OPTICAL_UPLOAD_CHUNK_BYTES = 8 * 1024 ** 2;
export const browserOpticalUploadIdSchema = z.strictObject({ id: z.uuid() });

export const browserOpticalUploadSchema = z.strictObject({
  filename: z.string().min(1).max(160),
  size: z.number().int().positive().max(BROWSER_OPTICAL_MAX_BYTES),
  revision: z.number().int().positive().max(2_147_483_646),
  provenance: z.string().trim().min(1).max(2000).optional(),
});

/** One nonempty, sector-aligned window into a CD-ROM data image. */
export function validBrowserOpticalRead(size: number, offset: number, length: number): boolean {
  const sector = BROWSER_OPTICAL_SECTOR_BYTES;
  return (
    Number.isSafeInteger(size) &&
    size > 0 &&
    size <= BROWSER_OPTICAL_MAX_BYTES &&
    size % sector === 0 &&
    Number.isSafeInteger(offset) &&
    offset >= 0 &&
    offset % sector === 0 &&
    Number.isSafeInteger(length) &&
    length > 0 &&
    length <= BROWSER_OPTICAL_MAX_READ_BYTES &&
    length % sector === 0 &&
    offset <= size - length
  );
}
