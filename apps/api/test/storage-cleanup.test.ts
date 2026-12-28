/**
 * Storage cleanup (decision 0041) through the real API, on a real database, over a real WebSocket:
 * removing one agent's persistent copy of a VM, and permanently deleting a leaf snapshot. The agent is a
 * script, so that every answer a real agent could give, repeat, lose or get wrong can be arranged.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  archiveObjectKey,
  executionOptionsResponseSchema,
  localCopyRemovalSchema,
  localCopyRemovePayloadSchema,
  PROTOCOL_VERSION,
  restoreOptionsResponseSchema,
  versionDeletionSchema,
  vmDeletionStatusSchema,
  type LocalCopyRemoval,
  type LocalCopyRemovePayload,
  type VersionDeletion,
} from '@emucat/contracts';
import type { RowDataPacket } from 'mysql2/promise';
import { afterEach, describe, expect, it } from 'vitest';
import { readVmDeletionInventory } from '../src/cleanup/vm-deletion-inventory.js';
import { LocalCopyRemovalCoordinator } from '../src/cleanup/local-removals.js';
import { purgeNativeVmDeletion } from '../src/cleanup/vm-deletion-purge.js';
import { cleanVmServerMedia as cleanNativeVmServerMedia } from '../src/cleanup/vm-deletion-server-media.js';
import {
  reserveNativeVmDeletion,
  retireVmDeletionCopy,
  stageNativeVmArchives,
} from '../src/cleanup/vm-deletion-reservations.js';
import { withTransaction } from '../src/db/pool.js';
import { deleteCreatedBrowserVm } from '../src/browser-workbench/vm-creator.js';
import { insertMedia, insertVm, TestClient } from './browser-app.js';
import { BROWSER_FIXTURE_NAME, seedBrowserVm } from './browser-vm-fixture.js';
import { envelope, pairAgent, TestAgent, waitFor, wsUrl } from './agent-helpers.js';
import {
  barrier,
  closeWorlds,
  complete,
  errorCode,
  restoreVersion,
  resync,
  snapshot,
  snapshotRequest,
  tree,
  world,
  type Capabilities,
  type World,
} from './version-world.js';

afterEach(closeWorlds);

const CLEANUP: Capabilities = { removeLocal: true, deleteArchives: true };

describe('whole VM deletion inventory and reservation', () => {
  it('records exact archive and Gallery identities and retains offline Agent copies in the inventory', async () => {
    const w = await world();
    const vm = { emulatorType: 'qemu', vmName: 'Win98' } as const;
    const screenshot = await insertMedia(w.context, vm);
    w.agent.close();
    const inventory = await withTransaction(w.context.pool, (db) =>
      readVmDeletionInventory(db, {
        ...vm,
        vmName: 'win98',
      }),
    );
    expect(inventory).toMatchObject({
      vm,
      kind: 'native',
      archives: [
        {
          versionId: w.masterId,
          repositoryId: w.repository.id,
          key: archiveObjectKey(vm, w.masterId),
        },
      ],
      copies: [{ agentId: w.paired.agentId, expectedVersionId: w.masterId }],
      mediaCandidates: [screenshot.jpegKey, screenshot.thumbnailKey].sort(),
    });
    expect(await stateRow(w)).toMatchObject({ local_source_version_id: w.masterId });
  });
  it('records one immutable manifest and hides the VM and Gallery without removing bytes', async () => {
    const w = await world();
    const pool = w.context.pool;
    const vm = { emulatorType: 'qemu', vmName: 'Win98' } as const;
    const [users] = await pool.execute<RowDataPacket[]>(
      "SELECT id FROM users WHERE role = 'admin' LIMIT 1",
    );
    const owner = users[0]?.id as string;
    const requestId = randomUUID();
    await pool.execute(
      "UPDATE virtual_machines SET visibility='public' WHERE emulator_type='qemu' AND vm_name='Win98'",
    );
    const media = await insertMedia(w.context, vm);
    const anonymous = new TestClient(w.context.app);
    expect((await anonymous.get('/catalog/vms/qemu/Win98')).statusCode).toBe(200);
    const reserved = await reserveNativeVmDeletion(pool, vm, requestId, owner);
    expect(reserved.state).toBe('reserved');
    expect(
      await reserveNativeVmDeletion(pool, { ...vm, vmName: 'win98' }, requestId, owner),
    ).toEqual(reserved);
    const [stored] = await pool.execute<RowDataPacket[]>(
      'SELECT manifest FROM vm_deletion_reservations WHERE id=?',
      [reserved.id],
    );
    const manifest: unknown =
      typeof stored[0]?.manifest === 'string'
        ? JSON.parse(stored[0].manifest)
        : stored[0]?.manifest;
    expect(manifest).toMatchObject({
      vm,
      copies: [{ agentId: w.paired.agentId }],
      archives: [{ versionId: w.masterId }],
    });
    expect(await stateRow(w)).toMatchObject({ local_source_version_id: w.masterId });
    expect((await anonymous.get('/catalog/vms/qemu/Win98')).statusCode).toBe(404);
    expect((await anonymous.get(`/catalog/media/${media.id}/full`)).statusCode).toBe(404);
    expect((await w.admin.get(`/admin/vms/qemu/Win98/media/${media.id}/original`)).statusCode).toBe(
      404,
    );
    const watcher = await w.context.app.inject({
      url: '/api/v1/agent/media/vms',
      headers: {
        authorization: `Bearer ${w.paired.credential}`,
        'x-emucat-protocol-version': String(PROTOCOL_VERSION),
      },
    });
    expect(watcher.statusCode, watcher.body).toBe(200);
    expect(watcher.json()).toMatchObject({ vms: [] });
    expect((await w.admin.get('/admin/vms/qemu/Win98')).statusCode).toBe(404);
    expect((await w.admin.get('/admin/vms/qemu/Win98/notes')).statusCode).toBe(404);
    expect((await w.admin.get('/admin/vms/qemu/Other')).statusCode).toBe(200);
    await expect(
      pool.execute('DELETE FROM vm_deletion_reservations WHERE id=?', [reserved.id]),
    ).rejects.toThrow('must be retained');
  });

  it('does not reopen a terminal session or allow new writes after the deletion fence', async () => {
    const w = await world();
    const pool = w.context.pool;
    const [users] = await pool.execute<RowDataPacket[]>(
      "SELECT id FROM users WHERE role = 'admin' LIMIT 1",
    );
    const owner = users[0]?.id as string;
    const sessionId = randomUUID();
    await pool.execute(
      `INSERT INTO vm_sessions
           (id, agent_id, request_id, emulator_type, vm_name, mode, execution_state, ended_at)
           VALUES (?, ?, ?, 'qemu', 'Win98', 'local', 'stopped', UTC_TIMESTAMP(3))`,
      [sessionId, w.paired.agentId, randomUUID()],
    );
    await reserveNativeVmDeletion(
      pool,
      { emulatorType: 'qemu', vmName: 'Win98' },
      randomUUID(),
      owner,
    );
    expect((await w.admin.get(`/admin/sessions/${sessionId}`)).statusCode).toBe(404);
    const listing = await w.admin.get('/admin/sessions?vmName=Win98');
    expect(listing.statusCode, listing.body).toBe(200);
    expect(listing.json()).toMatchObject({ sessions: [] });
    await expect(
      pool.execute("UPDATE vm_sessions SET execution_state='running', ended_at=NULL WHERE id=?", [
        sessionId,
      ]),
    ).rejects.toMatchObject({ errno: 30053 });
    const launch = await w.admin.request({
      method: 'POST',
      url: '/admin/sessions',
      payload: {
        agentId: w.paired.agentId,
        emulatorType: 'qemu',
        vmName: 'Win98',
        mode: 'local',
        requestId: randomUUID(),
      },
    });

    expect(launch.statusCode, launch.body).toBe(409);
    expect(await errorCode(launch)).toBe('vm_deleting');
    await expect(
      pool.execute(
        "UPDATE virtual_machines SET display_name='changed' WHERE emulator_type='qemu' AND vm_name='Win98'",
      ),
    ).rejects.toMatchObject({ errno: 30053 });
    await expect(
      pool.execute(
        "UPDATE agent_vm_state SET local_source_version_id = NULL WHERE emulator_type = 'qemu' AND vm_name = 'Win98'",
      ),
    ).rejects.toMatchObject({ errno: 30053 });
  });

  it('retains offline copies, waits for strict capability, and distinguishes leftovers from removal', async () => {
    const w = await cleanupWorld();
    const { pool } = w.context;
    const vm = { emulatorType: 'qemu', vmName: 'Win98' } as const;
    const second = await pairAgent(w.context.app, w.admin);
    const secondAgent = await TestAgent.connect(wsUrl(w.context.app), second.credential);
    await secondAgent.hello();
    await pool.execute(
      `INSERT INTO agent_vm_state (agent_id, emulator_type, vm_name, local_source_version_id, execution_state)
       VALUES (?, 'qemu', 'Win98', ?, 'idle')`,
      [second.agentId, w.masterId],
    );
    const [users] = await pool.execute<RowDataPacket[]>(
      "SELECT id FROM users WHERE role = 'admin' LIMIT 1",
    );
    w.agent.close();
    const reserved = await reserveNativeVmDeletion(pool, vm, randomUUID(), users[0]?.id as string);
    const readTask = async () => {
      const [rows] = await pool.execute<RowDataPacket[]>(
        `SELECT t.expected_version_id, t.removal_id, op.state, op.cleanup_pending, d.state AS reservation_state
           FROM vm_deletion_local_tasks t
           JOIN vm_deletion_reservations d ON d.id = t.reservation_id
           LEFT JOIN local_copy_removals op ON op.id = t.removal_id
           WHERE t.reservation_id = ? AND t.agent_id = ?`,
        [reserved.id, w.paired.agentId],
      );
      return rows[0];
    };
    await resync(
      { ...w, agent: secondAgent, paired: second },
      {
        ...CLEANUP,
        removeProvenLocal: true,
      },
    );
    const secondCommand = (await secondAgent.next('server.local_copy_remove')).payload;
    secondAgent.send(removed(secondCommand.operationId));
    await secondAgent.next('server.local_copy_remove_ack');
    const associated = await w.admin.request({
      method: 'PUT',
      url: `/admin/repositories/${w.repository.id}/agents/${second.agentId}`,
    });
    expect(associated.statusCode, associated.body).toBe(200);
    await stageNativeVmArchives(pool, vm, reserved.id);
    const archive = await secondAgent.next('server.archive_delete');
    secondAgent.send(archiveResult(archive, 'deleted'));
    await barrier(secondAgent);
    expect((await w.admin.get(`/admin/vm-deletions/${reserved.id}`)).json()).toMatchObject({
      pendingArchives: 0,
      state: 'deleting',
    });
    expect(await readTask()).toMatchObject({ expected_version_id: w.masterId, removal_id: null });
    w.agent = await TestAgent.connect(wsUrl(w.context.app), w.paired.credential);
    await w.agent.hello();
    await resync(w, CLEANUP);
    await nothing(w.agent, 'server.local_copy_remove');
    expect(await readTask()).toMatchObject({ removal_id: null });

    await resync(w, { ...CLEANUP, removeProvenLocal: true });
    const { payload } = await w.agent.next('server.local_copy_remove');
    expect(payload).toMatchObject({
      emulatorType: 'qemu',
      vmName: 'Win98',
      expectedVersionId: w.masterId,
      discardLocalChanges: true,
      requireProvenLineage: true,
    });
    w.agent.send(removed(payload.operationId, { cleanupPending: true }));
    await w.agent.next('server.local_copy_remove_ack');
    expect(await readTask()).toMatchObject({
      removal_id: payload.operationId,
      state: 'succeeded',
      cleanup_pending: 1,
    });
    w.agent.send(removed(payload.operationId));
    await w.agent.next('server.local_copy_remove_ack');
    expect(await readTask()).toMatchObject({
      cleanup_pending: 0,
      reservation_state: 'deleting',
    });
  });

  it('does not dispatch cleanup for a copy without a proven version', async () => {
    const w = await cleanupWorld({ ...CLEANUP, removeProvenLocal: true });
    const { pool } = w.context;
    await pool.execute('UPDATE agent_vm_state SET local_source_version_id = NULL');
    const [users] = await pool.execute<RowDataPacket[]>(
      "SELECT id FROM users WHERE role = 'admin' LIMIT 1",
    );
    const reserved = await reserveNativeVmDeletion(
      pool,
      { emulatorType: 'qemu', vmName: 'Win98' },
      randomUUID(),
      users[0]?.id as string,
    );
    await resync(w, { ...CLEANUP, removeProvenLocal: true });
    await nothing(w.agent, 'server.local_copy_remove');
    const [tasks] = await pool.execute<RowDataPacket[]>(
      'SELECT expected_version_id, removal_id FROM vm_deletion_local_tasks WHERE reservation_id = ?',
      [reserved.id],
    );
    expect(tasks).toEqual([{ expected_version_id: null, removal_id: null }]);
  });

  it('requests only media cleanup from a former copy holder', async () => {
    const w = await cleanupWorld();
    const { pool } = w.context;
    const old = await requestRemoval(w);
    await w.agent.next('server.local_copy_remove');
    w.agent.send(removed(old.id));
    await w.agent.next('server.local_copy_remove_ack');
    await barrier(w.agent);
    expect(await stateRow(w)).toBeUndefined();
    const [users] = await pool.execute<RowDataPacket[]>(
      "SELECT id FROM users WHERE role = 'admin' LIMIT 1",
    );
    const vm = { emulatorType: 'qemu', vmName: 'Win98' } as const;
    const sessionId = await insertSession(w);
    await pool.execute(
      "UPDATE vm_sessions SET execution_state = 'stopped', ended_at = UTC_TIMESTAMP(3) WHERE id = ?",
      [sessionId],
    );
    const captureId = randomUUID();
    await pool.execute(
      `INSERT INTO qemu_captures (id, request_id, session_id, agent_id, emulator_type, vm_name, mode, state)
       VALUES (?, ?, ?, ?, 'qemu', 'Win98', 'local', 'completed')`,
      [captureId, randomUUID(), sessionId, w.paired.agentId],
    );
    const reserved = await reserveNativeVmDeletion(pool, vm, randomUUID(), users[0]?.id as string);
    await stageNativeVmArchives(pool, vm, reserved.id);
    await resync(w, { ...CLEANUP, removeProvenLocal: true });
    const { payload } = await w.agent.next('server.local_copy_remove');
    expect(payload).toMatchObject({
      mediaOnly: true,
      requireProvenLineage: true,
      expectedVersionId: null,
      captureIds: [captureId],
    });
    w.agent.send(removed(payload.operationId, { localDirectory: null }));
    await w.agent.next('server.local_copy_remove_ack');
    await stageNativeVmArchives(pool, vm, reserved.id);
    expect(await stateRow(w)).toBeUndefined();
  });

  it('requires a version-bound discard receipt rather than a missing workspace listing', async () => {
    const w = await cleanupWorld();
    const { pool } = w.context;
    const vm = { emulatorType: 'qemu', vmName: 'Win98' } as const;
    const workspaceId = randomUUID();
    await pool.execute(
      `INSERT INTO vm_workspaces
        (id, agent_id, emulator_type, vm_name, base_version_id, source_version_id, state, purpose)
       VALUES (?, ?, 'qemu', 'Win98', ?, ?, 'ready', 'manual')`,
      [workspaceId, w.paired.agentId, w.masterId, w.masterId],
    );
    const [users] = await pool.execute<RowDataPacket[]>(
      "SELECT id FROM users WHERE role = 'admin' LIMIT 1",
    );
    const deletion = await reserveNativeVmDeletion(pool, vm, randomUUID(), users[0]?.id as string);
    await resync(w, CLEANUP);
    await nothing(w.agent, 'server.workspace_discard');
    const checkState = async (state: string) => {
      const [rows] = await pool.execute<RowDataPacket[]>(
        'SELECT state FROM vm_workspaces WHERE id = ?',
        [workspaceId],
      );
      expect(rows[0]?.state).toBe(state);
    };
    await checkState('discarding');
    await stageNativeVmArchives(pool, vm, deletion.id);
    await resync(w, { ...CLEANUP, removeProvenWorkspace: true });
    const command = (await w.agent.next('server.workspace_discard')).payload;
    expect(command).toMatchObject({ workspaceId, expectedVersionId: w.masterId, ...vm });

    for (const expectedVersionId of [undefined, randomUUID(), w.masterId]) {
      w.agent.send(
        envelope('agent.workspace_discard_result', {
          workspaceId,
          removed: true,
          code: null,
          message: null,
          ...(expectedVersionId ? { expectedVersionId } : {}),
        }),
      );
      await barrier(w.agent);
      await checkState(expectedVersionId === w.masterId ? 'discarded' : 'discarding');
    }
  });

  it('allows retry after a pre-move refusal but not after an unconfirmed move', async () => {
    const w = await cleanupWorld({ ...CLEANUP, removeProvenLocal: true });
    const { pool, app } = w.context;
    const agentId = w.paired.agentId;
    const [users] = await pool.execute<RowDataPacket[]>(
      "SELECT id FROM users WHERE role = 'admin' LIMIT 1",
    );
    const reserved = await reserveNativeVmDeletion(
      pool,
      { emulatorType: 'qemu', vmName: 'Win98' },
      randomUUID(),
      users[0]?.id as string,
    );
    const offline = new LocalCopyRemovalCoordinator(
      pool,
      {
        isOnline: () => false,
        restoreCapabilities: () => null,
        send: () => false,
      },
      app.log,
    );
    await resync(w, { ...CLEANUP, removeProvenLocal: true });
    const first = (await w.agent.next('server.local_copy_remove')).payload;
    w.agent.send(
      removed(first.operationId, {
        removed: false,
        code: 'operation_in_progress',
        message: 'Nothing was removed',
      }),
    );
    await w.agent.next('server.local_copy_remove_ack');
    await barrier(w.agent);
    await offline.retryDeletionCopy(reserved.id, agentId);
    const commands: LocalCopyRemovePayload[] = [];
    const ready = new LocalCopyRemovalCoordinator(
      pool,
      {
        isOnline: (id) => id === agentId,
        restoreCapabilities: () => ({
          emulators: [],
          repositoryIds: [],
          cacheMaxBytes: 0,
          cacheUsedBytes: 0,
          removeLocal: true,
          removeProvenLocal: true,
        }),
        send: (_id, command) => {
          if (command.type !== 'server.local_copy_remove') return false;
          commands.push(localCopyRemovePayloadSchema.parse(command.payload));
          return true;
        },
      },
      app.log,
    );
    await ready.sweepDeletionCopies();
    const [second] = commands;
    if (!second) throw new Error('Expected queued cleanup to be dispatched');
    expect(second.operationId).not.toBe(first.operationId);
    expect(second.expectedVersionId).toBe(first.expectedVersionId);
    w.agent.send(
      removed(second.operationId, {
        removed: false,
        code: 'local_copy_unsafe',
        message: 'Directory identity changed',
      }),
    );
    await w.agent.next('server.local_copy_remove_ack');
    await expect(offline.retryDeletionCopy(reserved.id, agentId)).rejects.toMatchObject({
      code: 'vm_deletion_retry_unavailable',
    });
    expect(await stateRow(w)).toMatchObject({ local_source_version_id: w.masterId });
  });

  it('purges the VM only after all its archive and local copy receipts are confirmed', async () => {
    const w = await cleanupWorld({ ...CLEANUP, removeProvenLocal: true });
    const snapshotId = await leaf(w);
    const childId = await leaf(w, snapshotId);
    const vm = { emulatorType: 'qemu', vmName: 'Win98' } as const;
    const {
      pool,
      dependencies: { notes, storage },
    } = w.context;
    if (!notes) throw new Error('Expected configured notes storage');
    const historical = await insertSession(w, childId);
    await pool.execute(
      "UPDATE vm_sessions SET execution_state = 'stopped', ended_at = UTC_TIMESTAMP(3) WHERE id = ?",
      [historical],
    );
    await pool.execute(
      `INSERT INTO vm_clone_provenance
         (emulator_type, vm_name, source_vm_name, source_version_id, source_version_kind, operation_id)
       VALUES ('qemu', 'Other', 'Win98', ?, 'snapshot', ?)`,
      [childId, randomUUID()],
    );
    const [users] = await pool.execute<RowDataPacket[]>(
      "SELECT id FROM users WHERE role = 'admin' LIMIT 1",
    );
    const requestId = randomUUID();
    const owner = users[0]?.id as string;
    const reserved = await reserveNativeVmDeletion(pool, vm, requestId, owner);
    await stageNativeVmArchives(pool, vm, reserved.id);
    await stageNativeVmArchives(pool, vm, reserved.id);

    const commands = [
      (await w.agent.next('server.archive_delete')).payload,
      (await w.agent.next('server.archive_delete')).payload,
      (await w.agent.next('server.archive_delete')).payload,
    ];
    expect(commands.map((command) => command.versionId).sort()).toEqual(
      [w.masterId, snapshotId, childId].sort(),
    );
    await expect(purgeNativeVmDeletion(pool, vm, reserved.id)).rejects.toMatchObject({
      code: 'vm_deletion_cleanup_pending',
    });
    for (const command of commands) {
      expect(command).toMatchObject({
        repositoryId: w.repository.id,
        archiveKey: archiveObjectKey(vm, command.versionId),
      });
      w.agent.send(
        envelope('agent.archive_delete_result', {
          versionId: command.versionId,
          operationId: command.operationId,
          outcome: 'deleted',
          code: null,
          message: null,
        }),
      );
    }
    await waitFor(async () => {
      const [rows] = await pool.execute<RowDataPacket[]>(
        "SELECT COUNT(*) AS n FROM vm_version_deletions WHERE vm_deletion_id = ? AND state = 'deleted'",
        [reserved.id],
      );
      return Number(rows[0]?.n) === 3;
    });
    expect(await cleanNativeVmServerMedia(pool, reserved.id, storage, notes)).toBe('finished');
    await expect(purgeNativeVmDeletion(pool, vm, reserved.id)).rejects.toMatchObject({
      code: 'vm_deletion_cleanup_pending',
    });
    await resync(w, { ...CLEANUP, removeProvenLocal: true, archiveCacheCount: 3 });
    const { operationId } = (await w.agent.next('server.local_copy_remove')).payload;
    w.agent.send(removed(operationId));
    await w.agent.next('server.local_copy_remove_ack');
    await expect(purgeNativeVmDeletion(pool, vm, reserved.id)).rejects.toMatchObject({
      code: 'vm_deletion_cleanup_pending',
    });
    const cleaned = await confirmCacheCleanup(w.agent, 3);
    expect(new Set(cleaned.map((task) => task.versionId))).toEqual(
      new Set([w.masterId, snapshotId, childId]),
    );
    await purgeNativeVmDeletion(pool, vm, reserved.id);
    await purgeNativeVmDeletion(pool, vm, reserved.id);
    const [receipts] = await pool.execute<RowDataPacket[]>(
      `SELECT d.state, d.completed_at, t.removal_confirmed_at,
         (SELECT COUNT(*) FROM vm_versions WHERE emulator_type = 'qemu' AND vm_name = 'Win98') AS versions,
         (SELECT COUNT(*) FROM registration_operations WHERE emulator_type = 'qemu' AND vm_name = 'Win98') AS registrations,
         (SELECT COUNT(*) FROM vm_sessions WHERE emulator_type = 'qemu' AND vm_name = 'Win98') AS sessions,
         (SELECT COUNT(*) FROM local_copy_removals WHERE emulator_type = 'qemu' AND vm_name = 'Win98') AS removals,
         (SELECT COUNT(*) FROM virtual_machines WHERE emulator_type = 'qemu' AND vm_name = 'Win98') AS vms,
         (SELECT COUNT(*) FROM vm_version_deletions WHERE vm_deletion_id = d.id) AS archives
       FROM vm_deletion_reservations d JOIN vm_deletion_local_tasks t ON t.reservation_id = d.id
       WHERE d.id = ?`,
      [reserved.id],
    );
    expect(receipts[0]).toMatchObject({
      state: 'completed',
      completed_at: expect.any(Date),
      removal_confirmed_at: expect.any(Date),
      versions: 0,
      registrations: 0,
      sessions: 0,
      removals: 0,
      vms: 0,
      archives: 3,
    });
    const [clone] = await pool.execute<RowDataPacket[]>(
      "SELECT source_version_id FROM vm_clone_provenance WHERE emulator_type = 'qemu' AND vm_name = 'Other'",
    );
    expect(clone[0]?.source_version_id).toBe(childId);
    expect((await w.admin.get('/admin/vms/qemu/Other')).statusCode).toBe(200);
    await insertVm(pool, vm);
    expect(await reserveNativeVmDeletion(pool, vm, requestId, owner)).toEqual({
      id: reserved.id,
      state: 'completed',
    });
    await stageNativeVmArchives(pool, vm, reserved.id);
    await purgeNativeVmDeletion(pool, vm, reserved.id);
    w.agent.send(
      envelope('agent.archive_cache_purge_result', {
        taskId: cleaned[0]!.taskId,
        outcome: 'confirmed',
      }),
    );
    await barrier(w.agent);
    expect((await w.admin.get('/admin/vms/qemu/Win98')).statusCode).toBe(200);
  });

  it('resumes the reserved deletion phases after the API and Agent reconnect', async () => {
    const w = await cleanupWorld();
    const vm = { emulatorType: 'qemu', vmName: 'Win98' } as const;
    const { pool, storageRoot } = w.context;
    const media = await insertMedia(w.context, vm);
    const request = {
      method: 'POST' as const,
      url: '/admin/vms/qemu/Win98/deletion',
      payload: { requestId: randomUUID() },
    };
    const accepted = await w.admin.request(request);
    expect(accepted.statusCode, accepted.body).toBe(202);
    const reserved = vmDeletionStatusSchema.parse(accepted.json());
    expect(reserved).toMatchObject({ state: 'reserved', agents: [{ state: 'queued' }] });
    expect((await w.admin.request(request)).json()).toMatchObject({ id: reserved.id });
    expect(
      (await new TestClient(w.context.app).get(`/admin/vm-deletions/${reserved.id}`)).statusCode,
    ).toBe(401);
    w.agent.close();
    await w.context.app.close();

    const restarted = await w.context.buildAnother({
      vmDeletionSweepMs: 75,
      versionDeletions: { sweepIntervalMs: 50, retryBaseMs: 300, retryMaxMs: 1_000 },
    });
    await restarted.listen({ host: '127.0.0.1', port: 0 });
    const agent = await TestAgent.connect(wsUrl(restarted), w.paired.credential);
    await agent.hello();
    await resync({ ...w, agent }, { ...CLEANUP, removeProvenLocal: true, archiveCacheCount: 0 });
    const removal = await agent.next('server.local_copy_remove');
    agent.send(removed(removal.payload.operationId));
    await agent.next('server.local_copy_remove_ack');
    const archive = await agent.next('server.archive_delete');
    agent.send(archiveResult(archive, 'deleted'));
    await confirmCacheCleanup(agent, 1);
    await waitFor(async () => {
      const [rows] = await pool.execute<RowDataPacket[]>(
        'SELECT state FROM vm_deletion_reservations WHERE id = ?',
        [reserved.id],
      );
      return rows[0]?.state === 'completed';
    });
    await expect(stat(join(storageRoot, media.jpegKey))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('replays exact cache tasks for a cache-only Agent and preserves historical identities', async () => {
    const w = await cleanupWorld();
    const { pool } = w.context;
    const vm = { emulatorType: 'qemu', vmName: 'Win98' } as const;
    const historical = await leaf(w);
    const deletion = await w.admin.request({
      method: 'POST',
      url: `/admin/vms/qemu/Win98/versions/${historical}/deletion`,
      payload: { versionId: historical, requestId: randomUUID() },
    });
    expect(deletion.statusCode, deletion.body).toBe(202);
    w.agent.send(archiveResult(await w.agent.next('server.archive_delete'), 'deleted'));
    await barrier(w.agent);
    const former = await pairAgent(w.context.app, w.admin);
    const [users] = await pool.execute<RowDataPacket[]>(
      "SELECT id FROM users WHERE role = 'admin' LIMIT 1",
    );
    const reserved = await reserveNativeVmDeletion(pool, vm, randomUUID(), users[0]?.id as string);
    await stageNativeVmArchives(pool, vm, reserved.id);
    const offline = await w.admin.get(`/admin/vm-deletions/${reserved.id}`);
    expect(offline.json().cacheAgents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: former.agentId, pending: 2 }),
        expect.objectContaining({ id: w.paired.agentId, pending: 2 }),
      ]),
    );
    const agent = await TestAgent.connect(wsUrl(w.context.app), former.credential);
    await agent.hello();
    await resync({ ...w, agent, paired: former }, CLEANUP);
    await nothing(agent, 'server.archive_cache_purge');
    await resync({ ...w, agent, paired: former }, { ...CLEANUP, archiveCacheCount: 2 });
    const { payload: first } = await agent.next('server.archive_cache_purge');
    agent.send(
      envelope('agent.archive_cache_purge_result', { taskId: first.taskId, outcome: 'failed' }),
    );
    const [second] = await confirmCacheCleanup(agent, 1);
    expect(new Set([first.versionId, second?.versionId])).toEqual(
      new Set([historical, w.masterId]),
    );
    expect((await w.admin.get(`/admin/vm-deletions/${reserved.id}`)).json().cacheAgents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: former.agentId, pending: 1, lastError: 'failed' }),
      ]),
    );
    agent.close();
    const back = await TestAgent.connect(wsUrl(w.context.app), former.credential);
    await back.hello();
    await resync({ ...w, agent: back, paired: former }, { ...CLEANUP, archiveCacheCount: 1 });
    const [replayed] = await confirmCacheCleanup(back, 1);
    expect(replayed).toEqual(first);
    expect((await w.admin.get(`/admin/vm-deletions/${reserved.id}`)).json().cacheAgents).toEqual([
      expect.objectContaining({ id: w.paired.agentId, pending: 2 }),
    ]);
  });

  it('records a retired revoked Agent without claiming physical deletion', async () => {
    const w = await cleanupWorld();
    const vm = { emulatorType: 'qemu', vmName: 'Win98' } as const;
    const {
      pool,
      dependencies: { notes, storage },
    } = w.context;
    if (!notes) throw new Error('Expected configured notes storage');
    const [users] = await pool.execute<RowDataPacket[]>(
      "SELECT id FROM users WHERE role = 'admin' LIMIT 1",
    );
    const owner = users[0]?.id as string;
    const workspaceId = randomUUID();
    await pool.execute(
      `INSERT INTO vm_workspaces
        (id, agent_id, emulator_type, vm_name, base_version_id, source_version_id, state, purpose)
       VALUES (?, ?, 'qemu', 'Win98', ?, ?, 'ready', 'manual')`,
      [workspaceId, w.paired.agentId, w.masterId, w.masterId],
    );
    const reserved = await reserveNativeVmDeletion(pool, vm, randomUUID(), owner);
    const retire = () =>
      retireVmDeletionCopy(pool, reserved.id, w.paired.agentId, owner, 'Machine retired');
    await expect(retire()).rejects.toMatchObject({ code: 'vm_deletion_retirement_unavailable' });
    const revoked = await w.admin.request({
      method: 'POST',
      url: `/admin/agents/${w.paired.agentId}/revoke`,
    });
    expect(revoked.statusCode, revoked.body).toBe(200);
    await waitFor(async () => {
      const [rows] = await pool.execute<RowDataPacket[]>(
        'SELECT state FROM vm_workspaces WHERE id = ?',
        [workspaceId],
      );
      return rows[0]?.state === 'lost';
    });
    await stageNativeVmArchives(pool, vm, reserved.id);
    await retire();
    await stageNativeVmArchives(pool, vm, reserved.id);

    const paired = await pairAgent(w.context.app, w.admin);
    const access = await w.admin.request({
      method: 'PUT',
      url: `/admin/repositories/${w.repository.id}/agents/${paired.agentId}`,
    });
    expect(access.statusCode, access.body).toBe(200);
    const agent = await TestAgent.connect(wsUrl(w.context.app), paired.credential);
    await agent.hello();
    await resync({ ...w, agent, paired }, CLEANUP);
    const attempt = await agent.next('server.archive_delete');
    agent.send(archiveResult(attempt, 'deleted'));
    await barrier(agent);
    expect(await cleanNativeVmServerMedia(pool, reserved.id, storage, notes)).toBe('finished');
    await purgeNativeVmDeletion(pool, vm, reserved.id);

    const [tasks] = await pool.execute<RowDataPacket[]>(
      `SELECT d.state, t.retirement_reason, t.retired_by_user_id, t.retired_at, t.removal_confirmed_at
       FROM vm_deletion_reservations d JOIN vm_deletion_local_tasks t ON t.reservation_id = d.id
       WHERE d.id = ?`,
      [reserved.id],
    );
    expect(tasks[0]).toMatchObject({
      state: 'completed_unconfirmed',
      retirement_reason: 'Machine retired',
      retired_by_user_id: owner,
      retired_at: expect.any(Date),
      removal_confirmed_at: null,
    });
  });

  it('deletes only the archived OVA for an unlinked VirtualBox VM', async () => {
    const w = await cleanupWorld({ ...CLEANUP, deleteVirtualBoxArchives: true });
    const vm = { emulatorType: 'virtualbox', vmName: 'Archive only' } as const;
    const {
      pool,
      dependencies: { notes, storage },
    } = w.context;
    if (!notes) throw new Error('Expected configured notes storage');
    await insertVm(pool, vm);
    const id = randomUUID();
    const key = archiveObjectKey(vm, id);
    await pool.execute(
      `INSERT INTO vm_versions (id, emulator_type, vm_name, kind, repository_id, archive_key,
         archive_sha256, archive_size_bytes, created_by_agent_id)
       VALUES (?, 'virtualbox', ?, 'master', ?, ?, ?, 4096, ?)`,
      [id, vm.vmName, w.repository.id, key, 'a'.repeat(64), w.paired.agentId],
    );
    const request = await w.admin.request({
      method: 'POST',
      url: '/admin/vms/virtualbox/Archive%20only/deletion',
      payload: { requestId: randomUUID() },
    });
    expect(request.statusCode, request.body).toBe(202);
    const accepted = vmDeletionStatusSchema.parse(request.json());
    expect(accepted.agents).toEqual([]);
    await stageNativeVmArchives(pool, vm, accepted.id);
    const command = await w.agent.next('server.archive_delete');
    expect(command.payload).toMatchObject({
      emulatorType: 'virtualbox',
      versionId: id,
      archiveKey: key,
    });
    w.agent.send(archiveResult(command, 'deleted'));
    await barrier(w.agent);
    expect(await cleanNativeVmServerMedia(pool, accepted.id, storage, notes)).toBe('finished');
    await purgeNativeVmDeletion(pool, vm, accepted.id);
    expect((await w.admin.get(`/admin/vm-deletions/${accepted.id}`)).json()).toMatchObject({
      state: 'completed',
    });
  });

  it('retries Gallery and notes cleanup without deleting a neighboring VM’s shared files', async () => {
    const w = await cleanupWorld();
    const vm = { emulatorType: 'qemu', vmName: 'Win98' } as const;
    const {
      pool,
      storageRoot,
      dependencies: { notes, storage },
    } = w.context;
    if (!notes) throw new Error('Expected configured notes storage');
    const shared = await insertMedia(w.context, vm);
    const own = await insertMedia(w.context, vm);
    await insertMedia(
      w.context,
      { vmName: 'Other' },
      {
        jpegKey: shared.jpegKey,
        thumbnailKey: shared.thumbnailKey,
        writeFiles: false,
      },
    );
    await notes.write(vm, 'Private fixture', (await notes.read(vm)).etag);
    const [users] = await pool.execute<RowDataPacket[]>(
      "SELECT id FROM users WHERE role = 'admin' LIMIT 1",
    );
    await pool.execute("DELETE FROM agent_vm_state WHERE vm_name = 'Win98'");
    const reserved = await reserveNativeVmDeletion(pool, vm, randomUUID(), users[0]?.id as string);
    await stageNativeVmArchives(pool, vm, reserved.id);
    await expect(cleanNativeVmServerMedia(pool, reserved.id, storage, notes)).rejects.toMatchObject(
      { code: 'vm_deletion_cleanup_pending' },
    );
    const command = (await w.agent.next('server.archive_delete')).payload;
    w.agent.send(
      envelope('agent.archive_delete_result', {
        versionId: command.versionId,
        operationId: command.operationId,
        outcome: 'deleted',
        code: null,
        message: null,
      }),
    );
    await waitFor(async () => {
      const [rows] = await pool.execute<RowDataPacket[]>(
        'SELECT state FROM vm_version_deletions WHERE version_id = ?',
        [w.masterId],
      );
      return rows[0]?.state === 'deleted';
    });

    await expect(
      cleanNativeVmServerMedia(
        pool,
        reserved.id,
        {
          remove: async (key) => {
            await storage.remove(key);
            throw new Error('Interrupted file cleanup');
          },
        },
        notes,
      ),
    ).rejects.toThrow('Interrupted file cleanup');
    const [media] = await pool.execute<RowDataPacket[]>(
      "SELECT id FROM vm_media WHERE vm_name = 'Win98'",
    );
    expect(media).toHaveLength(2);
    expect(await cleanNativeVmServerMedia(pool, reserved.id, storage, notes)).toBe('more');
    expect(await cleanNativeVmServerMedia(pool, reserved.id, storage, notes)).toBe('finished');
    expect(await cleanNativeVmServerMedia(pool, reserved.id, storage, notes)).toBe('finished');
    await expect(stat(join(storageRoot, own.jpegKey))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(join(storageRoot, shared.jpegKey))).resolves.toBeDefined();
    await expect(stat(join(storageRoot, shared.thumbnailKey))).resolves.toBeDefined();
    expect((await notes.read(vm)).exists).toBe(false);
  });

  it('refuses to remove a media file through a directory junction or symlink', async () => {
    const w = await world();
    const {
      storageRoot,
      dependencies: { storage },
    } = w.context;
    const unrelated = join(storageRoot, 'unrelated');
    await mkdir(unrelated);
    await mkdir(join(storageRoot, 'media'));
    const protectedPath = join(unrelated, 'image.jpg');
    await writeFile(protectedPath, 'Do not remove');
    await symlink(
      unrelated,
      join(storageRoot, 'media', 'elsewhere'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    await expect(storage.remove('media/elsewhere/image.jpg')).rejects.toThrow(
      'not a real directory',
    );
    await expect(stat(protectedPath)).resolves.toBeDefined();
  });
  it('refuses an uncertain session even though a different registered VM remains eligible for inventory', async () => {
    const w = await world();
    await w.context.pool.execute(
      `INSERT INTO vm_sessions
       (id, agent_id, request_id, emulator_type, vm_name, mode, execution_state)
       VALUES (?, ?, ?, 'qemu', 'Win98', 'local', 'unknown')`,
      [randomUUID(), w.paired.agentId, randomUUID()],
    );
    const read = (vmName: string) =>
      withTransaction(w.context.pool, (db) =>
        readVmDeletionInventory(db, { emulatorType: 'qemu', vmName }),
      );
    await expect(read('Win98')).rejects.toMatchObject({ code: 'vm_deletion_busy' });
    await expect(read('Other')).resolves.toMatchObject({ kind: 'native' });
  });

  it('scopes browser server disk inventory by storage identity and never includes personal floppies', async () => {
    const w = await world();
    const pool = w.context.pool;
    const [users] = await pool.execute<RowDataPacket[]>(
      "SELECT id FROM users WHERE role = 'admin' LIMIT 1",
    );
    const owner = users[0]?.id as string;
    await seedBrowserVm(pool, owner);
    const [vms] = await pool.execute<RowDataPacket[]>(
      'SELECT storage_id FROM browser_vms WHERE emulator_type = ? AND vm_name = ?',
      ['pcjs', BROWSER_FIXTURE_NAME],
    );
    const storageId = vms[0]?.storage_id as string;
    const fileId = randomUUID();
    const revision = randomUUID();
    const sha = 'a'.repeat(64);
    await pool.execute(
      `INSERT INTO browser_server_media
        (owner_id, kind, media_id, vm_id, revision, metadata, file_id, sha256, byte_length)
       VALUES (?, 'hard-disk', ?, ?, ?, '{}', ?, ?, 512),
              (?, 'personal-floppy', ?, NULL, ?, '{}', ?, ?, 512)`,
      [
        owner,
        storageId,
        storageId,
        revision,
        fileId,
        sha,
        owner,
        randomUUID(),
        randomUUID(),
        randomUUID(),
        sha,
      ],
    );
    const inventory = await withTransaction(pool, (db) =>
      readVmDeletionInventory(db, { emulatorType: 'pcjs', vmName: BROWSER_FIXTURE_NAME }),
    );
    expect(inventory).toMatchObject({
      kind: 'browser',
      storageId,
      needsExecutionFence: true,
      serverDisks: [{ ownerId: owner, fileId, revision, sha256: sha }],
    });
  });

  it('does not delete a Browser VM while its Workbench lease or disk write is active', async () => {
    const w = await world();
    const {
      pool,
      dependencies: { storage },
    } = w.context;
    const [[user]] = await pool.execute<RowDataPacket[]>(
      "SELECT id FROM users WHERE role = 'admin' LIMIT 1",
    );
    const owner = user?.id as string;
    await seedBrowserVm(pool, owner);
    const vm = { emulatorType: 'pcjs', vmName: BROWSER_FIXTURE_NAME } as const;
    const [[row]] = await pool.execute<RowDataPacket[]>(
      'SELECT storage_id FROM browser_vms WHERE emulator_type = ? AND vm_name = ?',
      [vm.emulatorType, vm.vmName],
    );
    const storageId = row?.storage_id as string;
    const token = randomUUID();
    await pool.execute(
      `INSERT INTO browser_generated_workbench_leases (vm_id, token, epoch, expires_at)
       VALUES (?, ?, 1, TIMESTAMPADD(SECOND, 90, UTC_TIMESTAMP(3)))`,
      [storageId, token],
    );
    const remove = () => deleteCreatedBrowserVm(pool, owner, vm, storage);
    await expect(remove()).rejects.toMatchObject({ code: 'browser_vm_busy' });
    await pool.execute('DELETE FROM browser_generated_workbench_leases WHERE vm_id = ?', [
      storageId,
    ]);
    await pool.execute(
      `INSERT INTO browser_generated_disk_writes (vm_id, token, expires_at)
       VALUES (?, ?, TIMESTAMPADD(SECOND, 90, UTC_TIMESTAMP(3)))`,
      [storageId, token],
    );
    await expect(remove()).rejects.toMatchObject({ code: 'browser_vm_busy' });
    await pool.execute(
      'UPDATE browser_generated_disk_writes SET expires_at = UTC_TIMESTAMP(3) WHERE vm_id = ?',
      [storageId],
    );
    await expect(remove()).rejects.toMatchObject({ code: 'browser_vm_not_deletable' });
  });
});

async function cleanupWorld(capabilities: Capabilities = CLEANUP, retryBaseMs = 60_000) {
  return world(
    capabilities,
    {},
    { versionDeletions: { retryBaseMs, retryMaxMs: retryBaseMs * 4, sweepIntervalMs: 50 } },
  );
}

async function confirmCacheCleanup(agent: TestAgent, count: number) {
  const tasks = [];
  for (let index = 0; index < count; index += 1) {
    const { payload } = await agent.next('server.archive_cache_purge');
    tasks.push(payload);
    agent.send(
      envelope('agent.archive_cache_purge_result', {
        taskId: payload.taskId,
        outcome: 'confirmed',
      }),
    );
  }
  await barrier(agent);
  return tasks;
}

function removalRequest(w: World, overrides: object = {}) {
  return w.admin.request({
    method: 'POST',
    url: '/admin/local-copy-removals',
    payload: {
      agentId: w.paired.agentId,
      emulatorType: 'qemu',
      vmName: 'Win98',
      expectedVersionId: w.masterId,
      discardLocalChanges: false,
      requestId: randomUUID(),
      ...overrides,
    },
  });
}

async function requestRemoval(w: World, overrides: object = {}): Promise<LocalCopyRemoval> {
  const response = await removalRequest(w, overrides);
  expect(response.statusCode, response.body).toBe(202);
  return localCopyRemovalSchema.parse(response.json());
}

async function removal(w: World, id: string): Promise<LocalCopyRemoval> {
  const response = await w.admin.get(`/admin/local-copy-removals/${id}`);
  expect(response.statusCode, response.body).toBe(200);
  return localCopyRemovalSchema.parse(response.json());
}

function removed(operationId: string, overrides: object = {}) {
  return envelope('agent.local_copy_remove_result', {
    operationId,
    removed: true,
    cleanupPending: false,
    localDirectory: 'C:\\vms\\qemu\\Win98',
    code: null,
    message: null,
    ...overrides,
  });
}

async function stateRow(w: World): Promise<RowDataPacket | undefined> {
  const [rows] = await w.context.pool.execute<RowDataPacket[]>(
    "SELECT * FROM agent_vm_state WHERE agent_id = ? AND vm_name = 'Win98'",
    [w.paired.agentId],
  );
  return rows[0];
}

async function restoreOptions(w: World) {
  const response = await w.admin.get('/admin/vms/qemu/Win98/restore-options');
  expect(response.statusCode, response.body).toBe(200);
  return restoreOptionsResponseSchema.parse(response.json());
}

/** Nothing of this type arrives for a while. */
async function nothing(agent: TestAgent, type: Parameters<TestAgent['next']>[0]): Promise<void> {
  await expect(agent.next(type, 300)).rejects.toThrow(/Timed out/);
}

