import { randomUUID } from 'node:crypto';
import {
  browserFloppyCapacity,
  BROWSER_SOFTWARE_MAX_SET_ITEMS,
  PCJS_REFERENCE_BYTES,
  PCJS_REFERENCE_NAME,
  browserSoftwareRecordSchema,
  type BrowserSoftwareAdminPage,
  type BrowserSoftwareKind,
  type BrowserSoftwareMountImage,
  type BrowserSoftwareMountItem,
  type BrowserSoftwareRecord,
  type BrowserSoftwareSetItem,
  type BrowserSoftwareWorkbenchPage,
  type SaveBrowserSoftwareRecord,
  type SaveBrowserSoftwareSetItems,
  type browserSoftwareQuerySchema,
} from '@emucat/contracts';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { z } from 'zod';
import { withTransaction } from '../../db/pool.js';
import { ApiError } from '../../errors.js';
import { floppyCapacity, softwareAssetPresent, validGeometry } from './assets.js';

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
const columnList =
  'r.id, r.kind, r.name, r.status, r.parent_id, r.revision, r.metadata, a.sha256, a.size_bytes';
const recordSource =
  'browser_software_records r LEFT JOIN browser_software_assets a ON a.sha256 = r.asset_sha256';

interface RecordRow extends RowDataPacket {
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
  return browserSoftwareRecordSchema.parse({
    id,
    kind,
    name,
    status,
    revision,
    parentId: row.parent_id,
    metadata: decode(row.metadata),
    ...(kind === 'set' ? { items } : {}),
    ...(kind === 'image' ? { asset: { sha256: row.sha256, size: row.size_bytes } } : {}),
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

export async function reconcileReference(pool: Pool, expectedDigest?: string): Promise<void> {
  const [existing] = await pool.execute<RowDataPacket[]>(
    'SELECT asset_sha256 FROM browser_software_records WHERE id = ?',
    [REFERENCE_IMAGE_ID],
  );
  if (existing[0]) {
    if (expectedDigest && existing[0].asset_sha256 !== expectedDigest)
      throw conflict(
        'software_reference_conflict',
        'The reference image does not match its VM binding',
      );
    return;
  }
  const [bindings] = await pool.execute<RowDataPacket[]>(
    "SELECT install_sha256 FROM browser_reference_bindings WHERE emulator_type = 'pcjs' AND vm_name = ?",
    [PCJS_REFERENCE_NAME],
  );
  if (!bindings[0]) return;
  await withTransaction(pool, async (db) => {
    const [binding] = await db.execute<RowDataPacket[]>(
      "SELECT install_sha256 FROM browser_reference_bindings WHERE emulator_type = 'pcjs' AND vm_name = ? FOR UPDATE",
      [PCJS_REFERENCE_NAME],
    );
    if (!binding[0]) return;
    const sha256: string = binding[0].install_sha256;
    if (expectedDigest && sha256 !== expectedDigest)
      throw conflict(
        'software_reference_conflict',
        'The reference image does not match its VM binding',
      );
    const [locked] = await db.execute<RowDataPacket[]>(
      'SELECT asset_sha256 FROM browser_software_records WHERE id = ? FOR UPDATE',
      [REFERENCE_IMAGE_ID],
    );
    if (locked[0]) {
      if (locked[0].asset_sha256 !== sha256)
        throw conflict(
          'software_reference_conflict',
          'The reference image does not match its VM binding',
        );
      return;
    }
    const status = 'published';
    const [title, release, distribution, set, image] = referenceIds;
    await ensureAsset(db, sha256, PCJS_REFERENCE_BYTES.install);
    await insertRecord(db, {
      id: title,
      kind: 'title',
      name: 'IBM PC DOS',
      parentId: null,
      status,
      metadata: { publisher: 'IBM' },
    });
    await insertRecord(db, {
      id: release,
      kind: 'release',
      name: '3.30',
      parentId: title,
      status,
      metadata: { version: '3.30' },
    });
    await insertRecord(db, {
      id: distribution,
      kind: 'distribution',
      name: 'B2 reference distribution',
      parentId: release,
      status,
      metadata: {},
    });
    await insertRecord(db, {
      id: set,
      kind: 'set',
      name: 'IBM PC DOS 3.30 installation',
      parentId: distribution,
      status,
      metadata: {},
    });
    await insertRecord(
      db,
      {
        id: image,
        kind: 'image',
        name: 'IBM PC DOS 3.30 · disk 1',
        parentId: null,
        status,
        metadata: {
          originalFilename: 'install.bin',
          mediaKind: 'floppy',
          format: 'raw',
          geometry: { cylinders: 40, heads: 2, sectorsPerTrack: 9, bytesPerSector: 512 },
          provenance: 'Existing EmuCat B2 private reference VM binding',
        },
      },
      sha256,
    );
    await insertSetItem(db, set, 1, image, null, referenceItemId);
  }).catch(mapWriteError);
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

export async function listSoftware(
  pool: Pool,
  root: string,
  query: Query,
): Promise<BrowserSoftwareAdminPage> {
  await reconcileReference(pool);
  const page = await withTransaction(pool, async (db) => {
    const conditions: string[] = [];
    const values: (string | number)[] = [];
    for (const [column, value] of [
      ['kind', query.kind],
      ['parent_id', query.parentId],
      ['status', query.status],
      ['language', query.language],
      ['format', query.format],
    ]) {
      if (value) {
        conditions.push(`r.${column} = ?`);
        values.push(value);
      }
    }
    if (query.q) {
      conditions.push(
        "(r.name LIKE ? ESCAPE '!' OR r.id = ? OR (r.kind = 'image' AND JSON_UNQUOTE(JSON_EXTRACT(r.metadata, '$.originalFilename')) LIKE ? ESCAPE '!'))",
      );
      values.push(contains(query.q), query.q, contains(query.q));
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
  const items = await Promise.all(
    page.items.map(async (row) =>
      row.kind !== 'image'
        ? row
        : {
            ...row,
            assetPresent: await softwareAssetPresent(root, row.asset),
            mountCapacity: mountCapacity({ metadata: row.metadata, size: row.asset.size }),
          },
    ),
  );
  return { ...page, items };
}

export async function saveRecord(
  pool: Pool,
  input: SaveBrowserSoftwareRecord,
): Promise<BrowserSoftwareRecord> {
  await reconcileReference(pool);
  return withTransaction(pool, async (db) => {
    const { kind, parentId, name, status, metadata } = input;
    if (input.id) {
      requireEditable(input.id);
      const current = await getRecord(db, kind, input.id, true);
      requireRevision(current.revision, input.revision);
      if (
        input.kind === 'image' &&
        current.kind === 'image' &&
        input.metadata.format === 'raw' &&
        !validGeometry(input.metadata.geometry, current.asset.size)
      ) {
        throw new ApiError(422, 'invalid_geometry', 'Geometry must match the exact asset length');
      }
      if (
        input.kind === 'image' &&
        current.kind === 'image' &&
        (input.metadata.format !== current.metadata.format ||
          (['imd', 'td0', 'iso'].includes(current.metadata.format) &&
            input.metadata.mediaKind !== current.metadata.mediaKind))
      ) {
        throw conflict(
          'software_format_locked',
          'Upload a new logical image to change its validated format or media kind',
        );
      }
      await db.execute(
        'UPDATE browser_software_records SET parent_id = ?, name = ?, status = ?, metadata = ?, revision = revision + 1 WHERE id = ?',
        [parentId, name, status, JSON.stringify(metadata), input.id],
      );
      return getRecord(db, kind, input.id);
    }
    const id = randomUUID();
    await insertRecord(db, { id, kind, parentId, name, status, metadata });
    return getRecord(db, kind, id);
  }).catch(mapWriteError);
}

export async function deleteRecord(
  pool: Pool,
  kind: BrowserSoftwareKind,
  id: string,
  revision: number,
): Promise<void> {
  requireEditable(id);
  await withTransaction(pool, async (db) => {
    requireRevision((await getRecord(db, kind, id, true)).revision, revision);
    await db.execute('DELETE FROM browser_software_records WHERE id = ?', [id]);
  }).catch(mapWriteError);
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
  requireRevision(set.revision, revision);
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

export async function saveSetItems(
  pool: Pool,
  id: string,
  input: SaveBrowserSoftwareSetItems,
): Promise<BrowserSoftwareRecord> {
  return withTransaction(pool, async (db) => {
    const set = await lockSet(db, id, input.revision);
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
  JOIN browser_software_records s ON s.id = item.set_id AND s.status = 'published'
  JOIN browser_software_records d ON d.id = s.parent_id AND d.status = 'published'
  JOIN browser_software_records r ON r.id = d.parent_id AND r.status = 'published'
  JOIN browser_software_records t ON t.id = r.parent_id AND t.status = 'published'`;

const mountSelect = `SELECT t.id AS titleId, t.name AS titleName, r.id AS releaseId, r.name AS releaseName,
  d.id AS distributionId, d.name AS distributionName, d.language, s.id AS setId, s.name AS setName,
  item.id AS itemId, item.ordinal, item.label, image.id AS imageId, image.name AS imageName,
  image.metadata, a.sha256, a.size_bytes AS size ${mountJoins}`;

const standaloneSelect = `SELECT image.id AS imageId, image.name AS imageName, image.metadata, a.sha256, a.size_bytes AS size
  FROM browser_software_records image JOIN browser_software_assets a ON a.sha256 = image.asset_sha256
  WHERE image.kind = 'image' AND image.status = 'published' AND NOT EXISTS
    (SELECT 1 FROM browser_software_set_items item WHERE item.image_id = image.id)`;

type DriveGeometries = readonly (readonly (readonly number[])[])[];
const mountable = (row: Pick<MountImageRow, 'metadata' | 'size'>) => {
  const { format, mediaKind, geometry } = decode<Image['metadata']>(row.metadata);
  return format === 'raw' && mediaKind === 'floppy' && validGeometry(geometry, row.size)
    ? geometry
    : null;
};

function mountCapacity(row: Pick<MountImageRow, 'metadata' | 'size'>) {
  return floppyCapacity(mountable(row));
}

function constructionDrives(
  row: Pick<MountImageRow, 'metadata' | 'size'>,
  drives: DriveGeometries,
) {
  const geometry = mountable(row);
  if (!geometry) return [];
  const chs = [
    geometry.cylinders,
    geometry.heads,
    geometry.sectorsPerTrack,
    geometry.bytesPerSector,
  ];
  return ([0, 1, 2, 3] as const).filter((index) =>
    drives[index]?.some((shape) => shape.every((axis, position) => axis === chs[position])),
  );
}

async function mountImage(
  root: string,
  row: MountImageRow,
  drives?: DriveGeometries,
): Promise<BrowserSoftwareMountImage> {
  const { format, geometry, originalFilename } = decode<Image['metadata']>(row.metadata);
  const { sha256, size } = row;
  const legacy = drives ? null : mountCapacity(row);
  const compatibleDrives = drives
    ? constructionDrives(row, drives)
    : legacy
      ? ([0, 1] as const)
      : [];
  const capacity =
    legacy ??
    (compatibleDrives.length && geometry
      ? (browserFloppyCapacity([
          geometry.cylinders,
          geometry.heads,
          geometry.sectorsPerTrack,
          geometry.bytesPerSector,
        ]) ?? null)
      : null);
  const availability = capacity
    ? (await softwareAssetPresent(root, { sha256, size }))
      ? 'available'
      : 'missing'
    : 'incompatible';
  return {
    id: row.imageId,
    name: row.imageName,
    originalFilename,
    format,
    geometry,
    capacity,
    availability,
    compatibleDrives: [...compatibleDrives],
    sha256,
    size,
  };
}

async function mountItem(
  root: string,
  row: MountRow,
  drives?: DriveGeometries,
): Promise<BrowserSoftwareMountItem> {
  return {
    title: { id: row.titleId, name: row.titleName },
    release: { id: row.releaseId, name: row.releaseName },
    distribution: { id: row.distributionId, name: row.distributionName, language: row.language },
    set: { id: row.setId, name: row.setName },
    item: { id: row.itemId, ordinal: row.ordinal, label: row.label },
    image: await mountImage(root, row, drives),
  };
}

export async function listMounts(
  pool: Pool,
  root: string,
  query: Query,
  requireReference = true,
  drives?: DriveGeometries,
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
  const sort =
    query.sort === 'name' ? 'image.name, ' : query.sort === 'name-desc' ? 'image.name DESC, ' : '';
  const standaloneOffset = query.standaloneOffset ?? 0;
  const standaloneParams: (string | number)[] = [];
  let standaloneFilter = '';
  if (query.q) {
    standaloneFilter +=
      " AND (image.name LIKE ? ESCAPE '!' OR JSON_UNQUOTE(JSON_EXTRACT(image.metadata, '$.originalFilename')) LIKE ? ESCAPE '!')";
    standaloneParams.push(contains(query.q), contains(query.q));
  }
  if (query.format) {
    standaloneFilter += ' AND image.format = ?';
    standaloneParams.push(query.format);
  }
  const [rows, standalone, reference] = await withTransaction(pool, async (db) => {
    const [collection] = await db.execute<MountRow[]>(
      `${mountSelect} ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}
       ORDER BY ${sort}t.name, t.id, r.name, r.id, d.name, d.id, s.name, s.id, item.ordinal LIMIT ? OFFSET ?`,
      [...params, limit + 1, offset],
    );
    const [standalone] =
      query.language || query.parentId
        ? [[]]
        : await db.execute<MountImageRow[]>(
            `${standaloneSelect}${standaloneFilter} ORDER BY image.name ${query.sort === 'name-desc' ? 'DESC' : 'ASC'}, image.id LIMIT ? OFFSET ?`,
            [...standaloneParams, limit + 1, standaloneOffset],
          );
    const [[reference]] = await db.execute<MountRow[]>(`${mountSelect} WHERE item.id = ?`, [
      referenceItemId,
    ]);
    return [collection, standalone, reference] as const;
  });
  if (!reference && requireReference)
    throw new ApiError(
      503,
      'software_reference_unavailable',
      'The bound reference image is unavailable',
    );
  const [items, standaloneImages, referenceItem] = await Promise.all([
    Promise.all(rows.slice(0, limit).map((row) => mountItem(root, row, drives))),
    Promise.all(standalone.slice(0, limit).map((row) => mountImage(root, row, drives))),
    reference ? mountItem(root, reference, drives) : null,
  ]);
  return {
    items,
    nextOffset: nextOffset(offset, limit, rows.length),
    referenceImageId: REFERENCE_IMAGE_ID,
    reference: referenceItem,
    standaloneImages,
    standaloneNextOffset: nextOffset(standaloneOffset, limit, standalone.length),
  };
}

export async function getMountAsset(
  pool: Pool,
  imageId: string,
  drives?: DriveGeometries,
): Promise<{ sha256: string; size: number }> {
  const row = await withTransaction(pool, async (db) => {
    const [[member]] = await db.execute<MountRow[]>(`${mountSelect} WHERE image.id = ? LIMIT 1`, [
      imageId,
    ]);
    if (member) return member;
    const [[standalone]] = await db.execute<MountImageRow[]>(
      `${standaloneSelect} AND image.id = ? LIMIT 1`,
      [imageId],
    );
    return standalone;
  });
  if (!row) throw notFound();
  if (drives ? !constructionDrives(row, drives).length : !mountCapacity(row))
    throw new ApiError(
      422,
      'software_incompatible',
      'The image is not compatible with this machine',
    );
  return { sha256: row.sha256, size: row.size };
}
