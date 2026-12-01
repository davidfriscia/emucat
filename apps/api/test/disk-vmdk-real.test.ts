/**
 * The four real VMDK originals of the M5 assessment through the managed archive routes and a real SFTP repository:
 * the Xenix and Windows XP VirtualBox OVAs as versions of their own (TAR members read in place, physical view), and
 * the DOS 6.22 and Windows XP standalone Monolithic Sparse disks, each inside a virtual stored ZIP64 archive.
 * Guest results are compared with references made independently of EmuCat (QEMU and 7-Zip) and kept in the
 * assessment's evidence directory. The originals are private and never committed; they are only read, and the test
 * checks each one's size and modification time before and after.
 *
 * Opt-in: `EMUCAT_VMDK_ASSESSMENT=<assessment directory>`, MariaDB. `EMUCAT_VMDK_MANAGED_OUT=<file>` records the
 * repository bytes and reads of each step, cold and warm.
 */
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import {
  diskSummarySchema,
  guestEntryDetailsSchema,
  guestListingResponseSchema,
} from '@emucat/contracts';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_DISK_POLICY, type DiskPolicy } from '../src/disk/policy.js';
import { vmZip64 } from './archive-sources.js';
import { insertVm } from './browser-app.js';
import { closeServers, serverWorld, type ServerWorld } from './server-world.js';
import { closeWorlds } from './version-world.js';

const assessment = process.env.EMUCAT_VMDK_ASSESSMENT;
const CHUNK = 8 * 1024 * 1024;
const BOM = new RegExp(`^${String.fromCharCode(0xfeff)}`);
const evidence = (...name: string[]) =>
  JSON.parse(
    readFileSync(join(assessment!, 'evidence', ...name), 'utf8').replace(BOM, ''),
  ) as Record<string, unknown> & Array<Record<string, unknown>>;

afterEach(async () => {
  await closeWorlds();
  await closeServers();
});

const descriptors: number[] = [];
afterAll(() => {
  for (const fd of descriptors.splice(0)) closeSync(fd);
});

const metrics: unknown[] = [];
afterAll(() => {
  const out = process.env.EMUCAT_VMDK_MANAGED_OUT;
  if (out && metrics.length) writeFileSync(out, `${JSON.stringify(metrics, null, 2)}\n`);
});

function policy(): DiskPolicy {
  return { ...DEFAULT_DISK_POLICY, sessions: { ...DEFAULT_DISK_POLICY.sessions, idleMs: 500 } };
}

interface Original {
  path: string;
  bytes: number;
  mtime: string;
  sha256: string;
}

function openOriginal(original: Original) {
  const fd = openSync(original.path, 'r');
  descriptors.push(fd);
  const stat = statSync(original.path);
  expect(stat.size).toBe(original.bytes);
  // Within a millisecond: the record has 100 ns precision, which Node rounds and Date.parse truncates.
  expect(Math.abs(stat.mtimeMs - Date.parse(original.mtime))).toBeLessThan(1);
  const read = async (offset: number, length: number) => {
    const out = Buffer.alloc(length);
    return out.subarray(0, readSync(fd, out, 0, length, offset));
  };
  return { fd, stat, read };
}

function unchanged(original: Original) {
  const stat = statSync(original.path);
  expect(stat.size).toBe(original.bytes);
  // Within a millisecond: the record has 100 ns precision, which Node rounds and Date.parse truncates.
  expect(Math.abs(stat.mtimeMs - Date.parse(original.mtime))).toBeLessThan(1);
}

/** An OVA, served as it is, as the version of a VirtualBox VM. */
async function ovaVersion(w: ServerWorld, vmName: string, original: Original) {
  const { stat, read } = openOriginal(original);
  await insertVm(w.context.pool, { emulatorType: 'virtualbox', vmName });
  const { id } = await w.insertVirtualVersion(
    { sizeBytes: original.bytes, mtimeMs: stat.mtimeMs, read },
    original.sha256.toLowerCase(),
    { vm: { emulatorType: 'virtualbox', vmName } },
  );
  return { base: `/admin/vms/virtualbox/${vmName}/versions/${id}/archive/disk`, view: 'physical' };
}

