import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Dialog } from 'playwright-core';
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
import { populateAndUpgradeB3, startB3App } from '../test/browser-b4-fixture.js';
import {
  insertVm,
  startBrowserApp,
  TestClient,
  type BrowserTestContext,
} from '../test/browser-app.js';
import { BROWSER_FIXTURE_NAME, seedBrowserVm } from '../test/browser-vm-fixture.js';
import { serveFixtureFrontend } from './b5a-release-fixture.js';
import { installAndBootReferenceDos, readLocalDosReference } from './reference-dos.js';
import { writeAtSector } from './synthetic-pcx86.js';
import {
  expectRunningDisplayContinuity,
  launchChromium,
  startRuntimeOrigin,
} from './runtime-origin.js';

const webDirectory = fileURLToPath(new URL('../../web/', import.meta.url));
const verifier = new URL('../../../deploy/bin/browser-runtime.mjs', import.meta.url);
const fixturePath = `/vms/pcjs/${encodeURIComponent(BROWSER_FIXTURE_NAME)}`;
const apiPath = `/browser${fixturePath}`;
const b4 = process.env.EMUCAT_B4_LOCAL_DOS_E2E === '1';
const localPersistenceOnly = b4 && process.env.EMUCAT_B5A_ABI2_AT_ONLY === '1';
const serverPersistenceE2e = localPersistenceOnly && process.env.EMUCAT_B5B_SERVER_E2E === '1';
const localDos = b4 || process.env.EMUCAT_B2_LOCAL_DOS_E2E === '1';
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
       if ((await stat(archive)).size !== pin.archiveSize) throw new Error('Unexpected runtime test archive size');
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
  bios.set(writeAtSector);
  bios.set([0xea, 0, 0, 0, 0xf0], 0xfff0);
  return bios;
}

const abi2Archive = process.env.EMUCAT_ABI2_RUNTIME_ARCHIVE;

