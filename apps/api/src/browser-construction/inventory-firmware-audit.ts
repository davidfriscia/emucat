import { readDecodedFirmware } from '../browser-library/hardware/store.js';
import type { InventorySnapshot } from './inventory-snapshot.js';
import { SourceFailure } from './source.js';

type Status = 'verified' | 'retired' | 'unverified' | 'missing' | 'unreadable' | 'integrity-failed';

async function checkFirmware(entry: InventorySnapshot['firmware'][number], mediaRoot: string) {
  const { format, originalSha256, originalBytes, decodedSha256, decodedBytes } = entry;
  if (entry.retired) return 'retired';
  if (
    (format !== 'bin' && format !== 'rom' && format !== 'json' && format !== 'json5') ||
    !originalSha256 ||
    !originalBytes ||
    !decodedSha256 ||
    !decodedBytes
  )
    return 'unverified';
  try {
    await readDecodedFirmware(
      mediaRoot,
      { sha256: originalSha256, size: originalBytes },
      { sha256: decodedSha256, size: decodedBytes },
      format,
    );
    return 'verified';
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const code = 'code' in error ? error.code : undefined;
    if (code === 'ENOENT') return 'missing';
    return typeof code === 'string' ? 'unreadable' : 'integrity-failed';
  }
}

export async function auditInventoryFirmware(snapshot: InventorySnapshot, mediaRoot: string) {
  const byId = new Map<string, { metadata: string; status: Status }>();
  const uses = [];
  for (const { tupleId, ordinal, ...asset } of snapshot.firmware) {
    const metadata = JSON.stringify(asset);
    const previous = byId.get(asset.assetId);
    if (previous && previous.metadata !== metadata)
      throw new SourceFailure(
        'invalid_snapshot',
        'One firmware identity has conflicting metadata.',
      );
    const status =
      previous?.status ?? (await checkFirmware({ tupleId, ordinal, ...asset }, mediaRoot));
    byId.set(asset.assetId, { metadata, status });
    uses.push({
      tupleId,
      ordinal,
      assetId: asset.assetId,
      originalSha256: asset.originalSha256,
      decodedSha256: asset.decodedSha256,
      status,
    });
  }
  return {
    format: 'emucat.pcx86.catalog-firmware-audit',
    version: 1,
    snapshotSha256: snapshot.snapshotSha256,
    distinctAssets: byId.size,
    uses,
  };
}
