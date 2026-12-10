import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright-core';
import {
  browserHardwareProfileDetailSchema,
  browserSoftwareRecordSchema,
  canonicalPcx86Json,
  constructionBrowserLaunchSchema,
  pcx86FontRoutes,
  type BrowserSoftwareImport,
  type Pcx86ConstructionDefinition,
  type SaveBrowserSoftwareRecord,
} from '@emucat/contracts';
import { expect, it, vi } from 'vitest';
import preview from '../../../deploy/test/fixtures/pcx86-abi3/preview-pin.example.json' with { type: 'json' };
import { importConstructionPackage } from '../src/browser-construction/import-store.js';
import { verifyConstructionPackage } from '../src/browser-construction/import-package.js';
import { firmwareId } from '../src/browser-library/hardware/package.js';
import { verifyConstructionRuntime } from '../src/browser-workbench/construction-runtime.js';
import {
  ADMIN_PASSWORD,
  startBrowserApp,
  TestClient,
  type BrowserTestContext,
} from '../test/browser-app.js';
import { launchChromium, readLocalRuntimeTls, startRuntimeOrigin } from './runtime-origin.js';
import { writeAtSector } from './synthetic-pcx86.js';

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const web = fileURLToPath(new URL('../../web/', import.meta.url));
const productionArchive = process.env.EMUCAT_ABI3_PRODUCTION_ARCHIVE;
const archive = productionArchive ?? process.env.EMUCAT_ABI3_PREVIEW_ARCHIVE;
const inventory = process.env.EMUCAT_CONSTRUCTION_TEST_PACKAGE;

type InputReply = { command: string; payload: unknown; ok: boolean };

async function observeRuntime(page: Page) {
  await page.addInitScript(() => {
    if (globalThis !== Reflect.get(globalThis, 'top')) return;
    type ObservedPort = {
      addEventListener(
        type: 'message',
        listener: (event: { data: { id: number; ok: boolean } }) => void,
      ): void;
    };
    const replies: InputReply[] = [];
    const diskSignatures: string[] = [];
    Object.defineProperty(globalThis, 'abi3InputReplies', { value: replies });
    Object.defineProperty(globalThis, 'abi3DiskSignatures', { value: diskSignatures });
    const original = MessagePort.prototype.postMessage;
    const pending = new WeakMap<ObservedPort, Map<number, Omit<InputReply, 'ok'>>>();
    MessagePort.prototype.postMessage = function (
      this: ObservedPort,
      data: unknown,
      ...transfer: unknown[]
    ) {
      const request = data as {
        command?: string;
        id?: number;
        payload?: { media?: { hardDisks?: ({ bytes: ArrayBuffer } | null)[] } };
      } | null;
      if (request?.command === 'initialize') {
        const disk = request.payload?.media?.hardDisks?.[0]?.bytes;
        if (disk instanceof ArrayBuffer) {
          const marker = new Uint8Array(disk, 2 * 512, 512);
          diskSignatures.push(
            marker.every((byte) => byte === 0)
              ? 'blank'
              : marker.every((byte) => byte === 0x42)
                ? 'written'
                : 'unexpected',
          );
        }
      }
      if (
        request?.id !== undefined &&
        request.command &&
        ['scan', 'mouse', 'releaseAll'].includes(request.command)
      ) {
        let requests = pending.get(this);
        if (!requests) {
          const own = new Map<number, Omit<InputReply, 'ok'>>();
          this.addEventListener('message', ({ data }) => {
            const item = own.get(data.id);
            if (!item) return;
            own.delete(data.id);
            replies.push({ ...item, ok: data.ok });
          });
          pending.set(this, own);
          requests = own;
        }
        requests.set(request.id, { command: request.command, payload: request.payload });
      }
      Reflect.apply(original, this, [data, ...transfer]);
    };
  });
  return {
    takeInputReplies: () =>
      page.evaluate(() => {
        const replies = Reflect.get(globalThis, 'abi3InputReplies') as InputReply[];
        return replies.splice(0);
      }),
    diskSignatures: () => page.evaluate(() => Reflect.get(globalThis, 'abi3DiskSignatures')),
  };
}

