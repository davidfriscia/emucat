import { randomUUID } from 'node:crypto';
import {
  browserFloppyCapacity,
  BROWSER_OPTICAL_MAX_BYTES,
  BROWSER_SOFTWARE_MAX_SET_ITEMS,
  PCJS_REFERENCE_BYTES,
  browserSoftwareRecordSchema,
  type BrowserSoftwareAdminPage,
  type BrowserSoftwareKind,
  type BrowserSoftwareMountImage,
  type BrowserSoftwareMountItem,
  type BrowserSoftwareRecord,
  type BrowserSoftwareSetItem,
  type BrowserSoftwareWorkbenchPage,
  type SaveBrowserSoftwareSetItems,
  type browserSoftwareQuerySchema,
} from '@emucat/contracts';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { z } from 'zod';
import { withTransaction } from '../../db/pool.js';
import { ApiError } from '../../errors.js';
import { legacyFloppyCapacity, validGeometry } from './assets.js';
import { SoftwareFilesystem, sameSoftwareFingerprint, softwareFsCode } from './filesystem.js';
import { decodeFingerprint, locationColumns, type SoftwareLocationRow } from './locations.js';

type Db = Pool | PoolConnection;
type Query = z.output<typeof browserSoftwareQuerySchema>;
type Image = Extract<BrowserSoftwareRecord, { kind: 'image' }>;
export const REFERENCE_IMAGE_ID = 'b2-ibm-pc-dos-330-image';
const referenceIds = [
  'b2-ibm-pc-dos-title',
  'b2-ibm-pc-dos-330-release',
  'b2-ibm-pc-dos-330-distribution',
  'b2-ibm-pc-dos-330-set',
  REFERENCE_IMAGE_ID,
] as const;
const referenceItemId = 'b2-ibm-pc-dos-330-item';
const parentKind = {
  title: null,
  release: 'title',
  distribution: 'release',
  set: 'distribution',
  image: null,
} as const;
const columnList = `r.id, r.kind, r.name, r.status, r.parent_id, r.revision, r.metadata, a.sha256, a.size_bytes,
   ${locationColumns}`;
const recordSource = `browser_software_records r LEFT JOIN browser_software_assets a ON a.sha256 = r.asset_sha256
   LEFT JOIN browser_software_locations l ON l.record_id = r.id`;

interface RecordRow
  extends
    Pick<
      SoftwareLocationRow,
      'relativePath' | 'availability' | 'diagnostic' | 'fingerprint' | 'firstSeen' | 'lastSeen'
    >,
    RowDataPacket {
  id: string;
  kind: BrowserSoftwareKind;
  name: string;
  status: BrowserSoftwareRecord['status'];
  parent_id: string | null;
  revision: number;
  metadata: string | object;
  sha256: string | null;
  size_bytes: number | null;
}

interface ItemRow extends RowDataPacket, BrowserSoftwareSetItem {
  setId: string;
}

function decode<T>(data: T | string): T {
  return typeof data === 'string' ? (JSON.parse(data) as T) : data;
}

function asRecord(row: RecordRow, items: BrowserSoftwareSetItem[] = []): BrowserSoftwareRecord {
  const { id, kind, name, status, revision } = row;
  const metadata = decode<object>(row.metadata);
  const diagnostic =
    row.diagnostic === 'conventional' &&
    kind === 'image' &&
    'format' in metadata &&
    metadata.format === 'iso'
      ? 'iso9660'
      : row.diagnostic;
  return browserSoftwareRecordSchema.parse({
    id,
    kind,
    name,
    status,
    revision,
    parentId: row.parent_id,
    metadata,
    ...(kind === 'set' ? { items } : {}),
    ...(kind === 'image'
      ? {
          asset: { sha256: row.sha256, size: Number(row.size_bytes) },
          ...(row.relativePath && row.availability && row.diagnostic
            ? {
                location: {
                  relativePath: row.relativePath,
                  availability: row.availability,
                  diagnostic,
                  firstSeen: row.firstSeen.toISOString(),
                  lastSeen: row.lastSeen.toISOString(),
                  modifiedMs: decodeFingerprint(row.fingerprint)?.modifiedMs,
                },
              }
            : {}),
        }
      : {}),
  });
}

export function conflict(code: string, message: string): ApiError {
  return new ApiError(409, code, message);
}

