import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { get as httpsGet } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  browserSoftwareRecordSchema,
  publicBrowserVmDetailSchema,
  type BrowserSoftwareImport,
  firmwareDetail,
  firmwareInspection,
  generatedBrowserLaunchSchema,
  hardwarePreview,
  persistentHardDiskBinding,
  type HardwareIntent,
} from '@emucat/contracts';
import type { FastifyInstance } from 'fastify';
import type { Page } from 'playwright-core';
import { expect, it, vi } from 'vitest';
import { verifyConstructionRuntime } from '../src/browser-workbench/construction-runtime.js';
import { verifyFirmwareBundle } from '../src/firmware/bundle.js';
import { ingestFirmware } from '../src/firmware/library.js';
import { sha256 } from '../src/firmware/originals.js';
import { ADMIN_PASSWORD, startBrowserApp, TestClient } from '../test/browser-app.js';
import { serveFixtureFrontend } from './b5a-release-fixture.js';
import { displayGlyphs } from './firmware-observation.js';
import { installAndBootReferenceDos, readLocalDosReference } from './reference-dos.js';
import { launchChromium, readLocalRuntimeTls, startRuntimeOrigin } from './runtime-origin.js';
import { restoreBrowserFixture } from './browser-persistence-restore.js';

const archivePath = process.env.EMUCAT_B5G3_RUNTIME_ARCHIVE;
const pinPath = process.env.EMUCAT_B5G3_RUNTIME_PIN;
const bundlePath = process.env.EMUCAT_FIRMWARE_TEST_BUNDLE;
const frontend = process.env.EMUCAT_B5_DOS_WEB_ROOT;
const backupContainer = process.env.EMUCAT_FIRMWARE_TEST_RESTORE_CONTAINER;
const deviceFloppy = process.env.EMUCAT_B5F5_GUEST_FLOPPY;
const opticalIso = process.env.EMUCAT_B5F5_GUEST_ISO;
const visualOnly = process.env.EMUCAT_B5G3_CHECK === 'visual';
const guestOnly = process.env.EMUCAT_B5G3_CHECK === 'guest';
const hardware = '/admin/hardware-configuration';
const floppyName = 'Generated DOS';

