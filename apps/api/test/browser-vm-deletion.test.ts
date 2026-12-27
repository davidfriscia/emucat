import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vmDeletionStatusSchema } from '@emucat/contracts';
import type { RowDataPacket } from 'mysql2/promise';
import { expect, it } from 'vitest';
import { purgeBrowserVmDeletion } from '../src/cleanup/browser-vm-deletion.js';
import { cleanVmServerMedia } from '../src/cleanup/vm-deletion-server-media.js';
import { readVmDeletionStatus } from '../src/cleanup/vm-deletion-status.js';
import { insertMedia, signedInAdmin, startBrowserApp, TestClient } from './browser-app.js';
import { BROWSER_FIXTURE_NAME, seedBrowserVm } from './browser-vm-fixture.js';

it('fences an owner’s Browser VM and retries only its verified persistent files', async () => {
  const mediaRoot = await mkdtemp(join(tmpdir(), 'emucat-browser-deletion-'));
  const app = await startBrowserApp({
    browserEmulationEnabled: true,
    browserLibraryMediaRoot: mediaRoot,
    browserWorkbench: {
      protocol: 1,
      mediaRoot,
      runtimeUrl: `http://127.0.0.1/${'a'.repeat(64)}/runtime.html`,
    },
  });
  try {
    const admin = await signedInAdmin(app);
    const {
      pool,
      storageRoot,
      dependencies: { storage },
    } = app;
    const [[user]] = await pool.execute<RowDataPacket[]>(
      "SELECT id FROM users WHERE role = 'admin' LIMIT 1",
    );
    const owner = user?.id as string;
    await seedBrowserVm(pool, owner);
    const vm = { emulatorType: 'pcjs' as const, vmName: BROWSER_FIXTURE_NAME };
    const path = `/browser/vms/pcjs/${encodeURIComponent(vm.vmName)}`;
    const [[identity]] = await pool.execute<RowDataPacket[]>(
      'SELECT b.storage_id, n.id AS namespace_id FROM browser_vms b CROSS JOIN browser_storage_namespace n WHERE b.vm_name = ?',
      [vm.vmName],
    );
    const storageId = identity?.storage_id as string;
    const namespace = identity?.namespace_id as string;
    const gallery = await insertMedia(app, vm);
    const parent = join(mediaRoot, 'persistent', 'committed');
    await mkdir(parent, { recursive: true });
    const disk = Buffer.alloc(512, 7);
    const sha = createHash('sha256').update(disk).digest('hex');
    const fileId = randomUUID();
    const floppy = randomUUID();
    const floppyFile = randomUUID();
    const diskPath = join(parent, `${fileId}.raw`);
    await writeFile(diskPath, Buffer.alloc(512, 8));
    await writeFile(join(parent, `${floppyFile}.raw`), disk);
    await pool.execute(
      `INSERT INTO browser_server_media
        (owner_id, kind, media_id, vm_id, revision, metadata, file_id, sha256, byte_length)
       VALUES (?, 'hard-disk', ?, ?, ?, '{}', ?, ?, 512),
              (?, 'personal-floppy', ?, NULL, ?, '{}', ?, ?, 512)`,
      [
        owner,
        storageId,
        storageId,
        randomUUID(),
        fileId,
        sha,
        owner,
        floppy,
        randomUUID(),
        floppyFile,
        sha,
      ],
    );
    await pool.execute(
      `INSERT INTO browser_nvram (vm_id, revision, target, record, definition_digest, codec)
       VALUES (?, ?, '{}', '{}', UNHEX(?), 'fixture')`,
      [storageId, randomUUID(), sha],
    );
    const lease = { revision: null, token: randomUUID(), epoch: 1 };
    const leaseRequest = (method: 'PUT' | 'DELETE') =>
      admin.request({
        method,
        url: `${path}/hardware-lease`,
        payload: lease,
      });
    const leaseResult = await leaseRequest('PUT');
    expect(leaseResult.statusCode, leaseResult.body).toBe(204);
    const request = {
      method: 'POST' as const,
      url: `${path}/deletion`,
      payload: { requestId: randomUUID() },
    };
    expect((await admin.request(request)).json()).toMatchObject({
      error: { code: 'browser_vm_busy' },
    });
    expect((await leaseRequest('DELETE')).statusCode).toBe(204);
    const accepted = await admin.request(request);
    expect(accepted.statusCode, accepted.body).toBe(202);
    const status = vmDeletionStatusSchema.parse(accepted.json());
    expect(status).toMatchObject({
      state: 'deleting',
      browserStorageIdentity: { deploymentId: namespace, vmId: storageId },
    });
    const statusPath = `/browser/vm-deletions/${status.id}`;
    expect((await admin.request(request)).json()).toMatchObject({ id: status.id });
    expect((await admin.get(path)).statusCode).toBe(404);
    expect((await admin.get(`/browser/media/${gallery.id}/full`)).statusCode).toBe(404);
    expect((await leaseRequest('PUT')).statusCode).toBe(404);
    expect((await new TestClient(app.app).get(statusPath)).statusCode).toBe(401);
    expect((await admin.get(`/admin/vm-deletions/${status.id}`)).statusCode).toBe(404);
    await expect(readVmDeletionStatus(pool, status.id, randomUUID())).rejects.toMatchObject({
      code: 'vm_deletion_not_found',
    });
    await expect(
      pool.execute(
        "UPDATE browser_server_media SET revision = ? WHERE vm_id = ? AND kind = 'hard-disk'",
        [randomUUID(), storageId],
      ),
    ).rejects.toMatchObject({ errno: 30053 });
    await expect(
      pool.execute('UPDATE browser_nvram SET revision = ? WHERE vm_id = ?', [
        randomUUID(),
        storageId,
      ]),
    ).rejects.toMatchObject({ errno: 30053 });

    expect(await cleanVmServerMedia(pool, status.id, storage)).toBe('more');
    expect(await cleanVmServerMedia(pool, status.id, storage)).toBe('finished');
    await expect(purgeBrowserVmDeletion(pool, status.id, mediaRoot)).rejects.toMatchObject({
      code: 'vm_deletion_media_integrity',
    });
    expect((await admin.get(statusPath)).json()).toMatchObject({ state: 'deleting' });
    expect(await readFile(diskPath)).toEqual(Buffer.alloc(512, 8));
    await writeFile(diskPath, disk);
    await purgeBrowserVmDeletion(pool, status.id, mediaRoot);
    await purgeBrowserVmDeletion(pool, status.id, mediaRoot);
    expect((await admin.get(statusPath)).json()).toMatchObject({
      state: 'completed_unconfirmed',
      browserStorageIdentity: { vmId: storageId },
    });
    await expect(stat(diskPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(join(storageRoot, gallery.jpegKey))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(await readFile(join(parent, `${floppyFile}.raw`))).toEqual(disk);
    const [[left]] = await pool.execute<RowDataPacket[]>(
      `SELECT (SELECT COUNT(*) FROM browser_nvram WHERE vm_id = ?) AS nvram,
        (SELECT COUNT(*) FROM browser_server_media WHERE vm_id = ?) AS disks,
        (SELECT COUNT(*) FROM browser_server_media WHERE media_id = ?) AS personal`,
      [storageId, storageId, floppy],
    );
    expect(left).toMatchObject({ nvram: 0, disks: 0, personal: 1 });
    await seedBrowserVm(pool, owner);
    const replacement = await admin.get(path);
    expect(replacement.statusCode, replacement.body).toBe(200);
    expect((await admin.request(request)).json()).toMatchObject({
      id: status.id,
      state: 'completed_unconfirmed',
      browserStorageIdentity: { vmId: storageId },
    });
    await purgeBrowserVmDeletion(pool, status.id, mediaRoot);
    expect((await admin.get(path)).statusCode).toBe(200);
  } finally {
    await app.close();
    await rm(mediaRoot, { recursive: true, force: true });
  }
});
