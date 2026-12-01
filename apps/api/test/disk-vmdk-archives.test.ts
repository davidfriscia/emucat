/**
 * VMDK disks (M5) through the managed archive routes and a real SFTP repository, for each supported profile
 * (footer-indexed and front-indexed Stream Optimized, Monolithic Sparse) and each way the server reads an archive
 * member: a TAR (OVA) member, ZIP Stored, ZIP64 Stored, a small Deflated entry in memory, a large Deflated entry
 * prepared through the legacy index (decision 0063), and an M4 seekable entry (decision 0065).
 *
 * Every VMDK is made from one public RAW test disk, and the RAW disk itself is in the same archive: each VMDK must
 * browse exactly as the RAW disk does (partitions, listings, details, previews, downloads). This is the controlled
 * same-content comparison; the real, private VirtualBox images are compared with QEMU and 7-Zip in disk-vmdk.test.ts.
 */
import { createCipheriv, createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import {
  diskAccessSchema,
  diskPreparationSchema,
  diskSummarySchema,
  guestEntryDetailsSchema,
  guestListingResponseSchema,
  type DiskSummary,
} from '@emucat/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_DISK_POLICY, type DiskPolicy } from '../src/disk/policy.js';
import { vmZip64 } from './archive-sources.js';
import { insertVm } from './browser-app.js';
import { payloadOf } from './esi-helpers.js';
import { closeServers, serverWorld, type ServerWorld } from './server-world.js';
import { closeWorlds } from './version-world.js';
import { vmdkFixture } from './vmdk-fixture.js';
import {
  buildTar,
  buildZip,
  esiExtra,
  manifestFor,
  seekableDeflate,
  sha256,
  type BuildEntry,
} from './zip-builder.js';

afterEach(async () => {
  await closeWorlds();
  await closeServers();
});

const MiB = 1024 * 1024;
const FIXTURES = new URL('./fixtures/disk/', import.meta.url);
const image = (name: string) => gunzipSync(readFileSync(new URL(`${name}.gz`, FIXTURES)));
const README = 'EmuCat disk fixture.\r\nThis file is plain text.\r\n';
const PROFILES = ['footer', 'front', 'sparse'] as const;
type Profile = (typeof PROFILES)[number];
const VARIANT: Record<Profile, [string, string, string]> = {
  footer: ['Stream Optimized', 'Footer', 'zlib'],
  front: ['Stream Optimized', 'Front', 'zlib'],
  sparse: ['Monolithic Sparse', 'Front', 'None'],
};

/** Deterministic incompressible bytes (AES-CTR of zeros), so that every profile's image is large. */
function noise(bytes: number): Buffer {
  const cipher = createCipheriv('aes-128-ctr', Buffer.alloc(16, 7), Buffer.alloc(16));
  return Buffer.concat([cipher.update(Buffer.alloc(bytes)), cipher.final()]);
}

function policy(): DiskPolicy {
  return {
    ...DEFAULT_DISK_POLICY,
    sessions: { ...DEFAULT_DISK_POLICY.sessions, idleMs: 200 },
    index: { ...DEFAULT_DISK_POLICY.index, spacingBytes: MiB },
  };
}

const q = (path: string, view: string, extra: Record<string, string> = {}) =>
  new URLSearchParams({ view, path, ...extra }).toString();
const g = (path: string, view: string, guestPath: string[], extra: Record<string, string> = {}) =>
  q(path, view, { partition: 'p1', guestPath: JSON.stringify(guestPath), ...extra });

async function register(w: ServerWorld, vmName: string, zip: Buffer, manifestSha256: string) {
  const { id, key } = await w.insertVersion(zip, { vm: { emulatorType: '86box', vmName } });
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
      zip.length,
      sha256(zip),
      manifestSha256,
    ],
  );
  return `/admin/vms/86box/${vmName}/versions/${id}/archive/disk`;
}

/** A managed ZIP version of an 86Box VM; `how` decides how each disk is written. */
async function zipVersion(
  w: ServerWorld,
  vmName: string,
  files: Record<string, Buffer>,
  how: 'stored' | 'deflated' | 'seekable',
) {
  await insertVm(w.context.pool, { emulatorType: '86box', vmName });
  const { bytes, entries } = manifestFor('86box', vmName, files);
  const built: BuildEntry[] = [];
  for (const entry of entries) {
    if (!entry.name.startsWith('disks/') || !entry.data) built.push(entry);
    else if (how === 'stored' || entry.name.endsWith('.img'))
      built.push({ ...entry, stored: true });
    else if (how === 'deflated') built.push(entry);
    else {
      const seekable = await seekableDeflate(entry.data);
      built.push({
        ...entry,
        deflated: seekable.body,
        centralExtra: esiExtra(payloadOf(seekable.extra)),
      });
    }
  }
  return register(w, vmName, buildZip(built), sha256(bytes));
}

