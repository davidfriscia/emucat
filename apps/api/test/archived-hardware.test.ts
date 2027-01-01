import { randomUUID } from 'node:crypto';
import {
  archiveObjectKey,
  archivedHardwareResponseSchema,
  remasterPreviewSchema,
  type ArchivedHardwareResponse,
} from '@emucat/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import type { RowDataPacket } from 'mysql2/promise';
import { releases } from '../src/box86-hardware/profile.js';
import { NO_REPOSITORY_ACCESS } from '../src/repository-access/ssh.js';
import { reserveMigration } from '../src/workspaces/version-migration.js';
import { vmZip64 } from './archive-sources.js';
import { insertVm, TestClient } from './browser-app.js';
import { closeServers, serverWorld, type ServerWorld } from './server-world.js';
import { barrier, closeWorlds } from './version-world.js';
import { envelope } from './agent-helpers.js';
import { sha256, vmZip } from './zip-builder.js';

const vm = { emulatorType: '86box', vmName: 'Archive PC' } as const;
const cfg = Buffer.from(
  '\uFEFF[Machine]\r\nmachine = p55t2p4\r\ncpu_family = pentium_p54c\r\ncpu_speed = 166666666\r\ncpu_multi = 2.5\r\nmem_size = 32768\r\n' +
    '[Sound]\r\nsndcard = sb16\r\n[Sound Blaster 16 #1]\r\nbase = 0240\r\n' +
    '[Video]\r\ngfxcard_2 = PrivateSelectorABC\r\n' +
    '[Hard disks]\r\nhdd_01_parameters = 63, 16, 1024, 0, PrivateBusXYZ\r\nhdd_01_fn = C:\\private\\disk.img\r\n',
);
const base = (id: string) =>
  `/admin/vms/86box/${encodeURIComponent(vm.vmName)}/versions/${id}/hardware`;

afterEach(async () => {
  await closeWorlds();
  await closeServers();
});

async function report(w: ServerWorld, url: string, method: 'GET' | 'POST' = 'GET') {
  const response = await w.admin.request({ method, url });
  expect(response.statusCode, response.body).toBe(200);
  expect(response.headers['cache-control']).toContain('no-store');
  return archivedHardwareResponseSchema.parse(response.json());
}

async function stored(w: ServerWorld, id: string) {
  const [rows] = await w.context.pool.execute<(RowDataPacket & { cfg_bytes: Buffer })[]>(
    'SELECT cfg_bytes, cfg_sha256 FROM archived_86box_cfg WHERE version_id = ?',
    [id],
  );
  return rows[0];
}

it('selectively acquires a ZIP64 member past 4 GiB, preserves bytes and reinterprets offline', async () => {
  const w = await serverWorld();
  await insertVm(w.context.pool, vm);
  const { zip } = vmZip64('86box', vm.vmName, [
    { name: 'disk.img', zeros: 5 * 1024 ** 3, stored: true },
    { name: '86box.cfg', data: cfg, gapBefore: 128 * 1024 },
  ]);
  const target = await w.insertVirtualVersion(
    {
      sizeBytes: zip.sizeBytes,
      mtimeMs: Date.now(),
      read: (offset, length) => zip.read(offset, length),
    },
    'a'.repeat(64),
    { vm },
  );
  const url = base(target.id);
  const anonymous = new TestClient(w.context.app);
  expect((await anonymous.get(url)).statusCode).toBe(401);
  expect((await w.admin.get(url.replace('Archive%20PC', 'Other'))).statusCode).toBe(404);
  const loaded = await report(w, `${url}?release=5.3`);
  expect(loaded.context).toEqual({ release: null, source: 'unknown' });
  expect(loaded.description).toMatchObject({ profile: 'versionMatched', release: '5.3' });
  expect(JSON.stringify(loaded)).not.toMatch(
    /PrivateSelectorABC|PrivateBusXYZ|disk\.img|cfg_bytes/,
  );
  expect(loaded.description?.sections.find(({ id }) => id === 'audio')?.groups).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        fields: expect.arrayContaining([expect.objectContaining({ value: '0x240' })]),
      }),
    ]),
  );
  expect((await stored(w, target.id))?.cfg_bytes).toEqual(cfg);
  expect(w.sftp.stats.bytesRead).toBeLessThan(100_000);
  expect(w.sftp.stats.reads.every(([offset]) => offset > 5 * 1024 ** 3)).toBe(true);
  expect(w.sftp.handshakes()).toHaveLength(1);

  w.agent.close();
  await w.sftp.close();
  for (const release of Object.keys(releases)) {
    const offline = await report(w, `${url}?release=${release}`);
    expect(offline.description).toMatchObject({ release, profile: 'versionMatched' });
    expect(offline.issue).toBeNull();
  }
  expect((await report(w, url)).description).toMatchObject({
    profile: 'unknown',
    level: 'declared',
  });
  expect((await w.admin.get(`${url}?release=7.0`)).statusCode).toBe(400);
  expect(await report(w, `${url}/refresh?release=5.3`, 'POST')).toMatchObject({
    issue: 'repository_unavailable',
    description: { release: '5.3', profile: 'versionMatched' },
    acquiredAt: loaded.acquiredAt,
  });
});

