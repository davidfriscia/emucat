import { opendir, realpath } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { firmwareFileName, firmwareMetadata, type FirmwareStoredFormat } from '@emucat/contracts';
import { ApiError } from '../errors.js';
import { FirmwareFormatError } from './decoders.js';
import { prepareFirmware, type PreparedFirmware } from './library.js';
import { readFirmwareFile, sha256 } from './originals.js';

const formats: Record<string, FirmwareStoredFormat> = {
  '.bin': 'bin',
  '.rom': 'rom',
  '.json': 'pcjs-json',
  '.json5': 'pcjs-json5',
  '.hex': 'intel-hex',
  '.ihex': 'intel-hex',
};
const maxEntries = 256;
const maxBytes = 24 * 1024 * 1024;
const enclosed = (parent: string, child: string) => {
  const rel = relative(parent, child);
  return !rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
};

type Scanned = { filename: string } & ({ firmware: PreparedFirmware } | { reason: string });

export async function scanFirmware(staging: string, managed: string) {
  const root = resolve(staging);
  let directory;
  try {
    const active = await realpath(root);
    const managedPath = await realpath(managed);
    if (relative(active, root) || enclosed(active, managedPath) || enclosed(managedPath, active))
      throw new ApiError(
        409,
        'firmware_staging_invalid',
        'Firmware staging must be a separate real directory',
      );
    directory = await opendir(active);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(503, 'firmware_staging_unavailable', 'Firmware staging cannot be opened');
  }
  const rows: Scanned[] = [];
  let count = 0;
  let total = 0;
  for await (const entry of directory) {
    if (++count > maxEntries)
      throw new ApiError(413, 'firmware_scan_budget', 'Firmware staging contains too many entries');
    const filename = firmwareFileName.safeParse(entry.name);
    if (!filename.success || filename.data !== entry.name)
      throw new ApiError(
        422,
        'firmware_staging_filename',
        'Staging contains an unsupported filename',
      );
    const format = Object.hasOwn(formats, extname(entry.name).toLowerCase())
      ? formats[extname(entry.name).toLowerCase()]
      : undefined;
    if (!entry.isFile() || !format) {
      rows.push({
        filename: filename.data,
        reason: 'Unsupported file format or not a regular file',
      });
      continue;
    }
    let bytes: Buffer;
    try {
      if (relative(await realpath(root), root))
        throw new Error('Firmware staging directory changed');
      bytes = await readFirmwareFile(join(root, entry.name));
      if (relative(await realpath(root), root))
        throw new Error('Firmware staging directory changed');
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      rows.push({
        filename: filename.data,
        reason: 'File is unreadable, changed, or outside the size limit',
      });
      continue;
    }
    total += bytes.length;
    if (total > maxBytes)
      throw new ApiError(
        413,
        'firmware_scan_budget',
        'Firmware staging exceeds the total scan byte limit',
      );
    try {
      rows.push({
        filename: filename.data,
        firmware: prepareFirmware({
          original: bytes,
          format,
          metadata: firmwareMetadata.parse({ name: filename.data }),
          source: {
            kind: 'filesystem',
            label: filename.data,
            repository: null,
            revision: null,
            runtimeEvidence: 'unverified',
          },
        }),
      });
    } catch (error) {
      if (!(error instanceof FirmwareFormatError)) throw error;
      rows.push({ filename: filename.data, reason: error.message });
    }
  }
  rows.sort((a, b) => (a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0));
  const digest = sha256(
    JSON.stringify(
      rows.map((row) => [
        row.filename,
        ...('firmware' in row
          ? [row.firmware.representation?.sha256, row.firmware.normalized?.sha256]
          : [row.reason]),
      ]),
    ),
  );
  return { digest, rows };
}
