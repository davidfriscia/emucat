import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  browserFloppyShapes,
  PCJS_REFERENCE_BYTES,
  browserSoftwareAdminPageSchema,
  browserSoftwareImportResultSchema,
  browserSoftwareQuerySchema,
  browserSoftwareRecordSchema,
  browserSoftwareWorkbenchPageSchema,
  browserLaunchSchema,
  type BrowserSoftwareGeometry,
  type BrowserSoftwareImport,
  type SaveBrowserSoftwareRecord,
} from '@emucat/contracts';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { digest } from '../src/browser-library/software/assets.js';
import { getMountAsset, listMounts } from '../src/browser-library/software/store.js';
import { bindReference } from '../src/browser-workbench/reference-store.js';
import {
  ADMIN_PASSWORD,
  TestClient,
  startBrowserApp,
  type BrowserTestContext,
} from './browser-app.js';
import { BROWSER_FIXTURE_NAME, seedBrowserVm } from './browser-vm-fixture.js';

const vm = `/browser/vms/pcjs/${encodeURIComponent(BROWSER_FIXTURE_NAME)}/library`;
const adminUrl = '/browser/software';
const floppy360 = { cylinders: 40, heads: 2, sectorsPerTrack: 9, bytesPerSector: 512 } as const;
const floppy1200 = { cylinders: 80, heads: 2, sectorsPerTrack: 15, bytesPerSector: 512 } as const;
const reference = {
  packageDigest: 'd'.repeat(64),
  rightsReference: null,
  assets: {
    bios: Buffer.alloc(PCJS_REFERENCE_BYTES.bios, 0x35),
    cga: Buffer.alloc(PCJS_REFERENCE_BYTES.cga, 0x55),
    install: Buffer.alloc(PCJS_REFERENCE_BYTES.install, 0x77),
  },
};

let context: BrowserTestContext;
let root: string;
let admin: TestClient;
let owner: TestClient;
let anonymous: TestClient;
let adminOnly: TestClient;

beforeAll(async () => {
  context = await startBrowserApp();
  const auth = new TestClient(context.app);
  expect((await auth.setup()).statusCode).toBe(201);
  root = join(context.storageRoot, 'software-assets');
  await mkdir(root);
  const routeApp = await context.buildAnother({
    browserEmulationEnabled: true,
    browserWorkbench: {
      mediaRoot: root,
      runtimeUrl: `https://runtime.example.test/${'a'.repeat(64)}/runtime.html`,
    },
  });
  const libraryOnly = await context.buildAnother({
    browserEmulationEnabled: true,
    browserLibraryMediaRoot: root,
  });
  adminOnly = new TestClient(libraryOnly);
  adminOnly.cookie = auth.cookie;
  admin = new TestClient(routeApp);
  admin.cookie = auth.cookie;
  admin.csrfToken = auth.csrfToken;
  const id = randomUUID();
  const password = randomUUID();
  await context.pool.execute(
    "INSERT INTO users (id, username, display_name, role, password_hash) VALUES (?, 'owner', 'Owner', 'user', ?)",
    [id, await context.dependencies.passwords.hash(password)],
  );
  const ownerAuth = new TestClient(context.app);
  expect((await ownerAuth.login('owner', password)).statusCode).toBe(200);
  owner = new TestClient(routeApp);
  owner.cookie = ownerAuth.cookie;
  owner.csrfToken = ownerAuth.csrfToken;
  anonymous = new TestClient(routeApp);
  await seedBrowserVm(context.pool, id);
  await bindReference(context.pool, root, reference);
});

afterAll(async () => {
  await context?.close();
});

async function record(payload: SaveBrowserSoftwareRecord) {
  const result = await admin.request({ method: 'POST', url: `${adminUrl}/records`, payload });
  expect(result.statusCode, result.body).toBe(payload.id ? 200 : 201);
  return browserSoftwareRecordSchema.parse(result.json());
}

function image(
  name: string,
  bytes: Buffer,
  geometry: BrowserSoftwareGeometry,
): BrowserSoftwareImport['images'][number] {
  return {
    name,
    status: 'published',
    label: null,
    sha256: digest(bytes),
    base64: bytes.toString('base64'),
    metadata: { originalFilename: `${name}.img`, mediaKind: 'floppy', format: 'raw', geometry },
  };
}

async function batch(payload: BrowserSoftwareImport, expected: number) {
  const result = await admin.request({ method: 'POST', url: `${adminUrl}/import`, payload });
  expect(result.statusCode, result.body).toBe(expected);
  return browserSoftwareImportResultSchema.parse(result.json());
}

