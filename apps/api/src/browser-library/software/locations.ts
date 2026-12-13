import type { BrowserSoftwareRecord } from '@emucat/contracts';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { SoftwareFingerprint } from './filesystem.js';

type Image = Extract<BrowserSoftwareRecord, { kind: 'image' }>;
type Location = NonNullable<Image['location']>;
type Db = Pool | PoolConnection;

export interface SoftwareLocationRow extends RowDataPacket {
  id: string;
  kind: BrowserSoftwareRecord['kind'];
  parentId: string | null;
  setId: string | null;
  relativePath: string;
  fingerprint: SoftwareFingerprint | string | null;
  availability: Location['availability'] | null;
  diagnostic: Location['diagnostic'] | null;
  firstSeen: Date;
  lastSeen: Date;
  sha256: string | null;
}

export const locationColumns = `l.relative_path AS relativePath, l.fingerprint, l.availability,
  l.diagnostic, l.first_seen AS firstSeen, l.last_seen AS lastSeen`;
const select = `SELECT ${locationColumns}, r.id, r.kind, r.parent_id AS parentId,
  r.asset_sha256 AS sha256, si.set_id AS setId
  FROM browser_software_locations l
  JOIN browser_software_records r ON r.id = l.record_id
  LEFT JOIN browser_software_set_items si ON si.image_id = r.id`;

export function decodeFingerprint(
  value: SoftwareLocationRow['fingerprint'],
): SoftwareFingerprint | null {
  return typeof value === 'string' ? (JSON.parse(value) as SoftwareFingerprint) : value;
}

export async function locationByPath(db: Db, relativePath: string) {
  const [[row]] = await db.execute<SoftwareLocationRow[]>(
    `${select} WHERE l.path_sha256 = UNHEX(SHA2(?, 256)) AND BINARY l.relative_path = BINARY ?`,
    [relativePath, relativePath],
  );
  return row;
}

export async function locationById(db: Db, id: string) {
  const [[row]] = await db.execute<SoftwareLocationRow[]>(`${select} WHERE l.record_id = ?`, [id]);
  return row;
}

export async function allLocations(db: Db, limit: number) {
  const [rows] = await db.execute<SoftwareLocationRow[]>(`${select} ORDER BY r.id LIMIT ?`, [
    limit,
  ]);
  return rows;
}

export async function insertLocation(
  db: PoolConnection,
  id: string,
  relativePath: string,
  image?: { fingerprint: SoftwareFingerprint; diagnostic: Location['diagnostic'] },
) {
  await db.execute(
    `INSERT INTO browser_software_locations (record_id, relative_path, fingerprint, availability, diagnostic)
     VALUES (?, ?, ?, ?, ?)`,
    [
      id,
      relativePath,
      image ? JSON.stringify(image.fingerprint) : null,
      image ? 'available' : null,
      image?.diagnostic ?? null,
    ],
  );
}