async function zip64Version(w: ServerWorld, vmName: string, files: Record<string, Buffer>) {
  await insertVm(w.context.pool, { emulatorType: '86box', vmName });
  const { zip, manifestSha256 } = vmZip64(
    '86box',
    vmName,
    Object.entries(files).map(([name, data]) => ({
      name,
      data,
      stored: true,
      // ZIP64 records for both sizes, as the agent writes them for its large files (decision 0061).
      zip64: { fields: { uncompressed: true, compressed: true }, records: 'single' },
    })),
  );
  return register(w, vmName, zip.toBuffer(), manifestSha256);
}

async function json<T>(w: ServerWorld, url: string, parse: (value: unknown) => T): Promise<T> {
  const response = await w.admin.get(url);
  expect(response.statusCode, `${url}: ${response.body}`).toBe(200);
  return parse(response.json());
}

/** What a browse of a disk shows, made comparable between two images of the same guest. */
async function browse(w: ServerWorld, base: string, view: string, path: string) {
  const summary = await json(w, `${base}?${q(path, view)}`, (v) => diskSummarySchema.parse(v));
  const list = async (guestPath: string[]) =>
    (
      await json(w, `${base}/entries?${g(path, view, guestPath)}`, (v) =>
        guestListingResponseSchema.parse(v),
      )
    ).entries.map((e) => [e.name, e.type, e.sizeBytes]);
  const details = await json(w, `${base}/entry?${g(path, view, ['README.TXT'])}`, (v) =>
    guestEntryDetailsSchema.parse(v),
  );
  const preview = await w.admin.get(
    `${base}/entry/preview?${g(path, view, ['README.TXT'], { kind: 'text' })}`,
  );
  expect(preview.statusCode, preview.body).toBe(200);
  expect(preview.rawPayload.toString('latin1')).toBe(README);
  const download = await w.admin.get(`${base}/entry/download?${g(path, view, ['BIG.TXT'])}`);
  expect(download.statusCode, download.body).toBe(200);
  expect(download.rawPayload.length).toBe(360_000);
  return {
    summary,
    view: {
      capacity: summary.disk.virtualSizeBytes,
      scheme: summary.scheme,
      partitions: summary.partitions.map((p) => [p.id, p.startBytes, p.sizeBytes, p.filesystem]),
      root: await list([]),
      docs: await list(['DOCS']),
      program: await list(['Program Files']),
      readme: [details.guest.filesystem, details.guest.entry.sizeBytes],
      big: createHash('sha256').update(download.rawPayload).digest('hex'),
    },
  };
}