async function attach(
  { pool }: BrowserTestContext,
  mediaRoot: string,
  definition: Pcx86ConstructionDefinition,
  label: string,
  writeDisk = false,
) {
  const profileId = `profile-${sha256(label).slice(0, 20)}`;
  const tupleId = `config-${sha256(`${label} tuple`).slice(0, 20)}`;
  const membership = { profileId, revision: 1, tupleId };
  const key = [profileId, 1, tupleId];
  const hardwareImport = sha256(`${definition.source.revision} fixture`);
  const evidence = JSON.stringify({
    display_name: label,
    source: definition.source.root,
    cpu: null,
    cpu_hz: null,
    conventional_bytes: null,
    extended_bytes: null,
    runtime_versions: ['2.30'],
  });
  await pool.execute(
    'INSERT IGNORE INTO browser_hardware_imports (package_sha256, source_commit, preview) VALUES (?, ?, ?)',
    [hardwareImport, definition.source.revision, '{}'],
  );
  await pool.execute(
    'INSERT INTO browser_hardware_profiles (id, package_sha256, family, evidence) VALUES (?, ?, ?, ?)',
    [profileId, hardwareImport, 'fixture/construction', '{"classification":"fixture"}'],
  );
  await pool.execute(
    `INSERT INTO browser_hardware_tuples (id, profile_id, qualification, evidence)
     VALUES (?, ?, 'inventoried', ?)`,
    [tupleId, profileId, evidence],
  );
  await pool.execute(
    'INSERT INTO browser_hardware_revisions (profile_id, revision, default_tuple_id, title) VALUES (?, ?, ?, ?)',
    [...key, label],
  );
  await pool.execute('INSERT INTO browser_hardware_revision_tuples VALUES (?, ?, ?)', key);
  await pool.execute(
    "UPDATE browser_hardware_revisions SET state = 'published' WHERE profile_id = ?",
    [profileId],
  );

  const originals = join(mediaRoot, 'firmware', 'originals');
  await mkdir(originals, { recursive: true });
  const assets = [];
  for (const [index, use] of definition.firmware.entries()) {
    const part = definition.components.find(({ id }) => id === use.consumer);
    const size =
      part?.type === 'rom'
        ? part.length
        : part?.type === 'video' && part.font.kind === 'asset'
          ? pcx86FontRoutes[part.font.layout].bytes
          : 0;
    if (!size || use.format !== 'json5')
      throw new Error('Expected an applicable synthetic ROM or font');
    const raw = Buffer.alloc(size);
    if (use.role === 'bios') {
      // Assert DTR+RTS at COM2's MCR before idling. All fixtures sharing this
      // XT ROM source use identical bytes, including those without a mouse.
      raw.set(
        use.sourcePath.endsWith('/XTBIOS-REV1.json5')
          ? [0xba, 0xfc, 0x02, 0xb0, 0x03, 0xee, 0xeb, 0xfe]
          : [0xeb, 0xfe],
        size - 16,
      );
      if (writeDisk) {
        raw.set(writeAtSector, size - 128);
        raw.set([0xe9, 0x8d, 0xff], size - 16);
      }
    }
    const original = JSON.stringify({ bytes: [...raw] });
    const originalSha256 = sha256(original);
    const decoded = { bytes: size, sha256: sha256(raw) };
    const assetId = firmwareId(use.sourcePath);
    await writeFile(join(originals, originalSha256), original);
    await pool.execute(
      `INSERT IGNORE INTO browser_firmware_assets
      (id, package_sha256, source_path, original_sha256, original_bytes, decoded_sha256, decoded_bytes, evidence)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        assetId,
        hardwareImport,
        use.sourcePath,
        originalSha256,
        Buffer.byteLength(original),
        decoded.sha256,
        decoded.bytes,
        JSON.stringify({ format: use.format }),
      ],
    );
    await pool.execute('INSERT INTO browser_hardware_tuple_firmware VALUES (?, ?, ?)', [
      tupleId,
      assetId,
      index,
    ]);
    assets.push({
      binding: use.id,
      assetId,
      repository: definition.source.repository,
      revision: definition.source.revision,
      sourcePath: use.sourcePath,
      originalSha256,
      decoded,
    });
  }
  const disks = [];
  const hdc = definition.components.find((part) => part.type === 'hdc');
  for (const { constraint, index } of hdc?.slots ?? []) {
    if (!constraint || !hdc || index !== 0) continue;
    const templateId = `${hdc.table.toLowerCase()}-type-${constraint.type}`;
    const { chs, type } = constraint;
    await pool.execute(
      `INSERT IGNORE INTO browser_disk_templates
      (id, package_sha256, controller, drive_type, cylinders, heads, sectors_per_track,
       bytes_per_sector, logical_bytes, evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        templateId,
        hardwareImport,
        hdc.table,
        type,
        ...chs,
        chs.reduce((size, n) => size * n, 1),
        '{}',
      ],
    );
    await pool.execute('INSERT INTO browser_hardware_tuple_disks VALUES (?, 0, 0, ?)', [
      tupleId,
      templateId,
    ]);
    disks.push({ slot: 0, table: hdc.table, type, chs, templateId });
  }
  const body = {
    format: 'emucat.pcx86.construction-inventory',
    version: 1,
    sourceRepository: definition.source.repository,
    sourceRevision: definition.source.revision,
    compilerVersion: definition.source.compiler,
    inventory: [
      { root: definition.source.root, status: 'fully-projected', digest: definition.digest },
    ],
    definitions: [definition],
    crosswalk: [
      {
        definitionDigest: definition.digest,
        assets,
        disks,
        attach: membership,
        inventory: [
          {
            membership,
            definition,
            assets,
            disks,
            attachedDigest: null,
            tupleEvidenceSha256: sha256(evidence),
          },
        ],
      },
    ],
  };
  expect(
    await importConstructionPackage(
      pool,
      {
        ...body,
        packageSha256: sha256(canonicalPcx86Json(body)),
      },
      mediaRoot,
    ),
  ).toMatchObject({ attached: 1 });
  return membership;
}