/** A standalone disk, stored at the root of a virtual ZIP64 archive of an 86Box VM, never copied. */
async function zipVersion(w: ServerWorld, vmName: string, original: Original, name: string) {
  const { fd, stat } = openOriginal(original);
  let crc = 0;
  const hash = createHash('sha256');
  const buffer = Buffer.alloc(CHUNK);
  for (let at = 0; at < original.bytes;) {
    const n = readSync(fd, buffer, 0, Math.min(CHUNK, original.bytes - at), at);
    crc = crc32(buffer.subarray(0, n), crc);
    hash.update(buffer.subarray(0, n));
    at += n;
  }
  const sha256 = hash.digest('hex');
  expect(sha256).toBe(original.sha256.toLowerCase());
  const { zip, manifestSha256 } = vmZip64('86box', vmName, [
    { name, stored: true, file: { fd, size: original.bytes, crc32: crc >>> 0, sha256 } },
  ]);
  const archive = createHash('sha256');
  for (let at = 0; at < zip.sizeBytes; at += CHUNK) {
    archive.update(await zip.read(at, Math.min(CHUNK, zip.sizeBytes - at)));
  }
  const archiveSha256 = archive.digest('hex');
  await insertVm(w.context.pool, { emulatorType: '86box', vmName });
  const { id, key } = await w.insertVirtualVersion(
    { sizeBytes: zip.sizeBytes, mtimeMs: stat.mtimeMs, read: (at, n) => zip.read(at, n) },
    archiveSha256,
    { vm: { emulatorType: '86box', vmName } },
  );
  await w.context.pool.execute(
    `INSERT INTO registration_operations
       (id, agent_id, repository_id, emulator_type, vm_name, mode, state, version_id, archive_key,
        archive_size_bytes, archive_sha256, manifest_version, manifest_sha256, committed_at, finished_at, local_copy)
     VALUES (?, ?, ?, '86box', ?, 'copy', 'succeeded', ?, ?, ?, ?, 1, ?, UTC_TIMESTAMP(3),
       UTC_TIMESTAMP(3), 'preserved')`,
    [
      randomUUID(),
      w.paired.agentId,
      w.repository.id,
      vmName,
      id,
      key,
      zip.sizeBytes,
      archiveSha256,
      manifestSha256,
    ],
  );
  return { base: `/admin/vms/86box/${vmName}/versions/${id}/archive/disk`, view: 'logical' };
}

interface Expected {
  label: string;
  member: string;
  capacity: number;
  variant: [string, string, string];
  filesystem: string;
  root: string[];
  nested: [string, string[]] | null;
  files: Array<{ path: string[]; bytes: number; sha256: string }>;
}

async function explore(
  w: ServerWorld,
  version: { base: string; view: string },
  expected: Expected,
) {
  const { base, view } = version;
  const q = (extra: Record<string, string> = {}) =>
    new URLSearchParams({ view, path: expected.member, ...extra }).toString();
  const g = (guestPath: string[], extra: Record<string, string> = {}) =>
    q({ partition: 'p1', guestPath: JSON.stringify(guestPath), ...extra });
  const steps: Array<Record<string, unknown>> = [];
  const step = async (name: string, url: string) => {
    w.sftp.resetStats();
    const started = performance.now();
    const response = await w.admin.get(url);
    steps.push({
      step: name,
      ms: Math.round((performance.now() - started) * 10) / 10,
      bytes: w.sftp.stats.bytesRead,
      reads: w.sftp.stats.reads.length,
      connections: w.sftp.openConnections(),
    });
    expect(response.statusCode, `${name}: ${response.body}`).toBe(200);
    return response;
  };

  const walk = async (pass: string) => {
    const summary = diskSummarySchema.parse(
      (await step(`${pass} summary`, `${base}?${q()}`)).json(),
    );
    expect(summary.disk.format).toBe('vmdk');
    expect(summary.disk.virtualSizeBytes).toBe(expected.capacity);
    expect(summary.disk.facts).toEqual(
      expect.arrayContaining([
        { label: 'Variant', value: expected.variant[0] },
        { label: 'Index layout', value: expected.variant[1] },
        { label: 'Internal compression', value: expected.variant[2] },
      ]),
    );
    expect(summary.partitions[0]).toMatchObject({ id: 'p1', startBytes: 32_256 });
    const root = guestListingResponseSchema.parse(
      (await step(`${pass} root`, `${base}/entries?${g([])}`)).json(),
    );
    expect(root.volume.type).toBe(expected.filesystem);
    expect(root.entries.map((e) => e.name).sort()).toEqual([...expected.root].sort());
    if (expected.nested) {
      const nested = guestListingResponseSchema.parse(
        (await step(`${pass} nested`, `${base}/entries?${g([expected.nested[0]])}`)).json(),
      );
      expect(nested.entries.map((e) => e.name).sort()).toEqual([...expected.nested[1]].sort());
    }
    for (const file of expected.files) {
      const details = guestEntryDetailsSchema.parse(
        (await step(`${pass} details ${file.path.at(-1)}`, `${base}/entry?${g(file.path)}`)).json(),
      );
      expect(details.guest.entry.sizeBytes).toBe(file.bytes);
      const preview = await step(
        `${pass} preview ${file.path.at(-1)}`,
        `${base}/entry/preview?${g(file.path, { kind: 'hex' })}`,
      );
      expect(preview.rawPayload.length).toBeGreaterThan(0);
      const download = await step(
        `${pass} download ${file.path.at(-1)}`,
        `${base}/entry/download?${g(file.path)}`,
      );
      expect(download.rawPayload.length).toBe(file.bytes);
      expect(createHash('sha256').update(download.rawPayload).digest('hex')).toBe(file.sha256);
    }
  };
  await walk('cold');
  await walk('warm');
  const total = (pass: string) =>
    steps
      .filter((s) => String(s.step).startsWith(pass))
      .reduce((n, s) => [n[0]! + Number(s.bytes), n[1]! + Number(s.reads)], [0, 0]);
  metrics.push({ fixture: expected.label, cold: total('cold'), warm: total('warm'), steps });
  return { cold: total('cold'), warm: total('warm') };
}

