/**
 * Cloning a version into a new, independent VM (decisions 0052 and 0055): the request, the server's own work in the
 * repository, the commit, and what the clone does and does not share with its source. The server does everything
 * itself over its own SFTP connection; no agent takes part.
 */
import { existsSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  archivedHardwareResponseSchema,
  adminVmDetailSchema,
  archiveObjectKey,
  cloneOptionsResponseSchema,
  packageCatalogResponseSchema,
  registrationOperationSchema,
  type RegistrationOperation,
} from '@emucat/contracts';
import type { RowDataPacket } from 'mysql2/promise';
import { afterEach, describe, expect, it } from 'vitest';
import { inspectZip } from '../src/archives/manifest.js';
import { readCentralDirectory, readSmallEntry, type ZipEntry } from '../src/archives/zip.js';
import { waitFor } from './agent-helpers.js';
import { insertMedia, insertVm, TestClient } from './browser-app.js';
import { closeServers, serverWorld, type ServerWorld } from './server-world.js';
import { closeWorlds, errorCode, world, type World } from './version-world.js';
import { buildZip64Layout } from './archive-sources.js';
import { buildTar, manifestFor, sha256, vmZip } from './zip-builder.js';

afterEach(async () => {
  await closeWorlds();
  await closeServers();
});

const FILES = {
  'disk.qcow2': Buffer.alloc(150_000, 3),
  'vm.json': Buffer.from('{"memory":64}'),
  'firmware/bios.bin': Buffer.from([0x55, 0xaa]),
};

function cloneRequest(
  w: World,
  versionId: string,
  vmName: string,
  overrides: object = {},
  source = 'Win95',
  emulatorType = 'qemu',
) {
  return w.admin.request({
    method: 'POST',
    url: `/admin/vms/${emulatorType}/${encodeURIComponent(source)}/versions/${versionId}/clone`,
    payload: { vmName, requestId: randomUUID(), ...overrides },
  });
}

async function clone(w: World, versionId: string, vmName: string, overrides: object = {}) {
  const response = await cloneRequest(w, versionId, vmName, overrides);
  expect(response.statusCode, response.body).toBe(202);
  return registrationOperationSchema.parse(response.json());
}

async function operationRow(w: World, operationId: string): Promise<RegistrationOperation> {
  const response = await w.admin.get(`/admin/registrations/${operationId}`);
  expect(response.statusCode, response.body).toBe(200);
  return registrationOperationSchema.parse(response.json());
}

async function finished(w: World, operationId: string): Promise<RegistrationOperation> {
  return waitFor(
    async () => {
      const operation = await operationRow(w, operationId);
      return ['succeeded', 'failed', 'cancelled'].includes(operation.state) ? operation : null;
    },
    'the clone to finish',
    20_000,
  );
}

async function rows(w: World, sql: string, values: unknown[] = []): Promise<RowDataPacket[]> {
  const [result] = await w.context.pool.execute<RowDataPacket[]>(sql, values as string[]);
  return result;
}

/** A world whose Win95 master is a real archive in the repository, registered with its manifest. */
const WIN95 = { emulatorType: 'qemu' as const, vmName: 'Win95' };

async function archivedWorld(
  options: Parameters<typeof serverWorld>[0] = {},
  archive: { zip: Buffer; manifestSha256: string } = vmZip('qemu', 'Win95', FILES),
) {
  const base = await serverWorld(options);
  await insertVm(base.context.pool, { vmName: 'Win95' });
  const { zip, manifestSha256 } = archive;
  const { id, key } = await base.insertVersion(zip, { vm: WIN95 });
  const w: ServerWorld = { ...base, masterId: id };
  await w.context.pool.execute(
    `INSERT INTO registration_operations
       (id, agent_id, repository_id, emulator_type, vm_name, mode, state, version_id, archive_key,
        archive_size_bytes, archive_sha256, manifest_version, manifest_sha256, committed_at, finished_at,
        local_copy)
     VALUES (?, ?, ?, 'qemu', 'Win95', 'copy', 'succeeded', ?, ?, ?, ?, 1, ?, UTC_TIMESTAMP(3),
       UTC_TIMESTAMP(3), 'preserved')`,
    [
      randomUUID(),
      w.paired.agentId,
      w.repository.id,
      id,
      key,
      zip.length,
      sha256(zip),
      manifestSha256,
    ],
  );
  return { w, zip, manifestSha256, key };
}

/** For each central record: how many ZIP64 records its extra field holds, and the IDs of the others. */
function zip64RecordCounts(zip: Buffer, directoryOffset: number) {
  const result: Record<string, { zip64: number; others: number[] }> = {};
  for (let at = directoryOffset; zip.readUInt32LE(at) === 0x02014b50;) {
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const counts = { zip64: 0, others: [] as number[] };
    const extra = zip.subarray(at + 46 + nameLength, at + 46 + nameLength + extraLength);
    for (let field = 0; field + 4 <= extra.length; field += 4 + extra.readUInt16LE(field + 2)) {
      const id = extra.readUInt16LE(field);
      if (id === 0x0001) counts.zip64 += 1;
      else counts.others.push(id);
    }
    result[
      zip
        .subarray(at + 46, at + 46 + nameLength)
        .toString('utf8')
        .replace(/\/$/, '')
    ] = counts;
    at += 46 + nameLength + extraLength + commentLength;
  }
  return result;
}

