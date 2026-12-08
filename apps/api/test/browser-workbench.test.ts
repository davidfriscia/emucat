import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  browserLaunchSchema,
  PCJS_REFERENCE_BYTES,
  browserVmDetailSchema,
  mediaUploadResponseSchema,
} from '@emucat/contracts';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { bindReference } from '../src/browser-workbench/reference-store.js';
import {
  decodeRom,
  sha256,
  validateInstall,
  verifyPackage,
} from '../src/browser-workbench/reference-package.js';
import { startBrowserApp, TestClient, type BrowserTestContext } from './browser-app.js';
import { BROWSER_FIXTURE_NAME, seedBrowserVm } from './browser-vm-fixture.js';

const vm = `/browser/vms/pcjs/${encodeURIComponent(BROWSER_FIXTURE_NAME)}`;
const runtimeUrl = `https://runtime.example.test/${'a'.repeat(64)}/runtime.html`;
const assets = {
  bios: Buffer.alloc(PCJS_REFERENCE_BYTES.bios, 0x37),
  cga: Buffer.alloc(PCJS_REFERENCE_BYTES.cga, 0x45),
  install: Buffer.alloc(PCJS_REFERENCE_BYTES.install, 0x19),
};
const reference = {
  packageDigest: 'c'.repeat(64),
  rightsReference: null,
  assets,
};
let context: BrowserTestContext;
let root: string;
let owner: TestClient;
let administrator: TestClient;
let anonymous: TestClient;
let disabled: TestClient;
const ownerId = randomUUID();

beforeAll(async () => {
  context = await startBrowserApp();
  root = join(context.storageRoot, 'browser-assets');
  await mkdir(root);
  const app = await context.buildAnother({
    browserEmulationEnabled: true,
    browserWorkbench: { runtimeUrl, mediaRoot: root },
  });
  const disabledApp = await context.buildAnother({
    browserEmulationEnabled: false,
    browserWorkbench: { runtimeUrl, mediaRoot: root },
  });
  administrator = new TestClient(app);
  expect((await administrator.setup()).statusCode).toBe(201);
  const password = randomUUID();
  await context.pool.execute(
    "INSERT INTO users (id, username, display_name, role, password_hash) VALUES (?, 'owner', 'Owner', 'user', ?)",
    [ownerId, await context.dependencies.passwords.hash(password)],
  );
  owner = new TestClient(app);
  expect((await owner.login('owner', password)).statusCode).toBe(200);
  anonymous = new TestClient(app);
  disabled = new TestClient(disabledApp);
  disabled.cookie = owner.cookie;
  await seedBrowserVm(context.pool, ownerId);
});

afterAll(async () => {
  await context?.close();
});

it('never publishes a partial import and retries safely without overwriting a conflicting asset', async () => {
  expect((await owner.get(`${vm}/launch`)).statusCode).toBe(404);
  const firmware = join(root, 'firmware');
  await mkdir(firmware);
  const blocked = join(firmware, `${sha256(assets.cga)}.bin`);
  await writeFile(blocked, Buffer.alloc(assets.cga.length));
  await expect(bindReference(context.pool, root, reference)).rejects.toThrow(/integrity/);
  expect(await readFile(blocked)).toEqual(Buffer.alloc(assets.cga.length));
  expect(await readFile(join(firmware, `${sha256(assets.bios)}.bin`))).toEqual(assets.bios);
  expect((await owner.get(`${vm}/assets/bios`)).statusCode).toBe(404);
  await rm(blocked);
  await expect(bindReference(context.pool, root, reference)).resolves.toBe('imported');
  await expect(bindReference(context.pool, root, reference)).resolves.toBe('already_imported');
  await expect(
    bindReference(context.pool, root, {
      ...reference,
      packageDigest: 'd'.repeat(64),
      rightsReference: 'historical synthetic declaration',
    }),
  ).rejects.toThrow(/different reference package/);
});

