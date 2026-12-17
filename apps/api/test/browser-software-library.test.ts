import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  browserFloppyShapes,
  PCJS_REFERENCE_BYTES,
  browserSoftwareAdminPageSchema,
  browserSoftwareImportResultSchema,
  browserSoftwareQuerySchema,
  browserSoftwareOverviewSchema,
  browserSoftwareRecordSchema,
  browserSoftwareWorkbenchPageSchema,
  browserLaunchSchema,
  BROWSER_OPTICAL_UPLOAD_CHUNK_BYTES,
  type BrowserSoftwareGeometry,
  type BrowserSoftwareImport,
  type SaveBrowserSoftwareRecord,
} from '@emucat/contracts';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { digest } from '../src/browser-library/software/assets.js';
import { SOURCE_COMMIT, XT_5160_TUPLE } from '../src/browser-library/hardware/package.js';
import {
  SOFTWARE_ROOT_MARKER,
  SoftwareFilesystem,
} from '../src/browser-library/software/filesystem.js';
import { SoftwareScans } from '../src/browser-library/software/scans.js';
import {
  getMountAsset,
  getOpticalAsset,
  listMounts,
} from '../src/browser-library/software/store.js';
import { bindReference } from '../src/browser-workbench/reference-store.js';
import {
  ADMIN_PASSWORD,
  TestClient,
  startBrowserApp,
  type BrowserTestContext,
} from './browser-app.js';
import { BROWSER_FIXTURE_NAME, seedBrowserVm } from './browser-vm-fixture.js';
import { iso9660Fixture } from './iso9660-fixture.js';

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
let softwareRoot: string;
let admin: TestClient;
let owner: TestClient;
let anonymous: TestClient;
let adminOnly: TestClient;
let ownerId: string;

