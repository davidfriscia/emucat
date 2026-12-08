import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  authenticatedSessionSchema,
  browserSoftwareRecordSchema,
  browserVmDetailSchema,
  type BrowserSoftwareImport,
  type SaveBrowserSoftwareRecord,
} from '@emucat/contracts';
import type { Request } from 'playwright-core';
import { expect, it, vi } from 'vitest';
import { bindReference } from '../src/browser-workbench/reference-store.js';
import { verifyHardwarePackage } from '../src/browser-library/hardware/package.js';
import { importHardwareLibrary } from '../src/browser-library/hardware/store.js';
import {
  insertVm,
  startBrowserApp,
  TestClient,
  type BrowserTestContext,
} from '../test/browser-app.js';
import { BROWSER_FIXTURE_NAME, seedBrowserVm } from '../test/browser-vm-fixture.js';
import { installAndBootReferenceDos, readLocalDosReference } from './reference-dos.js';
import { launchChromium, startRuntimeOrigin } from './runtime-origin.js';

const webDirectory = fileURLToPath(new URL('../../web/', import.meta.url));
const verifier = new URL('../../../deploy/bin/browser-runtime.mjs', import.meta.url);
const fixturePath = `/vms/pcjs/${encodeURIComponent(BROWSER_FIXTURE_NAME)}`;
const apiPath = `/browser${fixturePath}`;
const localDos = process.env.EMUCAT_B2_LOCAL_DOS_E2E === '1';
const controllerBusy = !localDos && process.env.EMUCAT_B3_BUSY_E2E === '1';

function stageRuntime(archive: string, pin: string, cache: string): string {
  return execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `import { readFile, stat } from 'node:fs/promises';
       const [module, pinFile, archive, cache] = process.argv.slice(1);
       const { acquire, validatePin } = await import(module);
       const pin = validatePin(JSON.parse(await readFile(pinFile, 'utf8')));
       if ((await stat(archive)).size !== pin.archiveSize) throw new Error('Unexpected B2 test archive size');
       await acquire(pin, cache, false, () => readFile(archive));
       console.log(pin.archiveSha256);`,
      verifier.href,
      pin,
      archive,
      cache,
    ],
    { encoding: 'utf8', timeout: 15_000 },
  ).trim();
}

function diagnosticBios() {
  const bios = Buffer.alloc(65_536);
  if (controllerBusy) {
    // Enable the FDC and leave a guest-issued SENSE INTERRUPT result unread.
    bios.set([
      0xfa, 0xba, 0xf2, 0x03, 0x30, 0xc0, 0xee, 0xb0, 0x0c, 0xee, 0xba, 0xf5, 0x03, 0xb0, 0x08,
      0xee, 0xf4, 0xeb, 0xfd,
    ]);
    bios.set([0xea, 0, 0, 0, 0xf0], 0xfff0);
    return bios;
  }
  // B0.2's generated reset ROM writes a single sector through the AT controller and halts.
  bios.set([
    0xfa, 0xba, 0xf2, 0x01, 0xb0, 0x01, 0xee, 0x42, 0xb0, 0x03, 0xee, 0x42, 0x30, 0xc0, 0xee, 0x42,
    0xee, 0x42, 0xb0, 0xa0, 0xee, 0x42, 0xb0, 0x30, 0xee, 0xba, 0xf0, 0x01, 0xb8, 0x42, 0x42, 0xb9,
    0x00, 0x01, 0xef, 0xe2, 0xfd, 0xf4, 0xeb, 0xfd,
  ]);
  bios.set([0xea, 0, 0, 0, 0xf0], 0xfff0);
  return bios;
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
  const title = await record('title', 'Synthetic tools', null);
  const release = await record('release', '1.0', title.id);
  const distribution = await record('distribution', 'Fixture edition', release.id);
  const set = await record('set', 'Tools disks', distribution.id);
  const images: BrowserSoftwareImport['images'] = [
    { name: 'Tools disk 1', fill: 17, cylinders: 40, heads: 2 },
    { name: 'Tools disk 2', fill: 34, cylinders: 40, heads: 2 },
    { name: 'Unsupported geometry', fill: 51, cylinders: 80, heads: 1 },
  ].map(({ name, fill, cylinders, heads }) => {
    const bytes = Buffer.alloc(368_640, fill);
    return {
      name,
      label: null,
      status: 'published',
      sha256: createHash('sha256').update(bytes).digest('hex'),
      base64: bytes.toString('base64'),
      metadata: {
        originalFilename: `${name}.img`,
        mediaKind: 'floppy',
        format: 'raw',
        geometry: { cylinders, heads, sectorsPerTrack: 9, bytesPerSector: 512 },
      },
    };
  });
  const response = await admin.request({
    method: 'POST',
    url: '/browser/software/import',
    payload: { mode: 'commit', setId: set.id, revision: set.revision, images },
  });
  expect(response.statusCode, response.body).toBe(201);
}