async function insertSession(w: World, versionId: string | null = null): Promise<string> {
  const id = randomUUID();
  await w.context.pool.execute(
    `INSERT INTO vm_sessions
       (id, agent_id, request_id, emulator_type, vm_name, mode, execution_state, source_version_id)
     VALUES (?, ?, ?, 'qemu', 'Win98', 'local', 'unknown', ?)`,
    [id, w.paired.agentId, randomUUID(), versionId],
  );
  return id;
}

describe('removing a persistent local copy', () => {
  it('is offered only for a present copy on an agent that can remove it', async () => {
    const w = await cleanupWorld({ removeLocal: false });
    let agent = (await restoreOptions(w)).agents[0];
    expect(agent).toMatchObject({
      running: false,
      remove: { eligible: false, reason: 'agent_cannot_remove' },
    });
    expect(await errorCode(await removalRequest(w))).toBe('agent_cannot_remove');

    await resync(w, CLEANUP);
    agent = (await restoreOptions(w)).agents[0];
    expect(agent?.remove).toEqual({ eligible: true, reason: null });

    await w.context.pool.execute(
      "UPDATE agent_vm_state SET execution_state = 'absent' WHERE agent_id = ?",
      [w.paired.agentId],
    );
    agent = (await restoreOptions(w)).agents[0];
    expect(agent?.remove).toEqual({ eligible: false, reason: 'no_local_copy' });
    expect(await errorCode(await removalRequest(w))).toBe('no_local_copy');
  });

  it('is refused while the VM runs, or may be running', async () => {
    const w = await cleanupWorld();
    await insertSession(w);
    const agent = (await restoreOptions(w)).agents[0];
    expect(agent).toMatchObject({ running: true, remove: { reason: 'vm_running' } });
    expect(await errorCode(await removalRequest(w))).toBe('vm_running');
  });

  it('removes the copy, forgets it on that agent only, and keeps remote modes', async () => {
    const w = await cleanupWorld();
    // A second agent's copy of the same VM, which nothing here may touch.
    const otherAgent = randomUUID();
    await w.context.pool.execute(
      "INSERT INTO agents (id, name, paired_at) VALUES (?, 'B', NOW())",
      [otherAgent],
    );
    await w.context.pool.execute(
      `INSERT INTO agent_vm_state (agent_id, emulator_type, vm_name, local_source_version_id,
         execution_state, content_status) VALUES (?, 'qemu', 'Win98', ?, 'idle', 'unverified')`,
      [otherAgent, w.masterId],
    );

    const operation = await requestRemoval(w);
    expect(operation).toMatchObject({ state: 'requested', cleanupPending: false, error: null });
    const command = await w.agent.next('server.local_copy_remove');
    // An identity and what the administrator saw. Never a path.
    expect(command.payload).toEqual({
      operationId: operation.id,
      emulatorType: 'qemu',
      vmName: 'Win98',
      expectedVersionId: w.masterId,
      discardLocalChanges: false,
    });

    // While it runs, nothing else may start on that agent.
    expect(await errorCode(await removalRequest(w))).toBe('operation_in_progress');
    expect(await errorCode(await snapshotRequest(w))).toBe('operation_in_progress');
    const launch = executionOptionsResponseSchema.parse(
      (await w.admin.get('/admin/vms/qemu/Win98/execution-options')).json(),
    );
    const busy = launch.agents.find((item) => item.agentId === w.paired.agentId);
    expect(busy?.launch.reason).toBe('operation_in_progress');

    w.agent.send(removed(operation.id));
    expect((await w.agent.next('server.local_copy_remove_ack')).payload).toEqual({
      operationId: operation.id,
      outcome: 'closed',
    });
    const done = await removal(w, operation.id);
    expect(done).toMatchObject({
      state: 'succeeded',
      localDirectory: 'C:\\vms\\qemu\\Win98',
      error: null,
    });
    expect(done.finishedAt).not.toBeNull();
    expect(await stateRow(w)).toBeUndefined();
    const [others] = await w.context.pool.execute<RowDataPacket[]>(
      'SELECT local_source_version_id FROM agent_vm_state WHERE agent_id = ?',
      [otherAgent],
    );
    expect(others).toEqual([{ local_source_version_id: w.masterId }]);

    const options = await restoreOptions(w);
    const mine = options.agents.find((agent) => agent.agentId === w.paired.agentId);
    expect(mine).toMatchObject({
      eligible: true,
      local: { availability: 'none' },
      remove: { reason: 'no_local_copy' },
    });
    expect(options.versions.map((version) => version.versionId)).toContain(w.masterId);
    const execution = executionOptionsResponseSchema.parse(
      (await w.admin.get('/admin/vms/qemu/Win98/execution-options')).json(),
    );
    const agent = execution.agents.find((item) => item.agentId === w.paired.agentId);
    expect(agent?.launch.reason).toBe('vm_not_on_agent');
    expect(agent?.remote.remote_snapshot.eligible).toBe(true);

    // A late or repeated report changes nothing, and a stale sync cannot bring the copy back.
    w.agent.send(removed(operation.id));
    expect((await w.agent.next('server.local_copy_remove_ack')).payload.outcome).toBe('closed');
    w.agent.send(
      envelope('agent.restore_sync', {
        operations: [],
        capabilities: {
          emulators: [{ emulatorType: 'qemu', basePath: 'C:\\vms\\qemu' }],
          repositoryIds: [w.repository.id],
          cacheMaxBytes: 1,
          cacheUsedBytes: 0,
          removeLocal: true,
          deleteArchives: true,
        },
        localCopies: [
          { emulatorType: 'qemu', vmName: 'Win98', versionId: w.masterId, status: 'unknown' },
        ],
        workspaces: [],
      }),
    );
    await waitFor(async () => (await removal(w, operation.id)).state === 'succeeded');
    expect(await stateRow(w)).toBeUndefined();
    const [history] = await w.context.pool.execute<RowDataPacket[]>(
      'SELECT COUNT(*) AS n FROM vm_versions WHERE id = ?',
      [w.masterId],
    );
    expect(Number(history[0]?.n)).toBe(1);
  });

  it('refuses a stale page and a modified copy unless its changes may be discarded', async () => {
    const w = await cleanupWorld();
    expect(await errorCode(await removalRequest(w, { expectedVersionId: randomUUID() }))).toBe(
      'local_copy_changed',
    );
    expect(await errorCode(await removalRequest(w, { expectedVersionId: null }))).toBe(
      'local_copy_changed',
    );
    await w.context.pool.execute(
      "UPDATE agent_vm_state SET content_status = 'modified' WHERE agent_id = ?",
      [w.paired.agentId],
    );
    expect(await errorCode(await removalRequest(w))).toBe('local_copy_modified');
    const operation = await requestRemoval(w, { discardLocalChanges: true });
    const command = await w.agent.next('server.local_copy_remove');
    expect(command.payload.discardLocalChanges).toBe(true);
    expect(operation.discardLocalChanges).toBe(true);
  });

  it('records the agent’s refusal, which keeps the copy', async () => {
    const w = await cleanupWorld();
    const operation = await requestRemoval(w);
    await w.agent.next('server.local_copy_remove');
    w.agent.send(
      removed(operation.id, {
        removed: false,
        localDirectory: null,
        code: 'local_copy_unsynced_media',
        message: 'A screenshot has not reached the server',
      }),
    );
    expect((await w.agent.next('server.local_copy_remove_ack')).payload.outcome).toBe('closed');
    const failed = await removal(w, operation.id);
    expect(failed).toMatchObject({
      state: 'failed',
      error: { code: 'local_copy_unsynced_media' },
    });
    // Only an agent older than decision 0051 reports this, and the advice is to update it.
    expect(failed.recovery).toMatch(/Update the agent/);
    expect((await stateRow(w))?.local_source_version_id).toBe(w.masterId);
    // The agent is free again.
    await requestRemoval(w);
  });

  it('removes once for a repeated request, and refuses a reused request ID', async () => {
    const w = await cleanupWorld();
    const requestId = randomUUID();
    const first = await requestRemoval(w, { requestId });
    const again = await requestRemoval(w, { requestId });
    expect(again.id).toBe(first.id);
    const reused = await removalRequest(w, { requestId, discardLocalChanges: true });
    expect(await errorCode(reused)).toBe('request_id_reused');
    const [rows] = await w.context.pool.execute<RowDataPacket[]>(
      'SELECT COUNT(*) AS n FROM local_copy_removals',
    );
    expect(Number(rows[0]?.n)).toBe(1);
  });

  it('lets one of two concurrent requests through', async () => {
    const w = await cleanupWorld();
    const responses = await Promise.all([removalRequest(w), removalRequest(w)]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([202, 409]);
  });

  it('is sent again only until the agent says it holds it, and is never repeated after', async () => {
    const w = await cleanupWorld();
    const operation = await requestRemoval(w);
    await w.agent.next('server.local_copy_remove');

    // The agent never got it, and reconnects: it is sent again.
    w.agent.close();
    const agent = await TestAgent.connect(wsUrl(w.context.app), w.paired.credential);
    await agent.hello();
    w.agent = agent;
    await resync(w, CLEANUP);
    expect((await agent.next('server.local_copy_remove')).payload.operationId).toBe(operation.id);

    // It lists it: accepted, and not sent again.
    await resync(w, { ...CLEANUP, removals: [{ operationId: operation.id, phase: 'checking' }] });
    await nothing(agent, 'server.local_copy_remove');
    expect((await removal(w, operation.id)).state).toBe('requested');

    // It lost its state directory: the operation is lost, and the copy stays recorded.
    await resync(w, CLEANUP);
    await waitFor(async () => (await removal(w, operation.id)).state === 'failed');
    expect((await removal(w, operation.id)).error?.code).toBe('agent_lost_operation');
    await nothing(agent, 'server.local_copy_remove');
    expect((await stateRow(w))?.local_source_version_id).toBe(w.masterId);
  });

  it('ends what is pending when the agent can no longer remove, or is revoked', async () => {
    const w = await cleanupWorld();
    const first = await requestRemoval(w);
    await resync(w, { removeLocal: false });
    await waitFor(async () => (await removal(w, first.id)).state === 'failed');

    await resync(w, CLEANUP);
    const second = await requestRemoval(w);
    const revoked = await w.admin.request({
      method: 'POST',
      url: `/admin/agents/${w.paired.agentId}/revoke`,
    });
    expect(revoked.statusCode, revoked.body).toBe(200);
    await waitFor(async () => (await removal(w, second.id)).error?.code === 'agent_revoked');
  });

  it('shows leftovers until the agent says they are gone', async () => {
    const w = await cleanupWorld();
    const operation = await requestRemoval(w);
    await w.agent.next('server.local_copy_remove');
    w.agent.send(removed(operation.id, { cleanupPending: true, message: 'Some files remain' }));
    await w.agent.next('server.local_copy_remove_ack');
    expect(await removal(w, operation.id)).toMatchObject({
      state: 'succeeded',
      cleanupPending: true,
    });
    expect(await stateRow(w)).toBeUndefined();
    w.agent.send(removed(operation.id));
    await w.agent.next('server.local_copy_remove_ack');
    expect((await removal(w, operation.id)).cleanupPending).toBe(false);
  });

  it('rejects a result for an operation it never sent, and lists history by VM', async () => {
    const w = await cleanupWorld();
    const stray = randomUUID();
    w.agent.send(removed(stray));
    expect((await w.agent.next('server.local_copy_remove_ack')).payload).toEqual({
      operationId: stray,
      outcome: 'rejected',
    });
    expect(await stateRow(w)).toBeDefined();
    const operation = await requestRemoval(w);
    const list = await w.admin.get('/admin/local-copy-removals?vmName=Win98');
    expect(list.json<{ removals: { id: string }[] }>().removals.map((item) => item.id)).toEqual([
      operation.id,
    ]);
  });

  it('accepts no path and nothing but an identity', async () => {
    const w = await cleanupWorld();
    const response = await removalRequest(w, { localDirectory: 'C:\\Windows' });
    expect(response.statusCode).toBe(400);
    expect(await errorCode(await removalRequest(w, { vmName: '..\\Windows' }))).toBe(
      'validation_failed',
    );
  });
});

// Deleting a snapshot.

function deletionRequest(w: World, versionId: string, overrides: object = {}) {
  return w.admin.request({
    method: 'POST',
    url: `/admin/vms/qemu/Win98/versions/${versionId}/deletion`,
    payload: { versionId, requestId: randomUUID(), ...overrides },
  });
}

async function requestDeletion(w: World, versionId: string): Promise<VersionDeletion> {
  const response = await deletionRequest(w, versionId);
  expect(response.statusCode, response.body).toBe(202);
  return versionDeletionSchema.parse(response.json());
}

/** A published snapshot of the master that nothing holds: the local copy goes back to the master. */
async function leaf(w: World, parent?: string): Promise<string> {
  // A snapshot's parent is where the local copy came from.
  if (parent) await restoreVersion(w, parent);
  const operation = await snapshot(w, parent ? { parentVersionId: parent } : {});
  await complete(w, operation);
  await restoreVersion(w, w.masterId);
  return operation.versionId as string;
}

async function deletionOf(w: World, versionId: string): Promise<VersionDeletion | undefined> {
  const response = await w.admin.get('/admin/vms/qemu/Win98/version-deletions');
  expect(response.statusCode, response.body).toBe(200);
  return response
    .json<{ deletions: VersionDeletion[] }>()
    .deletions.map((item) => versionDeletionSchema.parse(item))
    .find((item) => item.versionId === versionId);
}

function archiveResult(
  attempt: { payload: { operationId: string; versionId: string } },
  outcome: 'deleted' | 'absent' | 'failed',
  code: string | null = null,
) {
  return envelope('agent.archive_delete_result', {
    operationId: attempt.payload.operationId,
    versionId: attempt.payload.versionId,
    outcome,
    code,
    message: code ? 'The repository is unreachable' : null,
  });
}

describe('deleting a snapshot', () => {
  it('offers only leaves nothing uses, and never the master', async () => {
    const w = await cleanupWorld();
    const a = await leaf(w);
    let nodes = new Map((await tree(w)).versions.map((node) => [node.id, node]));
    expect(nodes.get(w.masterId)?.deletable).toEqual({
      eligible: false,
      reason: 'master_cannot_be_deleted',
    });
    expect(nodes.get(a)?.deletable).toEqual({ eligible: true, reason: null });
    expect(await errorCode(await deletionRequest(w, w.masterId))).toBe('master_cannot_be_deleted');

    // A child makes it a branch; the child is the leaf.
    const b = await leaf(w, a);
    nodes = new Map((await tree(w)).versions.map((node) => [node.id, node]));
    expect(nodes.get(a)?.deletable.reason).toBe('snapshot_has_descendants');
    expect(nodes.get(b)?.deletable.eligible).toBe(true);
    expect(await errorCode(await deletionRequest(w, a))).toBe('snapshot_has_descendants');

    // Installed somewhere: replace or remove that copy first.
    await restoreVersion(w, b);
    expect(await errorCode(await deletionRequest(w, b))).toBe('snapshot_installed');
    await restoreVersion(w, w.masterId);

    // Used by a running session.
    const session = await insertSession(w, b);
    expect(await errorCode(await deletionRequest(w, b))).toBe('snapshot_in_use');
    await w.context.pool.execute(
      "UPDATE vm_sessions SET execution_state = 'stopped', ended_at = UTC_TIMESTAMP(3) WHERE id = ?",
      [session],
    );

    // No agent can reach the repository.
    await resync(w, { removeLocal: true, deleteArchives: false });
    nodes = new Map((await tree(w)).versions.map((node) => [node.id, node]));
    expect(nodes.get(b)?.deletable.reason).toBe('repository_unavailable');
    expect(await errorCode(await deletionRequest(w, b))).toBe('repository_unavailable');
  });

  it('records a tombstone, deletes the archive through an agent, and keeps history', async () => {
    const w = await cleanupWorld();
    const a = await leaf(w);
    await resync(w, { ...CLEANUP, archiveCacheCount: 1 });
    const deletion = await requestDeletion(w, a);
    expect(deletion).toMatchObject({
      versionId: a,
      state: 'deleting',
      attempts: 1,
      archiveOutcome: null,
      parentVersionId: w.masterId,
      repositoryName: 'NAS',
    });
    const attempt = await w.agent.next('server.archive_delete');
    expect(attempt.payload).toMatchObject({
      versionId: a,
      emulatorType: 'qemu',
      vmName: 'Win98',
      repositoryId: w.repository.id,
      archiveKey: archiveObjectKey({ emulatorType: 'qemu', vmName: 'Win98' }, a),
      archiveSizeBytes: 4096,
    });
    expect(await confirmCacheCleanup(w.agent, 1)).toEqual([
      expect.objectContaining({ versionId: a, archiveSha256: attempt.payload.archiveSha256 }),
    ]);

    // From the tombstone on, the version is unusable, however it is asked for.
    const node = (await tree(w)).versions.find((item) => item.id === a);
    expect(node?.deletion).toMatchObject({ attempts: 1, error: null });
    expect(node?.deletable).toEqual({ eligible: false, reason: null });
    expect(node?.available).toBe(false);
    expect((await restoreOptions(w)).versions.map((item) => item.versionId)).not.toContain(a);
    await w.context.pool.execute(
      "UPDATE agent_vm_state SET execution_state = 'absent' WHERE agent_id = ?",
      [w.paired.agentId],
    );
    const restore = await w.admin.request({
      method: 'POST',
      url: '/admin/restores',
      payload: { agentId: w.paired.agentId, emulatorType: 'qemu', vmName: 'Win98', versionId: a },
    });
    expect(await errorCode(restore)).toBe('version_deleted');
    await w.context.pool.execute(
      "UPDATE agent_vm_state SET execution_state = 'idle' WHERE agent_id = ?",
      [w.paired.agentId],
    );
    expect(await errorCode(await snapshotRequest(w, { parentVersionId: a }))).toBe(
      'version_deleted',
    );

    // Asked again, with another request ID: the same tombstone.
    const again = await requestDeletion(w, a);
    expect(again.requestedAt).toBe(deletion.requestedAt);
    await expect(w.agent.next('server.archive_delete', 300)).rejects.toThrow(/Timed out/);

    w.agent.send(archiveResult(attempt, 'deleted'));
    await waitFor(async () => (await deletionOf(w, a))?.state === 'deleted');
    expect(await deletionOf(w, a)).toMatchObject({ archiveOutcome: 'deleted', error: null });
    expect((await tree(w)).versions.map((item) => item.id)).not.toContain(a);
    // The version row, and the registration that created it, are history and stay.
    const [rows] = await w.context.pool.execute<RowDataPacket[]>(
      `SELECT (SELECT COUNT(*) FROM vm_versions WHERE id = ?) AS versions,
              (SELECT COUNT(*) FROM registration_operations WHERE version_id = ?) AS registrations`,
      [a, a],
    );
    expect(rows[0]).toMatchObject({ versions: 1, registrations: 1 });
    // The parent is a leaf again, and deletable in its own right.
    const parent = (await tree(w)).versions.find((item) => item.id === w.masterId);
    expect(parent?.childVersionIds).toEqual([]);
    const admin = await w.admin.get('/admin/vms/qemu/Win98');
    expect(admin.json<{ versionCount: number }>().versionCount).toBe(1);
  });

  it('says when the archive was already gone', async () => {
    const w = await cleanupWorld();
    const a = await leaf(w);
    await requestDeletion(w, a);
    const attempt = await w.agent.next('server.archive_delete');
    w.agent.send(archiveResult(attempt, 'absent'));
    await waitFor(async () => (await deletionOf(w, a))?.state === 'deleted');
    expect((await deletionOf(w, a))?.archiveOutcome).toBe('already_absent');
  });

  it('keeps a failed deletion unusable and retries it until the repository confirms', async () => {
    const w = await cleanupWorld(CLEANUP, 1000);
    const a = await leaf(w);
    await requestDeletion(w, a);
    const first = await w.agent.next('server.archive_delete');
    w.agent.send(archiveResult(first, 'failed', 'repository_unreachable'));
    await waitFor(async () => (await deletionOf(w, a))?.error?.code === 'repository_unreachable');
    expect((await deletionOf(w, a))?.state).toBe('deleting');

    // Retried by itself, as a new attempt.
    const second = await w.agent.next('server.archive_delete');
    expect(second.payload.operationId).not.toBe(first.payload.operationId);
    // A late answer to the first attempt that it failed counts for nothing.
    w.agent.send(archiveResult(first, 'failed', 'repository_unreachable'));
    // And an administrator can ask now.
    const retried = await w.admin.request({
      method: 'POST',
      url: `/admin/vms/qemu/Win98/versions/${a}/deletion/retry`,
    });
    expect(retried.statusCode, retried.body).toBe(202);
    const third = await w.agent.next('server.archive_delete');
    // The archive was deleted by an earlier attempt whose answer was lost: found absent, so deleted.
    w.agent.send(archiveResult(third, 'absent'));
    await waitFor(async () => (await deletionOf(w, a))?.state === 'deleted');
    expect(await deletionOf(w, a)).toMatchObject({ archiveOutcome: 'deleted', error: null });
    const finished = await w.admin.request({
      method: 'POST',
      url: `/admin/vms/qemu/Win98/versions/${a}/deletion/retry`,
    });
    expect(await errorCode(finished)).toBe('deletion_finished');
  });

  it('waits for an agent that can reach the repository, and sends it after its welcome', async () => {
    const w = await cleanupWorld();
    const a = await leaf(w);
    await requestDeletion(w, a);
    await w.agent.next('server.archive_delete');
    w.agent.close();
    const agent = await TestAgent.connect(wsUrl(w.context.app), w.paired.credential);
    await agent.hello();
    w.agent = agent;
    await resync(w, CLEANUP);
    const attempt = await agent.next('server.archive_delete');
    expect(attempt.payload.versionId).toBe(a);
  });

  it('accepts no confirmation for another version, and no result from a stranger', async () => {
    const w = await cleanupWorld();
    const a = await leaf(w);
    const mismatch = await deletionRequest(w, a, { versionId: w.masterId });
    expect(await errorCode(mismatch)).toBe('version_mismatch');
    const extra = await deletionRequest(w, a, { archiveKey: 'archives/other.zip' });
    expect(extra.statusCode).toBe(400);
    // A version of another VM is not found under this one.
    const [others] = await w.context.pool.execute<RowDataPacket[]>(
      "SELECT id FROM vm_versions WHERE vm_name = 'Other'",
    );
    const other = await deletionRequest(w, others[0]?.id as string);
    expect(other.statusCode).toBe(404);

    // An agent not associated with the repository cannot finish a deletion.
    await requestDeletion(w, a);
    const attempt = await w.agent.next('server.archive_delete');
    await w.context.pool.execute('DELETE FROM agent_repositories WHERE agent_id = ?', [
      w.paired.agentId,
    ]);
    w.agent.send(archiveResult(attempt, 'deleted'));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await deletionOf(w, a))?.state).toBe('deleting');
  });

  it('never lets a restore and a deletion of one version both through', async () => {
    const w = await cleanupWorld();
    // Repeated, since which one wins depends on timing; neither may ever fail otherwise.
    for (let round = 0; round < 6; round += 1) {
      const a = await leaf(w);
      await w.context.pool.execute(
        "UPDATE agent_vm_state SET execution_state = 'absent' WHERE agent_id = ?",
        [w.paired.agentId],
      );
      const [restore, deletion] = await Promise.all([
        w.admin.request({
          method: 'POST',
          url: '/admin/restores',
          payload: {
            agentId: w.paired.agentId,
            emulatorType: 'qemu',
            vmName: 'Win98',
            versionId: a,
          },
        }),
        deletionRequest(w, a),
      ]);
      const outcomes = [restore.statusCode, deletion.statusCode];
      expect(
        outcomes.filter((status) => status === 202),
        restore.body + deletion.body,
      ).toHaveLength(1);
      if (restore.statusCode === 202) {
        expect(await errorCode(deletion)).toBe('snapshot_in_use');
        // Let the restore end, so that the next round starts from a free agent.
        const request = await w.agent.next('server.restore_request');
        w.agent.send(
          envelope('agent.restore_error', {
            operationId: request.payload.operationId,
            code: 'cancelled',
            message: 'Stopped by the test',
          }),
        );
        await w.agent.next('server.restore_ack');
      } else {
        expect(await errorCode(restore)).toBe('version_deleted');
        await w.agent.next('server.archive_delete');
      }
      await w.context.pool.execute(
        `UPDATE agent_vm_state SET execution_state = 'idle', local_source_version_id = ?
         WHERE agent_id = ?`,
        [w.masterId, w.paired.agentId],
      );
    }
  }, 60_000);

  it('never lets a snapshot of a version and its deletion both through', async () => {
    const w = await cleanupWorld();
    const a = await leaf(w);
    await restoreVersion(w, a);
    // Installed, so the deletion is refused; with the copy gone, only the race decides.
    await w.context.pool.execute(
      "UPDATE agent_vm_state SET execution_state = 'idle', local_source_version_id = ? WHERE agent_id = ?",
      [a, w.paired.agentId],
    );
    const [created, deleted] = await Promise.all([
      snapshotRequest(w, { parentVersionId: a }),
      deletionRequest(w, a),
    ]);
    expect([created.statusCode, deleted.statusCode].filter((s) => s === 202).length).toBeLessThan(
      2,
    );
  });

  it('keeps every cleanup route to administrators', async () => {
    const w = await cleanupWorld();
    for (const [method, url] of [
      ['GET', '/api/v1/admin/local-copy-removals'],
      ['POST', '/api/v1/admin/local-copy-removals'],
      ['GET', '/api/v1/admin/vms/qemu/Win98/version-deletions'],
      ['POST', `/api/v1/admin/vms/qemu/Win98/versions/${w.masterId}/deletion`],
    ] as const) {
      const response = await w.context.app.inject({ method, url });
      expect(response.statusCode, url).toBe(401);
    }
  });
});
