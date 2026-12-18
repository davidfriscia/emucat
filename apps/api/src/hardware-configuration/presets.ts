import { randomUUID } from 'node:crypto';
import {
  hardwarePresetDetail,
  hardwareUserPreset,
  type GeneratedConstruction,
  type HardwareIntent,
} from '@emucat/contracts';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { withTransaction } from '../db/pool.js';
import { ApiError } from '../errors.js';

type PresetId = string;
type Database = Pool | PoolConnection;
const page = 32;
const json = (value: string | object): unknown =>
  typeof value === 'string' ? JSON.parse(value) : value;
interface PresetRow extends RowDataPacket {
  id: string;
  revision: number;
  name: string;
  intent: object | string;
  definition: object | string;
  construction_digest: string;
}

const publicRow = (row: PresetRow) => ({
  id: row.id,
  kind: 'custom',
  revision: row.revision,
  name: row.name,
  intent: json(row.intent),
  constructionDigest: row.construction_digest,
});
const presetColumns = 'p.id, r.revision, r.name, r.intent, r.construction_digest';
const notFound = () =>
  new ApiError(404, 'hardware_preset_not_found', 'No such hardware preset revision');

export async function listUserPresets(pool: Database, owner: string, after?: string) {
  const [rows] = await pool.execute<PresetRow[]>(
    `SELECT ${presetColumns} FROM hardware_user_presets p
       JOIN hardware_user_preset_revisions r ON r.preset_id = p.id AND r.revision = p.active_revision
       WHERE p.owner_id = ? AND (? IS NULL OR p.id > ?) ORDER BY p.id LIMIT ${page + 1}`,
    [owner, after ?? null, after ?? null],
  );
  const items = rows.slice(0, page).map((row) => hardwareUserPreset.parse(publicRow(row)));
  return { items, next: rows.length > page ? items.at(-1)!.id : null };
}

export async function readUserPreset(
  pool: Database,
  owner: string,
  id: PresetId,
  revision?: number,
) {
  const [[row]] = await pool.execute<PresetRow[]>(
    `SELECT ${presetColumns}, r.definition FROM hardware_user_presets p
       JOIN hardware_user_preset_revisions r ON r.preset_id = p.id
       AND r.revision = COALESCE(?, p.active_revision) WHERE p.owner_id = ? AND p.id = ?`,
    [revision ?? null, owner, id],
  );
  if (!row) throw notFound();
  return hardwarePresetDetail.parse({ ...publicRow(row), definition: json(row.definition) });
}

export async function listUserPresetRevisions(
  pool: Database,
  owner: string,
  id: PresetId,
  before?: number,
) {
  const [rows] = await pool.execute<PresetRow[]>(
    `SELECT ${presetColumns} FROM hardware_user_presets p
       JOIN hardware_user_preset_revisions r ON r.preset_id = p.id
       WHERE p.owner_id = ? AND p.id = ? AND (? IS NULL OR r.revision < ?)
       ORDER BY r.revision DESC LIMIT ${page + 1}`,
    [owner, id, before ?? null, before ?? null],
  );
  const items = rows.slice(0, page).map((row) => hardwareUserPreset.parse(publicRow(row)));
  return { items, nextBefore: rows.length > page ? items.at(-1)!.revision : null };
}

export async function writeUserPreset(
  pool: Pool,
  owner: string,
  name: string,
  intent: HardwareIntent,
  definition: GeneratedConstruction,
  previous?: { id: string; expectedRevision: number },
) {
  return withTransaction(pool, async (db) => {
    const id = previous?.id ?? randomUUID();
    const revision = (previous?.expectedRevision ?? 0) + 1;
    if (previous) {
      const [[row]] = await db.execute<(RowDataPacket & { active_revision: number })[]>(
        'SELECT active_revision FROM hardware_user_presets WHERE id = ? AND owner_id = ? FOR UPDATE',
        [id, owner],
      );
      if (!row) throw notFound();
      if (row.active_revision !== previous.expectedRevision)
        throw new ApiError(
          409,
          'hardware_preset_revision_conflict',
          'Preset was changed; reload its latest revision',
        );
    } else {
      await db.execute(
        'INSERT INTO hardware_user_presets (id, owner_id, active_revision) VALUES (?, ?, ?)',
        [id, owner, revision],
      );
    }
    await db.execute(
      `INSERT INTO hardware_user_preset_revisions (preset_id, revision, name, intent, definition, construction_digest)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, revision, name, JSON.stringify(intent), JSON.stringify(definition), definition.digest],
    );
    if (previous)
      await db.execute('UPDATE hardware_user_presets SET active_revision = ? WHERE id = ?', [
        revision,
        id,
      ]);
    return readUserPreset(db, owner, id, revision);
  });
}