function expectVmdk(summary: DiskSummary, profile: Profile, source: string, size: number) {
  const [variant, layout, compression] = VARIANT[profile];
  expect(summary.disk.format).toBe('vmdk');
  expect(summary.entry.source).toBe(source);
  expect(summary.entry.sizeBytes).toBe(size);
  expect(summary.disk.facts).toEqual(
    expect.arrayContaining([
      { label: 'Variant', value: variant },
      { label: 'Index layout', value: layout },
      { label: 'Internal compression', value: compression },
    ]),
  );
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

describe('VMDK disks through managed archives (M5)', () => {
  const raw = image('fat16-mbr.img');
  const disks = (data: Buffer): Record<string, Buffer> =>
    Object.fromEntries(
      PROFILES.map((profile) => [
        `disks/${profile}.vmdk`,
        vmdkFixture(data, `${profile}.vmdk`, profile),
      ]),
    );

  it('browses each profile as its RAW disk in an OVA, ZIP Stored, ZIP64 Stored and small Deflated ZIP', async () => {
    const w = await serverWorld({ overrides: { disks: policy() } });
    const files: Record<string, Buffer> = { ...disks(raw), 'disks/raw.img': raw };
    // An OVA as VirtualBox writes it: members at the root, read in place in the physical view.
    await insertVm(w.context.pool, { emulatorType: 'virtualbox', vmName: 'VMDK' });
    const ova = buildTar([
      ['vmdk.ovf', Buffer.from('<?xml version="1.0"?>\n<Envelope/>\n')],
      ...PROFILES.map((p) => [`${p}.vmdk`, files[`disks/${p}.vmdk`]!] as [string, Buffer]),
      ['raw.img', raw],
    ]);
    const { id } = await w.insertVersion(ova, {
      vm: { emulatorType: 'virtualbox', vmName: 'VMDK' },
    });
    const containers = [
      {
        base: `/admin/vms/virtualbox/VMDK/versions/${id}/archive/disk`,
        view: 'physical',
        prefix: '',
        source: 'tar-member',
      },
      {
        base: await zipVersion(w, 'Stored', files, 'stored'),
        view: 'logical',
        prefix: 'disks/',
        source: 'zip-stored',
      },
      {
        // This layout has no directory entries, so its files are at the archive's root.
        base: await zip64Version(
          w,
          'Zip64',
          Object.fromEntries(Object.entries(files).map(([k, v]) => [k.slice('disks/'.length), v])),
        ),
        view: 'logical',
        prefix: '',
        source: 'zip-stored',
      },
      {
        base: await zipVersion(w, 'Deflated', files, 'deflated'),
        view: 'logical',
        prefix: 'disks/',
        source: 'zip-deflated-memory',
      },
    ];
    for (const { base, view, prefix, source } of containers) {
      const reference = await browse(w, base, view, `${prefix}raw.img`);
      expect(reference.summary.disk.format).toBe('raw');
      for (const profile of PROFILES) {
        const path = `${prefix}${profile}.vmdk`;
        const result = await browse(w, base, view, path);
        expectVmdk(result.summary, profile, source, files[`disks/${profile}.vmdk`]!.length);
        expect(result.view, `${source} ${profile}`).toEqual(reference.view);
      }
    }
    await released(w);
  }, 120_000);

  it('browses each profile of a large Deflated image after preparing its index, and through an M4 seek index', async () => {
    const w = await serverWorld({ overrides: { disks: policy() } });
    // Incompressible data after the partition makes every profile's image larger than the 16 MiB in-memory limit.
    const large = Buffer.concat([raw, noise(18 * MiB)]);
    const files: Record<string, Buffer> = { ...disks(large), 'disks/raw.img': large };
    for (const file of Object.values(files)) expect(file.length).toBeGreaterThan(16 * MiB);

    const legacy = await zipVersion(w, 'Legacy', files, 'deflated');
    const seekable = await zipVersion(w, 'Seekable', files, 'seekable');
    const reference = await browse(w, legacy, 'logical', 'disks/raw.img');
    for (const profile of PROFILES) {
      const path = `disks/${profile}.vmdk`;
      // Decision 0063: no index yet, so the disk says what it needs, and is browsed once prepared.
      const early = await w.admin.get(`${legacy}?${q(path, 'logical')}`);
      expect(early.statusCode, early.body).toBe(409);
      const started = await w.admin.request({
        method: 'POST',
        url: `${legacy}/preparations`,
        payload: { view: 'logical', path },
      });
      expect([200, 202], started.body).toContain(started.statusCode);
      const preparation = diskPreparationSchema.parse(started.json());
      let state = preparation.state;
      for (
        let attempt = 0;
        attempt < 1200 && !['ready', 'failed', 'cancelled'].includes(state);
        attempt++
      ) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        state = (
          await json(w, `${legacy}/preparations/${preparation.id}`, (v) =>
            diskPreparationSchema.parse(v),
          )
        ).state;
      }
      expect(state).toBe('ready');
      const prepared = await browse(w, legacy, 'logical', path);
      expectVmdk(prepared.summary, profile, 'zip-deflated-index', files[path]!.length);
      expect(prepared.summary.integrity).toBe('entry-crc');
      expect(prepared.view).toEqual(reference.view);

      // Decision 0065: the same image written by an M4 agent opens at once through its seek index.
      const access = await json(w, `${seekable}/access?${q(path, 'logical')}`, (v) =>
        diskAccessSchema.parse(v),
      );
      expect([access.access, access.ready]).toEqual(['seekable', true]);
      const indexed = await browse(w, seekable, 'logical', path);
      expectVmdk(indexed.summary, profile, 'zip-deflated-seekable', files[path]!.length);
      expect(indexed.summary.integrity).toBe('segments');
      expect(indexed.view).toEqual(reference.view);
    }
    await released(w);
  }, 300_000);

  it('browses an NTFS volume in a footer-indexed VMDK of an OVA, as its RAW disk', async () => {
    const w = await serverWorld({ overrides: { disks: policy() } });
    const ntfs = image('ntfs-mbr.img');
    await insertVm(w.context.pool, { emulatorType: 'virtualbox', vmName: 'NTFS' });
    const ova = buildTar([
      ['ntfs.ovf', Buffer.from('<?xml version="1.0"?>\n<Envelope/>\n')],
      ['ntfs-disk001.vmdk', vmdkFixture(ntfs, 'ntfs-disk001.vmdk', 'footer')],
      ['ntfs.img', ntfs],
    ]);
    const { id } = await w.insertVersion(ova, {
      vm: { emulatorType: 'virtualbox', vmName: 'NTFS' },
    });
    const base = `/admin/vms/virtualbox/NTFS/versions/${id}/archive/disk`;
    const view = async (path: string) => {
      const summary = await json(w, `${base}?${q(path, 'physical')}`, (v) =>
        diskSummarySchema.parse(v),
      );
      const root = await json(w, `${base}/entries?${g(path, 'physical', [])}`, (v) =>
        guestListingResponseSchema.parse(v),
      );
      const readme = await w.admin.get(
        `${base}/entry/download?${g(path, 'physical', ['README.TXT'])}`,
      );
      expect(readme.statusCode, readme.body).toBe(200);
      return {
        format: summary.disk.format,
        rest: [
          summary.disk.virtualSizeBytes,
          summary.partitions.map((p) => [p.startBytes, p.sizeBytes, p.filesystem]),
          root.volume.type,
          root.entries.map((e) => [e.name, e.type, e.sizeBytes]),
          readme.rawPayload.toString('latin1'),
        ],
      };
    };
    const vmdk = await view('ntfs-disk001.vmdk');
    const reference = await view('ntfs.img');
    expect([vmdk.format, reference.format]).toEqual(['vmdk', 'raw']);
    expect(vmdk.rest).toEqual(reference.rest);
    await released(w);
  }, 60_000);
});