export function mapWriteError(error: unknown): never {
  if (error && typeof error === 'object' && 'code' in error) {
    if (error.code === 'ER_DUP_ENTRY')
      throw conflict('software_duplicate', 'A software record or association already exists');
    if (error.code === 'ER_ROW_IS_REFERENCED_2')
      throw conflict(
        'software_in_use',
        'Remove dependent records or set associations first, or retire this record',
      );
    if (error.code === 'ER_NO_REFERENCED_ROW_2')
      throw conflict('software_dependency_missing', 'The related record no longer exists');
    if (error.code === 'ER_LOCK_DEADLOCK' || error.code === 'ER_LOCK_WAIT_TIMEOUT')
      throw conflict(
        'software_concurrent_change',
        'The catalog changed concurrently; refresh and retry',
      );
  }
  throw error;
}

export function notFound(): ApiError {
  return new ApiError(404, 'software_not_found', 'Software library record not found');
}

export function requireRevision(actual: number, expected: number | undefined): void {
  if (actual !== expected)
    throw new ApiError(412, 'revision_conflict', 'This record changed; refresh it before saving');
}

function requireEditable(id: string): void {
  if (id.startsWith('b2-'))
    throw conflict(
      'software_reference_locked',
      'The B2 reference collection follows the reference VM binding',
    );
}

async function itemsFor(db: Db, setIds: string[]): Promise<Map<string, BrowserSoftwareSetItem[]>> {
  if (setIds.length === 0) return new Map();
  const [rows] = await db.execute<ItemRow[]>(
    `SELECT id, set_id AS setId, image_id AS imageId, ordinal, label FROM browser_software_set_items
     WHERE set_id IN (${setIds.map(() => '?').join(',')}) ORDER BY set_id, ordinal`,
    setIds,
  );
  const items = new Map<string, BrowserSoftwareSetItem[]>();
  for (const { setId, id, imageId, ordinal, label } of rows) {
    const entries = items.get(setId) ?? [];
    entries.push({ id, imageId, ordinal, label });
    items.set(setId, entries);
  }
  return items;
}

export async function getRecord(
  db: Db,
  kind: BrowserSoftwareKind,
  id: string,
  lock = false,
): Promise<BrowserSoftwareRecord> {
  const [rows] = await db.execute<RecordRow[]>(
    `SELECT ${columnList} FROM ${recordSource} WHERE r.id = ? AND r.kind = ?${lock ? ' FOR UPDATE' : ''}`,
    [id, kind],
  );
  const row = rows[0];
  if (!row) throw notFound();
  return asRecord(row, kind === 'set' ? (await itemsFor(db, [id])).get(id) : undefined);
}

