import { randomUUID } from 'node:crypto';
import {
  packageOperationSchema,
  repositorySummarySchema,
  type PackageMetadata,
} from '@emucat/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import {
  GENEROUS_RATE_LIMITS,
  HELLO,
  TestAgent,
  envelope,
  pairAgent,
  wsUrl,
} from './agent-helpers.js';
import {
  signedInAdmin,
  insertVm,
  startBrowserApp,
  TestClient,
  type BrowserTestContext,
} from './browser-app.js';

const endpoint = '/admin/emulator-package-operations';
const agentEndpoint = '/api/v1/agent/emulator-package-operations';
const repository = { host: 'nas.example', port: 22, username: 'emucat', remoteRoot: '/emucat' };
const metadata: PackageMetadata = {
  packageId: 'a'.repeat(64),
  emulatorVersion: '4.2.1',
  formatVersion: 1,
  architecture: 'x64',
  archiveSha256: 'b'.repeat(64),
  archiveSizeBytes: 200,
  expandedSizeBytes: 321,
  fileCount: 2,
};
const verified = {
  result: 'verified',
  archiveSha256: metadata.archiveSha256,
  archiveSizeBytes: metadata.archiveSizeBytes,
};
let context: BrowserTestContext | undefined;
afterEach(async () => {
  await context?.close();
  context = undefined;
});

async function world() {
  const instance = await startBrowserApp({
    emulatorLibraryEnabled: true,
    pairingRateLimits: GENEROUS_RATE_LIMITS,
  });
  context = instance;
  const admin = await signedInAdmin(instance);
  const first = await pairAgent(instance.app, admin);
  const second = await pairAgent(instance.app, admin);
  const repo = repositorySummarySchema.parse(
    (
      await admin.request({
        method: 'POST',
        url: '/admin/repositories',
        payload: { name: 'Isolated repository', ...repository },
      })
    ).json(),
  );
  for (const agent of [first, second]) {
    const result = await admin.request({
      method: 'PUT',
      url: `/admin/repositories/${repo.id}/agents/${agent.agentId}`,
    });
    expect(result.statusCode).toBe(200);
  }
  const authorize = async (input: Record<string, unknown> = {}) => {
    const reply = await admin.request({
      method: 'POST',
      url: endpoint,
      payload: {
        requestId: randomUUID(),
        kind: 'import',
        agentId: first.agentId,
        repositoryId: repo.id,
        variant: 'Baseline',
        ...input,
      },
    });
    expect(reply.statusCode, reply.body).toBe(202);
    return packageOperationSchema.parse(reply.json());
  };
  const call = (
    id: string,
    action?: 'claim' | 'complete' | 'report',
    payload?: object,
    token = first.credential,
    capability = '1',
  ) =>
    instance.app.inject({
      url: `${agentEndpoint}/${id}${action ? `/${action}` : ''}`,
      method: action ? 'POST' : 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        'x-emucat-protocol-version': '1',
        'x-emucat-package-version': capability,
      },
      ...(payload ? { payload } : {}),
    });
  return { instance, admin, repo, first, second, authorize, call };
}