it('reports missing, oversized and invalid text independently of the archive and never replaces different bytes', async () => {
  const w = await serverWorld();
  await insertVm(w.context.pool, vm);
  const master = await w.insertVersion(vmZip('86box', vm.vmName, { '86box.cfg': cfg }).zip, { vm });
  const original = await report(w, `${base(master.id)}?release=5.3`);
  w.sftp.resetStats();
  const refreshed = await report(w, `${base(master.id)}/refresh?release=5.3`, 'POST');
  expect(refreshed).toMatchObject({ issue: null, description: original.description });
  expect(w.sftp.stats.bytesRead).toBeGreaterThan(0);
  const changed = Buffer.from(cfg);
  changed[changed.indexOf('32768')] = '2'.charCodeAt(0);
  await w.put(master.key, vmZip('86box', vm.vmName, { '86box.cfg': changed }).zip);
  expect(await report(w, `${base(master.id)}/refresh?release=5.3`, 'POST')).toMatchObject({
    issue: 'archive_integrity',
    acquiredAt: refreshed.acquiredAt,
    description: original.description,
  });
  expect((await stored(w, master.id))?.cfg_bytes).toEqual(cfg);

  for (const [name, files, issue] of [
    ['Missing PC', { 'readme.txt': Buffer.from('nothing') }, 'cfg_missing'],
    ['Oversized PC', { '86box.cfg': Buffer.alloc(1024 * 1024 + 1) }, 'cfg_too_large'],
    ['Legacy text PC', { '86box.cfg': Buffer.from([255, 254, 0, 0]) }, 'not_interpretable'],
  ] as const) {
    const other = { emulatorType: '86box', vmName: name } as const;
    await insertVm(w.context.pool, other);
    const version = await w.insertVersion(vmZip('86box', name, files).zip, { vm: other });
    const result = await report(
      w,
      `/admin/vms/86box/${encodeURIComponent(name)}/versions/${version.id}/hardware`,
    );
    expect(result).toMatchObject({ issue, description: null });
    expect(Boolean(await stored(w, version.id))).toBe(issue === 'not_interpretable');
  }
});

it('cannot resurrect metadata when a version is deleted during positioned reads', async () => {
  const w = await serverWorld({ capabilities: { deleteArchives: true } });
  await insertVm(w.context.pool, vm);
  const data = vmZip('86box', vm.vmName, { '86box.cfg': cfg }).zip;
  const master = await w.insertVersion(data, { vm });
  const snapshot = await w.insertVersion(data, {
    vm,
    kind: 'snapshot',
    parentVersionId: master.id,
    snapshotName: 'Archive PC_202701011200',
  });
  const before = await report(w, base(snapshot.id));
  expect(before.acquiredAt).not.toBeNull();
  const resume = w.sftp.holdReads();
  try {
    const refresh = w.admin.request({ method: 'POST', url: `${base(snapshot.id)}/refresh` });
    await vi.waitFor(() => expect(w.sftp.heldReads()).toBeGreaterThan(0));
    const deletion = await w.admin.request({
      method: 'POST',
      url: base(snapshot.id).replace('/hardware', '/deletion'),
      payload: { requestId: randomUUID(), versionId: snapshot.id },
    });
    expect(deletion.statusCode, deletion.body).toBe(202);
    const sent = await w.agent.next('server.archive_delete');
    w.agent.send(
      envelope('agent.archive_delete_result', {
        operationId: sent.payload.operationId,
        versionId: snapshot.id,
        outcome: 'deleted',
        code: null,
        message: null,
      }),
    );
    await barrier(w.agent);
    expect(await stored(w, snapshot.id)).toBeUndefined();
    resume();
    expect((await refresh).statusCode).toBe(404);
    expect(await stored(w, snapshot.id)).toBeUndefined();
  } finally {
    resume();
  }
});

