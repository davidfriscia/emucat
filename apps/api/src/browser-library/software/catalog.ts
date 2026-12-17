import { randomUUID } from 'node:crypto';
import type { BrowserSoftwareRecord, BrowserSoftwareScanReport } from '@emucat/contracts';
import type { Pool, PoolConnection } from 'mysql2/promise';
import { withTransaction } from '../../db/pool.js';
import { storedDetectionDiagnostic, type SoftwareDetection } from './detection.js';
import {
  SOFTWARE_MAX_SCAN_ENTRIES,
  type SoftwareFile,
  SoftwareFilesystem,
  SoftwareFilesystemError,
  sameSoftwareFingerprint,
  softwareFsCode,
  softwarePathParts,
} from './filesystem.js';
import {
  allLocations,
  decodeFingerprint,
  insertLocation,
  locationByPath,
  type SoftwareLocationRow,
} from './locations.js';
import {
  advanceSet,
  compactSet,
  ensureAsset,
  insertRecord,
  insertSetItem,
  lockSet,
} from './store.js';

type Counts = BrowserSoftwareScanReport['counts'];
type Detection = Awaited<ReturnType<SoftwareFilesystem['inspect']>>;
type Candidate = SoftwareFile & Detection;
const directoryKinds = ['title', 'release', 'distribution', 'set'] as const;
const countKeys = ['collections', 'releases', 'distributions', 'sets'] as const;
type DirectoryRecord = Exclude<BrowserSoftwareRecord, { kind: 'image' }>;

export function imageMetadata(
  filename: string,
  { format, mediaKind, geometry }: SoftwareDetection,
): Extract<BrowserSoftwareRecord, { kind: 'image' }>['metadata'] {
  return { originalFilename: filename, format, mediaKind, geometry };
}

export async function directoryChain(db: PoolConnection, parts: readonly string[]) {
  let parentId: string | null = null;
  const created: DirectoryRecord['kind'][] = [];
  for (const [index, name] of parts.entries()) {
    const kind = directoryKinds[index]!;
    const path = parts.slice(0, index + 1).join('/');
    const existing = await locationByPath(db, path);
    if (existing) {
      if (existing.kind !== kind || existing.parentId !== parentId)
        throw new Error('Software directory catalog is inconsistent');
      parentId = existing.id;
    } else {
      const id = randomUUID();
      await insertRecord(db, {
        id,
        kind,
        parentId,
        name,
        status: 'published',
        metadata: kind === 'release' ? { version: name.slice(0, 120) } : {},
      });
      await insertLocation(db, id, path);
      created.push(kind);
      parentId = id;
    }
  }
  if (!parentId) throw new Error('A software media item requires a set');
  return { setId: parentId, created };
}

export async function registerImage(
  db: PoolConnection,
  setId: string,
  candidate: Candidate,
  descriptive?: {
    name: string;
    label: string | null;
    provenance?: string | undefined;
    licenseNotes?: string | undefined;
    bootable?: boolean | undefined;
  },
) {
  const filename = softwarePathParts(candidate.relative)[4]!;
  const { fingerprint, sha256, detection } = candidate;
  const set = await lockSet(db, setId, undefined, 1);
  const duplicate = await ensureAsset(db, sha256, fingerprint.size);
  const id = randomUUID();
  await insertRecord(
    db,
    {
      id,
      kind: 'image',
      parentId: null,
      name: descriptive?.name ?? filename,
      status: 'published',
      metadata: {
        ...imageMetadata(filename, detection),
        provenance: descriptive?.provenance,
        licenseNotes: descriptive?.licenseNotes,
        bootable: descriptive?.bootable,
      },
    },
    sha256,
  );
  await insertLocation(db, id, candidate.relative, {
    fingerprint,
    diagnostic: storedDetectionDiagnostic(detection.diagnostic),
  });
  await insertSetItem(
    db,
    setId,
    (set.items.at(-1)?.ordinal ?? 0) + 1,
    id,
    descriptive?.label ?? null,
  );
  await advanceSet(db, setId);
  return { id, duplicate };
}