describe('private Emulator Library', () => {
  it('associates an existing VM once and prevents deletion of its exact package', async () => {
    const w = await world();
    const op = await w.authorize();
    expect((await w.call(op.id, 'claim', { repository, package: metadata })).statusCode).toBe(200);
    expect((await w.call(op.id, 'complete', verified)).statusCode).toBe(200);
    await insertVm(w.instance.pool, { emulatorType: '86box', vmName: 'Legacy PC' });
    const url = '/admin/managed-86box/vms/Legacy%20PC';
    const bind = (packageId: string) =>
      w.admin.request({ method: 'POST', url, payload: { packageId, confirmed: true } });
    expect((await w.admin.get(url)).json()).toEqual({ packageId: null });
    expect((await bind('c'.repeat(64))).statusCode).toBe(409);
    const first = await bind(metadata.packageId);
    expect(first.statusCode, first.body).toBe(200);
    expect((await bind(metadata.packageId)).statusCode).toBe(200);
    expect((await bind('c'.repeat(64))).statusCode).toBe(409);
    await expect(
      w.instance.pool.execute(
        "UPDATE virtual_machines SET emulator_package_id = NULL WHERE emulator_type = '86box' AND vm_name = 'Legacy PC'",
      ),
    ).rejects.toThrow('immutable');
    expect(
      (
        await w.admin.request({
          method: 'POST',
          url: endpoint,
          payload: {
            kind: 'delete',
            requestId: randomUUID(),
            agentId: w.first.agentId,
            packageId: metadata.packageId,
          },
        })
      ).statusCode,
    ).toBe(409);
  });
  it('resumes a pre-R1 prepared import without changing its identity, and only wakes capable Agents', async () => {
    const w = await world();
    const op = await w.authorize();
    const claimed = await w.call(op.id, 'claim', { repository, package: metadata });
    expect(claimed.statusCode).toBe(200);
    await w.instance.app.listen({ host: '127.0.0.1', port: 0 });
    const old = await TestAgent.connect(wsUrl(w.instance.app), w.first.credential);
    await old.hello();
    const run = (payload: object) =>
      w.admin.request({ method: 'POST', url: `${endpoint}/${op.id}/run`, payload });
    expect((await run({ action: 'retry' })).statusCode).toBe(409);
    expect(old.received.some((msg) => msg.type === 'server.emulator_package_work')).toBe(false);
    old.close();
    const agent = await TestAgent.connect(wsUrl(w.instance.app), w.first.credential);
    agent.send(envelope('agent.hello', { ...HELLO, emulatorPackages: true }));
    await agent.next('server.welcome');
    try {
      const source = 'C:\\Emulators\\86Box';
      const inspection = packageOperationSchema.parse(
        (await run({ action: 'inspect', source })).json(),
      );
      expect((await agent.next('server.emulator_package_work')).payload.operationId).toBe(op.id);
      const review = {
        packageId: metadata.packageId,
        emulatorVersion: metadata.emulatorVersion,
        sourcePath: source,
        fileCount: metadata.fileCount,
        expandedSizeBytes: metadata.expandedSizeBytes,
        excludedCount: 0,
        dlls: [],
        dllCount: 0,
      };
      const report = (runId: string | null | undefined, updated: object) =>
        w.call(op.id, 'report', { runId, update: { type: 'review', review: updated } });
      expect((await report(randomUUID(), review)).statusCode).toBe(409);
      expect(
        (await report(inspection.workflow?.runId, { ...review, packageId: 'e'.repeat(64) })).json(),
      ).toMatchObject({
        workflow: { phase: 'failed', error: 'source_changed' },
        package: metadata,
      });
      const reinspection = packageOperationSchema.parse(
        (await run({ action: 'inspect', source })).json(),
      );
      expect((await report(reinspection.workflow?.runId, review)).json()).toMatchObject({
        workflow: { phase: 'review' },
      });
      expect((await run({ action: 'confirm', packageId: 'e'.repeat(64) })).statusCode).toBe(409);
      expect(
        (await run({ action: 'confirm', packageId: metadata.packageId })).json(),
      ).toMatchObject({ workflow: { phase: 'queued' } });
      expect(
        (
          await w.call(op.id, 'claim', {
            repository,
            package: { ...metadata, archiveSha256: 'e'.repeat(64) },
          })
        ).statusCode,
      ).toBe(409);
      expect(
        (await w.call(op.id, 'complete', { ...verified, transport: 'sftp' })).json(),
      ).toMatchObject({ id: op.id, state: 'succeeded', transport: 'sftp', package: metadata });
    } finally {
      agent.close();
    }
  });
  it('requires an administrator and a repository-associated Agent with the package protocol', async () => {
    const w = await world();
    const anonymous = new TestClient(w.instance.app);
    expect((await anonymous.get('/admin/emulator-packages')).statusCode).toBe(401);
    expect(
      (await w.admin.request({ method: 'POST', url: endpoint, payload: {}, csrf: false }))
        .statusCode,
    ).toBe(403);
    const op = await w.authorize();
    expect((await w.call(op.id, undefined, undefined, w.second.credential)).statusCode).toBe(404);
    expect((await w.call(op.id, undefined, undefined, w.first.credential, '')).statusCode).toBe(
      400,
    );
    expect(
      (
        await w.call(op.id, 'claim', {
          repository: { ...repository, remoteRoot: '/other' },
          package: metadata,
        })
      ).statusCode,
    ).toBe(409);
    const arbitraryBytes = await w.instance.app.inject({
      url: `${agentEndpoint}/${op.id}/claim`,
      method: 'POST',
      headers: {
        authorization: `Bearer ${w.first.credential}`,
        'x-emucat-protocol-version': '1',
        'x-emucat-package-version': '1',
        'content-type': 'application/octet-stream',
      },
      payload: Buffer.alloc(16, 1),
    });
    expect(arbitraryBytes.statusCode).toBe(415);
    const disabled = new TestClient(
      await w.instance.buildAnother({ emulatorLibraryEnabled: false }),
    );
    expect((await disabled.get('/admin/emulator-packages')).statusCode).toBe(404);
    const stopped = await w.admin.request({
      method: 'POST',
      url: `${endpoint}/${op.id}/cancel`,
      payload: {},
    });
    expect(stopped.json()).toMatchObject({ state: 'cancelled' });
    expect((await w.call(op.id, 'claim', { repository, package: metadata })).statusCode).toBe(409);
    await w.instance.pool.execute("UPDATE users SET role = 'user' WHERE role = 'admin'");
    expect((await w.admin.get('/admin/emulator-packages')).statusCode).toBe(403);
  });

  it('keeps an unpublished reservation private and reconciles the exact bytes after a DB commit failure', async () => {
    const w = await world();
    const op = await w.authorize();
    expect((await w.call(op.id, 'claim', { repository, package: metadata })).json()).toMatchObject({
      state: 'prepared',
    });
    expect((await w.admin.get('/admin/emulator-packages')).json()).toEqual({
      packages: [],
      next: null,
    });
    expect(
      (
        await w.call(op.id, 'claim', {
          repository,
          package: { ...metadata, archiveSha256: 'c'.repeat(64) },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (await w.admin.request({ method: 'POST', url: `${endpoint}/${op.id}/cancel`, payload: {} }))
        .statusCode,
    ).toBe(409);
    await w.instance.pool
      .query(`CREATE TRIGGER c1b_fail_commit BEFORE UPDATE ON emulator_package_operations
      FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'disposable commit failure'`);
    try {
      expect((await w.call(op.id, 'complete', verified)).statusCode).toBe(500);
      expect((await w.admin.get('/admin/emulator-packages')).json()).toEqual({
        packages: [],
        next: null,
      });
    } finally {
      await w.instance.pool.query('DROP TRIGGER c1b_fail_commit');
    }
    expect(
      (await w.call(op.id, 'complete', { ...verified, archiveSizeBytes: 501 })).statusCode,
    ).toBe(409);
    expect((await w.call(op.id, 'complete', verified)).json()).toMatchObject({
      state: 'succeeded',
    });
    expect((await w.call(op.id, 'complete', verified)).json()).toMatchObject({
      state: 'succeeded',
    });

    const duplicate = await w.authorize({ variant: 'Ignored duplicate label' });
    expect(
      (
        await w.call(duplicate.id, 'claim', {
          repository,
          package: { ...metadata, archiveSha256: 'c'.repeat(64) },
        })
      ).json(),
    ).toMatchObject({ state: 'succeeded', package: metadata });
    const variant = await w.authorize({ variant: 'Other ROM collection' });
    const other = { ...metadata, packageId: 'e'.repeat(64), archiveSha256: 'f'.repeat(64) };
    expect((await w.call(variant.id, 'claim', { repository, package: other })).statusCode).toBe(
      200,
    );
    expect(
      (await w.call(variant.id, 'complete', { ...verified, archiveSha256: other.archiveSha256 }))
        .statusCode,
    ).toBe(200);
    expect(
      (await w.admin.get('/admin/emulator-packages'))
        .json()
        .packages.map((pkg: PackageMetadata) => pkg.packageId),
    ).toEqual([metadata.packageId, other.packageId]);
  }, 60_000);

  it('locks a pending deletion, reports a conflict without removal, then records exact deletion and its tombstone', async () => {
    const w = await world();
    const op = await w.authorize();
    await w.call(op.id, 'claim', { repository, package: metadata });
    await w.call(op.id, 'complete', verified);
    const deleteOp = await w.admin.request({
      method: 'POST',
      url: endpoint,
      payload: {
        requestId: randomUUID(),
        kind: 'delete',
        agentId: w.first.agentId,
        packageId: metadata.packageId,
      },
    });
    const id = packageOperationSchema.parse(deleteOp.json()).id;
    expect((await w.call(id, 'claim', { repository, package: null })).statusCode).toBe(200);
    expect(
      (await w.call(id, 'complete', { result: 'failed', code: 'verification_failed' })).json(),
    ).toMatchObject({ state: 'prepared', lastError: 'verification_failed' });
    expect(
      (await w.admin.get(`/admin/emulator-packages/${metadata.packageId}`)).json(),
    ).toMatchObject({ state: 'deleting' });
    expect((await w.call(id, 'complete', verified)).statusCode).toBe(409);
    expect((await w.call(id, 'complete', { result: 'deleted' })).statusCode).toBe(200);
    expect(
      (await w.admin.get(`/admin/emulator-packages/${metadata.packageId}`)).json(),
    ).toMatchObject({ state: 'deleted' });
    const duplicate = await w.authorize();
    expect(
      (await w.call(duplicate.id, 'claim', { repository, package: metadata })).statusCode,
    ).toBe(409);
  });
});