async function insertSnapshot(w: ServerWorld, parentId: string, title: string | null = null) {
  const { id } = await w.insertVersion(
    vmZip('qemu', 'Win95', { ...FILES, 'office.txt': Buffer.from('installed') }).zip,
    {
      vm: WIN95,
      kind: 'snapshot',
      parentVersionId: parentId,
      snapshotName: 'Win95_202601311530',
      title,
    },
  );
  return id;
}

describe('cloning a managed 86Box VM to a different package', () => {
  const source = { emulatorType: '86box' as const, vmName: 'Test PC' };
  const originalPackage = 'a'.repeat(64);
  const targetPackageId = 'b'.repeat(64);
  const failedPackage = 'c'.repeat(64);

  const activeHdd = '[Hard disks]\nhdd_01_parameters = 63, 16, 512, 0, ide\n';
  async function setup(
    config = `${activeHdd}hdd_01_fn = disks\\..\\disks/TEST.img\n`,
    snapshotConfig = config,
    snapshotDisk = Buffer.from('snapshot disk bytes'),
  ) {
    const w = await serverWorld({ overrides: { emulatorLibraryEnabled: true } });
    await insertVm(w.context.pool, source);
    for (const [packageId, variant, verification] of [
      [originalPackage, 'Original', 'verified'],
      [targetPackageId, 'Other build', 'verified'],
      [failedPackage, 'Failed inspection', 'failed'],
    ] as const) {
      await w.context.pool.execute(
        `INSERT INTO emulator_packages
           (package_id, emulator_version, repository_id, variant, archive_sha256,
            archive_size_bytes, expanded_size_bytes, file_count, state, verification, verified_at)
         VALUES (?, ?, ?, ?, ?, 100, 200, 2, 'ready', ?, UTC_TIMESTAMP(3))`,
        [
          packageId,
          packageId === targetPackageId ? '6.0' : '4.2.1',
          w.repository.id,
          variant,
          'd'.repeat(64),
          verification,
        ],
      );
    }
    await w.context.pool.execute(
      `UPDATE virtual_machines SET emulator_package_id = ?, display_name = 'A test PC',
       description = 'A descriptive note' WHERE emulator_type = '86box' AND vm_name = ?`,
      [originalPackage, source.vmName],
    );
    await insertMedia(w.context, source, { isMain: true });
    const files = {
      '86box.cfg': Buffer.from(config),
      'disks/test.img': Buffer.from('master disk bytes'),
      'nvr/test.nvr': Buffer.from('master NVRAM'),
    };
    const master = await w.insertVersion(vmZip('86box', source.vmName, files).zip, { vm: source });
    const snapshot = await w.insertVersion(
      vmZip('86box', source.vmName, {
        ...files,
        '86box.cfg': Buffer.from(snapshotConfig),
        'disks/test.img': snapshotDisk,
      }).zip,
      { vm: source, kind: 'snapshot', parentVersionId: master.id, snapshotName: 'TestPC_20261225' },
    );
    const request = (versionId: string, vmName: string, fields: object) =>
      cloneRequest(w, versionId, vmName, fields, source.vmName, source.emulatorType);
    return { w, master, snapshot, request };
  }

  it('publishes only the selected archive with a new identity and the selected exact package', async () => {
    const { w, master, snapshot, request } = await setup();
    const filtered = await w.admin.get(
      `/admin/emulator-packages?excludeBinding=${originalPackage}`,
    );
    expect(
      packageCatalogResponseSchema.parse(filtered.json()).packages.map((pkg) => pkg.packageId),
    ).toEqual([targetPackageId]);

    for (const [sourceVersion, name, disk] of [
      [master, 'Master clone', 'master disk bytes'],
      [snapshot, 'Snapshot clone', 'snapshot disk bytes'],
    ] as const) {
      const sourceHardware = await w.admin.get(
        `/admin/vms/86box/Test%20PC/versions/${sourceVersion.id}/hardware`,
      );
      const sourceReport = archivedHardwareResponseSchema.parse(sourceHardware.json());
      expect(sourceReport.acquiredAt).not.toBeNull();
      expect(sourceReport.context).toEqual({ release: '4.2.1', source: 'current_package' });
      const connections = w.sftp.handshakes().length;
      const original = await readFile(join(w.sftp.root, sourceVersion.key));
      const record = { targetPackageId, requestId: randomUUID() };
      const result = await request(sourceVersion.id, name, record);
      expect(result.statusCode, result.body).toBe(202);
      const operation = registrationOperationSchema.parse(result.json());
      expect(operation.archiveKey).not.toBe(sourceVersion.key);
      expect(operation.versionId).not.toBe(sourceVersion.id);
      const replay = await request(sourceVersion.id, name, record);
      expect(replay.statusCode, replay.body).toBe(202);
      expect(replay.json().id).toBe(operation.id);
      expect(
        await errorCode(await request(sourceVersion.id, name, { requestId: record.requestId })),
      ).toBe('request_id_reused');
      const done = await finished(w, operation.id);
      expect(done.state, JSON.stringify(done.error)).toBe('succeeded');
      const [capture] = await waitFor(async () => {
        const rowsForClone = await rows(
          w,
          'SELECT cfg_bytes, registered_manifest FROM archived_86box_cfg WHERE version_id = ?',
          [operation.versionId],
        );
        return rowsForClone.length ? rowsForClone : undefined;
      }, 'the clone CFG to be stored');
      expect(capture).toMatchObject({
        cfg_bytes: Buffer.from(`${activeHdd}hdd_01_fn = disks\\..\\disks/TEST.img\n`),
        registered_manifest: 1,
      });
      const hardware = await w.admin.get(
        `/admin/vms/86box/${encodeURIComponent(name)}/versions/${operation.versionId}/hardware`,
      );
      expect(archivedHardwareResponseSchema.parse(hardware.json()).context).toEqual({
        release: '6.0',
        source: 'publication',
      });
      expect(w.sftp.handshakes()).toHaveLength(connections + 1);
      const bytes = await readFile(join(w.sftp.root, operation.archiveKey));
      const archive = {
        sizeBytes: bytes.length,
        read: async (offset: number, length: number) => bytes.subarray(offset, offset + length),
      };
      const inspected = await inspectZip(archive, {
        emulatorType: '86box',
        vmName: name,
        manifestSha256: done.archive?.manifestSha256 ?? null,
      });
      const entry = inspected.entries.find((item) => item.name === 'disks/test.img')!;
      expect((await readSmallEntry(archive, entry, 1024)).toString()).toBe(disk);
      expect(await readFile(join(w.sftp.root, sourceVersion.key))).toEqual(original);
      const vm = adminVmDetailSchema.parse(
        (await w.admin.get(`/admin/vms/86box/${encodeURIComponent(name)}`)).json(),
      );
      expect(vm).toMatchObject({
        displayName: 'A test PC',
        description: 'A descriptive note',
        visibility: 'private',
        mediaCount: 1,
        versionCount: 1,
        clonedFrom: { sourceVmName: source.vmName, sourceVersionId: sourceVersion.id },
      });
      expect(
        await rows(w, 'SELECT emulator_package_id FROM virtual_machines WHERE vm_name = ?', [name]),
      ).toEqual([{ emulator_package_id: targetPackageId }]);
      await expect(
        w.context.pool.execute(
          'UPDATE virtual_machines SET emulator_package_id = ? WHERE vm_name = ?',
          [originalPackage, name],
        ),
      ).rejects.toThrow('binding is immutable');
    }
    expect(
      await rows(w, 'SELECT emulator_package_id FROM virtual_machines WHERE vm_name = ?', [
        source.vmName,
      ]),
    ).toEqual([{ emulator_package_id: originalPackage }]);
    const ordinary = await request(master.id, 'Ordinary managed clone', {});
    expect(ordinary.statusCode, ordinary.body).toBe(202);
    expect(await finished(w, registrationOperationSchema.parse(ordinary.json()).id)).toMatchObject({
      state: 'succeeded',
    });
    expect(
      await rows(
        w,
        "SELECT emulator_package_id, display_name, description FROM virtual_machines WHERE vm_name = 'Ordinary managed clone'",
      ),
    ).toEqual([{ emulator_package_id: originalPackage, display_name: null, description: null }]);
  });

  it('rejects unavailable or identical packages and unsafe external disk references', async () => {
    const { w, master, request } = await setup(`${activeHdd}hdd_01_fn = C:outside.img\n`);
    expect(
      await errorCode(
        await request(master.id, 'Same package', { targetPackageId: originalPackage }),
      ),
    ).toBe('clone_target_package_unchanged');
    expect(
      await errorCode(
        await request(master.id, 'Invalid package', { targetPackageId: failedPackage }),
      ),
    ).toBe('emulator_package_unavailable');
    const result = await request(master.id, 'External attachment', { targetPackageId });
    expect(result.statusCode, result.body).toBe(202);
    const operation = registrationOperationSchema.parse(result.json());
    expect(await finished(w, operation.id)).toMatchObject({
      state: 'failed',
      error: {
        code: 'source_media_invalid',
        message: expect.stringContaining('hard disk containment could not be established'),
      },
    });
    const path = '/admin/86box-media-confirmations';
    const blocked = await waitFor(
      async () =>
        (await w.admin.get(path))
          .json<{ challengeId: string; operationId: string; blocking?: true }[]>()
          .find((item) => item.operationId === operation.id),
      'the blocking clone diagnostics',
    );
    expect(blocked.blocking).toBe(true);
    expect(
      (
        await w.admin.request({
          method: 'POST',
          url: `${path}/${blocked.challengeId}`,
          payload: { proceed: true },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      await rows(w, "SELECT 1 FROM virtual_machines WHERE vm_name = 'External attachment'"),
    ).toEqual([]);
  });

  it('reserves the exact target package before publishing any clone bytes', async () => {
    const { w, master, request } = await setup();
    const release = w.sftp.holdReads();
    let operation: RegistrationOperation;
    const deleteTarget = () =>
      w.admin.request({
        method: 'POST',
        url: '/admin/emulator-package-operations',
        payload: {
          requestId: randomUUID(),
          kind: 'delete',
          agentId: w.paired.agentId,
          packageId: targetPackageId,
        },
      });
    try {
      const result = await request(master.id, 'Reserved clone', { targetPackageId });
      expect(result.statusCode, result.body).toBe(202);
      operation = registrationOperationSchema.parse(result.json());
      await waitFor(() => w.sftp.heldReads() > 0, 'source archive download is held');
      expect(await errorCode(await deleteTarget())).toBe('emulator_package_conflict');
    } finally {
      release();
    }
    expect(await finished(w, operation.id)).toMatchObject({ state: 'succeeded' });
    expect(await errorCode(await deleteTarget())).toBe('emulator_package_conflict');
  });

  it('uses the selected snapshot for ordinary clones and never publishes an external HDD', async () => {
    const config = `${activeHdd}hdd_01_fn = disks/test.img\n`;
    const { w, master, snapshot, request } = await setup(
      config,
      `${activeHdd}hdd_01_fn = ../shared.img\n`,
    );
    const original = await readFile(join(w.sftp.root, snapshot.key));
    const result = await request(snapshot.id, 'Invalid snapshot clone', {});
    expect(result.statusCode, result.body).toBe(202);
    const refused = registrationOperationSchema.parse(result.json());
    expect(await finished(w, refused.id)).toMatchObject({
      state: 'failed',
      error: { code: 'source_media_invalid', message: expect.stringContaining('../shared.img') },
    });
    await expect(readFile(join(w.sftp.root, refused.archiveKey))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(await readFile(join(w.sftp.root, snapshot.key))).toEqual(original);
    const allowed = await request(master.id, 'Independent master clone', {});
    expect(allowed.statusCode, allowed.body).toBe(202);
    expect(await finished(w, allowed.json().id)).toMatchObject({ state: 'succeeded' });
  });

  it('rejects a differencing VHD after reading the exact archived disk bytes', async () => {
    const config = `${activeHdd}hdd_01_fn = disks/test.img\n`;
    const image = Buffer.alloc(1049);
    image.write('conectix', image.length - 512);
    image.writeUInt32BE(4, image.length - 512 + 60);
    const { w, snapshot, request } = await setup(config, config, image);
    const result = await request(snapshot.id, 'Disallowed VHD clone', {});
    expect(result.statusCode, result.body).toBe(202);
    const operation = registrationOperationSchema.parse(result.json());
    expect(await finished(w, operation.id)).toMatchObject({
      state: 'failed',
      error: { code: 'source_media_invalid', message: expect.stringContaining('differencing VHD') },
    });
    await expect(readFile(join(w.sftp.root, operation.archiveKey))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('lets the administrator cancel or confirm the selected archive’s removable-media dependencies', async () => {
    const config =
      `${activeHdd}hdd_01_fn = disks/test.img\n[Floppy and CD-ROM drives]\n` +
      'fdd_01_fn = ../Shared floppy.img\ncdrom_01_parameters = 1, scsi\n' +
      'cdrom_01_image_path = C:/Shared Library/Disc.iso\nfdd_01_image_history_01 = C:/Missing History.img\n';
    const { w, snapshot, request } = await setup(config);
    for (const proceed of [false, true]) {
      const result = await request(
        snapshot.id,
        proceed ? 'Confirmed clone' : 'Cancelled clone',
        {},
      );
      expect(result.statusCode, result.body).toBe(202);
      const operation = registrationOperationSchema.parse(result.json());
      const path = '/admin/86box-media-confirmations';
      const challenge = await waitFor(async () => {
        const response = await w.admin.get(path);
        expect(response.statusCode).toBe(200);
        return response
          .json<{ challengeId: string; operationId: string; warnings: string[] }[]>()
          .find((item) => item.operationId === operation.id);
      }, 'the clone media confirmation');
      expect(challenge.warnings).toHaveLength(2);
      expect(challenge.warnings.join(' ')).toContain('Shared floppy.img');
      expect(challenge.warnings.join(' ')).toContain('Shared Library/Disc.iso');
      await expect(readFile(join(w.sftp.root, operation.archiveKey))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      const decide = () =>
        w.admin.request({
          method: 'POST',
          url: `${path}/${challenge.challengeId}`,
          payload: { proceed },
        });
      expect((await decide()).statusCode).toBe(204);
      expect((await finished(w, operation.id)).state).toBe(proceed ? 'succeeded' : 'cancelled');
      expect((await decide()).statusCode).toBe(409);
      if (!proceed) {
        await expect(readFile(join(w.sftp.root, operation.archiveKey))).rejects.toMatchObject({
          code: 'ENOENT',
        });
      }
    }
  });
});

describe('cloning a version on the server', () => {
  it('clones the master into a new, private, independent VM with its own archive, with no agent', async () => {
    const { w } = await archivedWorld();
    // VM tags and metadata stay with the source; Gallery entries are independent.
    const tagId = randomUUID();
    await w.context.pool.execute(
      "INSERT INTO tags (id, name, normalized_name) VALUES (?, 'retro', 'retro')",
      [tagId],
    );
    await w.context.pool.execute(
      "INSERT INTO vm_tags (emulator_type, vm_name, tag_id) VALUES ('qemu', 'Win95', ?)",
      [tagId],
    );
    await w.context.pool.execute(
      "UPDATE virtual_machines SET display_name = 'Windows 98', description = 'Source notes', visibility = 'public' WHERE vm_name = 'Win95'",
    );
    const screenshot = await insertMedia(w.context, { vmName: 'Win95' }, { isMain: true });
    await w.context.pool.execute(
      "INSERT INTO vm_media_tags (media_id, emulator_type, vm_name, tag_id) VALUES (?, 'qemu', 'Win95', ?)",
      [screenshot.id, tagId],
    );

    const operation = await clone(w, w.masterId, 'Win95 - Office');
    expect(operation).toMatchObject({
      mode: 'clone',
      emulatorType: 'qemu',
      vmName: 'Win95 - Office',
      agentId: null,
      agentName: null,
      performedBy: 'server',
      cloneSource: { vmName: 'Win95', versionId: w.masterId },
    });
    expect(operation.archiveKey).toBe(
      archiveObjectKey({ emulatorType: 'qemu', vmName: 'Win95 - Office' }, operation.versionId),
    );

    const done = await finished(w, operation.id);
    expect(done.error).toBeNull();
    expect(done).toMatchObject({ state: 'succeeded', localCopy: 'preserved' });
    expect(done.archive).toMatchObject({ format: 'zip', verifiedBy: 'server', fileCount: 3 });

    // The new archive: a complete VM archive whose manifest names the new VM, with the same files.
    const stored = await readFile(join(w.sftp.root, operation.archiveKey));
    expect(sha256(stored)).toBe(done.archive?.sha256);
    const inspected = await inspectZip(
      {
        sizeBytes: stored.length,
        read: async (offset, length) => stored.subarray(offset, offset + length),
      },
      {
        emulatorType: 'qemu',
        vmName: 'Win95 - Office',
        manifestSha256: done.archive?.manifestSha256 ?? null,
      },
    );
    expect(inspected.manifest.entries.map((entry) => entry.path)).toEqual([
      'disk.qcow2',
      'firmware',
      'firmware/bios.bin',
      'vm.json',
    ]);
    // Nothing staged is left, in the repository or on the server.
    expect(readdirSync(join(w.sftp.root, 'archives/.staging'))).toEqual([]);

    const vm = adminVmDetailSchema.parse(
      (await w.admin.get('/admin/vms/qemu/Win95%20-%20Office')).json(),
    );
    expect(vm).toMatchObject({
      displayName: null,
      description: null,
      visibility: 'private',
      mediaCount: 1,
      versionCount: 1,
      tags: [],
    });
    expect(vm.clonedFrom).toMatchObject({
      sourceVmName: 'Win95',
      sourceDisplayName: 'Windows 98',
      sourceVersionId: w.masterId,
      sourceVersionKind: 'master',
      clonedByDisplayName: 'The Admin',
      sourceExists: true,
    });
    const versions = await rows(
      w,
      "SELECT kind, parent_version_id, archive_sha256, created_by_agent_id FROM vm_versions WHERE vm_name = 'Win95 - Office'",
    );
    expect(versions).toEqual([
      {
        kind: 'master',
        parent_version_id: null,
        archive_sha256: sha256(stored),
        created_by_agent_id: null,
      },
    ]);
    for (const table of ['agent_vm_state', 'vm_sessions', 'vm_tags']) {
      expect(
        await rows(w, `SELECT 1 FROM ${table} WHERE vm_name = 'Win95 - Office'`),
        table,
      ).toEqual([]);
    }
    // The source is unchanged, archive included.
    const source = adminVmDetailSchema.parse((await w.admin.get('/admin/vms/qemu/Win95')).json());
    expect(source).toMatchObject({
      displayName: 'Windows 98',
      visibility: 'public',
      mediaCount: 1,
      versionCount: 1,
      clonedFrom: null,
    });
    expect(source.tags.map((tag) => tag.name)).toEqual(['retro']);
    const [cloned] = await rows(
      w,
      `SELECT media.id, media.jpeg_key, media.thumbnail_key, media.is_main, tags.tag_id
       FROM vm_media AS media JOIN vm_media_tags AS tags ON tags.media_id = media.id
       WHERE media.vm_name = 'Win95 - Office'`,
    );
    expect(cloned).toMatchObject({
      jpeg_key: screenshot.jpegKey,
      thumbnail_key: screenshot.thumbnailKey,
      is_main: 1,
      tag_id: tagId,
    });
    expect(cloned?.id).not.toBe(screenshot.id);
    const deleted = await w.admin.request({
      method: 'DELETE',
      url: `/admin/vms/qemu/Win95%20-%20Office/media/${cloned?.id}`,
    });
    expect(deleted.statusCode, deleted.body).toBe(200);
    expect(deleted.json()).toEqual({ media: [] });
    expect(await readFile(join(w.context.storageRoot, screenshot.jpegKey), 'utf8')).toBe(
      `full:${screenshot.id}`,
    );
  });

  it('clones an archive whose entries carry the agent’s two ZIP64 records (F-4)', async () => {
    // Every file as the agent writes one of 3.75 GiB or more: a placeholder ZIP64 record, then the real one.
    // An unrelated extra field (extended timestamp) on the disk must survive the rewrite.
    const timestamp = Buffer.from([0x55, 0x54, 0x05, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00]);
    const { bytes, entries } = manifestFor('qemu', 'Win95', FILES);
    const agentZip = buildZip64Layout(
      entries.map((entry) =>
        entry.name.endsWith('/')
          ? { ...entry, zip64: false as const }
          : {
              ...entry,
              stored: entry.name === 'disk.qcow2',
              zip64: { fields: { uncompressed: true, compressed: true } },
              ...(entry.name === 'disk.qcow2' ? { centralExtra: timestamp } : {}),
            },
      ),
    ).toBuffer();
    const { w } = await archivedWorld({}, { zip: agentZip, manifestSha256: sha256(bytes) });

    const operation = await clone(w, w.masterId, 'Win95 - Big');
    const done = await finished(w, operation.id);
    expect(done.state, JSON.stringify(done.error)).toBe('succeeded');
    expect(done.archive).toMatchObject({ format: 'zip', verifiedBy: 'server', fileCount: 3 });

    const stored = await readFile(join(w.sftp.root, operation.archiveKey));
    const source = {
      sizeBytes: stored.length,
      read: async (o: number, l: number) => stored.subarray(o, o + l),
    };
    const inspected = await inspectZip(source, {
      emulatorType: 'qemu',
      vmName: 'Win95 - Big',
      manifestSha256: done.archive?.manifestSha256 ?? null,
    });
    // Each central record now has exactly one ZIP64 record, with the real values; nothing else was lost.
    const { entries: rewritten } = await readCentralDirectory(source, {
      maxEntries: 100,
      maxDirectoryBytes: 1 << 20,
    });
    expect(zip64RecordCounts(stored, inspected.directoryOffset)).toEqual({
      'disk.qcow2': { zip64: 1, others: [0x5455] },
      firmware: { zip64: 0, others: [] },
      'firmware/bios.bin': { zip64: 1, others: [] },
      'vm.json': { zip64: 1, others: [] },
      '.emucat-manifest.json': { zip64: 0, others: [] },
    });
    for (const [path, data] of Object.entries(FILES)) {
      const entry = rewritten.find((item) => item.name === path);
      expect(entry, path).toBeDefined();
      expect(await readSmallEntry(source, entry as ZipEntry, 1 << 20), path).toEqual(data);
    }
    // The source archive is unchanged.
    const [version] = await rows(w, 'SELECT archive_key FROM vm_versions WHERE id = ?', [
      w.masterId,
    ]);
    expect(sha256(await readFile(join(w.sftp.root, String(version?.archive_key))))).toBe(
      sha256(agentZip),
    );
  });

  it('clones a snapshot from its exact archive, and records which one', async () => {
    const { w } = await archivedWorld();
    const snapshotId = await insertSnapshot(w, w.masterId, 'After Office Installation');
    const older = await insertMedia(w.context, { vmName: 'Win95' }, { filename: 'older.png' });
    const latest = await insertMedia(w.context, { vmName: 'Win95' }, { filename: 'latest.png' });
    const future = await insertMedia(
      w.context,
      { vmName: 'Win95' },
      {
        filename: 'future.png',
        isMain: true,
      },
    );
    await w.context.pool.execute(
      `UPDATE vm_media m JOIN vm_versions v ON v.id = ?
       SET m.created_at = DATE_SUB(v.created_at, INTERVAL 1 MINUTE),
           m.captured_at = CASE WHEN m.id = ? THEN DATE_ADD(v.created_at, INTERVAL 1 MINUTE)
                                WHEN m.id = ? THEN DATE_SUB(v.created_at, INTERVAL 3 MINUTE)
                                ELSE DATE_SUB(v.created_at, INTERVAL 2 MINUTE) END
       WHERE m.id IN (?, ?, ?)`,
      [snapshotId, future.id, older.id, older.id, latest.id, future.id],
    );
    const operation = await clone(w, snapshotId, 'Win95-Office');
    const done = await finished(w, operation.id);
    expect(done.state, JSON.stringify(done.error)).toBe('succeeded');
    expect(done.archive?.fileCount).toBe(4);
    expect(
      await rows(
        w,
        `SELECT original_filename, is_main FROM vm_media WHERE vm_name = 'Win95-Office' ORDER BY sort_order`,
      ),
    ).toEqual([
      { original_filename: 'older.png', is_main: 0 },
      { original_filename: 'latest.png', is_main: 1 },
    ]);
    const vm = adminVmDetailSchema.parse(
      (await w.admin.get('/admin/vms/qemu/Win95-Office')).json(),
    );
    expect(vm.clonedFrom).toMatchObject({
      sourceVersionId: snapshotId,
      sourceVersionKind: 'snapshot',
      sourceSnapshotName: 'Win95_202601311530',
      sourceVersionTitle: 'After Office Installation',
    });
    expect(
      await rows(
        w,
        "SELECT kind, parent_version_id FROM vm_versions WHERE vm_name = 'Win95-Office'",
      ),
    ).toEqual([{ kind: 'master', parent_version_id: null }]);
  });

  it('refuses a source whose bytes or manifest are not the registered ones, and creates nothing', async () => {
    const { w, key } = await archivedWorld();
    // Same size, other bytes.
    const original = await readFile(join(w.sftp.root, key));
    const tampered = Buffer.from(original);
    tampered[100] = (tampered[100] ?? 0) ^ 0xff;
    await w.put(key, tampered);
    const first = await finished(w, (await clone(w, w.masterId, 'Copy')).id);
    expect(first).toMatchObject({ state: 'failed', error: { code: 'source_archive_invalid' } });

    // The right bytes, and a registration that verified another manifest.
    await w.put(key, original);
    await w.context.pool.execute(
      "UPDATE registration_operations SET manifest_sha256 = ? WHERE mode = 'copy'",
      ['f'.repeat(64)],
    );
    const second = await finished(w, (await clone(w, w.masterId, 'Copy')).id);
    expect(second).toMatchObject({ state: 'failed', error: { code: 'source_archive_invalid' } });

    expect(await rows(w, "SELECT 1 FROM virtual_machines WHERE vm_name = 'Copy'")).toEqual([]);
    expect(await rows(w, 'SELECT 1 FROM vm_clone_provenance')).toEqual([]);
    expect(existsSync(join(w.sftp.root, 'archives/qemu/copy'))).toBe(false);
  });

  it('fails plainly when the source archive is missing', async () => {
    const { w, key } = await archivedWorld();
    const { rmSync } = await import('node:fs');
    rmSync(join(w.sftp.root, key));
    const done = await finished(w, (await clone(w, w.masterId, 'Copy')).id);
    expect(done).toMatchObject({ state: 'failed', error: { code: 'remote_object_missing' } });
    expect(done.recovery).not.toBeNull();
  });

  it('validates the destination name and refuses any collision, ignoring case', async () => {
    const { w } = await archivedWorld();
    for (const name of ['', 'a/b', '..', 'café', 'CON', 'x'.repeat(65), 'Win95_202601010000']) {
      const response = await cloneRequest(w, w.masterId, name);
      expect(response.statusCode, name).toBe(400);
    }
    const same = await cloneRequest(w, w.masterId, 'win98');
    expect(same.statusCode).toBe(409);
    expect(await errorCode(same)).toBe('vm_already_registered');
    const existing = await cloneRequest(w, w.masterId, 'OTHER');
    expect(existing.statusCode).toBe(409);
    expect(await errorCode(existing)).toBe('vm_already_registered');
    expect(await rows(w, "SELECT 1 FROM registration_operations WHERE mode = 'clone'")).toEqual([]);
  });

  it('queues clones beyond the server’s limit, reserves their names, and cancels one that waits', async () => {
    // No slot at all: every clone waits.
    const { w } = await archivedWorld({ transfers: { maxConcurrent: 0 } });
    const operation = await clone(w, w.masterId, 'Copy');
    expect(operation.state).toBe('queued');
    // The name is reserved, ignoring case, for as long as it runs.
    await expect(
      w.context.pool.execute(
        `INSERT INTO registration_operations
           (id, agent_id, repository_id, emulator_type, vm_name, mode, version_id, archive_key)
         VALUES (?, ?, ?, 'qemu', 'COPY', 'copy', ?, 'archives/qemu/copy/x.zip')`,
        [randomUUID(), w.paired.agentId, w.repository.id, randomUUID()],
      ),
    ).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
    // Another clone can be queued alongside: the server is not one agent with one slot.
    const second = await clone(w, w.masterId, 'Copy2');
    expect(second.state).toBe('queued');
    // Its source version cannot be deleted meanwhile.
    const refused = await w.admin.request({
      method: 'POST',
      url: `/admin/vms/qemu/Win95/versions/${w.masterId}/deletion`,
      payload: { requestId: randomUUID(), versionId: w.masterId },
    });
    expect(refused.statusCode, refused.body).toBe(409);

    const cancelled = await w.admin.request({
      method: 'POST',
      url: `/admin/registrations/${operation.id}/cancel`,
    });
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(cancelled.json<RegistrationOperation>().state).toBe('cancelled');
    expect(await rows(w, "SELECT 1 FROM virtual_machines WHERE vm_name = 'Copy'")).toEqual([]);
  });

  it('returns the same clone for a repeated request, and refuses the ID for anything else', async () => {
    const { w } = await archivedWorld({ transfers: { maxConcurrent: 0 } });
    const requestId = randomUUID();
    const first = await clone(w, w.masterId, 'Copy', { requestId });
    const again = await cloneRequest(w, w.masterId, 'Copy', { requestId });
    expect(again.statusCode).toBe(202);
    expect(again.json<{ id: string }>().id).toBe(first.id);
    const other = await cloneRequest(w, w.masterId, 'Elsewhere', { requestId });
    expect(other.statusCode).toBe(409);
    expect(await errorCode(other)).toBe('request_id_reused');
  });

  it('ignores an agent named by a browser of the previous release', async () => {
    const { w } = await archivedWorld();
    const operation = await clone(w, w.masterId, 'Copy', { agentId: w.paired.agentId });
    expect(operation.agentId).toBeNull();
    expect((await finished(w, operation.id)).state).toBe('succeeded');
  });

  it(
    'after a restart, runs an interrupted clone again, and gives up on one interrupted too often',
    { timeout: 90_000 },
    async () => {
      const { w, zip } = await archivedWorld({ transfers: { maxConcurrent: 0 } });
      const retried = await clone(w, w.masterId, 'Retried');
      const abandoned = await clone(w, w.masterId, 'Abandoned');
      await w.context.pool.execute(
        "UPDATE registration_operations SET state = 'uploading', server_attempts = 1 WHERE id = ?",
        [retried.id],
      );
      await w.context.pool.execute(
        "UPDATE registration_operations SET state = 'archiving', server_attempts = 3 WHERE id = ?",
        [abandoned.id],
      );
      // A new server process over the same database, staging and repository.
      const { accessFor } = await import('./server-world.js');
      const { DEFAULT_TRANSFER_POLICY } = await import('../src/transfers/policy.js');
      const restarted = await w.context.buildAnother({
        repositoryAccess: accessFor(w.sftp),
        // This one has slots.
        transfers: { ...DEFAULT_TRANSFER_POLICY, stagingPath: join(w.sftp.directory, 'staging') },
      });
      await restarted.ready();
      expect(await finished(w, abandoned.id)).toMatchObject({
        state: 'failed',
        error: { code: 'server_restarted' },
      });
      const done = await finished(w, retried.id);
      expect(done.state, JSON.stringify(done.error)).toBe('succeeded');
      expect(done.archive?.sizeBytes).toBeGreaterThan(zip.length - 100);
    },
  );

  it('stays usable after its source VM and every version of it are gone', async () => {
    const { w } = await archivedWorld();
    const operation = await clone(w, w.masterId, 'Copy');
    expect((await finished(w, operation.id)).state).toBe('succeeded');
    await w.context.pool.execute("DELETE FROM agent_vm_state WHERE vm_name = 'Win95'");
    await w.context.pool.execute("DELETE FROM registration_operations WHERE vm_name = 'Win95'");
    await w.context.pool.execute("DELETE FROM vm_versions WHERE vm_name = 'Win95'");
    await w.context.pool.execute("DELETE FROM virtual_machines WHERE vm_name = 'Win95'");
    const vm = adminVmDetailSchema.parse((await w.admin.get('/admin/vms/qemu/Copy')).json());
    expect(vm.versionCount).toBe(1);
    expect(vm.clonedFrom).toMatchObject({ sourceVmName: 'Win95', sourceExists: false });
    const options = await w.admin.get(
      `/admin/vms/qemu/Copy/versions/${operation.versionId}/clone-options`,
    );
    expect(cloneOptionsResponseSchema.parse(options.json()).refusal).toBeNull();
  });

  it('clones a VirtualBox OVA byte for byte, and links no machine', async () => {
    const { w } = await archivedWorld();
    await insertVm(w.context.pool, { emulatorType: 'virtualbox', vmName: 'XP-Box' });
    const ova = buildTar([
      ['xp.ovf', Buffer.from('<Envelope/>')],
      ['xp-disk001.vmdk', Buffer.alloc(5000, 2)],
    ]);
    const { id: ovaId } = await w.insertVersion(ova, {
      vm: { emulatorType: 'virtualbox', vmName: 'XP-Box' },
    });
    const response = await cloneRequest(w, ovaId, 'XP-Box-Copy', {}, 'XP-Box', 'virtualbox');
    expect(response.statusCode, response.body).toBe(202);
    const operation = registrationOperationSchema.parse(response.json());
    expect(operation.archiveKey).toMatch(/^archives\/virtualbox\/xp-box-copy\/.+\.ova$/);
    const done = await finished(w, operation.id);
    expect(done.state, JSON.stringify(done.error)).toBe('succeeded');
    expect(done.archive).toMatchObject({
      format: 'ova',
      sha256: sha256(ova),
      manifestSha256: null,
    });
    expect((await readFile(join(w.sftp.root, operation.archiveKey))).equals(ova)).toBe(true);
    expect(await rows(w, "SELECT 1 FROM virtualbox_sources WHERE vm_name = 'XP-Box-Copy'")).toEqual(
      [],
    );
  });

  it('says the server does it, and lists no agents', async () => {
    const { w } = await archivedWorld();
    const options = cloneOptionsResponseSchema.parse(
      (await w.admin.get(`/admin/vms/qemu/Win95/versions/${w.masterId}/clone-options`)).json(),
    );
    expect(options).toMatchObject({ refusal: null, performedBy: 'server', agents: [] });
    expect(
      (await w.admin.get(`/admin/vms/qemu/Other/versions/${w.masterId}/clone-options`)).statusCode,
    ).toBe(404);
  });

  it('refuses to clone when the server has no repository connection of its own', async () => {
    const w = await world();
    const options = cloneOptionsResponseSchema.parse(
      (await w.admin.get(`/admin/vms/qemu/Win98/versions/${w.masterId}/clone-options`)).json(),
    );
    expect(options.refusal).toBe('server_repository_unavailable');
    const refused = await cloneRequest(w, w.masterId, 'Copy', {}, 'Win98');
    expect(refused.statusCode).toBe(409);
    expect(await errorCode(refused)).toBe('server_repository_unavailable');
  });

  it('is for administrators only', async () => {
    const w = await world();
    const anonymous = new TestClient(w.context.app);
    expect(
      (await anonymous.get(`/admin/vms/qemu/Win98/versions/${w.masterId}/clone-options`))
        .statusCode,
    ).toBe(401);
    const created = await anonymous.request({
      method: 'POST',
      url: `/admin/vms/qemu/Win98/versions/${w.masterId}/clone`,
      payload: { vmName: 'Copy', requestId: randomUUID() },
    });
    expect([401, 403]).toContain(created.statusCode);
    expect(await rows(w, "SELECT 1 FROM registration_operations WHERE mode = 'clone'")).toEqual([]);
  });
});