it.each([
  ['copy', true],
  ['transfer', true],
  ['copy', false],
] as const)(
  'does not couple a %s registration acknowledgement to capture (backend access: %s)',
  async (mode, available) => {
    const w = await serverWorld({
      overrides: available ? {} : { repositoryAccess: NO_REPOSITORY_ACCESS },
    });
    const id = randomUUID();
    const versionId = randomUUID();
    const key = archiveObjectKey(vm, versionId);
    const { zip, manifestSha256 } = vmZip('86box', vm.vmName, { '86box.cfg': cfg });
    await w.put(key, zip);
    await w.context.pool.execute(
      `INSERT INTO registration_operations
     (id, agent_id, repository_id, emulator_type, vm_name, version_id, archive_key, mode, state)
     VALUES (?, ?, ?, '86box', ?, ?, ?, ?, 'archiving')`,
      [id, w.paired.agentId, w.repository.id, vm.vmName, versionId, key, mode],
    );
    const releaseRead = available ? w.sftp.holdReads() : () => undefined;
    try {
      w.agent.send(
        envelope('agent.registration_result', {
          operationId: id,
          versionId,
          archiveKey: key,
          archiveSizeBytes: zip.length,
          archiveSha256: sha256(zip),
          manifestVersion: 1,
          manifestSha256,
          fileCount: 1,
          totalUncompressedBytes: cfg.length,
        }),
      );
      const ack = await w.agent.next('server.registration_ack');
      expect(ack.payload).toMatchObject({
        outcome: 'committed',
        versionId,
        removeLocal: mode === 'transfer',
      });
    } finally {
      releaseRead();
    }
    if (available) {
      await vi.waitFor(async () => expect((await stored(w, versionId))?.cfg_bytes).toEqual(cfg));
    } else {
      expect(await report(w, base(versionId))).toMatchObject({
        issue: 'repository_unavailable',
        description: null,
      } satisfies Partial<ArchivedHardwareResponse>);
    }
  },
  20_000,
);