export async function markSeen(
  db: Pool | PoolConnection,
  id: string,
  fingerprint: SoftwareFile['fingerprint'],
  availability: 'available' | 'modified',
  diagnostic?: 'conventional',
) {
  await db.execute(
    `UPDATE browser_software_locations
     SET availability = ?, fingerprint = ?, diagnostic = COALESCE(?, diagnostic),
       last_seen = CURRENT_TIMESTAMP(3) WHERE record_id = ?`,
    [availability, JSON.stringify(fingerprint), diagnostic ?? null, id],
  );
}

function message(report: BrowserSoftwareScanReport, text: string, severity: 'warnings' | 'errors') {
  report.counts[severity] += 1;
  if (report.messages.length < 100) report.messages.push(text);
}

function recordCreated(counts: Counts, kinds: DirectoryRecord['kind'][]) {
  for (const kind of kinds) counts[countKeys[directoryKinds.indexOf(kind)]!] += 1;
}

function groupByDigest<T>(items: T[], checksum: (value: T) => string | null) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const sha256 = checksum(item);
    if (!sha256) continue;
    const current = groups.get(sha256);
    if (current) current.push(item);
    else groups.set(sha256, [item]);
  }
  return groups;
}

async function moveImage(db: PoolConnection, source: SoftwareLocationRow, target: Candidate) {
  const parts = softwarePathParts(target.relative);
  const { setId, created } = await directoryChain(db, parts.slice(0, -1));
  if (source.setId !== setId) {
    const set = await lockSet(db, setId, undefined, 1);
    await db.execute(
      'UPDATE browser_software_set_items SET set_id = ?, ordinal = ? WHERE image_id = ?',
      [setId, (set.items.at(-1)?.ordinal ?? 0) + 1, source.id],
    );
    if (source.setId) await compactSet(db, source.setId);
    await advanceSet(db, setId);
  }
  await db.execute(
    `UPDATE browser_software_records SET metadata = JSON_SET(metadata, '$.originalFilename', ?),
     revision = revision + 1 WHERE id = ?`,
    [parts[4]!, source.id],
  );
  await db.execute('UPDATE browser_software_locations SET relative_path = ? WHERE record_id = ?', [
    target.relative,
    source.id,
  ]);
  await markSeen(db, source.id, target.fingerprint, 'available');
  return created;
}