it('reconciles the exact existing B2 media once and gates both views before access', async () => {
  expect((await anonymous.get(adminUrl)).statusCode).toBe(401);
  expect((await owner.get(adminUrl)).statusCode).toBe(403);
  expect((await adminOnly.get(adminUrl)).statusCode).toBe(200);
  expect((await adminOnly.get(vm)).statusCode).toBe(404);
  expect((await anonymous.get(vm)).statusCode).toBe(401);
  expect((await admin.get(vm)).statusCode).toBe(404);
  const disabled = new TestClient(context.app);
  disabled.cookie = owner.cookie;
  expect((await disabled.get(vm)).statusCode).toBe(404);
  const first = await owner.get(vm);
  expect(first.statusCode, first.body).toBe(200);
  expect(first.headers['cache-control']).toBe('no-store');
  const listing = browserSoftwareWorkbenchPageSchema.parse(first.json());
  const launch = browserLaunchSchema.parse(
    (await owner.get(vm.replace(/\/library$/, '/launch'))).json(),
  );
  expect(listing.reference?.image.sha256).toBe(launch.assets.install.sha256);
  const referenceImage = listing.items.find(({ image }) => image.id === listing.referenceImageId);
  expect(referenceImage?.image).toMatchObject({
    availability: 'available',
    capacity: 360,
    compatibleDrives: [0, 1],
    sha256: digest(reference.assets.install),
    size: reference.assets.install.length,
  });
  expect((await admin.get(`${vm}/${listing.referenceImageId}`)).statusCode).toBe(404);
  expect((await owner.get(`${vm}/${listing.referenceImageId}`)).rawPayload).toEqual(
    reference.assets.install,
  );
  expect(browserSoftwareWorkbenchPageSchema.parse((await owner.get(vm)).json())).toEqual(listing);
  expect(await readdir(join(root, 'library'))).toEqual([`${digest(reference.assets.install)}.bin`]);
  const disabledAdmin = new TestClient(context.app);
  expect((await disabledAdmin.login('admin', ADMIN_PASSWORD)).statusCode).toBe(200);
  expect((await disabledAdmin.get(adminUrl)).statusCode).toBe(404);
});

it('creates a complete ordered collection atomically and reports duplicate titles', async () => {
  const entry = (name: string) => ({ name, status: 'published' as const, metadata: {} });
  const collection = {
    title: entry('Atomic fixture'),
    release: entry('1.0'),
    distribution: { ...entry('English edition'), metadata: { language: 'en' } },
    set: entry('Two disks'),
  };
  const images = [
    { ...image('Atomic first disk', Buffer.alloc(368_640, 0x76), floppy360), label: 'First' },
    { ...image('Atomic second disk', Buffer.alloc(368_640, 0x79), floppy360), label: 'Second' },
  ];
  const titles = async () =>
    browserSoftwareAdminPageSchema.parse(
      (await admin.get(`${adminUrl}?kind=title&q=Atomic`)).json(),
    ).items;
  expect((await batch({ mode: 'preview', collection, images }, 200)).committed).toBe(false);
  expect(await titles()).toEqual([]);
  const invalid = { ...images[0]!, sha256: 'f'.repeat(64) };
  expect(
    (await batch({ mode: 'commit', collection, images: [invalid] }, 200)).items[0]?.conflict,
  ).toBe('digest_mismatch');
  expect(await titles()).toEqual([]);
  const result = await batch({ mode: 'commit', collection, images }, 201);
  expect(result).toMatchObject({ committed: true, revision: 1, setId: expect.any(String) });
  expect(await titles()).toHaveLength(1);
  const mounted = browserSoftwareWorkbenchPageSchema.parse(
    (await owner.get(`${vm}?parentId=${result.setId}`)).json(),
  );
  expect(mounted.items.map(({ item }) => [item?.ordinal, item?.label])).toEqual([
    [1, 'First'],
    [2, 'Second'],
  ]);
  expect(
    (
      await admin.request({
        method: 'POST',
        url: `${adminUrl}/import`,
        payload: { mode: 'preview', collection, images },
      })
    ).statusCode,
  ).toBe(409);
});