async function seedSoftware(admin: TestClient) {
  async function record(
    kind: SaveBrowserSoftwareRecord['kind'],
    name: string,
    parentId: string | null,
  ) {
    const response = await admin.request({
      method: 'POST',
      url: '/browser/software/records',
      payload: { kind, name, parentId, status: 'published', metadata: {} },
    });
    expect(response.statusCode, response.body).toBe(201);
    return browserSoftwareRecordSchema.parse(response.json());
  }
  const title = await record('title', 'Synthetic title', null);
  const release = await record('release', 'Synthetic release', title.id);
  const distribution = await record('distribution', 'Synthetic edition', release.id);
  const set = await record('set', 'Synthetic media set', distribution.id);
  const images: BrowserSoftwareImport['images'] = [
    { name: 'Compatible test floppy', cylinders: 40, heads: 2, fill: 29 },
    { name: 'Equal length, wrong geometry', cylinders: 80, heads: 1, fill: 30 },
  ].map(({ name, cylinders, heads, fill }) => {
    const bytes = Buffer.alloc(368_640, fill);
    return {
      name,
      label: null,
      status: 'published',
      sha256: sha256(bytes),
      base64: bytes.toString('base64'),
      metadata: {
        originalFilename: `${name}.img`,
        mediaKind: 'floppy',
        format: 'raw',
        geometry: { cylinders, heads, sectorsPerTrack: 9, bytesPerSector: 512 },
      },
    };
  });
  const imported = await admin.request({
    method: 'POST',
    url: '/browser/software/import',
    payload: { mode: 'commit', setId: set.id, revision: set.revision, images },
  });
  expect(imported.statusCode, imported.body).toBe(201);
}