it.skipIf(!archivePath || !pinPath || !bundlePath || !frontend)(
  visualOnly
    ? 'renders the real D12 pages with responsive navigation and both application themes'
    : 'boots owner-generated ABI 3 machines, reads private RAW firmware, and cold-boots a disk saved Local, Server, and Both',
  async () => {
    const work = await mkdtemp(join(tmpdir(), 'emucat-b5g3-app-'));
    let app: FastifyInstance | undefined;
    const gateway = createServer((request, response) => {
      if (request.url?.startsWith('/api/')) {
        if (app) app.routing(request, response);
        else response.writeHead(503).end();
      } else {
        void serveFixtureFrontend(frontend!, request, response).catch((error: unknown) =>
          response.destroy(error instanceof Error ? error : new Error(String(error))),
        );
      }
    });
    let runtime: Awaited<ReturnType<typeof startRuntimeOrigin>> | undefined;
    let browser: Awaited<ReturnType<typeof launchChromium>> | undefined;
    let context: Awaited<ReturnType<typeof startBrowserApp>> | undefined;
    try {
      const listening = once(gateway, 'listening');
      gateway.listen(0, '127.0.0.1');
      await listening;
      const addr = gateway.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected the disposable app port');
      const appOrigin = `http://localhost:${addr.port}`;
      const tls = await readLocalRuntimeTls();
      const pin = JSON.parse(await readFile(pinPath!, 'utf8'));
      const archive = await readFile(archivePath!);
      const verifier = new URL('../../../deploy/bin/browser-runtime.mjs', import.meta.url);
      const {
        verifyBundle,
      }: { verifyBundle: (data: Buffer, pin: unknown) => Map<string, Buffer> } = await import(
        verifier.href
      );
      const originals = verifyBundle(archive, pin);
      const staticRoot = join(work, 'static');
      const mediaRoot = join(work, 'media');
      const softwareRoot = join(mediaRoot, 'software-library');
      await mkdir(staticRoot);
      await mkdir(softwareRoot, { recursive: true });
      await writeFile(
        join(softwareRoot, '.emucat-software-library'),
        'emucat-software-library-v1\n',
      );
      for (const [name, bytes] of originals)
        await writeFile(join(staticRoot, name), bytes, { mode: 0o644 });
      runtime = await startRuntimeOrigin(staticRoot, appOrigin, pin.archiveSha256, 3, tls);
      const verified = await verifyConstructionRuntime(
        archive,
        pin,
        runtime.url,
        appOrigin,
        'production',
      );
      context = await startBrowserApp({
        browserEmulationEnabled: true,
        firmwareLibraryEnabled: true,
        hardwareConfigurationEnabled: true,
        generatedBrowserExecutionEnabled: true,
        browserConstructionRuntime: verified,
        browserLibraryMediaRoot: mediaRoot,
        browserServerPersistenceEnabled: true,
        publicOrigin: appOrigin,
      });
      await ingestFirmware(
        context.pool,
        mediaRoot,
        verifyFirmwareBundle(
          await readFile(bundlePath!),
          'ef62268cf288891cfce1e050f99eb78d55fe989348327a18c695cf93b67521c9',
        ),
      );
      app = context.app;
      const admin = new TestClient(app);
      expect((await admin.setup()).statusCode).toBe(201);
      const dos = await readLocalDosReference();

      async function seedGuestMedia() {
        let parentId = null;
        let revision = 0;
        for (const [kind, name] of [
          ['title', 'B5g Guest'],
          ['release', 'PC-DOS'],
          ['distribution', 'Reference'],
          ['set', 'Install'],
        ]) {
          const response = await admin.request({
            method: 'POST',
            url: '/browser/software/records',
            payload: { kind, name, parentId, status: 'published', metadata: {} },
          });
          expect(response.statusCode, response.body).toBe(201);
          const record = browserSoftwareRecordSchema.parse(response.json());
          parentId = record.id;
          revision = record.revision;
        }
        const floppy = (name: string, bytes: Buffer): BrowserSoftwareImport['images'][number] => ({
          name,
          label: null,
          status: 'published' as const,
          sha256: sha256(bytes),
          base64: bytes.toString('base64'),
          metadata: {
            originalFilename: `${name}.img`,
            mediaKind: 'floppy' as const,
            format: 'raw' as const,
            geometry: { cylinders: 40, heads: 2, sectorsPerTrack: 9, bytesPerSector: 512 },
          },
        });
        const images: BrowserSoftwareImport['images'] = [floppy(floppyName, dos.assets.install)];
        if (deviceFloppy && opticalIso) {
          images.push(floppy('Device diagnostics', await readFile(deviceFloppy)));
          const iso = await readFile(opticalIso);
          images.push({
            name: 'B5F5 data CD.iso',
            label: null,
            status: 'published',
            sha256: sha256(iso),
            base64: iso.toString('base64'),
            metadata: {
              originalFilename: 'B5F5 data CD.iso',
              mediaKind: 'optical',
              format: 'iso',
              geometry: null,
            },
          });
        }
        const response = await admin.request({
          method: 'POST',
          url: '/browser/software/import',
          payload: { mode: 'commit', setId: parentId, revision, images },
        });
        expect(response.statusCode, response.body).toBe(201);
      }
      await seedGuestMedia();
      const route = '/admin/firmware-library';
      const rawUpload = {
        filename: 'Independent AT BIOS.rom',
        format: 'rom',
        data: dos.assets.bios.toString('base64'),
      };
      const inspected = firmwareInspection.parse(
        (
          await admin.request({ method: 'POST', url: `${route}/inspect`, payload: rawUpload })
        ).json(),
      );
      const imported = firmwareDetail.parse(
        (
          await admin.request({
            method: 'POST',
            url: `${route}/import`,
            payload: {
              ...rawUpload,
              expectedOriginalSha256: inspected.original.sha256,
              expectedDecodedSha256: inspected.normalized.sha256,
              metadata: { name: 'Independent AT ROM', kind: 'system-bios' },
            },
          })
        ).json(),
      );
      const preview = async (intent: HardwareIntent) => {
        const result = await admin.request({
          method: 'POST',
          url: `${hardware}/preview`,
          payload: intent,
        });
        expect(result.statusCode, result.body).toBe(200);
        return hardwarePreview.parse(result.json());
      };
      const at = { id: 'ibm-at-cga', revision: 1 };
      const routeInfo = (await preview({ recipe: at })).firmwareRoutes?.find(
        (row) => row.role === 'bios',
      );
      expect(routeInfo).toBeDefined();
      const selection = {
        assetId: imported.id,
        originalSha256: inspected.original.sha256,
        format: 'rom' as const,
      };
      const association = await admin.request({
        method: 'POST',
        url: `${hardware}/firmware-associations`,
        payload: {
          recipe: at,
          route: routeInfo!.route,
          ...selection,
        },
      });
      expect(association.statusCode, association.body).toBe(200);
      const fromScratch: HardwareIntent = {
        recipe: at,
        cpu: { model: 80286, hz: 8000000 },
        conventionalKiB: 640,
        display: 'cga',
        keyboard: 'us101',
        hardDisk: { driveType: 2 },
        cdRom: false,
        firmware: [{ use: routeInfo!.use, ...selection }],
      };
      async function create(vmName: string, intent: HardwareIntent, blankDisk: boolean) {
        const checked = await preview(intent);
        expect(checked.issues).toEqual([]);
        const created = await admin.request({
          method: 'POST',
          url: `${hardware}/create`,
          payload: {
            vmName,
            displayName: null,
            description: null,
            intent,
            blankDisk,
            expectedPreviewToken: checked.creationToken,
          },
        });
        expect(created.statusCode, created.body).toBe(201);
        const path = `/vms/pcjs/${encodeURIComponent(vmName)}`;
        const launch = generatedBrowserLaunchSchema.parse(
          (await admin.get(`/browser${path}/launch`)).json(),
        );
        const display = launch.definition.components.find(
          (part) => part.type === 'video' && 'font' in part,
        );
        if (!display || display.type !== 'video') throw new Error('Expected a guest renderer');
        const firmware = launch.firmware.find(({ use, consumer }) =>
          display.font.kind === 'asset'
            ? use === display.font.firmware
            : consumer === display.font.rom,
        );
        if (!firmware) throw new Error('Expected a guest glyph ROM');
        const font = await admin.get(
          `/browser${path}/construction-assets/firmware/${firmware.use}`,
        );
        expect(sha256(font.rawPayload)).toBe(firmware.decoded.sha256);
        const glyphs = displayGlyphs(display, [
          { ...firmware, data: font.rawPayload.toString('base64') },
        ]);
        expect(glyphs).toBeDefined();
        return {
          path,
          launch,
          font: font.rawPayload,
          layouts: display.model === 'cga' ? undefined : glyphs?.layouts,
        };
      }
      const generated = await create('From scratch', fromScratch, true);
      expect(generated.launch.firmware.find(({ role }) => role === 'bios')?.assetId).toBe(
        imported.id,
      );
      expect(generated.launch.runtime.archiveSha256).toBe(pin.archiveSha256);
      const privatePath = new URL(
        `/${pin.archiveSha256}/firmware/${inspected.original.sha256}`,
        runtime.url,
      );
      const staticResult = await new Promise<number | undefined>((resolve, reject) => {
        const request = httpsGet(privatePath, { ca: tls.cert, timeout: 5000 }, (response) => {
          response.resume();
          resolve(response.statusCode);
        });
        request
          .on('error', reject)
          .on('timeout', () => request.destroy(new Error('Runtime origin timeout')));
      });
      expect(staticResult).toBe(404);
      browser = await launchChromium(tls);
      const browserContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await browserContext.newPage();
      expect(
        (
          await page.request.post(`${appOrigin}/api/v1/auth/login`, {
            data: { username: 'admin', password: ADMIN_PASSWORD },
          })
        ).status(),
      ).toBe(200);
      if (!guestOnly)
        for (const [width, theme] of [
          [1440, 'light'],
          [1024, 'dark'],
          [390, 'light'],
          [390, 'dark'],
        ] as const) {
          await page.setViewportSize({ width, height: 900 });
          await page.emulateMedia({ colorScheme: theme });
          for (const [path, heading] of [
            ['/admin/firmware-library', 'Firmware library'],
            ['/browser-vms/configure', 'Create browser VM'],
            [`${generated.path}/hardware-edit`, 'Edit hardware'],
            [`${generated.path}/hardware-history`, 'Hardware revision history'],
          ] as const) {
            await page.goto(`${appOrigin}${path}`);
            await page.getByRole('heading', { name: heading, exact: true }).waitFor();
            await vi.waitFor(async () =>
              expect(await page.locator('html').getAttribute('data-bs-theme')).toBe(theme),
            );
            if (path === '/admin/firmware-library')
              await page
                .getByRole('button', { name: /^Inspect / })
                .first()
                .waitFor();
            const layout: { documentWidth: number; viewportWidth: number; overflow: string[] } =
              await page.evaluate(`({
              documentWidth: document.documentElement.scrollWidth,
              viewportWidth: innerWidth,
              overflow: [...document.querySelectorAll('body *')]
                .filter((element) => {
                  const rect = element.getBoundingClientRect();
                  return (
                    rect.width &&
                    rect.right > innerWidth + 1 &&
                    getComputedStyle(element).display !== 'none'
                  );
                })
                .slice(0, 10)
                .map((element) => element.tagName + '.' + element.className),
            })`);
            expect(
              layout.documentWidth,
              `${path}, ${width}px, ${theme}: ${layout.overflow.join(', ')}`,
            ).toBeLessThanOrEqual(layout.viewportWidth + 1);
            if (path === '/browser-vms/configure') {
              const fromScratch = page
                .getByRole('group', { name: 'Configuration mode' })
                .getByRole('button', { name: /Create from scratch/ });
              await fromScratch.press('Enter');
              await page.getByRole('heading', { name: 'Machine summary' }).waitFor();
              await page
                .getByRole('navigation', { name: 'Hardware categories' })
                .getByRole('button', { name: 'CPU & Memory', exact: true })
                .press('Enter');
            }
            if (path.endsWith('/hardware-edit')) {
              await page
                .getByRole('navigation', { name: 'Hardware categories' })
                .getByRole('button', { name: 'Review', exact: true })
                .press('Enter');
              await expect
                .poll(() =>
                  page
                    .getByText('The VM identity, notes, screenshots', { exact: false })
                    .isVisible(),
                )
                .toBe(true);
            }
          }
        }
      if (visualOnly) {
        await page.goto(`${appOrigin}${generated.path}/workbench`);
        async function startControl(target: Page) {
          await target
            .locator('.wb-taskbar')
            .getByRole('button', { name: 'Machine Control', exact: true })
            .click();
          return target.getByRole('button', { name: 'Start', exact: true });
        }
        const initially = await startControl(page);
        await expect.poll(() => initially.isEnabled()).toBe(true);
        await page.reload();
        const start = await startControl(page);
        await expect.poll(() => start.isEnabled()).toBe(true);
        const second = await browserContext.newPage();
        await second.goto(`${appOrigin}${generated.path}/workbench`);
        const blocked = await startControl(second);
        await second.getByText('Close the Workbench in the other tab first.').waitFor();
        await expect.poll(() => blocked.isEnabled()).toBe(false);
        await second.close();
        return;
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      async function insert(page: Page, name: string, drive = '0') {
        await page
          .locator('.wb-taskbar')
          .getByRole('button', { name: 'Media Bay', exact: true })
          .click();
        await page
          .getByRole('region', { name: 'Media Bay', exact: true })
          .getByRole('button', { name: 'Browse Media', exact: true })
          .click();
        const tool = page.getByRole('region', { name: 'Media Browser', exact: true });
        await tool.getByRole('combobox', { name: 'View', exact: true }).selectOption('images');
        await tool.getByRole('row', { name, exact: true }).click();
        await tool.getByRole('combobox', { name: /^Target drive/ }).selectOption(drive);
        await tool.getByRole('button', { name: 'Insert', exact: true }).click();
      }
      async function boot(page: Page, path: string, optical = false) {
        await page.goto(`${appOrigin}${path}/workbench`);
        await insert(page, floppyName);
        if (optical) {
          await insert(page, 'Device diagnostics', '1');
          await insert(page, 'B5F5 data CD.iso', 'optical');
        }
        await page
          .locator('.wb-taskbar')
          .getByRole('button', { name: 'Machine Control', exact: true })
          .click();
        await page.getByRole('button', { name: 'Start', exact: true }).click();
      }
      await boot(page, generated.path, fromScratch.cdRom);
      await page.getByRole('button', { name: 'Capture Screenshot', exact: true }).click();
      const screenshotUpload = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname.endsWith('/screenshots'),
      );
      await page.getByRole('button', { name: 'Save to Gallery', exact: true }).click();
      const screenshot = await screenshotUpload;
      expect(screenshot.status(), await screenshot.text()).toBe(201);
      const { mediaId } = await screenshot.json();
      await page
        .getByRole('region', { name: 'Machine Control', exact: true })
        .getByText('Screenshot saved to the VM gallery.', { exact: true })
        .waitFor();
      const metrics: Record<string, number> = {};
      await installAndBootReferenceDos(page, generated.font, 'at', {
        abi3: true,
        marker: 'b5gthree',
        resumeSetup: true,
        hybridHdd: true,
        metrics,
      });
      for (const key of ['saveLocalMs', 'saveServerMs', 'saveBothMs', 'coldRestartBothMs'])
        expect(metrics[key]).toBeDefined();
      console.log('Generated AT RAW firmware and Local/Server/Both cold reads passed', metrics);
      if (verified.identity.generatedNvram) {
        page.on('dialog', (dialog) => void dialog.accept());
        await page.getByRole('button', { name: 'Close Session', exact: true }).last().click();
        await page.getByRole('link', { name: 'Edit hardware', exact: true }).click();
        const reloadLease = page.getByRole('button', { name: 'Check again', exact: true });
        if (await reloadLease.isVisible()) await reloadLease.click();
        const categories = page.getByRole('navigation', { name: 'Hardware categories' });
        await categories.getByRole('button', { name: 'Input', exact: true }).click();
        await page.getByLabel('Physical keyboard', { exact: true }).selectOption('us84');
        await categories.getByRole('button', { name: 'CPU & Memory', exact: true }).click();
        await page.getByLabel('Conventional memory (KiB)', { exact: true }).fill('512');
        await categories.getByRole('button', { name: 'Expansion', exact: true }).click();
        await page.getByLabel('Parallel adapters', { exact: true }).selectOption('none');
        await page.getByLabel('Sound Blaster 2.0', { exact: true }).selectOption('true');
        await categories.getByRole('button', { name: 'Review', exact: true }).click();
        await page.getByRole('button', { name: 'Apply hardware revision', exact: true }).click();
        await page.getByText('Revision 2', { exact: false }).first().waitFor();
        const detail = await page.request.get(`${appOrigin}/api/v1/browser${generated.path}`);
        expect(detail.ok()).toBe(true);
        expect((await detail.json()).gallery).toEqual(
          expect.arrayContaining([expect.objectContaining({ id: mediaId })]),
        );
        await page.goto(`${appOrigin}${generated.path}`);
        const publish = page.getByRole('button', { name: 'Publish VM', exact: true });
        await publish.click();
        const publicLink = page.getByRole('link', { name: 'View public page', exact: true });
        await publicLink.waitFor();
        const publicPath = await publicLink.getAttribute('href');
        const guest = await browser.newContext();
        try {
          const visitor = await guest.newPage();
          await visitor.goto(appOrigin);
          await visitor.getByRole('button', { name: 'PCjs', exact: true }).click();
          const card = visitor.getByRole('link', { name: 'From scratch', exact: true });
          await card.click();
          expect(new URL(visitor.url()).pathname).toBe(publicPath);
          await visitor.getByText('512 KiB', { exact: true }).waitFor();
          const cover = visitor.getByRole('button', {
            name: 'View the main screenshot at full resolution',
          });
          await cover.click();
          await visitor.getByRole('dialog').waitFor();
          const image = `/api/v1/catalog/media/${mediaId}/full`;
          const mediaResponse = await visitor.request.get(`${appOrigin}${image}`);
          expect(mediaResponse.status()).toBe(200);
          expect(mediaResponse.headers()['cache-control']).toBe('no-cache');
          await expect
            .poll(() =>
              visitor
                .getByRole('dialog')
                .locator('img')
                .evaluate(
                  (element) =>
                    Reflect.get(element, 'complete') === true &&
                    Number(Reflect.get(element, 'naturalWidth')) > 0,
                ),
            )
            .toBe(true);
          const publicDetail = await visitor.request.get(
            `${appOrigin}/api/v1/catalog${generated.path}?view=unified`,
          );
          expect(publicBrowserVmDetailSchema.parse(await publicDetail.json())).toMatchObject({
            hardware: { memoryBytes: 512 * 1024, video: 'CGA' },
            mainImage: { id: mediaId },
          });
          expect(await visitor.getByRole('link', { name: 'Open Workbench' }).count()).toBe(0);
          const ownerLaunch = generatedBrowserLaunchSchema.parse(
            await (
              await page.request.get(`${appOrigin}/api/v1/browser${generated.path}/launch`)
            ).json(),
          );
          const launchPath = `${appOrigin}/api/v1/browser${generated.path}/launch`;
          expect((await visitor.request.get(launchPath)).status()).toBe(401);
          const privateApi = `${appOrigin}/api/v1/browser${generated.path}`;
          expect(
            (
              await visitor.request.get(
                `${privateApi}/construction-assets/firmware/${ownerLaunch.firmware[0]!.use}`,
              )
            ).status(),
          ).toBe(401);
          const disk = persistentHardDiskBinding(ownerLaunch);
          if (!disk) throw new Error('Expected the generated VM to retain its disk identity');
          expect(
            (await visitor.request.get(`${privateApi}/server-media/${disk.vmId}`)).status(),
          ).toBe(401);
          expect(JSON.stringify(await publicDetail.json())).not.toContain(
            ownerLaunch.definition.digest,
          );
          await page.getByRole('button', { name: 'Make private', exact: true }).click();
          await publish.waitFor();
          await visitor.reload();
          await visitor
            .getByRole('heading', { name: 'This virtual machine is not available' })
            .waitFor();
          expect(await visitor.evaluate(async (url) => (await fetch(url)).status, image)).toBe(404);
          await visitor.goto(appOrigin);
          await visitor.getByRole('button', { name: 'PCjs', exact: true }).click();
          await visitor.getByRole('heading', { name: 'Nothing matches' }).waitFor();
        } finally {
          await guest.close();
        }
        await page.goto(`${appOrigin}${generated.path}/workbench`);
        await page
          .locator('.wb-taskbar')
          .getByRole('button', { name: 'Machine Control', exact: true })
          .click();
        await page.getByRole('button', { name: 'Start', exact: true }).click();
        await installAndBootReferenceDos(page, generated.font, 'at', {
          abi3: true,
          marker: 'b5gthree',
          resumeSetup: true,
          readExisting: { personalFloppy: false },
        });
        await page.getByRole('button', { name: 'Close Session', exact: true }).last().click();
        console.log(
          'D12 keyboard/RAM/Sound Blaster reconfiguration retained the installed DOS disk and its guest marker',
        );
      }
      if (opticalIso && deviceFloppy) {
        const optical = await create('Generated optical', { ...fromScratch, cdRom: true }, true);
        const ranges: number[] = [];
        page.on('response', (response) => {
          if (response.status() === 206 && new URL(response.url()).pathname.endsWith('/optical'))
            ranges.push(response.status());
        });
        await boot(page, optical.path, true);
        await installAndBootReferenceDos(page, optical.font, 'at', {
          abi3: true,
          marker: 'b5goptical',
          resumeSetup: true,
          saveServer: true,
          device: { kind: 'optical' },
        });
        expect(ranges.length).toBeGreaterThan(0);
        console.log(
          'Generated ATAPI guest read both optical markers and kept the copy after cold boot',
        );
      }
      await page.close();
      if (backupContainer) {
        const restored = await restoreBrowserFixture(backupContainer, context, work, mediaRoot);
        try {
          const [[row]] = await restored.pool.execute<import('mysql2/promise').RowDataPacket[]>(
            'SELECT definition_digest FROM browser_generated_vm_bindings WHERE vm_name = ?',
            ['From scratch'],
          );
          expect(row?.definition_digest).toBe(generated.launch.definition.digest);
          expect(
            sha256(
              await readFile(
                join(restored.root, 'firmware', 'originals', inspected.original.sha256),
              ),
            ),
          ).toBe(inspected.original.sha256);
        } finally {
          await restored.close();
        }
      }
      const desk = { id: 'deskpro-vga', revision: 1 };
      const conflict = await preview({ recipe: desk, soundBlaster: true, parallel: [1] });
      expect(conflict.issues.some(({ code }) => code === 'audio_resources')).toBe(true);
      const deskCandidate = await create(
        'DeskPro Sound Blaster',
        { recipe: desk, soundBlaster: true, parallel: [] },
        false,
      );
      const second = await browser.newPage();
      expect(
        (
          await second.request.post(`${appOrigin}/api/v1/auth/login`, {
            data: { username: 'admin', password: ADMIN_PASSWORD },
          })
        ).status(),
      ).toBe(200);
      await boot(second, deskCandidate.path);
      await installAndBootReferenceDos(second, deskCandidate.font, 'at', {
        abi3: true,
        bootFloppyOnly: true,
        resumeSetup: true,
        ...(deskCandidate.layouts ? { fontLayouts: deskCandidate.layouts } : {}),
      });
      console.log('Generated DeskPro with SB2 reached the guest floppy prompt');
    } finally {
      await browser?.close();
      await runtime?.close();
      await context?.close();
      await new Promise<void>((resolve) => gateway.close(() => resolve()));
      await rm(work, { recursive: true, force: true });
    }
  },
  720_000,
);