it('supports hierarchy, search/facets, batch preview/commit, ordering, retirement and exact geometry', async () => {
  const title = await record({
    kind: 'title',
    name: 'Synthetic tools',
    parentId: null,
    status: 'published',
    metadata: {},
  });
  const release = await record({
    kind: 'release',
    name: '1.0',
    parentId: title.id,
    status: 'published',
    metadata: { version: '1' },
  });
  const distribution = await record({
    kind: 'distribution',
    name: 'Italian edition',
    parentId: release.id,
    status: 'published',
    metadata: { language: 'it' },
  });
  const set = await record({
    kind: 'set',
    name: 'Setup media',
    parentId: distribution.id,
    status: 'published',
    metadata: {},
  });
  const one = image('Synthetic 1200', Buffer.alloc(1_228_800, 0x12), floppy1200);
  const wrong = image('Same size, wrong CHS', Buffer.alloc(368_640, 0x14), {
    ...floppy360,
    cylinders: 80,
    heads: 1,
  });
  const body = { setId: set.id, revision: set.revision, images: [one, wrong] };

  expect(
    (
      await admin.request({
        method: 'POST',
        url: `${adminUrl}/import`,
        payload: { ...body, mode: 'preview' },
        csrf: false,
      })
    ).statusCode,
  ).toBe(403);
  const bad = await batch(
    { ...body, mode: 'commit', images: [one, { ...wrong, sha256: 'f'.repeat(64) }] },
    200,
  );
  expect(bad).toMatchObject({
    committed: false,
    revision: 1,
    items: [{ conflict: null }, { conflict: 'digest_mismatch' }],
  });
  const preview = await batch({ ...body, mode: 'preview' }, 200);
  expect(preview.items.map(({ conflict }) => conflict)).toEqual([null, null]);
  const before = browserSoftwareWorkbenchPageSchema.parse(
    (await owner.get(`${vm}?language=it`)).json(),
  );
  expect(before.items).toEqual([]);

  const committed = await batch({ ...body, mode: 'commit' }, 201);
  const firstId = committed.items[0]!.imageId!;
  const secondId = committed.items[1]!.imageId!;
  expect(committed.revision).toBe(2);
  const paths = `${vm}?language=it&format=raw&q=Synthetic&limit=1`;
  const firstPage = browserSoftwareWorkbenchPageSchema.parse((await owner.get(paths)).json());
  expect(firstPage).toMatchObject({
    nextOffset: 1,
    items: [{ image: { id: firstId, capacity: 1200 } }],
  });
  const secondPage = browserSoftwareWorkbenchPageSchema.parse(
    (await owner.get(`${paths}&offset=1`)).json(),
  );
  expect(secondPage).toMatchObject({
    nextOffset: null,
    items: [
      {
        image: { id: secondId, capacity: null, availability: 'incompatible', compatibleDrives: [] },
      },
    ],
  });
  const onlySet = browserSoftwareWorkbenchPageSchema.parse(
    (await owner.get(`${vm}?parentId=${set.id}`)).json(),
  );
  expect(onlySet.items.map(({ set }) => set.id)).toEqual([set.id, set.id]);
  expect((await owner.get(`${vm}/${secondId}`)).statusCode).toBe(422);
  expect(digest((await owner.get(`${vm}/${firstId}`)).rawPayload)).toBe(one.sha256);

  const orderUrl = `${adminUrl}/sets/${set.id}/items`;
  const items = [
    { imageId: secondId, label: 'First now' },
    { imageId: firstId, label: null },
  ];
  expect(
    (await admin.request({ method: 'PUT', url: orderUrl, payload: { revision: 1, items } }))
      .statusCode,
  ).toBe(412);
  expect(
    (
      await admin.request({
        method: 'PUT',
        url: orderUrl,
        payload: { revision: 2, items: [items[0], items[0]] },
      })
    ).statusCode,
  ).toBe(409);
  const ordered = await admin.request({
    method: 'PUT',
    url: orderUrl,
    payload: { revision: 2, items },
  });
  expect(ordered.statusCode, ordered.body).toBe(200);
  expect(
    browserSoftwareWorkbenchPageSchema
      .parse((await owner.get(`${vm}?language=it`)).json())
      .items.map(({ item, image }) => [item.ordinal, item.label, image.id]),
  ).toEqual([
    [1, 'First now', secondId],
    [2, null, firstId],
  ]);
  expect(
    (
      await admin.request({
        method: 'DELETE',
        url: `${adminUrl}/records/image/${firstId}?revision=1`,
      })
    ).statusCode,
  ).toBe(409);
  await record({
    kind: 'distribution',
    id: distribution.id,
    revision: distribution.revision,
    parentId: release.id,
    name: distribution.name,
    status: 'retired',
    metadata: { language: 'it' },
  });
  expect((await owner.get(`${vm}/${firstId}`)).statusCode).toBe(404);
  expect(
    browserSoftwareAdminPageSchema.parse(
      (await admin.get(`${adminUrl}?kind=distribution&language=it&status=retired`)).json(),
    ).items,
  ).toHaveLength(1);
});