async function relocateDirectories(
  pool: Pool,
  records: SoftwareLocationRow[],
  present: Set<string>,
  missingByDigest: Map<string, SoftwareLocationRow[]>,
  freshByDigest: Map<string, Candidate[]>,
  fs: SoftwareFilesystem,
) {
  const moved = new Set<string>();
  const handled = new Set<string>();
  const existing = new Map(records.map((row) => [row.relativePath, row]));
  const indexed = new Map<string, SoftwareLocationRow[]>();
  const found = new Map<string, number>();
  for (const row of records) {
    if (row.kind !== 'image') continue;
    const parts = softwarePathParts(row.relativePath);
    for (let depth = 1; depth < 5; depth++) {
      const prefix = parts.slice(0, depth).join('/');
      const descendants = indexed.get(prefix) ?? [];
      descendants.push(row);
      indexed.set(prefix, descendants);
    }
  }
  for (const path of present) {
    const parts = softwarePathParts(path);
    for (let depth = 1; depth < 5; depth++) {
      const prefix = parts.slice(0, depth).join('/');
      found.set(prefix, (found.get(prefix) ?? 0) + 1);
    }
  }
  const dirs = records
    .filter(({ kind }) => kind !== 'image')
    .sort((a, b) => a.relativePath.length - b.relativePath.length);
  for (const source of dirs) {
    const children = indexed.get(source.relativePath);
    if (
      !children?.length ||
      found.has(source.relativePath) ||
      children.some(({ id }) => moved.has(id))
    )
      continue;
    let targetPrefix: string | undefined;
    const matches: { source: SoftwareLocationRow; target: Candidate }[] = [];
    const depth = softwarePathParts(source.relativePath).length;
    for (const child of children) {
      const sha = child.sha256;
      const targets = sha && freshByDigest.get(sha);
      if (!sha || missingByDigest.get(sha)?.length !== 1 || !targets || targets.length !== 1) break;
      const target = targets[0]!;
      const parts = softwarePathParts(target.relative);
      const prefix = parts.slice(0, depth).join('/');
      if (
        handled.has(target.relative) ||
        existing.has(prefix) ||
        (targetPrefix && targetPrefix !== prefix) ||
        target.relative.slice(prefix.length) !==
          child.relativePath.slice(source.relativePath.length)
      )
        break;
      targetPrefix = prefix;
      matches.push({ source: child, target });
    }
    if (
      !targetPrefix ||
      matches.length !== children.length ||
      found.get(targetPrefix) !== children.length
    )
      continue;
    const targetParent = targetPrefix.split('/').slice(0, -1).join('/');
    const parent = targetParent ? existing.get(targetParent) : null;
    if (targetParent && !parent) continue;
    // An empty source directory left behind is not evidence of a directory rename.
    if (await fs.pathPresent(source.relativePath)) continue;
    let stable = true;
    for (const { target } of matches) {
      if (!sameSoftwareFingerprint(target.fingerprint, await fs.fileFingerprint(target.relative))) {
        stable = false;
        break;
      }
    }
    if (!stable) continue;
    const prefix = targetPrefix;
    await withTransaction(pool, async (db) => {
      await db.execute(
        'UPDATE browser_software_records SET parent_id = ?, revision = revision + 1 WHERE id = ?',
        [parent?.id ?? null, source.id],
      );
      await db.execute(
        `UPDATE browser_software_locations
         SET relative_path = CONCAT(?, SUBSTRING(relative_path, CHAR_LENGTH(?) + 1))
         WHERE BINARY relative_path = BINARY ?
           OR BINARY LEFT(relative_path, CHAR_LENGTH(?) + 1) = BINARY CONCAT(?, '/')`,
        [
          prefix,
          source.relativePath,
          source.relativePath,
          source.relativePath,
          source.relativePath,
        ],
      );
      for (const pair of matches)
        await markSeen(db, pair.source.id, pair.target.fingerprint, 'available');
    });
    for (const pair of matches) {
      moved.add(pair.source.id);
      handled.add(pair.target.relative);
    }
  }
  return { moved, handled };
}