it('captures new snapshots and local remasters, but keeps the snapshot capture on promotion', async () => {
  const w = await serverWorld({ capabilities: { deleteArchives: true } });
  await insertVm(w.context.pool, vm);
  const { pool } = w.context;
  const packageId = 'c'.repeat(64);
  await pool.execute(
    `INSERT INTO emulator_packages
      (package_id, emulator_version, repository_id, variant, archive_sha256,
       archive_size_bytes, expanded_size_bytes, file_count, state, verification, verified_at)
     VALUES (?, '5.3', ?, 'Release', ?, 100, 200, 2, 'ready', 'verified', UTC_TIMESTAMP(3))`,
    [packageId, w.repository.id, 'd'.repeat(64)],
  );
  await pool.execute(
    "UPDATE virtual_machines SET emulator_package_id = ? WHERE emulator_type = '86box' AND vm_name = ?",
    [packageId, vm.vmName],
  );
  const master = await w.insertVersion(vmZip('86box', vm.vmName, { '86box.cfg': cfg }).zip, { vm });
  const old = await report(w, base(master.id));
  expect(old.context).toEqual({ release: '5.3', source: 'current_package' });
  const vmPath = `/admin/vms/86box/${encodeURIComponent(vm.vmName)}`;
  await pool.execute(
    `INSERT INTO agent_vm_state
      (agent_id, emulator_type, vm_name, local_source_version_id, execution_state, content_status,
       last_verified_at, last_verified_sha256)
     VALUES (?, '86box', ?, ?, 'idle', 'verified', UTC_TIMESTAMP(3), ?)`,
    [w.paired.agentId, vm.vmName, master.id, sha256(cfg)],
  );

  const snap = await w.admin.request({
    method: 'POST',
    url: `${vmPath}/snapshots`,
    payload: { agentId: w.paired.agentId, parentVersionId: master.id, requestId: randomUUID() },
  });
  expect(snap.statusCode, snap.body).toBe(202);
  const snapped = (await w.agent.next('server.registration_request')).payload;
  const snapshotCfg = Buffer.from('[Machine]\nmachine = ibmps2_m55sx\nmem_size = 2048\n');
  await commitArchive(w, snapped, snapshotCfg, true);
  await vi.waitFor(async () =>
    expect((await stored(w, snapped.versionId))?.cfg_bytes).toEqual(snapshotCfg),
  );
  const acquired = await report(w, base(snapped.versionId));
  expect(acquired.context).toEqual({ release: '5.3', source: 'publication' });

  const promoteUrl = `${vmPath}/versions/${snapped.versionId}/promotion`;
  const promotion = remasterPreviewSchema.parse((await w.admin.get(promoteUrl)).json());
  w.sftp.resetStats();
  const promoted = await w.admin.request({
    method: 'POST',
    url: promoteUrl,
    payload: {
      requestId: randomUUID(),
      expectedRevision: promotion.revision,
      acknowledgeLineageConflicts: true,
    },
  });
  expect(promoted.statusCode, promoted.body).toBe(202);
  expect(await report(w, base(snapped.versionId))).toEqual(acquired);
  expect(w.sftp.stats.bytesRead).toBe(0);
  const obsolete = (await w.agent.next('server.archive_delete')).payload;
  w.agent.send(
    envelope('agent.archive_delete_result', {
      operationId: obsolete.operationId,
      versionId: master.id,
      outcome: 'deleted',
      code: null,
      message: null,
    }),
  );
  await barrier(w.agent);
  expect(await stored(w, master.id)).toBeUndefined();

  const remasterUrl = `${vmPath}/remaster/local`;
  const preview = remasterPreviewSchema.parse(
    (await w.admin.get(`${remasterUrl}?agentId=${w.paired.agentId}`)).json(),
  );
  const created = await w.admin.request({
    method: 'POST',
    url: remasterUrl,
    payload: {
      agentId: w.paired.agentId,
      confirmVmName: vm.vmName,
      requestId: randomUUID(),
      expectedRevision: preview.revision,
    },
  });
  expect(created.statusCode, created.body).toBe(202);
  const replacement = (await w.agent.next('server.registration_request')).payload;
  await commitArchive(w, replacement, cfg, true);
  await vi.waitFor(async () =>
    expect((await stored(w, replacement.versionId))?.cfg_bytes).toEqual(cfg),
  );
  expect((await report(w, base(replacement.versionId))).context).toEqual({
    release: '5.3',
    source: 'publication',
  });
}, 50_000);

async function commitArchive(
  w: ServerWorld,
  request: { operationId: string; versionId: string; archiveKey: string },
  bytes: Buffer,
  cleanup: boolean,
) {
  const { zip, manifestSha256 } = vmZip('86box', vm.vmName, { '86box.cfg': bytes });
  await w.put(request.archiveKey, zip);
  const { operationId, versionId, archiveKey } = request;
  w.agent.send(
    envelope('agent.registration_result', {
      operationId,
      versionId,
      archiveKey,
      archiveSizeBytes: zip.length,
      archiveSha256: sha256(zip),
      manifestVersion: 1,
      manifestSha256,
      fileCount: 1,
      totalUncompressedBytes: bytes.length,
    }),
  );
  expect((await w.agent.next('server.registration_ack')).payload).toMatchObject({
    outcome: 'committed',
    versionId,
  });
  if (!cleanup) return;
  w.agent.send(
    envelope('agent.registration_cleanup', {
      operationId,
      versionId,
      localCopy: 'preserved',
      code: null,
      message: null,
    }),
  );
  expect((await w.agent.next('server.registration_ack')).payload.outcome).toBe('closed');
}