it.skipIf(!abi2Archive)(
  'keeps the pinned ABI 2 guest alive through Workbench display geometry changes',
  async () => {
    if (!abi2Archive) throw new Error('Supply the pinned ABI 2 archive');
    const pin = fileURLToPath(new URL('../../../deploy/browser-runtime-pin.json', import.meta.url));
    const work = await mkdtemp(join(tmpdir(), 'emucat-abi2-chrome-'));
    try {
      const frontend = join(work, 'web');
      execFileSync(
        process.execPath,
        [
          'node_modules/vite/bin/vite.js',
          'build',
          '--config',
          'e2e/vite.config.ts',
          '--outDir',
          frontend,
          '--logLevel',
          'error',
        ],
        { cwd: webDirectory, timeout: 60_000 },
      );
      const cache = join(work, 'runtime');
      await mkdir(cache);
      const digest = stageRuntime(abi2Archive, pin, cache);
      const server = createServer((request, response) => {
        void serveFixtureFrontend(frontend, request, response).catch((error: unknown) =>
          response.destroy(error instanceof Error ? error : new Error(String(error))),
        );
      });
      try {
        const listening = once(server, 'listening');
        server.listen(0, '127.0.0.1');
        await listening;
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Expected TCP frontend');
        const appOrigin = `http://127.0.0.1:${address.port}`;
        const bios = Buffer.alloc(65_536);
        bios.set([0xfa, 0xf4, 0xeb, 0xfd]); // CLI; HLT; jump back to HLT.
        bios.set([0xea, 0, 0, 0, 0xf0], 0xfff0);
        const font = Buffer.alloc(8192);
        const runtime = await startRuntimeOrigin(
          join(cache, digest, 'static'),
          appOrigin,
          digest,
          2,
        );
        try {
          const browser = await launchChromium();
          try {
            const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
            for (const [role, bytes] of Object.entries({ bios, font })) {
              await page.route(
                `${appOrigin}/api/v1/browser/vms/*/*/runtime-assets/${role}`,
                (route) =>
                  route.fulfill({
                    body: bytes,
                    contentType: 'application/octet-stream',
                    headers: { 'content-length': String(bytes.length) },
                  }),
              );
            }
            const url = new URL(appOrigin);
            url.search = new URLSearchParams({
              mediaBrowser: '1',
              abi2Runtime: runtime.url,
              biosSha256: createHash('sha256').update(bios).digest('hex'),
              fontSha256: createHash('sha256').update(font).digest('hex'),
            }).toString();
            await page.goto(url.href);
            await page.getByRole('button', { name: 'Start', exact: true }).click();
            const state = page.getByLabel('Machine state');
            await expect.poll(() => state.textContent(), { timeout: 15_000 }).toBe('Running');
            await expectRunningDisplayContinuity(page);
            const menu = page.getByRole('navigation', { name: 'Workbench menu' });
            const openKeyboard = async () => {
              await menu.locator('summary', { hasText: /^Window$/ }).press('Enter');
              await menu
                .getByRole('button', { name: 'Virtual Keyboard', exact: true })
                .press('Enter');
            };
            const keyboard = page.getByRole('region', { name: 'Virtual Keyboard', exact: true });
            const frame = page.locator('iframe[title="PCx86 guest display"]');
            await openKeyboard();
            expect(await keyboard.locator('.wb-title strong').textContent()).toContain('ANSI101');
            expect(await keyboard.locator('[data-key="IntlBackslash"]').count()).toBe(0);
            expect(await keyboard.locator('[data-key="ArrowUp"]').isEnabled()).toBe(true);
            await keyboard.locator('summary', { hasText: /^View$/ }).press('ArrowDown');
            await keyboard.getByText('Size', { exact: true }).press('ArrowRight');
            await keyboard.getByRole('menuitemradio', { name: 'Large' }).press('Enter');
            await keyboard.locator('.wb-title summary').press('ArrowDown');
            await keyboard.getByRole('button', { name: 'Close', exact: true }).press('Enter');
            await openKeyboard();
            expect(await frame.getAttribute('data-session-probe')).toBe('live');
            expect(await state.textContent()).toBe('Running');
            await page
              .locator('.wb-taskbar')
              .getByRole('button', { name: 'Machine Control' })
              .press('Enter');
            await page.getByRole('button', { name: 'Pause', exact: true }).click();
            await expect.poll(() => state.textContent()).toBe('Paused');
            expect(await keyboard.locator('[data-key="ArrowUp"]').isEnabled()).toBe(false);
            await page.getByRole('button', { name: 'Resume', exact: true }).click();
            await expect.poll(() => state.textContent()).toBe('Running');
          } finally {
            await browser.close();
          }
        } finally {
          await runtime.close();
        }
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  },
  120_000,
);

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
    if (heads === 1) {
      bytes[0] = 0xeb;
      bytes[2] = 0x90;
      bytes.writeUInt16LE(512, 11);
      bytes.writeUInt16LE(1, 14);
      bytes.writeUInt16LE(720, 19);
      bytes[21] = 0xf9;
      bytes.writeUInt16LE(9, 24);
      bytes.writeUInt16LE(heads, 26);
    }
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
  serverPersistenceE2e
    ? 'saves and cold-boots the real IBM AT PC-DOS guest from Server on ABI 2'
    : localPersistenceOnly
      ? 'saves and cold-boots the real IBM AT PC-DOS guest from Local on ABI 2'
      : b4
        ? 'creates PC, XT and AT machines in EmuCat and boots PC-DOS on each with the bridge 2 runtime'
        : localDos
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
      await mkdir(join(mediaRoot, 'software-library'));
      await writeFile(
        join(mediaRoot, 'software-library', '.emucat-software-library'),
        'emucat-software-library-v1\n',
      );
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
      context = await (b4 ? startB3App : startBrowserApp)({
        browserEmulationEnabled: true,
        browserServerPersistenceEnabled: serverPersistenceE2e,
        ...(serverPersistenceE2e ? { publicOrigin: appOrigin } : {}),
        browserWorkbench: { runtimeUrl: runtime.url, mediaRoot, protocol: b4 ? 2 : 1 },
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
      if (b4) await populateAndUpgradeB3(context, mediaRoot);
      else if (dosReference && population) {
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
      if (b4) page.setDefaultTimeout(25_000);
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
        await expect.poll(() => page.getByLabel('Machine state').textContent()).toBe('Running');
        const runtimeFrame = page.locator('.wb-desktop iframe');
        await runtimeFrame.evaluate((frame) => frame.setAttribute('data-session-probe', 'running'));
        const taskbar = page.locator('.wb-taskbar');
        await taskbar.getByRole('button', { name: 'Media Bay', exact: true }).click();
        await button('Browse Media').click();
        const mediaBrowser = page.getByRole('region', { name: 'Media Browser', exact: true });
        const referenceRow = mediaBrowser.getByRole('row', {
          name: 'IBM PC DOS 3.30 installation',
          exact: true,
        });
        await referenceRow.click();
        expect(
          await referenceRow.getByRole('img', { name: 'Compatible with Drive A' }).isVisible(),
        ).toBe(true);
        await mediaBrowser.getByText('Media Properties', { exact: true }).click();
        expect(await runtimeFrame.getAttribute('data-session-probe')).toBe('running');
        expect(await page.getByLabel('Machine state').textContent()).toBe('Running');
        await taskbar.getByRole('button', { name: 'Machine Control', exact: true }).click();
        const metrics: Record<string, number> = {};
        await installAndBootReferenceDos(page, dosReference.assets.cga, 'at', {
          saveLocal: localPersistenceOnly && !serverPersistenceE2e,
          saveServer: serverPersistenceE2e,
          metrics,
        });
        if (serverPersistenceE2e) console.info('Real ABI 2 server media measurements', metrics);
        if (b4 && !localPersistenceOnly) {
          const fixtureLibrary = (await owner.client.get(`${apiPath}/library`)).json();
          const label = fixtureLibrary.reference.item.label ?? fixtureLibrary.reference.image.name;
          for (const { family, name, diskTemplate, profile } of [
            {
              family: 'ibm/5150',
              name: 'Creator PC 5150',
              diskTemplate: null,
              profile: 'profile-d5e49982692087f370bf',
            },
            {
              family: 'ibm/5160',
              name: 'Creator XT 5160',
              diskTemplate: 'xt-type-3',
              profile: 'profile-211262136c2282682169',
            },
            {
              family: 'ibm/5170',
              name: 'Creator AT 5170',
              diskTemplate: 'at-type-2',
              profile: 'profile-4d5f82a107deaefa1a1a',
            },
          ]) {
            await page.goto(`${appOrigin}/`);
            await page.getByRole('link', { name: 'Create browser VM' }).click();
            await page.getByLabel('VM name', { exact: true }).fill(name);
            await page.getByLabel('Search families and configurations').fill(family);
            await page.getByLabel('Hardware family', { exact: true }).selectOption(family);
            const configuration = page.getByLabel('Configuration', { exact: true });
            const firstMatching = await configuration
              .locator(`option[value^="${profile}/"]`)
              .first()
              .getAttribute('value');
            if (!firstMatching) throw new Error('Expected an exact configuration for the profile');
            await configuration.selectOption(firstMatching);
            if (diskTemplate)
              await page
                .getByLabel(/Compatible storage configuration · slot C/)
                .selectOption(diskTemplate);
            await button('Create private VM').click();
            await page.getByRole('link', { name: 'Open Workbench', exact: true }).click();
            await button('Media Bay').click();
            await button('Browse Media').click();
            const media = page.getByRole('region', { name: 'Media Browser' });
            await media.getByLabel('View').selectOption('images');
            await media.getByRole('row', { name: label, exact: true }).click();
            await media.getByRole('button', { name: 'Insert', exact: true }).click();
            await page
              .locator('.wb-taskbar')
              .getByRole('button', { name: 'Machine Control', exact: true })
              .click();
            await control('Start').click();
            await installAndBootReferenceDos(
              page,
              dosReference.assets.cga,
              family === 'ibm/5150' ? 'pc' : family === 'ibm/5160' ? 'xt' : 'at',
              { saveLocal: family !== 'ibm/5150' },
            );
            await control('Capture Screenshot').click();
            await control('Save to Gallery').click();
            await vi.waitFor(async () => {
              const detail = await owner.client.get(
                `/browser/vms/pcjs/${encodeURIComponent(name)}`,
              );
              expect(browserVmDetailSchema.parse(detail.json()).gallery).toHaveLength(1);
            });
            await control('Stop').click();
            await vi.waitFor(async () =>
              expect(await page.getByLabel('Machine state').textContent()).toBe('Stopped'),
            );
            page.once('dialog', (dialog) => dialog.accept());
            await button('Close Session').click();
            await page.waitForURL(`**/vms/pcjs/${encodeURIComponent(name)}`);
            await button('Delete browser VM').click();
            await page.getByLabel(/Type .* to confirm/).fill(name);
            await page
              .getByRole('dialog')
              .getByRole('button', { name: 'Delete browser VM' })
              .click();
            await page.waitForURL(`${appOrigin}/`);
          }
        }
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
      await vi.waitFor(async () =>
        expect(await page.getByLabel('Machine state').textContent()).toBe('Running'),
      );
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
      await page.getByText(/Keyboard captured; Shift\+Esc releases/).waitFor();
      await page.keyboard.down('KeyA');
      await vi.waitFor(async () => expect(await scans()).toEqual([[0x1e]]));
      await page.keyboard.up('KeyA');
      await vi.waitFor(async () => expect(await scans()).toEqual([[0x1e], [0x9e]]));
      const menuBar = page.getByRole('navigation', { name: 'Workbench menu' });
      await menuBar.locator('summary', { hasText: /^Window$/ }).press('Enter');
      await menuBar.getByRole('button', { name: 'Virtual Keyboard', exact: true }).press('Enter');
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
      await browserPanel.getByRole('row', { name: 'Unsupported geometry', exact: true }).click();
      expect(await insert.isDisabled()).toBe(true);
      await browserPanel.getByRole('row', { name: 'Tools disk 1', exact: true }).click();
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
      await vi.waitFor(async () => expect(await diskSignatures()).toEqual(['blank', 'written']), {
        timeout: 15_000,
      });
      await control('Stop').click();
      await vi.waitFor(async () =>
        expect(await page.getByLabel('Machine state').textContent()).toBe('Stopped'),
      );
      const confirmReload = (dialog: Dialog) =>
        dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss();
      page.on('dialog', confirmReload);
      try {
        expect((await page.reload())?.ok()).toBe(true);
      } finally {
        page.off('dialog', confirmReload);
      }
      await control('Start').click();
      await vi.waitFor(
        async () => {
          expect(await diskSignatures()).toEqual(['blank']);
          expect(await page.getByLabel('Machine state').textContent()).toBe('Running');
        },
        { timeout: 15_000 },
      );
      page.once('dialog', (dialog) => void dialog.accept());
      await button('Close Session').click();
      await page.waitForURL(`**${fixturePath}`);
      expect(await page.locator('iframe').count()).toBe(0);
      await page.locator('img[src*="/media/"]').first().waitFor();
      const detail = browserVmDetailSchema.parse((await owner.client.get(apiPath)).json());
      expect(detail.gallery).toHaveLength(1);
      const [image] = detail.gallery;
      if (!image) throw new Error('Expected a browser screenshot in the existing gallery');
      const visitor = new TestClient(context.app);
      for (const variant of ['thumbnail', 'full']) {
        const derivative = `/browser/media/${image.id}/${variant}`;
        expect((await owner.client.get(derivative)).statusCode).toBe(200);
        expect((await visitor.get(derivative)).statusCode).toBe(401);
        for (const client of [other.client, admin, disabled]) {
          expect((await client.get(derivative)).statusCode).toBe(404);
        }
      }
      await button('Publish VM').click();
      await page.getByRole('link', { name: 'View public page', exact: true }).waitFor();
      const published = await visitor.get(`/catalog${fixturePath}?view=unified`);
      expect(published.statusCode, published.body).toBe(200);
      expect(published.json()).toMatchObject({ mainImage: { id: image.id }, hardware: null });
      expect((await visitor.get(`/catalog/media/${image.id}/full`)).statusCode).toBe(200);
      expect((await visitor.get(`${apiPath}/launch`)).statusCode).toBe(401);
      await button('Make private').click();
      await button('Publish VM').waitFor();
      expect((await visitor.get(`/catalog/media/${image.id}/full`)).statusCode).toBe(404);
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
  b4 ? 600_000 : localDos ? 360_000 : 90_000,
);
