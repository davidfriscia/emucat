import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  BROWSER_PERSISTENT_IMAGE_BYTES,
  canonicalPcx86Json,
  persistentHardDiskBinding,
  browserWorkbenchLaunchSchema,
  persistentSaveReceiptSchema,
  type PersistentSave,
} from '@emucat/contracts';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { bindReference } from '../src/browser-workbench/reference-store.js';
import {
  collectPersistentMedia,
  verifyPersistentMedia,
} from '../src/browser-workbench/persistent-media-maintenance.js';
import { startBrowserApp, TestClient, type BrowserTestContext } from './browser-app.js';
import { BROWSER_FIXTURE_NAME, seedBrowserVm } from './browser-vm-fixture.js';

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const browserVm = `/browser/vms/pcjs/${encodeURIComponent(BROWSER_FIXTURE_NAME)}`;
const personal = () => ({
  kind: 'personal-floppy' as const,
  id: randomUUID(),
  label: 'Private test floppy',
  chs: [40, 2, 9, 512] as [number, number, number, 512],
  provenance: { kind: 'blank' as const },
});
let context: BrowserTestContext;
let app: FastifyInstance;
let owner: TestClient;
let other: TestClient;
let anonymous: TestClient;
let mediaRoot: string;

beforeAll(async () => {
  context = await startBrowserApp();
  mediaRoot = join(context.storageRoot, 'browser-assets');
  await mkdir(mediaRoot);
  app = await context.buildAnother({
    browserEmulationEnabled: true,
    browserServerPersistenceEnabled: true,
    browserWorkbench: {
      runtimeUrl: `https://runtime.example.test/${'a'.repeat(64)}/runtime.html`,
      mediaRoot,
    },
  });
  other = new TestClient(app);
  expect((await other.setup()).statusCode).toBe(201);
  anonymous = new TestClient(app);
  owner = new TestClient(app);
  const ownerId = randomUUID();
  const password = randomUUID();
  await context.pool.execute(
    "INSERT INTO users (id, username, display_name, role, password_hash) VALUES (?, 'storage-owner', 'Owner', 'user', ?)",
    [ownerId, await context.dependencies.passwords.hash(password)],
  );
  expect((await owner.login('storage-owner', password)).statusCode).toBe(200);
  await seedBrowserVm(context.pool, ownerId);
  await bindReference(context.pool, mediaRoot, {
    packageDigest: 'c'.repeat(64),
    rightsReference: null,
    assets: {
      bios: Buffer.alloc(65_536, 1),
      cga: Buffer.alloc(8192, 2),
      install: Buffer.alloc(368_640, 3),
    },
  });
});

afterAll(async () => context?.close());

const put = (url: string, payload: Buffer, save?: PersistentSave) => ({
  method: 'PUT' as const,
  url,
  payload,
  headers: {
    'content-type': 'application/octet-stream',
    ...(save
      ? { 'x-emucat-media-save': Buffer.from(JSON.stringify(save)).toString('base64url') }
      : {}),
  },
});
const receipt = (url: string, payload: PersistentSave) => ({
  method: 'POST' as const,
  url: `${url}/receipt`,
  payload,
});
const committed = (response: Awaited<ReturnType<TestClient['request']>>) => {
  expect(response.statusCode, response.body).toBe(200);
  return persistentSaveReceiptSchema.parse(response.json());
};

it('publishes a bounded RAW HDD and masks private metadata, receipts and downloads', async () => {
  const launch = browserWorkbenchLaunchSchema.parse(
    (await owner.get(`${browserVm}/launch`)).json(),
  );
  expect(launch.serverPersistence).toBe(true);
  const binding = persistentHardDiskBinding(launch)!;
  const url = `${browserVm}/server-media/${binding.vmId}`;
  const bytes = Buffer.alloc(21_411_840);
  bytes.write('disposable-hdd-marker', 8192);
  const save: PersistentSave = {
    media: {
      kind: 'hard-disk',
      vmId: binding.vmId,
      slot: 0,
      chs: binding.chs,
      binding: sha256(canonicalPcx86Json(binding.binding)),
    },
    expected: null,
    attempt: randomUUID(),
    sha256: sha256(bytes),
  };
  expect((await owner.get(url)).json()).toEqual({ state: 'absent', revision: null });
  expect((await anonymous.get(url)).statusCode).toBe(401);
  expect((await other.get(url)).statusCode).toBe(404);
  expect((await owner.request({ ...put(url, bytes, save), csrf: false })).statusCode).toBe(403);
  const wrong = await owner.request(put(url, bytes, { ...save, sha256: 'a'.repeat(64) }));
  expect(wrong.statusCode, wrong.body).toBe(422);
  const published = committed(await owner.request(put(url, bytes, save)));
  expect(published).toMatchObject({
    attempt: save.attempt,
    size: bytes.length,
    sha256: save.sha256,
  });
  expect(published.revision).not.toBe(save.attempt);
  const { attempt, ...current } = published;
  expect((await owner.get(url)).json()).toEqual({ state: 'available', value: current });
  expect((await owner.request(receipt(url, save))).json()).toEqual({
    state: 'committed',
    value: { ...current, attempt },
  });
  await context.pool.execute(
    'UPDATE browser_server_media_receipts SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE attempt = ?',
    [save.attempt],
  );
  expect((await owner.request(receipt(url, save))).json()).toEqual({
    state: 'committed',
    value: { ...current, attempt },
  });
  expect((await other.request(receipt(url, save))).statusCode).toBe(404);
  const path = `${url}/revision/${published.revision}`;
  const download = await owner.get(path);
  expect(download.statusCode).toBe(200);
  expect(sha256(download.rawPayload)).toBe(save.sha256);
  expect(download.headers.etag).toBe(`"${published.revision}"`);
  expect((await other.get(path)).statusCode).toBe(404);
  expect(
    (
      await owner.request({
        method: 'GET',
        url: path,
        headers: { origin: 'https://runtime.example.test', 'sec-fetch-site': 'same-site' },
      })
    ).statusCode,
  ).toBe(403);
});

