import { randomUUID } from 'node:crypto';
import {
  BROWSER_SOFTWARE_MAX_BATCH_BYTES,
  BROWSER_SOFTWARE_MAX_IMAGE_BYTES,
  type BrowserSoftwareImport,
  type BrowserSoftwareImportResult,
} from '@emucat/contracts';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { withTransaction } from '../../db/pool.js';
import { ApiError } from '../../errors.js';
import { digest, placeSoftwareAsset, validGeometry } from './assets.js';
import {
  advanceSet,
  ensureAsset,
  insertRecord,
  insertSetItem,
  lockSet,
  mapWriteError,
  reconcileReference,
} from './store.js';

type ImportImage = BrowserSoftwareImport['images'][number];
type ItemResult = BrowserSoftwareImportResult['items'][number];

function checkFormat(bytes: Buffer, { format, mediaKind }: ImportImage['metadata']): boolean {
  switch (format) {
    case 'raw':
      return true;
    case 'imd':
      return mediaKind === 'floppy' && bytes.subarray(0, 4).toString('ascii') === 'IMD ';
    case 'td0':
      return (
        mediaKind === 'floppy' &&
        bytes.length >= 12 &&
        /^(TD|td)$/.test(bytes.subarray(0, 2).toString('ascii'))
      );
    case 'iso':
      return (
        mediaKind === 'optical' &&
        bytes.length % 2048 === 0 &&
        bytes.subarray(32_769, 32_774).toString('ascii') === 'CD001'
      );
    case 'other':
      return true;
  }
}

export async function importSoftware(
  pool: Pool,
  root: string,
  input: BrowserSoftwareImport,
): Promise<BrowserSoftwareImportResult> {
  let estimatedSize = 0;
  for (const { base64 } of input.images) {
    estimatedSize +=
      Math.floor((base64.length * 3) / 4) -
      (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
  }
  if (estimatedSize > BROWSER_SOFTWARE_MAX_BATCH_BYTES)
    throw new ApiError(413, 'software_import_too_large', 'The batch is over its size limit');
  const seen = new Set<string>();
  const files = input.images.map((image, index) => {
    const bytes = Buffer.from(image.base64, 'base64');
    const result: ItemResult = {
      index,
      asset: null,
      duplicateAsset: false,
      imageId: null,
      conflict: null,
    };
    if (
      bytes.length < 1 ||
      bytes.length > BROWSER_SOFTWARE_MAX_IMAGE_BYTES ||
      bytes.toString('base64') !== image.base64
    ) {
      result.conflict = 'invalid_bytes';
    } else if (digest(bytes) !== image.sha256) {
      result.conflict = 'digest_mismatch';
    } else {
      result.asset = { sha256: image.sha256, size: bytes.length };
      result.duplicateAsset = seen.has(image.sha256);
      seen.add(image.sha256);
      const { geometry, format } = image.metadata;
      if (format === 'raw' && !validGeometry(geometry, bytes.length)) {
        result.conflict = 'invalid_geometry';
      } else if (!checkFormat(bytes, image.metadata)) {
        result.conflict = 'invalid_format';
      }
    }
    return { image, result, bytes };
  });

  await reconcileReference(pool);
  return withTransaction(pool, async (db): Promise<BrowserSoftwareImportResult> => {
    const set = input.setId ? await lockSet(db, input.setId, input.revision, files.length) : null;
    const collection = input.collection;
    if (collection) {
      const [existing] = await db.execute<RowDataPacket[]>(
        `SELECT id FROM browser_software_records WHERE kind = 'title' AND parent_scope = ''
         AND name_asset_scope = '' AND name = ?`,
        [collection.title.name],
      );
      if (existing.length)
        throw new ApiError(
          409,
          'software_import_conflict',
          'A software title already has this name',
        );
    }
    const results = files.map(({ result }) => result);
    const response = { committed: false, revision: set?.revision ?? null, items: results };
    const accepted: { name: string; sha256: string }[] = [];
    for (const { image, result } of files) {
      if (result.conflict || !result.asset) continue;
      const [existingAsset] = await db.execute<RowDataPacket[]>(
        'SELECT size_bytes FROM browser_software_assets WHERE sha256 = ?',
        [image.sha256],
      );
      if (existingAsset[0]) {
        if (existingAsset[0].size_bytes !== result.asset.size) {
          throw new ApiError(
            409,
            'software_asset_conflict',
            'The stored digest has a different length',
          );
        }
        result.duplicateAsset = true;
      }
      const [matches] = await db.execute<RowDataPacket[]>(
        `SELECT id FROM browser_software_records WHERE kind = 'image' AND parent_scope = ''
         AND name = ? AND name_asset_scope = ?`,
        [image.name, image.sha256],
      );
      const duplicateInBatch = await Promise.all(
        accepted
          .filter((item) => item.sha256 === image.sha256)
          .map(async ({ name }) => {
            const [rows] = await db.execute<RowDataPacket[]>(
              'SELECT CONVERT(? USING utf8mb4) COLLATE utf8mb4_uca1400_ai_ci = CONVERT(? USING utf8mb4) AS same_name',
              [image.name, name],
            );
            return Boolean(rows[0]?.same_name);
          }),
      );
      if (matches.length || duplicateInBatch.some(Boolean)) result.conflict = 'duplicate_name';
      accepted.push({ name: image.name, sha256: image.sha256 });
    }
    if (input.mode === 'preview' || results.some(({ conflict }) => conflict)) return response;

    let setId = set?.id ?? null;
    if (collection) {
      let parentId: string | null = null;
      for (const kind of ['title', 'release', 'distribution', 'set'] as const) {
        const id: string = randomUUID();
        await insertRecord(db, { id, kind, parentId, ...collection[kind] }, null);
        parentId = id;
      }
      setId = parentId;
    }
    const unique = new Map(files.map((file) => [file.image.sha256, file]));
    for (const sha256 of [...unique.keys()].sort()) {
      const file = unique.get(sha256)!;
      const duplicate = await ensureAsset(db, sha256, file.bytes.length);
      if (duplicate)
        for (const item of files)
          if (item.image.sha256 === sha256) item.result.duplicateAsset = true;
    }
    for (const [index, { image, result }] of files.entries()) {
      const id = randomUUID();
      await insertRecord(
        db,
        {
          id,
          kind: 'image',
          name: image.name,
          status: image.status,
          metadata: image.metadata,
          parentId: null,
        },
        image.sha256,
      );
      if (setId)
        await insertSetItem(db, setId, (set?.items.length ?? 0) + index + 1, id, image.label);
      result.imageId = id;
    }
    if (set) await advanceSet(db, set.id);

    // Files become reachable only after the database commits. Retain any verified, already linked
    // blobs after rollback; another transaction or the B2 binding might already use the same digest.
    for (const { result, bytes } of unique.values()) {
      try {
        await placeSoftwareAsset(root, result.asset!, bytes);
      } catch {
        throw new ApiError(
          503,
          'software_storage_unavailable',
          'Could not store verified software media',
        );
      }
    }
    return {
      ...response,
      committed: true,
      ...(setId ? { setId } : {}),
      revision: set ? set.revision + 1 : collection ? 1 : null,
    };
  }).catch(mapWriteError);
}