async function released(w: ServerWorld) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (w.sftp.openConnections() === 0 && w.sftp.openHandles() === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  expect({ connections: w.sftp.openConnections(), handles: w.sftp.openHandles() }).toEqual({
    connections: 0,
    handles: 0,
  });
}

describe.skipIf(!assessment)('real VMDK originals through the managed routes (M5)', () => {
  it('browses the Xenix and Windows XP VirtualBox OVAs as versions, as QEMU and 7-Zip read them', async () => {
    const w = await serverWorld({ overrides: { disks: policy() } });
    const xenix = evidence('ova-before.json') as unknown as Original;
    const [xp] = evidence('xp-originals-before.json') as unknown as Original[];
    const xenixFat = evidence('xenix-independent-fat.json');
    const xpNtfs = evidence('xp-7zip-ntfs.json')['xp.ova'] as Record<string, unknown>;
    const xenixRun = await explore(w, await ovaVersion(w, 'Xenix', xenix), {
      label: 'Xenix OVA (managed, TAR member)',
      member: 'Xenix 386-disk001.vmdk',
      capacity: 131_072_000,
      variant: ['Stream Optimized', 'Footer', 'zlib'],
      filesystem: 'fat12',
      root: xenixFat.root as string[],
      nested: null,
      files: [
        {
          path: ['IO.SYS'],
          bytes: xenixFat.fileBytes as number,
          sha256: xenixFat.sha256 as string,
        },
      ],
    });
    const xpRun = await explore(w, await ovaVersion(w, 'XP', xp!), {
      label: 'Windows XP OVA (managed, TAR member)',
      member: 'Windows XP ITA SP3 (x86)-disk001.vmdk',
      capacity: 53_687_091_200,
      variant: ['Stream Optimized', 'Footer', 'zlib'],
      filesystem: 'ntfs',
      // 7-Zip's virtual [SYSTEM] folder is not a guest entry.
      root: (xpNtfs.root as string[]).filter((name) => name !== '[SYSTEM]'),
      nested: ['Documents and Settings', xpNtfs.nested as string[]],
      files: [{ path: ['ntldr'], bytes: xpNtfs.bytes as number, sha256: xpNtfs.sha256 as string }],
    });
    for (const run of [xenixRun, xpRun]) expect(run.warm[0]).toBe(0);
    await released(w);
    unchanged(xenix);
    unchanged(xp!);
  }, 300_000);

  it('browses the DOS 6.22 and Windows XP standalone Monolithic Sparse disks, as QEMU and 7-Zip read them', async () => {
    const w = await serverWorld({ overrides: { disks: policy() } });
    const originals = evidence('integrity-before.json') as unknown as Original[];
    const dos = originals.find((o) => o.path.includes('Dos 6.22'))!;
    const [, xp] = evidence('xp-originals-before.json') as unknown as Original[];
    const dosFat = evidence('m5-claude', 'dos-independent-fat.json');
    const xpNtfs = evidence('xp-7zip-ntfs.json')['xp.vmdk'] as Record<string, unknown>;
    const dosName = dos.path.split('\\').at(-1)!;
    const dosRun = await explore(w, await zipVersion(w, 'DOS622', dos, dosName), {
      label: 'DOS 6.22 standalone (managed, ZIP64 Stored)',
      member: dosName,
      capacity: 104_857_600,
      variant: ['Monolithic Sparse', 'Front', 'None'],
      filesystem: 'fat16',
      root: dosFat.root as string[],
      nested: ['DOS', dosFat.dos as string[]],
      files: (dosFat.files as Array<{ path: string; bytes: number; sha256: string }>).map((f) => ({
        path: f.path.split('\\'),
        bytes: f.bytes,
        sha256: f.sha256,
      })),
    });
    const xpName = xp!.path.split('\\').at(-1)!;
    const xpRun = await explore(w, await zipVersion(w, 'XPLoose', xp!, xpName), {
      label: 'Windows XP standalone (managed, ZIP64 Stored)',
      member: xpName,
      capacity: 53_687_091_200,
      variant: ['Monolithic Sparse', 'Front', 'None'],
      filesystem: 'ntfs',
      root: (xpNtfs.root as string[]).filter((name) => name !== '[SYSTEM]'),
      nested: ['Documents and Settings', xpNtfs.nested as string[]],
      files: [{ path: ['ntldr'], bytes: xpNtfs.bytes as number, sha256: xpNtfs.sha256 as string }],
    });
    for (const run of [dosRun, xpRun]) expect(run.warm[0]).toBe(0);
    await released(w);
    unchanged(dos);
    unchanged(xp!);
  }, 300_000);
});