it('discards a disconnected upload and never publishes its partial bytes', async () => {
  const media = personal();
  const path = `/browser/personal-media/${media.id}`;
  const bytes = Buffer.alloc(368_640);
  const save = { media, sha256: sha256(bytes), attempt: randomUUID(), expected: null };
  const target = await app.listen({ host: '127.0.0.1', port: 0 });
  const staging = join(mediaRoot, 'persistent', 'staging');
  await new Promise<void>((resolve, reject) => {
    const req = httpRequest(`${target}/api/v1${path}`, {
      method: 'PUT',
      headers: {
        ...put(path, bytes, save).headers,
        'content-length': bytes.length,
        'x-csrf-token': owner.csrfToken ?? '',
        cookie: `${owner.cookieName}=${owner.cookie ?? ''}`,
      },
    });
    req.on('error', reject);
    req.write(bytes.subarray(0, 64 * 1024), () => {
      void vi
        .waitFor(async () => expect(await readdir(staging)).toHaveLength(1))
        .then(
          () => {
            req.removeListener('error', reject);
            req.on('error', (error) => {
              if ('code' in error && error.code === 'ECONNRESET') resolve();
              else reject(error);
            });
            req.destroy();
          },
          (error: unknown) => {
            req.destroy();
            reject(error);
          },
        );
    });
  });
  await vi.waitFor(async () => expect(await readdir(staging)).toHaveLength(0));
  expect((await owner.get(path)).json()).toEqual({ state: 'absent', revision: null });
  expect((await owner.request(receipt(path, save))).json()).toEqual({ state: 'unresolved' });
  const published = committed(await owner.request(put(path, bytes, save)));
  await new Promise<void>((resolve, reject) => {
    const req = httpRequest(
      `${target}/api/v1${path}/revision/${published.revision}`,
      {
        headers: { cookie: `${owner.cookieName}=${owner.cookie ?? ''}` },
      },
      (response: IncomingMessage) => {
        if (response.statusCode !== 200) {
          response.resume();
          reject(new Error(`Expected download, got ${response.statusCode}`));
          return;
        }
        response.on('error', (error) => {
          if (!('code' in error) || error.code !== 'ECONNRESET') reject(error);
        });
        response.once('data', () => response.destroy());
        response.once('close', resolve);
      },
    );
    req.on('error', reject);
    req.end();
  });
  expect((await owner.get(`${path}/revision/${published.revision}`)).rawPayload).toEqual(bytes);
});