export async function scanCatalog(
  pool: Pool,
  fs: SoftwareFilesystem,
  report: BrowserSoftwareScanReport,
  verify: boolean,
  checkpoint: () => Promise<void>,
  now = Date.now(),
) {
  const inventory = await fs.inventory();
  const records = await allLocations(pool, SOFTWARE_MAX_SCAN_ENTRIES + 1);
  if (records.length > SOFTWARE_MAX_SCAN_ENTRIES)
    throw new SoftwareFilesystemError(
      'catalog_limit',
      'Software catalog exceeds the scan entry limit',
    );
  const { counts } = report;
  counts.discovered = inventory.files.length;
  for (const entry of inventory.warnings) message(report, entry, 'warnings');
  const images = records.filter(({ kind }) => kind === 'image');
  const catalog = new Map(images.map((row) => [row.relativePath, row]));
  const present = new Set(inventory.files.map(({ relative }) => relative));
  const unchanged: string[] = [];
  const fresh: Candidate[] = [];
  let complete = inventory.complete;
  for (const [index, file] of inventory.files.entries()) {
    if (index % 25 === 0) await checkpoint();
    const current = catalog.get(file.relative);
    const last = current && decodeFingerprint(current.fingerprint);
    const unchangedFingerprint = last && sameSoftwareFingerprint(last, file.fingerprint);
    if (current && current.availability !== 'orphaned' && !verify && unchangedFingerprint) {
      if (current.availability === 'modified') counts.modified++;
      else counts.unchanged++;
      unchanged.push(current.id);
      continue;
    }
    try {
      // A previously verified unchanged file is safe to rehash immediately, including a
      // just-completed upload. New, restored or modified candidates still have to settle.
      const known = current?.availability === 'available' && unchangedFingerprint;
      const identity = await fs.inspect(file, known ? Infinity : now);
      counts.processed++;
      if (!current) fresh.push({ ...file, ...identity });
      else {
        const modified = current.sha256 !== identity.sha256;
        if (modified) counts.modified++;
        else if (current.availability !== 'available') counts.restored++;
        else counts.unchanged++;
        const verifiedOptical =
          !modified &&
          (current.diagnostic === 'unsupported' || current.diagnostic === 'iso9660') &&
          identity.detection.diagnostic === 'iso9660';
        await markSeen(
          pool,
          current.id,
          file.fingerprint,
          modified ? 'modified' : 'available',
          verifiedOptical ? 'conventional' : undefined,
        );
      }
    } catch (error) {
      complete = false;
      const code = softwareFsCode(error);
      if (code === 'unstable_file' || code === 'ENOENT') counts.deferred++;
      else message(report, `${code ?? 'media_read_failed'}: ${file.relative}`, 'errors');
    }
  }
  for (let index = 0; index < unchanged.length; index += 250) {
    const ids = unchanged.slice(index, index + 250);
    await pool.execute(
      `UPDATE browser_software_locations SET last_seen = CURRENT_TIMESTAMP(3)
       WHERE record_id IN (${ids.map(() => '?').join(',')})`,
      ids,
    );
  }

  const missing: SoftwareLocationRow[] = [];
  if (!sameSoftwareFingerprint(inventory.root, await fs.rootFingerprint())) complete = false;
  if (complete) {
    for (const old of images) {
      if (present.has(old.relativePath)) continue;
      try {
        await fs.fileFingerprint(old.relativePath);
        complete = false;
      } catch (error) {
        if (softwareFsCode(error) === 'ENOENT') missing.push(old);
        else {
          complete = false;
          message(
            report,
            `${softwareFsCode(error) ?? 'media_check_failed'}: ${old.relativePath}`,
            'errors',
          );
        }
      }
    }
    if (!sameSoftwareFingerprint(inventory.root, await fs.rootFingerprint())) complete = false;
  }
  const missingByDigest = groupByDigest(complete ? missing : [], ({ sha256 }) => sha256);
  const freshByDigest = groupByDigest(fresh, ({ sha256 }) => sha256);
  const { moved, handled } = complete
    ? await relocateDirectories(pool, records, present, missingByDigest, freshByDigest, fs)
    : { moved: new Set<string>(), handled: new Set<string>() };
  counts.relocated += moved.size;
  for (const [index, file] of fresh.entries()) {
    if (handled.has(file.relative)) continue;
    if (index % 25 === 0) await checkpoint();
    const possible = missingByDigest.get(file.sha256);
    const unique =
      possible?.length === 1 && freshByDigest.get(file.sha256)?.length === 1 ? possible[0] : null;
    if (possible && !unique) message(report, `Ambiguous relocation: ${file.relative}`, 'warnings');
    try {
      const current = await fs.fileFingerprint(file.relative);
      if (!sameSoftwareFingerprint(current, file.fingerprint)) {
        counts.deferred++;
        complete = false;
        continue;
      }
      if (unique && complete) {
        const created = await withTransaction(pool, (db) => moveImage(db, unique, file));
        recordCreated(counts, created);
        moved.add(unique.id);
        counts.relocated++;
      } else {
        const created = await withTransaction(pool, async (db) => {
          const parts = softwarePathParts(file.relative);
          const { setId, created } = await directoryChain(db, parts.slice(0, -1));
          await registerImage(db, setId, file);
          return created;
        });
        recordCreated(counts, created);
        counts.newItems++;
      }
      if (!file.detection.geometry) counts.unrecognized++;
    } catch (error) {
      message(
        report,
        `${softwareFsCode(error) ?? 'media_registration_failed'}: ${file.relative}`,
        'errors',
      );
    }
  }
  if (complete) {
    const orphaned = missing.filter((row) => !moved.has(row.id) && row.availability !== 'orphaned');
    await withTransaction(pool, async (db) => {
      for (const { id } of orphaned) {
        await db.execute(
          "UPDATE browser_software_locations SET availability = 'orphaned' WHERE record_id = ?",
          [id],
        );
      }
    });
    counts.orphaned += orphaned.length;
  } else {
    message(
      report,
      'Repository inventory was incomplete or changed; no missing entries were marked orphaned',
      'warnings',
    );
  }
  return complete && !counts.errors ? 'completed' : 'partial';
}