it('reuses immutable bytes, distinguishes logical duplicates, and serves no tampered or partial batch', async () => {
  const b2 = image('Secondary B2 logical image', reference.assets.install, floppy360);
  const badImage = image('Blocked media', Buffer.alloc(368_640, 0x99), floppy360);
  const corrupt = join(root, 'library', `${badImage.sha256}.bin`);
  await writeFile(corrupt, Buffer.alloc(368_640, 0x98));
  const failed = await admin.request({
    method: 'POST',
    url: `${adminUrl}/import`,
    payload: { mode: 'commit', images: [b2, badImage] },
  });

  expect(failed.statusCode, failed.body).toBe(503);
  expect(
    browserSoftwareAdminPageSchema.parse(
      (await admin.get(`${adminUrl}?kind=image&q=Secondary`)).json(),
    ).items,
  ).toEqual([]);
  const [previewItem] = (await batch({ mode: 'preview', images: [b2] }, 200)).items;
  expect(previewItem).toMatchObject({ duplicateAsset: true, conflict: null, imageId: null });
  await batch({ mode: 'commit', images: [b2] }, 201);
  const duplicate = await batch({ mode: 'commit', images: [b2] }, 200);
  expect(duplicate.items[0]).toMatchObject({
    duplicateAsset: true,
    conflict: 'duplicate_name',
    imageId: null,
  });
  expect(await readFile(corrupt)).toEqual(Buffer.alloc(368_640, 0x98));
  const page = browserSoftwareWorkbenchPageSchema.parse((await owner.get(vm)).json());
  expect(page.items.some(({ image }) => image.name === b2.name)).toBe(false);
  const standalone = page.standaloneImages.find(({ name }) => name === b2.name);
  expect(standalone).toMatchObject({
    availability: 'available',
    originalFilename: `${b2.name}.img`,
  });
  expect((await owner.get(`${vm}/${standalone!.id}`)).rawPayload).toEqual(reference.assets.install);
  const filtered = browserSoftwareWorkbenchPageSchema.parse(
    (await owner.get(`${vm}?q=unmatched&offset=500`)).json(),
  );
  expect(filtered.reference?.image.id).toBe(page.referenceImageId);
  const b2Path = join(root, 'library', `${b2.sha256}.bin`);
  await writeFile(b2Path, Buffer.alloc(368_640, 0x11));
  try {
    expect((await owner.get(`${vm}/${page.referenceImageId}`)).statusCode).toBe(503);
  } finally {
    await writeFile(b2Path, reference.assets.install);
  }
});

it('lists 720 KiB immutable media only for a bay admitting its exact CHS', async () => {
  const raw = Buffer.alloc(737_280, 0x45);
  const disk = image('Synthetic 720 KiB', raw, { ...floppy360, cylinders: 80 });
  const wrong = image('Synthetic 720 KiB wrong CHS', raw, { ...floppy360, heads: 4 });
  const stored = await batch({ mode: 'commit', images: [disk, wrong] }, 201);
  const [exact, mismatch] = stored.items.map(({ imageId }) => imageId);
  if (!exact || !mismatch) throw new Error('Expected both shapes in the private library.');
  const drives = [[browserFloppyShapes[360]], [browserFloppyShapes[360], browserFloppyShapes[720]]];
  const query = browserSoftwareQuerySchema.parse({ q: 'Synthetic 720 KiB' });
  const result = await listMounts(context.pool, root, query, false, drives);
  expect(browserSoftwareWorkbenchPageSchema.parse(result).standaloneImages).toEqual([
    expect.objectContaining({
      id: exact,
      capacity: 720,
      compatibleDrives: [1],
      availability: 'available',
    }),
    expect.objectContaining({
      id: mismatch,
      capacity: null,
      compatibleDrives: [],
      availability: 'incompatible',
    }),
  ]);
  await expect(getMountAsset(context.pool, exact, drives)).resolves.toEqual({
    size: raw.length,
    sha256: disk.sha256,
  });
  await expect(getMountAsset(context.pool, mismatch, drives)).rejects.toMatchObject({
    code: 'software_incompatible',
  });
  expect((await owner.get(`${vm}/${exact}`)).statusCode).toBe(422);
});