beforeAll(async () => {
  context = await startBrowserApp();
  const auth = new TestClient(context.app);
  expect((await auth.setup()).statusCode).toBe(201);
  root = join(context.storageRoot, 'software-assets');
  await mkdir(root);
  softwareRoot = join(root, 'software-library');
  await mkdir(softwareRoot);
  await writeFile(join(softwareRoot, SOFTWARE_ROOT_MARKER), 'emucat-software-library-v1\n');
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
  ownerId = randomUUID();
  const password = randomUUID();
  await context.pool.execute(
    "INSERT INTO users (id, username, display_name, role, password_hash) VALUES (?, 'owner', 'Owner', 'user', ?)",
    [ownerId, await context.dependencies.passwords.hash(password)],
  );
  const ownerAuth = new TestClient(context.app);
  expect((await ownerAuth.login('owner', password)).statusCode).toBe(200);
  owner = new TestClient(routeApp);
  owner.cookie = ownerAuth.cookie;
  owner.csrfToken = ownerAuth.csrfToken;
  anonymous = new TestClient(routeApp);
  await seedBrowserVm(context.pool, ownerId);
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

it('serves the exact bound B2 media without re-creating the legacy catalog and gates access', async () => {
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
  expect(listing.items).toEqual([]);
  const referenceImage = listing.reference;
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
  expect(result).toMatchObject({ committed: true, revision: 3, setId: expect.any(String) });
  expect(
    await readFile(
      join(
        softwareRoot,
        'Atomic fixture',
        '1.0',
        'English edition',
        'Two disks',
        'Atomic first disk.img',
      ),
    ),
  ).toEqual(Buffer.from(images[0]!.base64, 'base64'));
  expect(await titles()).toHaveLength(1);
  const verified = await scan({ settle: false, verify: true });
  expect(verified.status, JSON.stringify(verified)).toBe('completed');
  expect(verified.counts).toMatchObject({ processed: 2, unchanged: 2, deferred: 0 });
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
  const wrong = image('Synthetic 160', Buffer.alloc(163_840, 0x14), {
    cylinders: 40,
    heads: 1,
    sectorsPerTrack: 8,
    bytesPerSector: 512,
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
  expect(committed.revision).toBe(3);
  const paths = `${vm}?language=it&format=raw&q=Synthetic&limit=1`;
  const firstPage = browserSoftwareWorkbenchPageSchema.parse((await owner.get(paths)).json());
  expect(firstPage).toMatchObject({
    nextOffset: 1,
    items: [
      {
        image: { id: secondId, capacity: null, availability: 'incompatible', compatibleDrives: [] },
      },
    ],
  });
  const secondPage = browserSoftwareWorkbenchPageSchema.parse(
    (await owner.get(`${paths}&offset=1`)).json(),
  );
  expect(secondPage).toMatchObject({
    nextOffset: null,
    items: [
      {
        image: { id: firstId, capacity: 1200 },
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
    { imageId: firstId, label: 'First now' },
    { imageId: secondId, label: null },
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
        payload: { revision: 3, items: [items[0], items[0]] },
      })
    ).statusCode,
  ).toBe(409);
  const ordered = await admin.request({
    method: 'PUT',
    url: orderUrl,
    payload: { revision: 3, items },
  });
  expect(ordered.statusCode, ordered.body).toBe(200);
  expect(
    browserSoftwareWorkbenchPageSchema
      .parse((await owner.get(`${vm}?language=it`)).json())
      .items.map(({ item, image }) => [item.ordinal, item.label, image.id]),
  ).toEqual([
    [1, 'First now', firstId],
    [2, null, secondId],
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

it('refuses filename collisions, leaves originals untouched and does not serve tampered media', async () => {
  const b2 = image('Secondary B2 logical image', reference.assets.install, floppy360);
  const badImage = image('Blocked media', Buffer.alloc(368_640, 0x99), floppy360);
  const uploadDirectory = join(
    softwareRoot,
    'Imported Software',
    'Unspecified',
    'Standard',
    'Installation Disks',
  );
  await mkdir(uploadDirectory, { recursive: true });
  const corrupt = join(uploadDirectory, badImage.metadata.originalFilename);
  await writeFile(corrupt, Buffer.alloc(368_640, 0x98));
  const failed = await admin.request({
    method: 'POST',
    url: `${adminUrl}/import`,
    payload: { mode: 'commit', images: [b2, badImage] },
  });

  expect(failed.statusCode, failed.body).toBe(200);
  expect(browserSoftwareImportResultSchema.parse(failed.json()).items[1]?.conflict).toBe(
    'duplicate_name',
  );
  expect(
    browserSoftwareAdminPageSchema.parse(
      (await admin.get(`${adminUrl}?kind=image&q=Secondary`)).json(),
    ).items,
  ).toEqual([]);
  const [previewItem] = (await batch({ mode: 'preview', images: [b2] }, 200)).items;
  expect(previewItem).toMatchObject({ conflict: null, imageId: null });
  await batch({ mode: 'commit', images: [b2] }, 201);
  const duplicate = await batch({ mode: 'commit', images: [b2] }, 200);
  expect(duplicate.items[0]).toMatchObject({
    conflict: 'duplicate_name',
    imageId: null,
  });
  expect(await readFile(corrupt)).toEqual(Buffer.alloc(368_640, 0x98));
  const page = browserSoftwareWorkbenchPageSchema.parse((await owner.get(vm)).json());
  const imageRecord = page.items.find(({ image }) => image.name === b2.name)?.image;
  expect(imageRecord).toMatchObject({
    availability: 'available',
    originalFilename: `${b2.name}.img`,
  });
  expect((await owner.get(`${vm}/${imageRecord!.id}`)).rawPayload).toEqual(
    reference.assets.install,
  );
  const imported = join(uploadDirectory, b2.metadata.originalFilename);
  await writeFile(imported, Buffer.alloc(368_640, 0x11));
  expect((await owner.get(`${vm}/${imageRecord!.id}`)).statusCode).toBe(503);
  await writeFile(imported, reference.assets.install);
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
  const wrongBytes = Buffer.from(raw);
  wrongBytes[0] = 0xeb;
  wrongBytes[2] = 0x90;
  wrongBytes.writeUInt16LE(512, 11);
  wrongBytes.writeUInt16LE(1, 14);
  wrongBytes.writeUInt16LE(1440, 19);
  wrongBytes[21] = 0xf9;
  wrongBytes.writeUInt16LE(9, 24);
  wrongBytes.writeUInt16LE(4, 26);
  const wrong = image('Synthetic 720 KiB wrong CHS', wrongBytes, { ...floppy360, heads: 4 });
  const stored = await batch({ mode: 'commit', images: [disk, wrong] }, 201);
  const [exact, mismatch] = stored.items.map(({ imageId }) => imageId);
  if (!exact || !mismatch) throw new Error('Expected both shapes in the private library.');
  const drives = [[browserFloppyShapes[360]], [browserFloppyShapes[360], browserFloppyShapes[720]]];
  const query = browserSoftwareQuerySchema.parse({ q: 'Synthetic 720 KiB' });
  const result = await listMounts(context.pool, softwareRoot, query, null, drives);
  expect(browserSoftwareWorkbenchPageSchema.parse(result).items.map(({ image }) => image)).toEqual(
    expect.arrayContaining([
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
    ]),
  );
  await expect(getMountAsset(context.pool, exact, drives)).resolves.toMatchObject({
    size: raw.length,
    sha256: disk.sha256,
  });
  await expect(getMountAsset(context.pool, mismatch, drives)).rejects.toMatchObject({
    code: 'software_incompatible',
  });
  expect((await owner.get(`${vm}/${exact}`)).statusCode).toBe(422);
});

it('projects both mixed bay orders and refuses ABI 2 reads outside the curated bays', async () => {
  const capacities = [360, 720, 1200, 1440] as const;
  const images = capacities.map((capacity) => {
    const [cylinders, heads, sectorsPerTrack, bytesPerSector] = browserFloppyShapes[capacity];
    return image(`Topology ${capacity}`, Buffer.alloc(capacity * 1024, 0x31), {
      cylinders,
      heads,
      sectorsPerTrack,
      bytesPerSector,
    });
  });
  const imported = await batch({ mode: 'commit', images }, 201);
  const query = browserSoftwareQuerySchema.parse({ q: 'Topology', sort: 'name' });
  const low = [browserFloppyShapes[360], browserFloppyShapes[720], browserFloppyShapes[1200]];
  const high = [...low, browserFloppyShapes[1440]];
  for (const [drives, bay] of [
    [[low, high], 1],
    [[high, low], 0],
  ] as const) {
    const { items } = await listMounts(context.pool, softwareRoot, query, null, drives);
    for (const capacity of capacities) {
      expect(items.find(({ image }) => image.capacity === capacity)?.image).toMatchObject({
        compatibleDrives: capacity === 1440 ? [bay] : [0, 1],
        availability: 'available',
      });
    }
  }
  const id = imported.items.find(({ index }) => index === 3)?.imageId;
  expect(id).toBeTruthy();
  const rejected = await owner.get(`${vm}/${id}`);
  expect(rejected.statusCode).toBe(422);
  expect(rejected.json().error.message).toMatch(/1440 KiB.*80 x 2 x 18 x 512.*A:.*B:/);

  const { pool } = context;
  const xt = 'Synthetic XT 360-only';
  const profile = `profile-${'2'.repeat(20)}`;
  const receipt = '1'.repeat(64);
  await pool.execute(
    'INSERT INTO browser_hardware_imports (package_sha256, source_commit, preview) VALUES (?, ?, ?)',
    [receipt, SOURCE_COMMIT, '{}'],
  );
  await pool.execute(
    'INSERT INTO browser_hardware_profiles (id, package_sha256, family, evidence) VALUES (?, ?, ?, ?)',
    [profile, receipt, 'ibm/5160', '{}'],
  );
  await pool.execute(
    "INSERT INTO browser_hardware_tuples (id, profile_id, qualification, evidence) VALUES (?, ?, 'experimental', '{}')",
    [XT_5160_TUPLE, profile],
  );
  await pool.execute(
    'INSERT INTO browser_hardware_revisions (profile_id, revision, default_tuple_id, title) VALUES (?, 1, ?, ?)',
    [profile, XT_5160_TUPLE, xt],
  );
  await pool.execute('INSERT INTO browser_hardware_revision_tuples VALUES (?, 1, ?)', [
    profile,
    XT_5160_TUPLE,
  ]);
  await pool.execute(
    "INSERT INTO virtual_machines (emulator_type, vm_name, execution_model) VALUES ('pcjs', ?, 'browser')",
    [xt],
  );
  await pool.execute(
    "INSERT INTO browser_vms (emulator_type, vm_name, owner_user_id) VALUES ('pcjs', ?, ?)",
    [xt, ownerId],
  );
  await pool.execute(
    `INSERT INTO browser_vm_hardware
     (emulator_type, vm_name, profile_id, revision, tuple_id, creation_sha256)
     VALUES ('pcjs', ?, ?, 1, ?, ?)`,
    [xt, profile, XT_5160_TUPLE, receipt],
  );
  const legacy = `/browser/vms/pcjs/${encodeURIComponent(xt)}/library`;
  const listing = await owner.get(`${legacy}?q=Topology`);
  expect(listing.statusCode, listing.body).toBe(200);
  const files = browserSoftwareWorkbenchPageSchema
    .parse(listing.json())
    .items.map(({ image }) => image);
  const exact = files.find(({ name }) => name === 'Topology 360');
  const tooLarge = files.find(({ name }) => name === 'Topology 1200');
  expect(exact?.compatibleDrives).toEqual([0, 1]);
  expect(tooLarge).toMatchObject({ compatibleDrives: [], availability: 'incompatible' });
  expect((await owner.get(`${legacy}/${exact?.id}`)).statusCode).toBe(200);
  expect((await owner.get(`${legacy}/${tooLarge?.id}`)).statusCode).toBe(422);
  expect((await owner.get(`${vm}/${tooLarge?.id}`)).statusCode).toBe(200);
});

async function overview() {
  const response = await admin.get(`${adminUrl}/overview`);
  expect(response.statusCode, response.body).toBe(200);
  return browserSoftwareOverviewSchema.parse(response.json());
}

async function scan({ settle = true, verify = false } = {}) {
  const now = Date.now();
  if (settle) vi.setSystemTime(now + 65_000);
  try {
    const response = await admin.request({
      method: 'POST',
      url: `${adminUrl}/scans`,
      payload: { verify },
    });
    expect(response.statusCode, response.body).toBe(202);
    const { id } = response.json<{ id: string }>();
    return await vi.waitFor(
      async () => {
        const report = (await overview()).scans.find((entry) => entry.id === id);
        if (!report || report.status === 'running') throw new Error('Scan is still running');
        return report;
      },
      { timeout: 15_000, interval: 50 },
    );
  } finally {
    vi.useRealTimers();
  }
}

const catalogImages = async (q: string) =>
  browserSoftwareAdminPageSchema
    .parse((await admin.get(`${adminUrl}?kind=image&q=${encodeURIComponent(q)}`)).json())
    .items.flatMap((row) => (row.kind === 'image' ? [row] : []));

it('registers data ISO bytes in the existing hierarchy without enabling floppy mounts', async () => {
  const directory = join(softwareRoot, 'Optical fixtures', '1.0', 'CD-ROM', 'Optical installation');
  await mkdir(directory, { recursive: true });
  const iso = iso9660Fixture();
  const filename = 'Optical install.dat';
  const file = join(directory, filename);
  await writeFile(file, iso);
  await writeFile(join(directory, 'Optical invalid.iso'), Buffer.alloc(iso.length));
  expect((await scan()).status).toBe('completed');
  const [registered] = await catalogImages(filename);
  if (!registered) throw new Error('Expected the scanned optical image');
  expect(registered).toMatchObject({
    status: 'published',
    metadata: { mediaKind: 'optical', format: 'iso', geometry: null },
    location: { availability: 'available', diagnostic: 'iso9660' },
    asset: { size: iso.length, sha256: digest(iso) },
  });
  const [storedDiagnostic] = await context.pool.execute(
    'SELECT diagnostic FROM browser_software_locations WHERE record_id = ?',
    [registered.id],
  );
  expect(storedDiagnostic).toEqual([{ diagnostic: 'conventional' }]);
  expect((await catalogImages('Optical invalid.iso'))[0]?.location?.diagnostic).toBe(
    'unrecognized',
  );
  expect((await owner.get(`${vm}/${registered.id}`)).statusCode).toBe(422);
  expect((await anonymous.get(`${vm}/${registered.id}`)).statusCode).toBe(401);
  expect((await owner.get(`${vm}/${registered.id}/optical`)).statusCode).toBe(404);
  expect((await anonymous.get(`${vm}/${registered.id}/optical`)).statusCode).toBe(401);
  const asset = await getOpticalAsset(context.pool, registered.id);
  expect(asset.sha256).toBe(digest(iso));
  await expect(
    new SoftwareFilesystem(softwareRoot).readOptical(asset, 17 * 2048, 2048),
  ).resolves.toEqual(iso.subarray(17 * 2048, 18 * 2048));

  await context.pool.execute(
    "UPDATE browser_software_locations SET diagnostic = 'unsupported' WHERE record_id = ?",
    [registered.id],
  );
  expect((await scan({ verify: true })).status).toBe('completed');
  expect((await catalogImages(filename))[0]).toMatchObject({
    id: registered.id,
    location: { diagnostic: 'iso9660' },
    asset: registered.asset,
  });
  await unlink(file);
  expect((await scan()).status).toBe('completed');
  expect((await catalogImages(filename))[0]).toMatchObject({
    id: registered.id,
    location: { availability: 'orphaned' },
  });

  const [setRecord] = browserSoftwareAdminPageSchema.parse(
    (await admin.get(`${adminUrl}?kind=set&q=Optical%20installation`)).json(),
  ).items;
  if (!setRecord || setRecord.kind !== 'set') throw new Error('Expected the scanned media set');
  const upload = image('Optical upload', iso, floppy360);
  const result = await batch(
    {
      mode: 'commit',
      setId: setRecord.id,
      revision: setRecord.revision,
      images: [
        {
          ...upload,
          metadata: {
            ...upload.metadata,
            originalFilename: 'Optical upload.iso',
            provenance: 'Synthetic fixture',
          },
        },
      ],
    },
    201,
  );
  expect(result.committed).toBe(true);
  expect(await readFile(join(directory, 'Optical upload.iso'))).toEqual(iso);
  expect((await catalogImages('Optical upload'))[0]).toMatchObject({
    metadata: { mediaKind: 'optical', geometry: null, provenance: 'Synthetic fixture' },
    location: { diagnostic: 'iso9660' },
  });

  const size = BROWSER_OPTICAL_UPLOAD_CHUNK_BYTES + 2048;
  const large = Buffer.alloc(size);
  iso.copy(large);
  large.writeUInt32LE(size / 2048, 17 * 2048 + 80);
  large.writeUInt32BE(size / 2048, 17 * 2048 + 84);
  const start = await admin.request({
    method: 'POST',
    url: `${adminUrl}/sets/${setRecord.id}/optical-uploads`,
    payload: {
      filename: 'Chunked data disc.iso',
      size,
      revision: result.revision,
      provenance: 'Chunked fixture',
    },
  });
  expect(start.statusCode, start.body).toBe(201);
  const { id } = start.json<{ id: string }>();
  const uploadPath = `${adminUrl}/optical-uploads/${id}`;
  const chunk = (offset: number, payload: Buffer) =>
    admin.request({
      method: 'PUT',
      url: `${uploadPath}?offset=${offset}`,
      headers: { 'content-type': 'application/octet-stream' },
      payload,
    });
  const split = BROWSER_OPTICAL_UPLOAD_CHUNK_BYTES;
  expect((await chunk(split, large.subarray(split))).statusCode).toBe(409);
  expect((await chunk(0, large.subarray(0, split))).statusCode).toBe(204);
  expect(await catalogImages('Chunked data disc')).toEqual([]);
  expect((await chunk(split, large.subarray(split))).statusCode).toBe(201);
  expect((await catalogImages('Chunked data disc'))[0]).toMatchObject({
    metadata: { mediaKind: 'optical', provenance: 'Chunked fixture' },
    asset: { size, sha256: digest(large) },
  });
  expect(digest(await readFile(join(directory, 'Chunked data disc.iso')))).toBe(digest(large));
});

it('incrementally inventories a filesystem tree, retains IDs, detects edits and preserves a renamed subtree', async () => {
  const paths = ['Scanned collection', '3.3', 'OEM', 'Setup'] as const;
  const directory = join(softwareRoot, ...paths);
  await mkdir(directory, { recursive: true });
  await mkdir(join(softwareRoot, 'Unused release', 'No files'), { recursive: true });
  await writeFile(join(softwareRoot, 'malformed.img'), Buffer.alloc(3));
  const initial = Buffer.alloc(368_640, 0x71);
  const second = Buffer.alloc(368_640, 0x72);
  const first = join(directory, 'Scanned disk 2.img');
  await writeFile(first, initial);
  await writeFile(join(directory, 'Scanned disk 10.img'), second);
  await writeFile(join(directory, 'download.partial'), Buffer.alloc(3));
  const deferred = await scan({ settle: false });
  expect(deferred.counts.deferred).toBeGreaterThanOrEqual(2);
  expect(await catalogImages('Scanned disk')).toEqual([]);
  const discovered = await scan();
  expect(discovered.status, JSON.stringify(discovered)).toBe('completed');
  expect(discovered.counts).toMatchObject({ collections: 1, releases: 1 });
  expect(discovered.counts.newItems).toBeGreaterThanOrEqual(2);
  const known = await catalogImages('Scanned disk');
  expect(known).toHaveLength(2);
  const original = known.find(({ name }) => name.includes(' 2.'))!;
  const mount = browserSoftwareWorkbenchPageSchema.parse(
    (await owner.get(`${vm}?q=Scanned`)).json(),
  );
  expect(mount.items.map(({ image }) => image.originalFilename)).toEqual([
    'Scanned disk 2.img',
    'Scanned disk 10.img',
  ]);
  expect((await owner.get(`${vm}/${original.id}`)).rawPayload).toEqual(initial);
  const unchanged = await scan();
  expect(unchanged.counts).toMatchObject({ newItems: 0, processed: 0, relocated: 0 });

  const replacement = Buffer.alloc(initial.length, 0x73);
  await writeFile(first, replacement);
  expect((await scan()).counts.modified).toBe(1);
  expect((await catalogImages('Scanned disk 2'))[0]).toMatchObject({
    asset: original.asset,
    location: { availability: 'modified' },
  });
  expect((await owner.get(`${vm}/${original.id}`)).statusCode).toBe(409);
  await writeFile(first, initial);
  expect((await scan()).counts.restored).toBe(1);
  await unlink(first);
  expect((await scan()).counts.orphaned).toBe(1);
  expect((await catalogImages('Scanned disk 2'))[0]).toMatchObject({
    id: original.id,
    location: { availability: 'orphaned' },
  });
  await writeFile(first, initial);
  expect((await scan()).counts.restored).toBe(1);
  const newQuality = 'Renamed collection';
  await rename(join(softwareRoot, paths[0]), join(softwareRoot, newQuality));
  expect((await scan()).counts.relocated).toBe(2);
  expect((await catalogImages('Scanned disk 2'))[0]).toMatchObject({
    id: original.id,
    location: { relativePath: `${newQuality}/3.3/OEM/Setup/Scanned disk 2.img` },
  });
  expect(
    browserSoftwareWorkbenchPageSchema.parse((await owner.get(`${vm}?q=Scanned`)).json()).items[0]
      ?.title.id,
  ).toBe(mount.items[0]?.title.id);

  const marker = join(softwareRoot, SOFTWARE_ROOT_MARKER);
  await unlink(marker);
  try {
    expect((await scan()).status).toBe('failed');
    expect((await overview()).available).toBe(false);
    expect((await catalogImages('Scanned disk 2'))[0]?.location?.availability).toBe('available');
  } finally {
    await writeFile(marker, 'emucat-software-library-v1\n');
  }
});

it('validates overrides, preserves labels across rename, and requires physical confirmation for deletion', async () => {
  const bytes = Buffer.alloc(368_640, 0x88);
  const result = await batch(
    { mode: 'commit', images: [image('Manage me', bytes, floppy360)] },
    201,
  );
  const [record] = await catalogImages('Manage me');
  expect(record?.id).toBe(result.items[0]?.imageId);
  const current = record!;
  const { id, revision, metadata } = current;
  const patch = {
    id,
    revision,
    parentId: null,
    kind: 'image' as const,
    name: 'Manage me',
    status: 'published' as const,
    metadata: { ...metadata, originalFilename: 'Renamed media.img' },
  };
  const invalid = await admin.request({
    method: 'POST',
    url: `${adminUrl}/records`,
    payload: { ...patch, metadata: { ...metadata, geometry: { ...floppy360, heads: 1 } } },
  });
  expect(invalid.statusCode).toBe(422);
  const renamed = await admin.request({
    method: 'POST',
    url: `${adminUrl}/records`,
    payload: patch,
  });
  expect(renamed.statusCode, renamed.body).toBe(200);
  const entry = browserSoftwareRecordSchema.parse(renamed.json());
  if (entry.kind !== 'image' || !entry.location) throw new Error('Expected a catalogued file');
  const path = join(softwareRoot, ...entry.location.relativePath.split('/'));
  expect(await readFile(path)).toEqual(bytes);
  const deletePath = `${adminUrl}/records/image/${id}?revision=${entry.revision}`;
  expect((await admin.request({ method: 'DELETE', url: deletePath })).statusCode).toBe(409);
  expect(await readFile(path)).toEqual(bytes);
  const removed = await admin.request({ method: 'DELETE', url: `${deletePath}&physical=true` });
  expect(removed.statusCode, removed.body).toBe(204);
  await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('does not guess between duplicates and lets the owner explicitly relocate an orphan', async () => {
  const folder = join(softwareRoot, 'Duplicates', '1.0', 'Standard', 'Setup');
  await mkdir(folder, { recursive: true });
  const bytes = Buffer.alloc(368_640, 0x96);
  const old = join(folder, 'Unique original.img');
  await writeFile(old, bytes);
  await scan();
  const [original] = await catalogImages('Unique original');
  expect(original?.asset.sha256).toBe(digest(bytes));
  await unlink(old);
  await writeFile(join(folder, 'Candidate 1.img'), bytes);
  await writeFile(join(folder, 'Candidate 2.img'), bytes);
  const ambiguous = await scan();
  expect(ambiguous.counts).toMatchObject({ relocated: 0, orphaned: 1, newItems: 2 });
  expect(ambiguous.messages).toContain(
    'Ambiguous relocation: Duplicates/1.0/Standard/Setup/Candidate 1.img',
  );
  const [orphan] = await catalogImages('Unique original');
  const [replacement, duplicate] = await catalogImages('Candidate');
  expect(orphan?.location?.availability).toBe('orphaned');
  expect(replacement?.id).not.toBe(duplicate?.id);
  vi.setSystemTime(Date.now() + 65_000);
  try {
    const result = await admin.request({
      method: 'POST',
      url: `${adminUrl}/images/${orphan!.id}/reconcile`,
      payload: { revision: orphan!.revision, replacementId: replacement!.id },
    });
    expect(result.statusCode, result.body).toBe(200);
    expect(browserSoftwareRecordSchema.parse(result.json())).toMatchObject({
      id: original!.id,
      asset: original!.asset,
      location: { availability: 'available', relativePath: replacement!.location!.relativePath },
    });
  } finally {
    vi.useRealTimers();
  }
  expect(await readFile(join(folder, 'Candidate 1.img'))).toEqual(bytes);
  expect(await readFile(join(folder, 'Candidate 2.img'))).toEqual(bytes);
});

it('exposes a durable running scan and refuses parallel scans and upload writes', async () => {
  const fsInventory = SoftwareFilesystem.prototype.inventory;
  let finish!: () => void;
  const held = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const inventory = vi
    .spyOn(SoftwareFilesystem.prototype, 'inventory')
    .mockImplementationOnce(async function (this: SoftwareFilesystem) {
      await held;
      return fsInventory.call(this);
    });
  const start = () =>
    admin.request({ method: 'POST', url: `${adminUrl}/scans`, payload: { verify: false } });
  try {
    expect((await start()).statusCode).toBe(202);
    expect((await overview()).scans.some(({ status }) => status === 'running')).toBe(true);
    expect((await start()).statusCode).toBe(409);
    const upload = await admin.request({
      method: 'POST',
      url: `${adminUrl}/import`,
      payload: {
        mode: 'commit',
        images: [image('Concurrent upload', Buffer.alloc(368_640), floppy360)],
      },
    });
    expect(upload.statusCode, upload.body).toBe(409);
  } finally {
    finish();
    inventory.mockRestore();
  }
  await vi.waitFor(async () =>
    expect((await overview()).scans.some(({ status }) => status === 'running')).toBe(false),
  );
});

it('persists one scheduled attempt across restart, supports manual override and records a missing repository', async () => {
  const fs = new SoftwareFilesystem(softwareRoot);
  const original = new SoftwareScans(context.pool, fs, context.app.log);
  const restarted = new SoftwareScans(context.pool, fs, context.app.log);
  const marker = join(softwareRoot, SOFTWARE_ROOT_MARKER);
  await unlink(marker);
  vi.setSystemTime(new Date('2026-11-04T04:00:00Z'));
  try {
    const settings = { enabled: true, localTime: '04:00', timeZone: 'Europe/Rome' };
    expect(await original.updateSettings(settings)).toEqual(settings);
    original.schedule();
    const scheduled = await vi.waitFor(async () => {
      const { scans } = await original.overview();
      const scheduled = scans.find(({ trigger }) => trigger === 'scheduled');
      expect(scheduled?.status).toBe('failed');
      return scheduled!;
    });
    await original.close();
    restarted.schedule();
    await restarted.close();
    const after = await overview();
    expect(after.scans.filter(({ trigger }) => trigger === 'scheduled')).toEqual([scheduled]);
    expect(after.nextScanAt).toBe('2026-11-05T03:00:00.000Z');
    const disabled = await admin.request({
      method: 'PUT',
      url: `${adminUrl}/settings`,
      payload: { ...settings, enabled: false },
    });
    expect(disabled.statusCode, disabled.body).toBe(200);
    expect((await overview()).nextScanAt).toBeNull();
    expect((await scan({ settle: false })).status).toBe('failed');
  } finally {
    await Promise.all([original.close(), restarted.close()]);
    vi.useRealTimers();
    await writeFile(marker, 'emucat-software-library-v1\n');
  }
});
