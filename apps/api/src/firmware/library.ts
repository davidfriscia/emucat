import {
  firmwareDetail,
  firmwareInspection,
  firmwareRecord,
  firmwareSourceRecord,
  firmwareStoredFormat,
  type FirmwareMetadata,
  type FirmwareSource,
  type FirmwareStoredFormat,
  type firmwareListQuery,
} from '@emucat/contracts';
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { z } from 'zod';
import { join } from 'node:path';
import { withTransaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { decodeFirmware } from './decoders.js';
import {
  installOriginal,
  originalsDirectory,
  sha256,
  syncDirectory,
  verifyOriginal,
} from './originals.js';

type Digest = { sha256: string; bytes: number };
type Query = z.infer<typeof firmwareListQuery>;
type Database = Pool | PoolConnection;
const page = 50;
const maxSources = 512;
const maxRepresentations = 128;
const json = (value: string | object): unknown =>
  typeof value === 'string' ? JSON.parse(value) : value;
const digest = (bytes: Buffer) => ({ sha256: sha256(bytes), bytes: bytes.length });

export type FirmwareInput = {
  original: Buffer | null;
  format: FirmwareStoredFormat | null;
  source: FirmwareSource;
  metadata: FirmwareMetadata;
};

export function prepareFirmware(input: FirmwareInput) {
  const { original, format, source } = input;
  if ((original === null) !== (format === null))
    throw new Error('Mismatched firmware representation');
  const representation = original && format ? { ...digest(original), format } : null;
  const decoded = original && format ? decodeFirmware(original, format) : null;
  const normalized = decoded ? digest(decoded) : null;
  const identity = normalized
    ? `raw:${normalized.sha256}`
    : representation
      ? `archive:${representation.sha256}`
      : `missing:${source.repository ?? ''}:${source.label}`;
  const state = normalized ? 'available' : representation ? 'archival' : 'missing';
  return {
    ...input,
    representation,
    normalized,
    id: `fw-${sha256(identity)}`,
    state,
    sourceId: sha256(
      JSON.stringify([
        source.kind,
        source.label,
        source.repository,
        source.revision,
        representation?.sha256,
        representation?.format,
      ]),
    ),
  };
}
export type PreparedFirmware = ReturnType<typeof prepareFirmware>;

interface AssetRow extends RowDataPacket {
  id: string;
  state: string;
  decoded_sha256: string | null;
  decoded_bytes: number | null;
  metadata: string | object;
  revision: number;
}

function dto(row: AssetRow) {
  return firmwareRecord.parse({
    id: row.id,
    state: row.state,
    normalized: row.decoded_sha256 && { sha256: row.decoded_sha256, bytes: row.decoded_bytes },
    metadata: json(row.metadata),
    revision: row.revision,
  });
}

export async function inspectFirmware(pool: Database, input: PreparedFirmware) {
  if (!input.normalized || !input.representation) throw new Error('Expected flat firmware');
  const [rows] = await pool.execute<(RowDataPacket & { original: number; equivalent: number })[]>(
    `SELECT
      EXISTS (SELECT 1 FROM firmware_library_representations WHERE asset_id = ? AND original_sha256 = ?)
        OR EXISTS (SELECT 1 FROM browser_firmware_assets WHERE original_sha256 = ? AND decoded_sha256 = ?) AS original,
      EXISTS (SELECT 1 FROM firmware_library_assets WHERE id = ?)
        OR EXISTS (SELECT 1 FROM browser_firmware_assets WHERE decoded_sha256 = ?) AS equivalent`,
    [
      input.id,
      input.representation.sha256,
      input.representation.sha256,
      input.normalized.sha256,
      input.id,
      input.normalized.sha256,
    ],
  );
  return firmwareInspection.parse({
    assetId: input.id,
    original: { sha256: input.representation.sha256, bytes: input.representation.bytes },
    normalized: input.normalized,
    duplicate: rows[0]!.original ? 'same-original' : rows[0]!.equivalent ? 'equivalent' : 'none',
  });
}

export async function ingestFirmware(
  pool: Pool,
  root: string,
  inputs: readonly PreparedFirmware[],
  afterImport?: (db: PoolConnection, ids: readonly string[]) => Promise<void>,
) {
  if (!inputs.length) return;
  const available = inputs.filter(({ representation }) => representation);
  if (available.length) {
    const directory = await originalsDirectory(root, true);
    for (const { representation, original } of available) {
      if (!representation || !original) throw new Error('Expected staged firmware bytes');
      await installOriginal(directory, representation.sha256, original);
    }
    await syncDirectory(directory);
    await syncDirectory(join(root, 'firmware'));
    await syncDirectory(root);
  }
  await withTransaction(pool, async (db) => {
    const ordered = [...inputs].sort(
      (a, b) => a.id.localeCompare(b.id) || a.sourceId.localeCompare(b.sourceId),
    );
    for (const { id, state, normalized, metadata, representation, source, sourceId } of ordered) {
      await db.execute(
        `INSERT INTO firmware_library_assets (id, state, decoded_sha256, decoded_bytes, metadata)
         VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE id = id`,
        [
          id,
          state,
          normalized?.sha256 ?? null,
          normalized?.bytes ?? null,
          JSON.stringify(metadata),
        ],
      );
      if (representation) {
        await db.execute(
          `INSERT INTO firmware_library_representations (asset_id, original_sha256, format, original_bytes)
           VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE original_bytes = original_bytes`,
          [id, representation.sha256, representation.format, representation.bytes],
        );
      }
      await db.execute(
        `INSERT INTO firmware_library_sources (id, asset_id, original_sha256, format, provenance)
         VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE id = id`,
        [
          sourceId,
          id,
          representation?.sha256 ?? null,
          representation?.format ?? null,
          JSON.stringify({ ...source, recordedMetadata: metadata }),
        ],
      );
    }
    const ids = [...new Set(ordered.map((item) => item.id))];
    for (const id of ids) {
      const [[row]] = await db.execute<
        (RowDataPacket & { sources: number; representations: number })[]
      >(
        `SELECT (SELECT COUNT(*) FROM firmware_library_sources WHERE asset_id = ?) AS sources,
                (SELECT COUNT(*) FROM firmware_library_representations WHERE asset_id = ?) AS representations`,
        [id, id],
      );
      if (!row || row.sources > maxSources || row.representations > maxRepresentations)
        throw new ApiError(
          409,
          'firmware_identity_limit',
          'This firmware has too many representations or sources',
        );
    }
    await afterImport?.(db, ids);
  });
}

export async function listFirmware(db: Database, query: Query) {
  const [rows] = await db.execute<AssetRow[]>(
    `SELECT * FROM firmware_library_assets
      WHERE id > ?
        AND (? IS NULL OR state = ?)
        AND (? IS NULL OR JSON_VALUE(metadata, '$.kind') = ?)
        AND (? IS NULL OR LOWER(JSON_VALUE(metadata, '$.vendor')) = LOWER(?))
        AND (? IS NULL OR LOWER(JSON_VALUE(metadata, '$.family')) = LOWER(?))
        AND LOCATE(LOWER(?), LOWER(CONCAT_WS(' ', JSON_VALUE(metadata, '$.name'),
          JSON_VALUE(metadata, '$.vendor'), JSON_VALUE(metadata, '$.family'),
          JSON_VALUE(metadata, '$.version'), decoded_sha256))) > 0
      ORDER BY id LIMIT ${page + 1}`,
    [
      query.after ?? '',
      query.state ?? null,
      query.state ?? null,
      query.kind ?? null,
      query.kind ?? null,
      query.vendor ?? null,
      query.vendor ?? null,
      query.family ?? null,
      query.family ?? null,
      query.search ?? '',
    ],
  );
  const items = rows.slice(0, page).map(dto);
  return { items, next: rows.length > page ? items.at(-1)!.id : null };
}

export async function getFirmware(db: Database, id: string) {
  const [[row]] = await db.execute<AssetRow[]>(
    'SELECT * FROM firmware_library_assets WHERE id = ?',
    [id],
  );
  if (!row) throw new ApiError(404, 'firmware_not_found', 'Firmware is not in the library');
  const [[representations], [sources], [legacy]] = await Promise.all([
    db.execute<
      (RowDataPacket & { original_sha256: string; original_bytes: number; format: string })[]
    >(
      `SELECT original_sha256, original_bytes, format FROM firmware_library_representations
       WHERE asset_id = ? ORDER BY original_sha256, format LIMIT ${maxRepresentations}`,
      [id],
    ),
    db.execute<
      (RowDataPacket & {
        original_sha256: string | null;
        format: string | null;
        provenance: string | object;
      })[]
    >(
      `SELECT original_sha256, format, provenance FROM firmware_library_sources
       WHERE asset_id = ? ORDER BY id LIMIT ${maxSources}`,
      [id],
    ),
    db.execute<(RowDataPacket & { id: string })[]>(
      `SELECT DISTINCT f.id FROM browser_firmware_assets f
       JOIN firmware_library_representations r ON r.original_sha256 = f.original_sha256
       WHERE r.asset_id = ? ORDER BY f.id LIMIT 256`,
      [id],
    ),
  ]);
  return firmwareDetail.parse({
    ...dto(row),
    representations: representations.map((repr) => ({
      format: repr.format,
      original: { sha256: repr.original_sha256, bytes: repr.original_bytes },
      sources: sources
        .filter((s) => s.original_sha256 === repr.original_sha256 && s.format === repr.format)
        .map((s) => firmwareSourceRecord.parse(json(s.provenance))),
    })),
    unresolvedSources: sources
      .filter((s) => s.original_sha256 === null)
      .map((s) => firmwareSourceRecord.parse(json(s.provenance))),
    legacyAssetIds: legacy.map((r) => r.id),
  });
}

export async function updateFirmwareMetadata(
  db: Database,
  id: string,
  revision: number,
  metadata: FirmwareMetadata,
) {
  const [result] = await db.execute<ResultSetHeader>(
    'UPDATE firmware_library_assets SET metadata = ?, revision = revision + 1 WHERE id = ? AND revision = ?',
    [JSON.stringify(metadata), id, revision],
  );
  const record = await getFirmware(db, id);
  if (!result.affectedRows)
    throw new ApiError(
      409,
      'firmware_revision_conflict',
      'Firmware metadata changed; reload before editing',
    );
  return record;
}

export async function verifyFirmwareRepresentation(
  pool: Database,
  root: string,
  id: string,
  originalSha256: string,
  format: FirmwareStoredFormat,
): Promise<{ normalized: Digest; original: Digest }> {
  const { normalized, original } = await readFirmwareRepresentation(
    pool,
    root,
    id,
    originalSha256,
    format,
  );
  return { normalized, original };
}

export async function readFirmwareRepresentation(
  pool: Database,
  root: string,
  id: string,
  originalSha256: string,
  format: FirmwareStoredFormat,
): Promise<{ normalized: Digest; original: Digest; decoded: Buffer }> {
  const [[row]] = await pool.execute<(AssetRow & { original_bytes: number; format: string })[]>(
    `SELECT a.*, r.original_bytes, r.format FROM firmware_library_assets a
       JOIN firmware_library_representations r ON a.id = r.asset_id
       WHERE a.id = ? AND r.original_sha256 = ? AND r.format = ?`,
    [id, originalSha256, format],
  );
  if (!row?.decoded_sha256 || !row.decoded_bytes)
    throw new ApiError(
      422,
      'firmware_representation_unavailable',
      'Select a verified flat firmware image',
    );
  const original = await verifyOriginal(
    await originalsDirectory(root),
    originalSha256,
    row.original_bytes,
  );
  const decoded = decodeFirmware(original, firmwareStoredFormat.parse(row.format));
  if (!decoded || decoded.length !== row.decoded_bytes || sha256(decoded) !== row.decoded_sha256)
    throw new Error('Decoded firmware failed its recorded integrity check');
  return {
    normalized: { sha256: row.decoded_sha256, bytes: row.decoded_bytes },
    original: { sha256: originalSha256, bytes: row.original_bytes },
    decoded,
  };
}