it.skipIf(!localDos && !process.env.EMUCAT_B2_RUNTIME_ARCHIVE)(
  localDos
    ? 'installs PC-DOS on the blank disk and cold-boots the installed guest through EmuCat'
    : controllerBusy
      ? 'refuses eject while a guest leaves the pinned floppy controller busy'
      : 'runs the real PCx86 package in EmuCat and keeps launch, assets, and gallery owner-only',
  async () => {
    const archive = process.env.EMUCAT_B2_RUNTIME_ARCHIVE;
    const pin = process.env.EMUCAT_B2_RUNTIME_PIN;
    if (!archive || !pin)
      throw new Error('Supply both EMUCAT_B2_RUNTIME_ARCHIVE and EMUCAT_B2_RUNTIME_PIN');
    const work = await mkdtemp(join(tmpdir(), 'emucat-b2-e2e-'));
    let context: BrowserTestContext | undefined;
    let routedApp: BrowserTestContext['app'] | undefined;
    let vite: ChildProcess | undefined;
    let runtime: Awaited<ReturnType<typeof startRuntimeOrigin>> | undefined;
    let browser: Awaited<ReturnType<typeof launchChromium>> | undefined;
    const gateway = createServer((request, response) => {
      if (routedApp) routedApp.routing(request, response);
      else response.writeHead(503).end();
    });
    try {
      const cache = join(work, 'runtime');
      const mediaRoot = join(work, 'media');
      await Promise.all([mkdir(cache), mkdir(mediaRoot)]);
      const digest = stageRuntime(archive, pin, cache);
      const listening = once(gateway, 'listening');
      gateway.listen(0, '127.0.0.1');
      await listening;
      const address = gateway.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP API proxy');
      vite = spawn(
        process.execPath,
        [
          join(webDirectory, 'node_modules', 'vite', 'bin', 'vite.js'),
          '--host',
          'localhost',
          '--port',
          '0',
        ],
        {
          cwd: webDirectory,
          env: {
            ...process.env,
            NO_COLOR: '1',
            VITE_API_PROXY_TARGET: `http://127.0.0.1:${address.port}`,
          },
        },
      );
      let output = '';
      vite.stdout?.setEncoding('utf8').on('data', (chunk: string) => (output += chunk));
      vite.stderr?.setEncoding('utf8').on('data', (chunk: string) => (output += chunk));
      const appOrigin = await vi.waitFor(
        () => {
          const origin = output.match(/Local:\s+(http:\/\/localhost:\d+)/)?.[1];
          if (!origin) throw new Error(`Vite did not report its loopback port:\n${output}`);
          return origin;
        },
        { timeout: 20_000 },
      );
      runtime = await startRuntimeOrigin(join(cache, digest, 'static'), appOrigin, digest);
      context = await startBrowserApp({
        browserEmulationEnabled: true,
        browserWorkbench: { runtimeUrl: runtime.url, mediaRoot },
      });
      await context.app.ready();
      routedApp = context.app;
      const admin = new TestClient(context.app);
      expect((await admin.setup()).statusCode).toBe(201);
      const { app, pool, dependencies } = context;
      const password = 'fixture-workbench-password';
      async function user(username: string) {
        const id = randomUUID();
        await pool.execute(
          "INSERT INTO users (id, username, display_name, role, password_hash) VALUES (?, ?, ?, 'user', ?)",
          [id, username, username, await dependencies.passwords.hash(password)],
        );
        const client = new TestClient(app);
        const login = await client.login(username, password);
        expect(login.statusCode).toBe(200);
        return { client, id: authenticatedSessionSchema.parse(login.json()).user.id };
      }
      const owner = await user('b2-owner');
      const other = await user('b2-other');
      await seedBrowserVm(pool, owner.id);
      await insertVm(pool, { vmName: 'Native reference', visibility: 'public' });
      const dosReference = localDos ? await readLocalDosReference() : undefined;
      await bindReference(
        pool,
        mediaRoot,
        dosReference ?? {
          packageDigest: 'b'.repeat(64),
          rightsReference: 'Synthetic test only',
          assets: {
            bios: diagnosticBios(),
            cga: Buffer.alloc(8_192),
            install: Buffer.alloc(368_640),
          },
        },
      );
      const population = process.env.EMUCAT_HARDWARE_TEST_PACKAGE;
      if (dosReference && population) {
        await importHardwareLibrary(
          pool,
          mediaRoot,
          verifyHardwarePackage(await readFile(population)),
        );
      }
      if (!dosReference && !controllerBusy) await seedSoftware(admin);

      const disabledApp = await context.buildAnother({ browserEmulationEnabled: false });
      const disabled = new TestClient(disabledApp);
      disabled.cookie = owner.client.cookie;
      for (const endpoint of [`${apiPath}/launch`, `${apiPath}/assets/bios`]) {
        expect((await new TestClient(context.app).get(endpoint)).statusCode).toBe(401);
        for (const client of [other.client, admin, disabled]) {
          expect((await client.get(endpoint)).statusCode).toBe(404);
        }
      }
      const disk = await owner.client.get(`${apiPath}/assets/disk`);
      expect(disk.statusCode).toBe(200);
      expect(disk.rawPayload.equals(Buffer.alloc(21_411_840))).toBe(true);

      browser = await launchChromium();
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await page.addInitScript(() => {
        const post = MessagePort.prototype.postMessage;
        const signatures: string[] = [];
        const scans: number[][] = [];
        const exchanges: { bay: number; readOnly: boolean | null }[] = [];
        Object.defineProperty(globalThis, 'emucatTestDiskSignatures', { value: signatures });
        Object.defineProperty(globalThis, 'emucatTestScans', { value: scans });
        Object.defineProperty(globalThis, 'emucatTestExchanges', { value: exchanges });
        MessagePort.prototype.postMessage = function (message: unknown, ...transfer: unknown[]) {
          if (
            message &&
            typeof message === 'object' &&
            'command' in message &&
            message.command === 'exchange' &&
            'payload' in message &&
            message.payload &&
            typeof message.payload === 'object' &&
            'bay' in message.payload &&
            typeof message.payload.bay === 'number' &&
            'floppy' in message.payload
          ) {
            const { bay, floppy } = message.payload;
            exchanges.push({
              bay,
              readOnly:
                floppy && typeof floppy === 'object'
                  ? Reflect.get(floppy, 'readOnly') === true
                  : null,
            });
          }
          if (
            message &&
            typeof message === 'object' &&
            'command' in message &&
            message.command === 'scan' &&
            'payload' in message &&
            Array.isArray(message.payload)
          ) {
            scans.push([...message.payload]);
          }
          if (
            message &&
            typeof message === 'object' &&
            'command' in message &&
            message.command === 'initialize' &&
            'payload' in message &&
            message.payload &&
            typeof message.payload === 'object' &&
            'image' in message.payload &&
            message.payload.image instanceof ArrayBuffer
          ) {
            const sector = new Uint8Array(message.payload.image, 2 * 512, 512);
            signatures.push(
              sector.every((byte) => byte === 0)
                ? 'blank'
                : sector.every((byte) => byte === 0x42)
                  ? 'written'
                  : 'unexpected',
            );
          }
          return Reflect.apply(post, this, [message, ...transfer]);
        };
      });
      const diskSignatures = () =>
        page.evaluate(() => Reflect.get(globalThis, 'emucatTestDiskSignatures'));
      const scans = () => page.evaluate(() => Reflect.get(globalThis, 'emucatTestScans'));
      const auth = await page.request.post(`${appOrigin}/api/v1/auth/login`, {
        data: { username: 'b2-owner', password },
      });
      expect(auth.status()).toBe(200);
      const runtimeUrl = runtime.url;
      const requests: Request[] = [];
      page.on('request', (request) => {
        if (request.url() === runtimeUrl) requests.push(request);
      });
      await page.goto(`${appOrigin}${fixturePath}`);
      await page.getByRole('link', { name: 'Open Workbench', exact: true }).click();
      await page.waitForURL(`**${fixturePath}/workbench`);
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      const control = (name: string) =>
        page
          .getByRole('region', { name: 'Machine Control' })
          .getByRole('button', { name, exact: true });
      await control('Start').click();
      await page.frameLocator('iframe').locator('#screen').waitFor({ state: 'attached' });
      const [frameRequest] = requests;
      if (!frameRequest) throw new Error('Expected navigation to the pinned runtime frame');
      expect((await frameRequest.allHeaders()).cookie).toBeUndefined();
      if (dosReference) {
        await installAndBootReferenceDos(page, dosReference.assets.cga);
        return;
      }
      if (controllerBusy) {
        await button('Media Bay').click();
        const bay = page.getByRole('region', { name: 'Media Bay' });
        const eject = bay.getByRole('button', { name: 'Eject A', exact: true });
        await eject.click();
        await bay.getByText(/Floppy controller busy/i).waitFor();
        expect(await eject.isEnabled()).toBe(true);
        expect(await page.getByLabel('Machine state').textContent()).toBe('Running');
        return;
      }
      await control('Pause').click();
      await control('Resume').click();
      expect(await diskSignatures()).toEqual(['blank']);
      const display = page.getByRole('application', { name: 'Guest display' });
      const ratio = async () => {
        const box = await display.boundingBox();
        if (!box) throw new Error('Expected a visible guest display');
        return box.width / box.height;
      };
      expect(await ratio()).toBeCloseTo(4 / 3, 2);
      await page.getByLabel('Aspect').selectOption('Raw Pixels');
      await vi.waitFor(async () => expect(await ratio()).not.toBeCloseTo(4 / 3, 2));
      await page.getByLabel('Aspect').selectOption('Historical 4:3');
      expect(await ratio()).toBeCloseTo(4 / 3, 2);
      expect(requests).toHaveLength(1);
      await display.focus();
      await page.keyboard.press('KeyA');
      await vi.waitFor(async () => expect(await scans()).toEqual([[0x1e], [0x9e]]));
      await page
        .locator('summary')
        .filter({ hasText: /^Tools$/ })
        .press('Enter');
      await button('Virtual Keyboard').click();
      await page
        .getByRole('region', { name: 'Virtual Keyboard' })
        .getByRole('button', { name: 'B', exact: true })
        .click();
      await vi.waitFor(async () => expect(await scans()).toEqual([[0x1e], [0x9e], [0x30], [0xb0]]));
      await button('Media Bay').click();
      await button('Eject A').click();
      await button('Browse Media').click();
      await page.getByLabel('Target drive').selectOption('1');
      await page
        .getByRole('region', { name: 'Media Browser' })
        .getByRole('button', { name: 'Insert', exact: true })
        .click();
      await button('Media Bay').click();
      await button('Eject B').click();
      await vi.waitFor(async () => expect(await button('Eject B').isDisabled()).toBe(true));
      await button('Browse Media').click();
      const browserPanel = page.getByRole('region', { name: 'Media Browser' });
      const insert = browserPanel.getByRole('button', { name: 'Insert', exact: true });
      await browserPanel.getByLabel('View').selectOption('images');
      await browserPanel.getByRole('button', { name: 'Unsupported geometry', exact: true }).click();
      expect(await insert.isDisabled()).toBe(true);
      await browserPanel.getByRole('button', { name: 'Tools disk 1', exact: true }).click();
      await button('Open Collection').click();
      await page.getByLabel('Target drive').selectOption('0');
      await insert.click();
      await button('Media Bay').click();
      await button('Next A').click();
      await vi.waitFor(async () =>
        expect(await page.getByRole('region', { name: 'Media Bay' }).textContent()).toContain(
          'Tools disk 2',
        ),
      );
      await button('Previous A').click();
      await vi.waitFor(async () =>
        expect(await page.getByRole('region', { name: 'Media Bay' }).textContent()).toContain(
          'Tools disk 1',
        ),
      );
      await button('Eject A').click();
      await vi.waitFor(async () =>
        expect(await page.evaluate(() => Reflect.get(globalThis, 'emucatTestExchanges'))).toEqual([
          { bay: 0, readOnly: null },
          { bay: 1, readOnly: true },
          { bay: 1, readOnly: null },
          { bay: 0, readOnly: true },
          { bay: 0, readOnly: true },
          { bay: 0, readOnly: true },
          { bay: 0, readOnly: null },
        ]),
      );
      await button('Machine Control').click();
      await control('Capture Screenshot').click();
      await control('Save to Gallery').click();
      await control('Stop').click();
      await control('Start').click();
      await vi.waitFor(async () => {
        expect(await diskSignatures()).toEqual(['blank', 'written']);
      });
      await control('Stop').click();
      await vi.waitFor(async () =>
        expect(await page.getByLabel('Machine state').textContent()).toBe('Stopped'),
      );
      await page.reload();
      await control('Start').click();
      await vi.waitFor(async () => {
        expect(await diskSignatures()).toEqual(['blank']);
        expect(await page.getByLabel('Machine state').textContent()).toBe('Running');
      });
      page.once('dialog', (dialog) => void dialog.accept());
      await button('Close Session').click();
      await page.waitForURL(`**${fixturePath}`);
      expect(await page.locator('iframe').count()).toBe(0);
      await page.locator('img[src*="/media/"]').first().waitFor();
      const detail = browserVmDetailSchema.parse((await owner.client.get(apiPath)).json());
      expect(detail.gallery).toHaveLength(1);
      const [image] = detail.gallery;
      if (!image) throw new Error('Expected a browser screenshot in the existing gallery');
      for (const variant of ['thumbnail', 'full']) {
        const derivative = `/browser/media/${image.id}/${variant}`;
        expect((await owner.client.get(derivative)).statusCode).toBe(200);
        expect((await new TestClient(context.app).get(derivative)).statusCode).toBe(401);
        for (const client of [other.client, admin, disabled]) {
          expect((await client.get(derivative)).statusCode).toBe(404);
        }
      }
      const native = await page.request.get(`${appOrigin}/api/v1/catalog/vms`);
      expect(native.ok()).toBe(true);
      expect(await native.text()).toContain('Native reference');
      routedApp = disabledApp;
      const disabledPage = await browser.newPage();
      expect(
        (
          await disabledPage.request.post(`${appOrigin}/api/v1/auth/login`, {
            data: { username: 'b2-owner', password },
          })
        ).status(),
      ).toBe(200);
      await disabledPage.goto(`${appOrigin}${fixturePath}/workbench`);
      await vi.waitFor(
        async () => {
          expect(await disabledPage.locator('h1').allTextContents()).toContain('Page not found');
        },
        { timeout: 12_000 },
      );
      expect(await disabledPage.locator('iframe').count()).toBe(0);
    } finally {
      try {
        await browser?.close();
      } finally {
        try {
          await runtime?.close();
        } finally {
          try {
            if (vite?.exitCode === null && vite.signalCode === null) {
              const closed = once(vite, 'exit');
              vite.kill();
              await closed;
            }
            await context?.close();
          } finally {
            gateway.close();
            await rm(work, { recursive: true, force: true });
          }
        }
      }
    }
  },
  localDos ? 360_000 : 90_000,
);
