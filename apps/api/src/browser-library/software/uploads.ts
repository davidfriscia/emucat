import { randomUUID } from 'node:crypto';
import {
  BROWSER_SOFTWARE_MAX_BATCH_BYTES,
  BROWSER_SOFTWARE_MAX_IMAGE_BYTES,
  type BrowserSoftwareImport,
  type BrowserSoftwareImportResult,
} from '@emucat/contracts';
import type { Pool, PoolConnection } from 'mysql2/promise';
import { withTransaction } from '../../db/pool.js';
import { ApiError } from '../../errors.js';
import { digest } from './assets.js';
import { directoryChain, registerImage } from './catalog.js';
import { detectSoftware } from './detection.js';
import { SoftwareFilesystem, softwareEntryOrder, softwarePathPart } from './filesystem.js';
import { locationById, locationByPath, insertLocation } from './locations.js';
import { conflict, insertRecord, lockSet, mapWriteError } from './store.js';

const kinds = ['title', 'release', 'distribution', 'set'] as const;
const defaultParts = ['Imported Software', 'Unspecified', 'Standard', 'Installation Disks'];

export async function createCollection(
  db: PoolConnection,
  collection: NonNullable<BrowserSoftwareImport['collection']>,
) {
  let parentId: string | null = null;
  const parts: string[] = [];
  for (const kind of kinds) {
    const id = randomUUID();
    const record = collection[kind];
    parts.push(softwarePathPart(record.name));
    const path = parts.join('/');
    await insertRecord(db, { id, kind, parentId, ...record, status: 'published' });
    await insertLocation(db, id, path);
    parentId = id;
  }
  return { setId: parentId!, parts };
}

export async function importSoftware(
  pool: Pool,
  fs: SoftwareFilesystem,
  input: BrowserSoftwareImport,
): Promise<BrowserSoftwareImportResult> {
  const estimatedSize = input.images.reduce(
    (sum, { base64 }) =>
      sum +
      Math.floor((base64.length * 3) / 4) -
      (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0),
    0,
  );
  if (estimatedSize > BROWSER_SOFTWARE_MAX_BATCH_BYTES)
    throw new ApiError(413, 'software_import_too_large', 'The batch is over its size limit');
  const files = input.images.map((image, index) => {
    const bytes = Buffer.from(image.base64, 'base64');
    const filename = softwarePathPart(image.metadata.originalFilename);
    const result: BrowserSoftwareImportResult['items'][number] = {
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
    )
      result.conflict = 'invalid_bytes';
    else if (digest(bytes) !== image.sha256) result.conflict = 'digest_mismatch';
    else result.asset = { sha256: image.sha256, size: bytes.length };
    return { image, result, bytes, filename };
  });
  const collection = input.collection;
  const results = files.map(({ result }) => result);
  return withTransaction(pool, async (db): Promise<BrowserSoftwareImportResult> => {
    const set = input.setId ? await lockSet(db, input.setId, input.revision, files.length) : null;
    const location = set && (await locationById(db, set.id));
    if (set && !location)
      throw conflict('software_catalog_inconsistent', 'The media set has no repository path');
    const parts = location
      ? location.relativePath.split('/')
      : collection
        ? kinds.map((kind) => softwarePathPart(collection[kind].name))
        : defaultParts;
    if (collection && ((await locationByPath(db, parts[0]!)) || (await fs.pathPresent(parts[0]!))))
      throw conflict(
        'software_import_conflict',
        'A software collection already has this repository path',
      );
    const paths = new Set<string>();
    for (const { filename, result } of files) {
      const key = filename.toLowerCase();
      const relative = [...parts, filename].join('/');
      if (
        paths.has(key) ||
        (await locationByPath(db, relative)) ||
        (await fs.pathPresent(relative))
      )
        result.conflict = 'duplicate_name';
      paths.add(key);
    }
    if (input.mode === 'preview' || results.some(({ conflict }) => conflict))
      return { committed: false, revision: set?.revision ?? null, items: results };
    const setId =
      set?.id ??
      (collection
        ? (await createCollection(db, collection)).setId
        : (await directoryChain(db, parts)).setId);
    for (const { image, result, bytes, filename } of files.sort((a, b) =>
      softwareEntryOrder(a.filename, b.filename),
    )) {
      const relative = [...parts, filename].join('/');
      const fingerprint = await fs.place(relative, bytes);
      const registered = await registerImage(
        db,
        setId,
        {
          relative,
          fingerprint,
          sha256: image.sha256,
          detection: detectSoftware(filename, bytes, bytes.length),
        },
        {
          name: image.name,
          label: image.label,
          provenance: image.metadata.provenance,
          licenseNotes: image.metadata.licenseNotes,
          bootable: image.metadata.bootable,
        },
      );
      result.imageId = registered.id;
      result.duplicateAsset = registered.duplicate;
    }
    // On a failed or indeterminate commit keep fully written originals in the tree;
    // the next scan can register them, without deleting user data.
    return {
      committed: true,
      setId,
      revision: (set?.revision ?? 1) + files.length,
      items: results,
    };
  }).catch(mapWriteError);
}