it.skipIf(!archive || !inventory)(
  `uses the authenticated Creator and Workbench with exact ${productionArchive ? 'production' : 'preview'} runtime bytes and synthetic fixtures`,
  async () => {
    const work = await mkdtemp(join(tmpdir(), 'emucat-abi3-app-'));
    const gateway = createServer((request, response) => {
      if (context) context.app.routing(request, response);
      else response.writeHead(503).end();
    });
    let context: BrowserTestContext | undefined;
    let server: ChildProcess | undefined;
    let runtime: Awaited<ReturnType<typeof startRuntimeOrigin>> | undefined;
    let browser: Awaited<ReturnType<typeof launchChromium>> | undefined;
    try {
      const ready = once(gateway, 'listening');
      gateway.listen(0, '127.0.0.1');
      await ready;
      const address = gateway.address();
      if (!address || typeof address === 'string') throw new Error('Expected the API TCP listener');
      server = spawn(
        process.execPath,
        [join(web, 'node_modules/vite/bin/vite.js'), '--host', 'localhost', '--port', '0'],
        {
          cwd: web,
          env: {
            ...process.env,
            NO_COLOR: '1',
            VITE_API_PROXY_TARGET: `http://127.0.0.1:${address.port}`,
          },
        },
      );
      let output = '';
      server.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
        output += chunk;
      });
      server.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
        output += chunk;
      });
      const appOrigin = await vi.waitFor(
        () => {
          const origin = output.match(/Local:\s+(http:\/\/localhost:\d+)/)?.[1];
          if (!origin) throw new Error(`Vite did not report its loopback port:\n${output}`);
          return origin;
        },
        { timeout: 20_000 },
      );
      const staticDir = join(work, 'static');
      const mediaRoot = join(work, 'media');
      await Promise.all([mkdir(staticDir), mkdir(mediaRoot)]);
      await chmod(staticDir, 0o755);
      const { archive: asset, manifest, runtimeOrigin, ...previewPin } = preview;
      expect(manifest).toBe('./manifest.example.json');
      expect(runtimeOrigin).toBe('https://runtime.example.invalid');
      const previewOuter = { ...previewPin, asset, engine: 'pcx86' };
      const productionPinPath = process.env.EMUCAT_ABI3_PRODUCTION_PIN;
      if (productionArchive && !productionPinPath)
        throw new Error('Supply the independently pinned production artifact');
      const outer: unknown =
        productionPinPath && productionArchive
          ? JSON.parse(await readFile(productionPinPath, 'utf8'))
          : previewOuter;
      const build = await readFile(archive!);
      const verifier = new URL('../../../deploy/bin/browser-runtime.mjs', import.meta.url);
      const {
        validatePin,
        verifyBundle,
        verifyPreviewBundle,
      }: {
        validatePin: (data: unknown) => { archiveSha256: string };
        verifyBundle: (bytes: Buffer, pin: unknown) => Map<string, Buffer>;
        verifyPreviewBundle: (bytes: Buffer, pin: unknown) => Map<string, Buffer>;
      } = await import(verifier.href);
      const bundle = productionArchive
        ? verifyBundle(build, outer)
        : verifyPreviewBundle(build, outer);
      for (const [file, bytes] of bundle)
        await writeFile(join(staticDir, file), bytes, { mode: 0o644 });
      const digest = productionArchive
        ? validatePin(outer).archiveSha256
        : previewPin.archiveSha256;
      const tls = productionArchive ? await readLocalRuntimeTls() : undefined;
      runtime = await startRuntimeOrigin(staticDir, appOrigin, digest, 3, tls);
      const verified = await verifyConstructionRuntime(
        build,
        outer,
        runtime.url,
        appOrigin,
        productionArchive ? 'production' : 'integration-test',
      );
      const pin = verified.identity;
      if (!productionArchive)
        await expect(
          verifyConstructionRuntime(
            build,
            outer,
            `https://runtime.example.test/${pin.archiveSha256}/runtime.html`,
            appOrigin,
            'production',
          ),
        ).rejects.toThrow(/unsupported.*pin/i);
      context = await startBrowserApp({
        browserEmulationEnabled: true,
        browserLibraryMediaRoot: mediaRoot,
        browserConstructionRuntime: verified,
        publicOrigin: appOrigin,
      });
      await context.app.ready();
      const admin = new TestClient(context.app);
      expect((await admin.setup()).statusCode).toBe(201);
      await seedSoftware(admin);
      const compiled = await verifyConstructionPackage(
        JSON.parse(await readFile(inventory!, 'utf8')),
      );
      const dual = compiled.definitions.find(
        ({ source }) => source.root === 'machines/pcx86/ibm/5150/dual/64kb/machine.xml',
      );
      if (!dual) throw new Error('The historical inventory is missing the dual-display definition');
      const hardware = await attach(context, mediaRoot, dual, 'Historical dual display');
      const vmName = 'Dual display test VM';
      const data = {
        emulatorType: 'pcjs',
        vmName,
        displayName: null,
        description: null,
        hardware,
        constructionDigest: dual.digest,
        diskTemplateId: null,
      };
      const denied = await admin.request({ method: 'POST', url: '/browser/vms', payload: data });
      expect(denied.statusCode, denied.body).toBe(409);
      expect(denied.body).toContain('qualification_pending');
      const approve = (
        membership: typeof hardware,
        definitionDigest: string,
        archiveSha256: string,
        qualification = 'experimental',
      ) =>
        admin.request({
          method: 'POST',
          url: `/admin/browser-library/hardware/profiles/${membership.profileId}/revisions/${membership.revision}/tuples/${membership.tupleId}/construction-qualification`,
          payload: {
            definitionDigest,
            archiveSha256,
            profileSha256: pin.profile.sha256,
            qualification,
            evidenceKind: 'automated',
            evidence: 'Test-only synthetic ROM. Not production qualification evidence.',
          },
        });
      const approveDual = (archiveSha256: string, qualification?: string) =>
        approve(hardware, dual.digest, archiveSha256, qualification);
      expect((await approveDual('0'.repeat(64))).statusCode).toBe(204);
      expect(
        (await admin.request({ method: 'POST', url: '/browser/vms', payload: data })).statusCode,
      ).toBe(409);
      expect((await approveDual(pin.archiveSha256)).statusCode).toBe(204);
      const profile = await admin.get(
        `/admin/browser-library/hardware/profiles/${hardware.profileId}`,
      );
      expect(profile.statusCode, profile.body).toBe(200);
      expect(browserHardwareProfileDetailSchema.parse(profile.json()).tuples[0]).toMatchObject({
        qualification: 'inventoried',
        constructions: [
          {
            digest: dual.digest,
            qualificationReview: { qualification: 'experimental' },
            qualificationScope: {
              archiveSha256: pin.archiveSha256,
              profileSha256: pin.profile.sha256,
            },
          },
        ],
      });

      browser = await launchChromium(tls);
      const page = await browser.newPage();
      const { takeInputReplies, diskSignatures } = await observeRuntime(page);
      const login = await page.request.post(`${appOrigin}/api/v1/auth/login`, {
        data: { username: 'admin', password: ADMIN_PASSWORD },
      });
      expect(login.status()).toBe(200);
      async function createInCreator(name: string, membership: typeof hardware) {
        await page.goto(`${appOrigin}/browser-vms/new`);
        await page.getByLabel('VM name').fill(name);
        await page.getByLabel('Hardware family').selectOption('fixture/construction');
        await page
          .getByLabel('Hardware profile and revision')
          .selectOption(`${membership.profileId}/${membership.revision}`);
        await page
          .getByLabel('Configuration', { exact: true })
          .selectOption(
            `${membership.profileId}/${membership.revision}/${membership.tupleId}/abi3`,
          );
        await page.getByRole('button', { name: 'Create private VM' }).click();
        const path = `/vms/pcjs/${encodeURIComponent(name)}`;
        await page.waitForURL(`${appOrigin}${path}`);
        return path;
      }
      const identity = await createInCreator(vmName, hardware);
      const retry = await admin.request({ method: 'POST', url: '/browser/vms', payload: data });
      expect(retry.statusCode, retry.body).toBe(200);
      const vmApi = `/browser${identity}`;
      const launchResponse = await admin.get(`${vmApi}/launch`);
      expect(launchResponse.statusCode, launchResponse.body).toBe(200);
      const launch = constructionBrowserLaunchSchema.parse(launchResponse.json());
      expect(launch.binding).toEqual({ ...hardware, definitionDigest: dual.digest });
      const use = launch.firmware[0]!;
      const firmwareUrl = `${vmApi}/construction-assets/firmware/${use.use}`;
      const privateBytes = await admin.get(firmwareUrl);
      expect(privateBytes.statusCode).toBe(200);
      expect(privateBytes.headers['cache-control']).toBe('no-store');
      expect(sha256(privateBytes.rawPayload)).toBe(use.decoded.sha256);
      expect(
        (
          await admin.request({
            method: 'GET',
            url: firmwareUrl,
            headers: { origin: runtime.origin, 'sec-fetch-site': 'cross-site' },
          })
        ).statusCode,
      ).toBe(403);
      expect((await new TestClient(context.app).get(firmwareUrl)).statusCode).toBe(401);
      await context.pool.execute(
        "INSERT INTO users (id, username, display_name, role, password_hash) VALUES (?, 'other', 'Other', 'user', ?)",
        [randomUUID(), await context.dependencies.passwords.hash('other-fixture-password')],
      );
      const other = new TestClient(context.app);
      expect((await other.login('other', 'other-fixture-password')).statusCode).toBe(200);
      expect((await other.get(firmwareUrl)).statusCode).toBe(404);
      expect((await other.get(`${vmApi}/launch`)).statusCode).toBe(404);

      await page.getByRole('link', { name: 'Open Workbench', exact: true }).click();
      const machine = page.getByLabel('Machine state');
      await page.getByRole('button', { name: 'Start', exact: true }).click();
      await vi.waitFor(async () => expect(await machine.textContent()).toBe('Running'), {
        timeout: 20_000,
      });
      const frame = page.locator('iframe[title="PCx86 guest display"]');
      const canvas = frame.contentFrame().locator('#guest canvas');
      async function expectCanvas(width: number, height: number) {
        await vi.waitFor(async () => {
          expect(await canvas.getAttribute('width', { timeout: 1_000 })).toBe(String(width));
          expect(await canvas.getAttribute('height', { timeout: 1_000 })).toBe(String(height));
        });
      }
      const src = await frame.getAttribute('src');
      expect(src).toMatch(/session=[a-f0-9]{32}$/);
      const displaySelect = page.getByRole('combobox', { name: 'Display', exact: true });
      expect(
        await displaySelect
          .locator('option')
          .evaluateAll((options) => options.map((option) => option.getAttribute('value'))),
      ).toEqual(['videoMDA', 'videoCGA']);
      await displaySelect.selectOption('videoMDA');
      await expectCanvas(1440, 900);
      await displaySelect.selectOption('videoCGA');
      await expectCanvas(1280, 800);
      expect(await frame.getAttribute('src')).toBe(src);
      await page.getByRole('button', { name: 'Capture Screenshot' }).click();
      await page.getByRole('button', { name: 'Save to Gallery' }).click();
      await page
        .getByLabel('Machine Control')
        .getByText('Screenshot saved to the private gallery.')
        .waitFor();

      const mounts = await admin.get(`${vmApi}/library`);
      expect(mounts.statusCode, mounts.body).toBe(200);
      expect(mounts.json()).toMatchObject({
        items: expect.arrayContaining([
          expect.objectContaining({
            image: expect.objectContaining({
              name: 'Compatible test floppy',
              capacity: 360,
              compatibleDrives: [0, 1],
            }),
          }),
          expect.objectContaining({
            image: expect.objectContaining({
              name: 'Equal length, wrong geometry',
              capacity: null,
              compatibleDrives: [],
            }),
          }),
        ]),
      });
      const incompatible = mounts
        .json<{ items: { image: { name: string; id: string } }[] }>()
        .items.find(({ image }) => image.name.startsWith('Equal'));
      expect((await admin.get(`${vmApi}/library/${incompatible?.image.id}`)).statusCode).toBe(422);
      await page.getByRole('button', { name: 'Browse Media' }).click();
      await page.getByRole('combobox', { name: 'View', exact: true }).selectOption('images');
      await page.getByRole('button', { name: 'Compatible test floppy' }).click();
      await page.getByRole('button', { name: 'Insert', exact: true }).click();
      await page
        .getByLabel('Media Bay')
        .getByText('Compatible test floppy · write protected')
        .waitFor();
      await page.getByRole('button', { name: 'Stop', exact: true }).click();
      await vi.waitFor(async () => expect(await machine.textContent()).toBe('Stopped'), {
        timeout: 15_000,
      });
      expect(await frame.count()).toBe(0);
      await page.getByRole('button', { name: 'Start', exact: true }).click();
      await vi.waitFor(async () => expect(await machine.textContent()).toBe('Running'), {
        timeout: 15_000,
      });
      expect(await frame.getAttribute('src')).not.toBe(src);
      await page
        .getByLabel('Media Bay')
        .getByText('Compatible test floppy · write protected')
        .waitFor();
      await page.getByRole('button', { name: /^Eject A/ }).click();
      await page
        .getByLabel('Media Bay')
        .getByText('Compatible test floppy · write protected')
        .waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: 'Stop', exact: true }).click();
      await vi.waitFor(async () => expect(await machine.textContent()).toBe('Stopped'), {
        timeout: 15_000,
      });
      expect((await approveDual(pin.archiveSha256, 'unsupported')).statusCode).toBe(204);
      expect((await admin.get(`${vmApi}/launch`)).statusCode).toBe(503);

      const deskpro = compiled.definitions.find(
        ({ source }) => source.root === 'machines/pcx86/compaq/deskpro386/cga/640kb/machine.xml',
      );
      if (!deskpro) throw new Error('The historical inventory is missing the COMPAQ definition');
      const deskproHardware = await attach(
        context,
        mediaRoot,
        deskpro,
        'Historical COMPAQ Deskpro 386',
        true,
      );
      expect((await approve(deskproHardware, deskpro.digest, pin.archiveSha256)).statusCode).toBe(
        204,
      );
      const deskproName = 'COMPAQ disk test VM';
      const created = await admin.request({
        method: 'POST',
        url: '/browser/vms',
        payload: {
          ...data,
          vmName: deskproName,
          hardware: deskproHardware,
          constructionDigest: deskpro.digest,
          diskTemplateId: 'compaq-type-5',
        },
      });
      expect(created.statusCode, created.body).toBe(201);
      const deskproIdentity = `/vms/pcjs/${encodeURIComponent(deskproName)}`;
      const deskproLaunch = constructionBrowserLaunchSchema.parse(
        (await admin.get(`/browser${deskproIdentity}/launch`)).json(),
      );
      expect(deskproLaunch.media.hardDisk).toMatchObject({
        table: 'COMPAQ',
        slots: [
          { index: 0, selectable: true, selected: { id: 'compaq-type-5', chs: [940, 6, 17, 512] } },
          { index: 1, selectable: false, selected: null },
        ],
      });
      await page.goto(`${appOrigin}${deskproIdentity}`);
      await page.getByRole('link', { name: 'Open Workbench', exact: true }).click();
      let diskRequests = 0;
      page.on('request', (request) => {
        if (new URL(request.url()).pathname.endsWith('/construction-assets/disk')) diskRequests++;
      });
      await page.getByRole('button', { name: 'Start', exact: true }).click();
      await vi.waitFor(async () => expect(await machine.textContent()).toBe('Running'), {
        timeout: 20_000,
      });
      await page.getByRole('button', { name: 'Pause', exact: true }).click();
      await vi.waitFor(async () => expect(await machine.textContent()).toBe('Paused'));
      await page.getByRole('button', { name: 'Resume', exact: true }).click();
      await vi.waitFor(async () => expect(await machine.textContent()).toBe('Running'));
      await page.getByRole('button', { name: 'Stop', exact: true }).click();
      await vi.waitFor(async () => expect(await machine.textContent()).toBe('Stopped'), {
        timeout: 20_000,
      });
      expect(await frame.count()).toBe(0);
      expect(diskRequests).toBe(1);
      expect(await diskSignatures()).toEqual(['blank']);
      await page.getByRole('button', { name: 'Start', exact: true }).click();
      await vi.waitFor(async () => expect(await machine.textContent()).toBe('Running'), {
        timeout: 20_000,
      });
      expect(diskRequests).toBe(1);
      expect(await diskSignatures()).toEqual(['blank', 'written']);
      page.once('dialog', (dialog) => dialog.accept());
      await page.getByRole('button', { name: 'Close Session', exact: true }).click();
      await page.waitForURL(`${appOrigin}${deskproIdentity}`);
      expect(await frame.count()).toBe(0);
      await page.getByRole('link', { name: 'Open Workbench', exact: true }).click();
      await page.getByRole('button', { name: 'Start', exact: true }).click();
      await vi.waitFor(async () => expect(await machine.textContent()).toBe('Running'), {
        timeout: 20_000,
      });
      expect(diskRequests).toBe(2);
      expect(await diskSignatures()).toEqual(['blank', 'written', 'blank']);
      await page.getByRole('button', { name: 'Stop', exact: true }).click();
      await vi.waitFor(async () => expect(await machine.textContent()).toBe('Stopped'), {
        timeout: 20_000,
      });

      const representatives = [
        ['ibm/5150/cga/256kb', 'IBM PC 5150 CGA', 'cga', 1280, 800],
        ['ibm/5160/cga/640kb', 'IBM XT 5160 CGA', 'cga', 1280, 800],
        ['ibm/5170/cga/1024kb/rev3', 'IBM AT 5170 CGA', 'cga', 1280, 800],
        ['ibm/5160/ega/640kb', 'IBM XT 5160 EGA', 'ega', 1280, 700],
        ['compaq/deskpro386/vga/2048kb', 'COMPAQ DeskPro 386 VGA', 'vga', 1280, 960],
        ['ibm/5150/mda/256kb', 'IBM PC 5150 MDA', 'mda', 1440, 900],
        ['ibm/5160/cga/640kb/mouse', 'IBM XT 5160 serial mouse', 'cga', 1280, 800],
      ] as const;
      for (const [root, name, model, width, height] of representatives) {
        const definition = compiled.definitions.find(
          ({ source }) => source.root === `machines/pcx86/${root}/machine.xml`,
        );
        if (!definition) throw new Error(`Missing historical definition: ${root}`);
        const membership = await attach(context, mediaRoot, definition, name);
        expect((await approve(membership, definition.digest, pin.archiveSha256)).statusCode).toBe(
          204,
        );
        const path = await createInCreator(name, membership);
        const response = await admin.get(`/browser${path}/launch`);
        expect(response.statusCode, response.body).toBe(200);
        const descriptor = constructionBrowserLaunchSchema.parse(response.json());
        expect(descriptor.binding).toEqual({ ...membership, definitionDigest: definition.digest });
        const displays = descriptor.definition.components.filter(({ type }) => type === 'video');
        expect(displays).toMatchObject([{ model, screenWidth: width, screenHeight: height }]);
        await page.getByRole('link', { name: 'Open Workbench', exact: true }).click();
        await page.getByRole('button', { name: 'Start', exact: true }).click();
        await vi.waitFor(async () => expect(await machine.textContent()).toBe('Running'), {
          timeout: 20_000,
        });
        await expectCanvas(width, height);
        expect(await displaySelect.count()).toBe(0);
        if (root === 'ibm/5160/cga/640kb/mouse' || root === 'ibm/5170/cga/1024kb/rev3') {
          const mouseActive = root.endsWith('/mouse');
          const display = page.getByRole('application', { name: 'Guest display' });
          await display.focus();
          await page
            .getByText(
              `${mouseActive ? 'Keyboard and mouse' : 'Keyboard'} captured; Shift+Esc releases`,
              { exact: false },
            )
            .waitFor();
          const input: InputReply[] = [];
          const bounds = await display.boundingBox();
          if (!bounds) throw new Error('Expected a visible guest display');
          const x = Math.floor(bounds.x + bounds.width / 2);
          const y = Math.floor(bounds.y + bounds.height / 2);
          await page.mouse.click(x, y);
          await page.mouse.move(x + 8, y + 5);
          await page.keyboard.press('KeyA');
          await page.keyboard.press('ControlRight');
          await page.keyboard.press('Shift+Escape');
          await vi.waitFor(async () => {
            input.push(...(await takeInputReplies()));
            expect(input).toEqual(
              expect.arrayContaining([
                { command: 'scan', payload: [0x1e], ok: true },
                { command: 'scan', payload: [0x9e], ok: true },
              ]),
            );
            expect(input.at(-1)).toMatchObject({ command: 'releaseAll', ok: true });
          });
          const mouse = input.filter(({ command }) => command === 'mouse');
          if (mouseActive) {
            expect(mouse).toEqual(
              expect.arrayContaining([
                { command: 'mouse', payload: { dx: 0, dy: 0, buttons: 1 }, ok: true },
                { command: 'mouse', payload: { dx: 0, dy: 0, buttons: 0 }, ok: true },
                { command: 'mouse', payload: { dx: 8, dy: 5, buttons: 0 }, ok: true },
              ]),
            );
          } else expect(mouse).toEqual([]);
          expect(input.map(({ payload }) => payload)).not.toContainEqual([0xe0, 0x1d]);
          await page
            .getByText('Focus the display to send keyboard input', { exact: false })
            .waitFor();
        }
        await page.getByRole('button', { name: 'Stop', exact: true }).click();
        await vi.waitFor(async () => expect(await machine.textContent()).toBe('Stopped'), {
          timeout: 20_000,
        });
        expect(await frame.count()).toBe(0);
      }
    } finally {
      try {
        await browser?.close();
        await runtime?.close();
        await context?.close();
      } finally {
        if (server?.exitCode === null && server.signalCode === null) {
          const exited = once(server, 'exit');
          server.kill();
          await exited;
        }
        gateway.close();
        await rm(work, { recursive: true, force: true });
      }
    }
  },
  240_000,
);