export async function insertRecord(
  db: PoolConnection,
  record: Pick<BrowserSoftwareRecord, 'id' | 'kind' | 'name' | 'status' | 'parentId' | 'metadata'>,
  sha256: string | null = null,
): Promise<void> {
  await db.execute(
    `INSERT INTO browser_software_records (id, kind, name, status, parent_id, parent_kind, metadata, asset_sha256)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      record.id,
      record.kind,
      record.name,
      record.status,
      record.parentId,
      parentKind[record.kind],
      JSON.stringify(record.metadata),
      sha256,
    ],
  );
}

export async function ensureAsset(
  db: PoolConnection,
  sha256: string,
  size: number,
): Promise<boolean> {
  try {
    await db.execute('INSERT INTO browser_software_assets (sha256, size_bytes) VALUES (?, ?)', [
      sha256,
      size,
    ]);
    return false;
  } catch (error) {
    if (
      !error ||
      typeof error !== 'object' ||
      !('code' in error) ||
      error.code !== 'ER_DUP_ENTRY'
    ) {
      throw error;
    }
  }
  const [verified] = await db.execute<RowDataPacket[]>(
    'SELECT size_bytes FROM browser_software_assets WHERE sha256 = ? LOCK IN SHARE MODE',
    [sha256],
  );
  if (verified[0]?.size_bytes !== size)
    throw conflict('software_asset_conflict', 'The stored digest has a different length');
  return true;
}

function pageOptions(query: Query) {
  return { offset: query.offset ?? 0, limit: query.limit ?? 30 };
}

function nextOffset(offset: number, limit: number, count: number) {
  return count > limit && offset + limit <= 10_000 ? offset + limit : null;
}

function contains(value: string): string {
  return `%${value.replace(/[!%_]/g, '!$&')}%`;
}

export async function listSoftware(pool: Pool, query: Query): Promise<BrowserSoftwareAdminPage> {
  const page = await withTransaction(pool, async (db) => {
    const conditions: string[] = [];
    const values: (string | number)[] = [];
    for (const [column, value] of [
      ['kind', query.kind],
      ['status', query.status],
      ['language', query.language],
      ['format', query.format],
    ]) {
      if (value) {
        conditions.push(`r.${column} = ?`);
        values.push(value);
      }
      if (query.parentId) {
        conditions.push(
          query.kind === 'image'
            ? 'EXISTS (SELECT 1 FROM browser_software_set_items si WHERE si.image_id = r.id AND si.set_id = ?)'
            : 'r.parent_id = ?',
        );
        values.push(query.parentId);
      }
      if (query.availability) {
        conditions.push('l.availability = ?');
        values.push(query.availability);
      }
      if (query.mediaKind) {
        conditions.push("JSON_UNQUOTE(JSON_EXTRACT(r.metadata, '$.mediaKind')) = ?");
        values.push(query.mediaKind);
      }
      if (query.publisher) {
        conditions.push("JSON_UNQUOTE(JSON_EXTRACT(r.metadata, '$.publisher')) LIKE ? ESCAPE '!'");
        values.push(contains(query.publisher));
      }
      if (query.year) {
        conditions.push("JSON_EXTRACT(r.metadata, '$.year') = ?");
        values.push(query.year);
      }
    }
    if (query.q) {
      conditions.push(
        `(r.name LIKE ? ESCAPE '!' OR r.id = ? OR a.sha256 = ? OR
          (r.kind = 'image' AND (l.relative_path LIKE ? ESCAPE '!' OR JSON_UNQUOTE(JSON_EXTRACT(r.metadata, '$.originalFilename')) LIKE ? ESCAPE '!')) OR
          (r.kind = 'title' AND JSON_UNQUOTE(JSON_EXTRACT(r.metadata, '$.publisher')) LIKE ? ESCAPE '!'))`,
      );
      values.push(
        contains(query.q),
        query.q,
        query.q,
        contains(query.q),
        contains(query.q),
        contains(query.q),
      );
    }
    const { limit, offset } = pageOptions(query);
    const sort =
      query.sort === 'collection'
        ? 'r.kind, r.parent_id, r.name'
        : query.sort === 'name-desc'
          ? 'r.name DESC'
          : 'r.name';
    const [rows] = await db.execute<RecordRow[]>(
      `SELECT ${columnList} FROM ${recordSource} ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
       ORDER BY ${sort}, r.id LIMIT ? OFFSET ?`,
      [...values, limit + 1, offset],
    );
    const page = rows.slice(0, limit);
    const items = await itemsFor(
      db,
      page.filter(({ kind }) => kind === 'set').map(({ id }) => id),
    );
    return {
      items: page.map((row) => asRecord(row, items.get(row.id))),
      nextOffset: nextOffset(offset, limit, rows.length),
    };
  });
  const items = page.items.map((row) =>
    row.kind !== 'image'
      ? row
      : {
          ...row,
          assetPresent: row.location?.availability === 'available',
          mountCapacity: legacyFloppyCapacity(
            mountable({ metadata: row.metadata, size: row.asset.size }),
          ),
        },
  );
  return { ...page, items };
}

export async function lockSet(
  db: PoolConnection,
  id: string,
  revision: number | undefined,
  append = 0,
) {
  requireEditable(id);
  const set = await getRecord(db, 'set', id, true);
  if (set.kind !== 'set') throw notFound();
  if (revision !== undefined) requireRevision(set.revision, revision);
  if (set.items.length + append > BROWSER_SOFTWARE_MAX_SET_ITEMS)
    throw conflict('software_set_full', 'The media set is full');
  return set;
}

export async function insertSetItem(
  db: PoolConnection,
  setId: string,
  ordinal: number,
  imageId: string,
  label: string | null,
  id: string = randomUUID(),
) {
  await db.execute(
    'INSERT INTO browser_software_set_items (id, set_id, ordinal, image_id, label) VALUES (?, ?, ?, ?, ?)',
    [id, setId, ordinal, imageId, label],
  );
}

export async function advanceSet(db: PoolConnection, id: string): Promise<void> {
  await db.execute('UPDATE browser_software_records SET revision = revision + 1 WHERE id = ?', [
    id,
  ]);
}

export async function compactSet(db: PoolConnection, id: string) {
  const set = await lockSet(db, id, undefined);
  for (const [index, item] of set.items.entries()) {
    if (item.ordinal !== index + 1)
      await db.execute('UPDATE browser_software_set_items SET ordinal = ? WHERE id = ?', [
        index + 1,
        item.id,
      ]);
  }
  await advanceSet(db, id);
}

export async function saveSetItems(
  pool: Pool,
  id: string,
  input: SaveBrowserSoftwareSetItems,
): Promise<BrowserSoftwareRecord> {
  return withTransaction(pool, async (db) => {
    const set = await lockSet(db, id, input.revision);
    if (
      input.items.length !== set.items.length ||
      input.items.some(({ imageId }) => !set.items.some((item) => item.imageId === imageId))
    )
      throw conflict(
        'software_item_membership',
        'Change set membership through the filesystem or media controls',
      );
    const seen = new Set<string>();
    for (const item of input.items) {
      if (seen.has(item.imageId))
        throw conflict('software_duplicate_item', 'An image may occur only once in the same set');
      if (
        item.id &&
        !set.items.some(({ id, imageId }) => id === item.id && imageId === item.imageId)
      ) {
        throw conflict(
          'software_item_conflict',
          'An existing item ID cannot be reassigned to a different image or set',
        );
      }
      seen.add(item.imageId);
    }
    await db.execute('DELETE FROM browser_software_set_items WHERE set_id = ?', [id]);
    for (const [index, item] of input.items.entries()) {
      await insertSetItem(
        db,
        id,
        index + 1,
        item.imageId,
        item.label,
        item.id ?? set.items.find(({ imageId }) => imageId === item.imageId)?.id,
      );
    }
    await advanceSet(db, id);
    return getRecord(db, 'set', id);
  }).catch(mapWriteError);
}

interface MountImageRow extends RowDataPacket {
  imageId: string;
  imageName: string;
  metadata: Image['metadata'] | string;
  sha256: string;
  size: number;
  relativePath: string;
  availability: SoftwareLocationRow['availability'];
  diagnostic: SoftwareLocationRow['diagnostic'];
  fingerprint: SoftwareLocationRow['fingerprint'];
}

interface MountRow extends MountImageRow {
  titleId: string;
  titleName: string;
  releaseId: string;
  releaseName: string;
  distributionId: string;
  distributionName: string;
  language: string | null;
  setId: string;
  setName: string;
  itemId: string;
  ordinal: number;
  label: string | null;
}

const mountJoins = `FROM browser_software_set_items item
  JOIN browser_software_records image ON image.id = item.image_id AND image.status = 'published'
  JOIN browser_software_assets a ON a.sha256 = image.asset_sha256
  JOIN browser_software_locations l ON l.record_id = image.id
  JOIN browser_software_records s ON s.id = item.set_id AND s.status = 'published'
  JOIN browser_software_records d ON d.id = s.parent_id AND d.status = 'published'
  JOIN browser_software_records r ON r.id = d.parent_id AND r.status = 'published'
  JOIN browser_software_records t ON t.id = r.parent_id AND t.status = 'published'`;

const mountSelect = `SELECT t.id AS titleId, t.name AS titleName, r.id AS releaseId, r.name AS releaseName,
  d.id AS distributionId, d.name AS distributionName, d.language, s.id AS setId, s.name AS setName,
  item.id AS itemId, item.ordinal, item.label, image.id AS imageId, image.name AS imageName,
  image.metadata, a.sha256, a.size_bytes AS size, l.relative_path AS relativePath,
  l.availability, l.diagnostic, l.fingerprint ${mountJoins}`;

type DriveGeometries = readonly (readonly (readonly number[])[])[];
const mountable = (row: Pick<MountImageRow, 'metadata' | 'size'>) => {
  const { format, mediaKind, geometry } = decode<Image['metadata']>(row.metadata);
  return format === 'raw' && mediaKind === 'floppy' && validGeometry(geometry, row.size)
    ? geometry
    : null;
};

function floppyCompatibility(
  row: Pick<MountImageRow, 'metadata' | 'size'>,
  drives: DriveGeometries,
) {
  const geometry = mountable(row);
  const chs =
    geometry &&
    ([
      geometry.cylinders,
      geometry.heads,
      geometry.sectorsPerTrack,
      geometry.bytesPerSector,
    ] as const);
  const capacity = chs ? (browserFloppyCapacity(chs) ?? null) : null;
  const compatibleDrives =
    capacity && chs
      ? ([0, 1, 2, 3] as const).filter((index) =>
          drives[index]?.some((shape) => shape.every((axis, position) => axis === chs[position])),
        )
      : [];
  return { capacity, chs, compatibleDrives };
}

async function mountImage(
  fs: SoftwareFilesystem,
  row: MountImageRow,
  drives: DriveGeometries,
  optical: boolean,
): Promise<BrowserSoftwareMountImage> {
  const { format, geometry, originalFilename } = decode<Image['metadata']>(row.metadata);
  const { sha256 } = row;
  const size = Number(row.size);
  const compatibility = floppyCompatibility(row, drives);
  const { compatibleDrives } = compatibility;
  const capacity = compatibleDrives.length ? compatibility.capacity : null;
  const opticalMountable = optical && isOpticalData(row);
  const availability =
    row.availability === 'modified'
      ? 'modified'
      : row.availability === 'orphaned'
        ? 'missing'
        : row.diagnostic === 'unrecognized'
          ? 'unrecognized'
          : row.diagnostic === 'ambiguous' || row.diagnostic === 'inconsistent'
            ? 'ambiguous'
            : !capacity && !opticalMountable
              ? 'incompatible'
              : await fs.fileFingerprint(row.relativePath).then(
                  (fingerprint) => {
                    const verified = decodeFingerprint(row.fingerprint);
                    return verified && sameSoftwareFingerprint(verified, fingerprint)
                      ? ('available' as const)
                      : ('modified' as const);
                  },
                  (error: unknown) =>
                    [
                      'ENOENT',
                      'ENOTDIR',
                      'EACCES',
                      'EPERM',
                      'unsafe_file',
                      'unsafe_directory',
                      'invalid_marker',
                    ].includes(softwareFsCode(error) ?? '')
                      ? ('missing' as const)
                      : Promise.reject(error),
                );
  return {
    id: row.imageId,
    name: row.imageName,
    originalFilename,
    format,
    geometry,
    capacity,
    availability,
    compatibleDrives,
    ...(opticalMountable && availability === 'available' && { opticalMountable: true as const }),
    sha256,
    size,
  };
}

async function mountItem(
  fs: SoftwareFilesystem,
  row: MountRow,
  drives: DriveGeometries,
  optical: boolean,
): Promise<BrowserSoftwareMountItem> {
  return {
    title: { id: row.titleId, name: row.titleName },
    release: { id: row.releaseId, name: row.releaseName },
    distribution: { id: row.distributionId, name: row.distributionName, language: row.language },
    set: { id: row.setId, name: row.setName },
    item: { id: row.itemId, ordinal: row.ordinal, label: row.label },
    image: await mountImage(fs, row, drives, optical),
  };
}

export function referenceMount(sha256: string, available: boolean): BrowserSoftwareMountItem {
  const [title, release, distribution, set] = referenceIds;
  return {
    title: { id: title, name: 'IBM PC DOS' },
    release: { id: release, name: '3.30' },
    distribution: { id: distribution, name: 'B2 reference distribution', language: null },
    set: { id: set, name: 'IBM PC DOS 3.30 installation' },
    item: { id: referenceItemId, ordinal: 1, label: null },
    image: {
      id: REFERENCE_IMAGE_ID,
      name: 'IBM PC DOS 3.30 installation',
      originalFilename: 'install.bin',
      format: 'raw',
      geometry: { cylinders: 40, heads: 2, sectorsPerTrack: 9, bytesPerSector: 512 },
      capacity: 360,
      availability: available ? 'available' : 'missing',
      compatibleDrives: [0, 1],
      sha256,
      size: PCJS_REFERENCE_BYTES.install,
    },
  };
}

export async function listMounts(
  pool: Pool,
  root: string | SoftwareFilesystem,
  query: Query,
  reference: BrowserSoftwareMountItem | null,
  drives: DriveGeometries,
  optical = false,
): Promise<BrowserSoftwareWorkbenchPage> {
  const { limit, offset } = pageOptions(query);
  const filters: string[] = [];
  const params: (string | number)[] = [];
  if (query.q) {
    filters.push(
      `(${['t.name', 'r.name', 'd.name', 's.name', 'image.name', 'item.label', "JSON_UNQUOTE(JSON_EXTRACT(image.metadata, '$.originalFilename'))"].map((field) => `${field} LIKE ? ESCAPE '!'`).join(' OR ')})`,
    );
    params.push(...Array<string>(7).fill(contains(query.q)));
  }
  if (query.language) {
    filters.push('d.language = ?');
    params.push(query.language);
  }
  if (query.format) {
    filters.push('image.format = ?');
    params.push(query.format);
  }
  if (query.parentId) {
    filters.push('s.id = ?');
    params.push(query.parentId);
  }
  if (query.availability) {
    filters.push('l.availability = ?');
    params.push(query.availability);
  }
  const sort =
    query.sort === 'name' ? 'image.name, ' : query.sort === 'name-desc' ? 'image.name DESC, ' : '';
  const [rows] = await pool.execute<MountRow[]>(
    `${mountSelect} ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}
       ORDER BY ${sort}t.name, t.id, r.name, r.id, d.name, d.id, s.name, s.id, item.ordinal LIMIT ? OFFSET ?`,
    [...params, limit + 1, offset],
  );
  const fs = typeof root === 'string' ? new SoftwareFilesystem(root) : root;
  const items = await Promise.all(
    rows.slice(0, limit).map((row) => mountItem(fs, row, drives, optical)),
  );
  return {
    items,
    nextOffset: nextOffset(offset, limit, rows.length),
    referenceImageId: REFERENCE_IMAGE_ID,
    reference,
    standaloneImages: [],
    standaloneNextOffset: null,
  };
}

export async function getMountAsset(
  pool: Pool,
  imageId: string,
  drives: DriveGeometries,
): Promise<{ sha256: string; size: number; relativePath: string }> {
  const [[row]] = await pool.execute<MountRow[]>(`${mountSelect} WHERE image.id = ? LIMIT 1`, [
    imageId,
  ]);
  if (!row) throw notFound();
  if (row.availability !== 'available')
    throw new ApiError(
      409,
      'software_media_unavailable',
      'Reconcile the software image before using it',
    );
  const { capacity, chs, compatibleDrives } = floppyCompatibility(row, drives);
  if (!capacity || !chs)
    throw new ApiError(
      422,
      'software_incompatible',
      'The image does not have a supported RAW floppy geometry.',
    );
  if (!compatibleDrives.length) {
    const bays = drives.map(
      (shapes, index) =>
        `${'ABCD'[index]}: ${shapes.map((shape) => shape.join(' x ')).join(', ') || 'none'}`,
    );
    throw new ApiError(
      422,
      'software_incompatible',
      `No bay accepts the ${capacity} KiB floppy (${chs.join(' x ')}). Supported geometries: ${bays.join('; ')}.`,
    );
  }
  return { sha256: row.sha256, size: Number(row.size), relativePath: row.relativePath };
}

function isOpticalData(row: MountImageRow) {
  const { mediaKind, format } = decode<Image['metadata']>(row.metadata);
  return (
    mediaKind === 'optical' &&
    format === 'iso' &&
    (row.diagnostic === 'conventional' || row.diagnostic === 'iso9660') &&
    Number(row.size) <= BROWSER_OPTICAL_MAX_BYTES
  );
}

export async function getOpticalAsset(pool: Pool, imageId: string) {
  const [[row]] = await pool.execute<MountRow[]>(`${mountSelect} WHERE image.id = ? LIMIT 1`, [
    imageId,
  ]);
  if (!row) throw notFound();
  const size = Number(row.size);
  if (!isOpticalData(row))
    throw new ApiError(422, 'software_incompatible', 'A supported ISO 9660 image is required.');
  const fingerprint = decodeFingerprint(row.fingerprint);
  if (row.availability !== 'available' || !fingerprint || fingerprint.size !== size)
    throw new ApiError(409, 'software_media_unavailable', 'Reconcile the software image first.');
  return { sha256: row.sha256, relative: row.relativePath, fingerprint };
}