it('gates private asset reads by owner and feature flag and generates the exact zero disk', async () => {
  const launch = await owner.get(`${vm}/launch`);
  expect(launch.statusCode).toBe(200);
  expect(launch.headers['cache-control']).toBe('no-store');
  const data = browserLaunchSchema.parse(launch.json());
  expect(data.runtime.url).toBe(runtimeUrl);
  expect(launch.json()).not.toHaveProperty('rightsReference');
  const bios = await owner.get(`${vm}/assets/bios`);
  expect(bios.rawPayload).toEqual(assets.bios);
  const disk = await owner.get(`${vm}/assets/disk`);
  expect(disk.rawPayload.length).toBe(21_411_840);
  expect(disk.rawPayload.every((byte) => byte === 0)).toBe(true);
  expect(sha256(disk.rawPayload)).toBe(data.assets.disk.sha256);
  for (const path of [`${vm}/launch`, `${vm}/assets/install`, `${vm}/assets/disk`]) {
    expect((await anonymous.get(path)).statusCode).toBe(401);
    expect((await administrator.get(path)).statusCode).toBe(404);
    expect((await disabled.get(path)).statusCode).toBe(404);
  }
});

it('uses the authenticated user as the private screenshot actor, with CSRF, deduplication and existing derivatives', async () => {
  const png = await sharp({ create: { width: 16, height: 12, channels: 3, background: '#facade' } })
    .png()
    .toBuffer();
  const url = `${vm}/screenshots?sha256=${sha256(png)}`;
  const request = {
    method: 'POST' as const,
    url,
    payload: png,
    headers: { 'content-type': 'application/octet-stream' },
  };
  expect((await owner.request({ ...request, csrf: false })).statusCode).toBe(403);
  expect(
    (
      await owner.request({
        ...request,
        headers: { ...request.headers, origin: 'https://runtime.example.test' },
      })
    ).statusCode,
  ).toBe(403);
  expect((await administrator.request(request)).statusCode).toBe(404);
  const uploaded = await owner.request(request);
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  const { mediaId } = mediaUploadResponseSchema.parse(uploaded.json());
  expect((await owner.request(request)).json()).toMatchObject({ mediaId, created: false });
  const [rows] = await context.pool.query(
    'SELECT uploaded_by_user_id, uploaded_by_agent_id, visibility FROM vm_media WHERE id = ?',
    [mediaId],
  );
  expect(rows).toEqual([
    { uploaded_by_user_id: ownerId, uploaded_by_agent_id: null, visibility: 'private' },
  ]);
  const gallery = browserVmDetailSchema.parse((await owner.get(vm)).json());
  expect(gallery.mainImage).toMatchObject({ id: mediaId });
  expect(gallery.gallery).toHaveLength(1);
  const image = `/browser/media/${mediaId}/full`;
  expect((await owner.get(image)).headers['content-type']).toBe('image/jpeg');
  expect((await administrator.get(image)).statusCode).toBe(404);
  expect((await disabled.get(image)).statusCode).toBe(404);
  expect((await anonymous.get(`/catalog/media/${mediaId}/full`)).statusCode).toBe(404);
});

it('parses only firmware data and rejects invalid geometry and unapproved package content', () => {
  expect(decodeRom(Buffer.from('{width:16,values:[0x1234,0x5678,],}'), 4)).toEqual(
    Buffer.from([0x34, 0x12, 0x78, 0x56]),
  );
  expect(() => decodeRom(Buffer.from('{width:8,values:[1+2]}'), 1)).toThrow();
  expect(() => decodeRom(Buffer.from('{width:8,values:[0,256]}'), 2)).toThrow(/numeric/);
  const image = Buffer.alloc(PCJS_REFERENCE_BYTES.install);
  image.writeUInt16LE(512, 11);
  image.writeUInt16LE(720, 19);
  image.writeUInt16LE(2, 22);
  image.writeUInt16LE(9, 24);
  image.writeUInt16LE(2, 26);
  image[21] = 0xfd;
  expect(validateInstall(image)).toBe(image);
  image.writeUInt16LE(18, 24);
  expect(() => validateInstall(image)).toThrow(/geometry/);
  expect(() => verifyPackage(Buffer.from('{"target":"MOON"}'))).toThrow();
});