it('keeps recorded release after a binding-only change and captures a new Apply master with its target release', async () => {
  const w = await serverWorld();
  await insertVm(w.context.pool, vm);
  const { pool } = w.context;
  const [users] = await pool.execute<RowDataPacket[]>("SELECT id FROM users WHERE role = 'admin'");
  const user = users[0]?.id as string;
  const packages = ['c'.repeat(64), 'd'.repeat(64), 'e'.repeat(64)] as const;
  for (const [index, release] of ['5.3', '6.0', '7.0-beta'].entries()) {
    await pool.execute(
      `INSERT INTO emulator_packages
        (package_id, emulator_version, repository_id, variant, archive_sha256,
         archive_size_bytes, expanded_size_bytes, file_count, state, verification, verified_at)
       VALUES (?, ?, ?, 'Release', ?, 100, 200, 2, 'ready', 'verified', UTC_TIMESTAMP(3))`,
      [packages[index]!, release, w.repository.id, 'f'.repeat(64)],
    );
  }
  await pool.execute(
    "UPDATE virtual_machines SET emulator_package_id = ? WHERE emulator_type = '86box' AND vm_name = ?",
    [packages[0], vm.vmName],
  );
  const { zip } = vmZip('86box', vm.vmName, { '86box.cfg': cfg });
  const master = await w.insertVersion(zip, { vm });
  await pool.execute("UPDATE vm_versions SET published_86box_release = '5.3' WHERE id = ?", [
    master.id,
  ]);
  const old = await report(w, base(master.id));
  const stageStoppedTest = async (source: string, target: string) => {
    const workspace = randomUUID();
    const session = randomUUID();
    await pool.execute(
      `INSERT INTO vm_workspaces
        (id, agent_id, requested_by_user_id, emulator_type, vm_name, base_version_id,
         source_version_id, purpose, state, dry_run_package_id, dry_run_source_package_id,
         dry_run_archive_sha256, dry_run_master_id, dry_run_master_attested)
       VALUES (?, ?, ?, '86box', ?, ?, ?, 'dry_run', 'held', ?, ?, ?, ?, TRUE)`,
      [
        workspace,
        w.paired.agentId,
        user,
        vm.vmName,
        master.id,
        master.id,
        target,
        source,
        sha256(zip),
        master.id,
      ],
    );
    await pool.execute(
      `INSERT INTO vm_sessions
        (id, agent_id, request_id, emulator_type, vm_name, mode, execution_state, source_version_id,
         workspace_id, emulator_package_id, dry_run, started_at, ended_at)
       VALUES (?, ?, ?, '86box', ?, 'remote_volatile', 'stopped', ?, ?, ?, TRUE, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
      [session, w.paired.agentId, randomUUID(), vm.vmName, master.id, workspace, target],
    );
    await pool.execute('UPDATE vm_workspaces SET session_id = ? WHERE id = ?', [
      session,
      workspace,
    ]);
    return workspace;
  };
  const change = await stageStoppedTest(packages[0]!, packages[1]!);
  w.sftp.resetStats();
  expect(await reserveMigration(pool, change, randomUUID(), 'change', user, () => true)).toBeNull();
  expect(await report(w, base(master.id))).toEqual(old);
  expect(w.sftp.stats.bytesRead).toBe(0);
  await pool.execute(
    "UPDATE vm_workspaces SET state = 'discarded', finished_at = UTC_TIMESTAMP(3) WHERE id = ?",
    [change],
  );

  const apply = await stageStoppedTest(packages[1]!, packages[2]!);
  const reservation = await reserveMigration(pool, apply, randomUUID(), 'apply', user, () => true);
  if (!reservation) throw new Error('Expected an Apply publication reservation.');
  const [[operation]] = await pool.execute<RowDataPacket[]>(
    'SELECT id, version_id, archive_key FROM registration_operations WHERE id = ?',
    [reservation.operationId],
  );
  const versionId = operation?.version_id as string;
  const testedCfg = Buffer.from('[Machine]\nmachine = ibmps2_m55sx\nmem_size = 2048\n');
  await commitArchive(
    w,
    {
      operationId: operation?.id as string,
      versionId,
      archiveKey: operation?.archive_key as string,
    },
    testedCfg,
    false,
  );
  await vi.waitFor(async () => expect((await stored(w, versionId))?.cfg_bytes).toEqual(testedCfg));
  expect((await report(w, base(versionId))).context).toEqual({
    release: '7.0-beta',
    source: 'publication',
  });
  expect((await stored(w, master.id))?.cfg_bytes).toEqual(cfg);
}, 50_000);