it('arbitrates competing floppy saves, resumes duplicate attempts, and refuses stale history and tombstone resurrection', async () => {
  const media = personal();
  const path = `/browser/personal-media/${media.id}`;
  const bytes = Buffer.alloc(368_640);
  const initial = { media, sha256: sha256(bytes), attempt: randomUUID(), expected: null };
  expect((await owner.request(put(path, bytes))).statusCode).toBe(428);
  expect(
    (
      await owner.request(
        put(path, bytes, { ...initial, media: { ...media, chs: [80, 1, 9, 512] } }),
      )
    ).statusCode,
  ).toBe(422);
  expect(
    (await owner.request(put(path, Buffer.alloc(BROWSER_PERSISTENT_IMAGE_BYTES + 1), initial)))
      .statusCode,
  ).toBe(413);
  const container = Buffer.from(bytes);
  container.writeUInt32BE(0x514649fb);
  expect(
    (await owner.request(put(path, container, { ...initial, sha256: sha256(container) })))
      .statusCode,
  ).toBe(422);
  const initialRevision = committed(await owner.request(put(path, bytes, initial))).revision;
  const later = Buffer.from(bytes);
  later.write('new content', 8192);
  const save = {
    ...initial,
    sha256: sha256(later),
    expected: initialRevision,
    attempt: randomUUID(),
  };
  const compete = { ...save, attempt: randomUUID() };
  const outcomes = await Promise.all([
    owner.request(put(path, later, save)),
    owner.request(put(path, later, compete)),
  ]);
  expect(outcomes.map(({ statusCode }) => statusCode).sort()).toEqual([200, 412]);
  const [winner, loser] = outcomes[0]!.statusCode === 200 ? [save, compete] : [compete, save];
  const winnerRevision = committed(outcomes.find(({ statusCode }) => statusCode === 200)!).revision;
  expect((await owner.request(receipt(path, loser))).json()).toEqual({ state: 'unresolved' });
  expect((await owner.request(put(path, later, winner))).json()).toMatchObject({
    revision: winnerRevision,
  });
  expect((await owner.request(receipt(path, { ...winner, expected: null }))).statusCode).toBe(409);
  expect((await owner.get(`${path}/revision/${initialRevision}`)).statusCode).toBe(412);
  expect((await other.get(path)).json()).toEqual({ state: 'absent', revision: null });
  expect((await other.get(`${path}/revision/${winnerRevision}`)).statusCode).toBe(404);
  expect((await owner.get('/browser/personal-media')).json().items).toEqual(
    expect.arrayContaining([expect.objectContaining({ revision: winnerRevision })]),
  );
  expect((await other.get('/browser/personal-media')).json()).toEqual({ items: [], next: null });
  const rename = await owner.request({
    method: 'PATCH',
    url: path,
    payload: { expected: winnerRevision, label: 'Renamed' },
  });
  expect(rename.statusCode, rename.body).toBe(204);
  const renamed = (await owner.get(path)).json().value;
  expect(renamed).toMatchObject({
    sha256: winner.sha256,
    media: { id: media.id, label: 'Renamed' },
  });
  expect(
    (
      await owner.request({
        method: 'DELETE',
        url: path,
        headers: { 'if-match': `"${renamed.revision}"` },
      })
    ).statusCode,
  ).toBe(204);
  expect(
    (await owner.request(put(path, later, { ...save, attempt: randomUUID() }))).statusCode,
  ).toBe(412);
});

it('keeps the old pointer on a database failure after durable candidate placement and reports corrupt masters unavailable', async () => {
  const media = personal();
  const path = `/browser/personal-media/${media.id}`;
  const bytes = Buffer.alloc(368_640, 0x37);
  const first = { media, expected: null, attempt: randomUUID(), sha256: sha256(bytes) };
  const firstRevision = committed(await owner.request(put(path, bytes, first))).revision;
  const committedDir = join(mediaRoot, 'persistent', 'committed');
  const before = (await readdir(committedDir)).length;
  try {
    await context.pool
      .query(`CREATE TRIGGER fail_persistent_receipt BEFORE INSERT ON browser_server_media_receipts
      FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Disposable receipt fault'`);
    const next = { ...first, attempt: randomUUID(), expected: firstRevision };
    expect((await owner.request(put(path, bytes, next))).statusCode).toBe(503);
    expect((await owner.request(receipt(path, next))).json()).toEqual({ state: 'unresolved' });
    expect((await readdir(committedDir)).length).toBe(before + 1);
    expect((await owner.get(path)).json().value.revision).toBe(firstRevision);
  } finally {
    await context.pool.query('DROP TRIGGER IF EXISTS fail_persistent_receipt');
  }
  const [rows] = await context.pool.execute(
    'SELECT CONCAT(file_id) AS id FROM browser_server_media WHERE media_id = ?',
    [media.id],
  );
  const [row] = Array.isArray(rows) ? rows : [];
  if (!row || !('id' in row) || typeof row.id !== 'string')
    throw new Error('Expected committed media file');
  const image = join(committedDir, `${row.id}.raw`);
  const original = await readFile(image);
  try {
    await writeFile(image, Buffer.alloc(original.length));
    expect((await owner.get(path)).statusCode).toBe(503);
  } finally {
    await writeFile(image, original);
  }
  const inventory = async () => {
    const entries = [];
    for await (const entry of verifyPersistentMedia(context.pool, mediaRoot)) entries.push(entry);
    return entries;
  };
  const keep = await inventory();
  expect(keep).toContainEqual(
    expect.objectContaining({ revision: firstRevision, sha256: first.sha256 }),
  );
  expect(await collectPersistentMedia(context.pool, mediaRoot)).toBeGreaterThanOrEqual(1);
  expect(await inventory()).toEqual(keep);
  expect((await owner.get(path)).json().value.revision).toBe(firstRevision);
});
