import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { get as httpsGet } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  browserSoftwareRecordSchema,
  browserNvramSourceSchema,
  browserNvramTarget,
  browserRawNvramSourceSchema,
  browserRawNvramTarget,
  publicBrowserVmDetailSchema,
  type BrowserSoftwareImport,
  firmwareDetail,
  firmwareInspection,
  generatedBrowserLaunchSchema,
  hardwarePreview,
  nvramDigestInput,
  pcx86M24OgcFirmware,
  persistentHardDiskBinding,
  PCX86_RAW_NVRAM_CODEC,
  type HardwareIntent,
  verifyWorkbenchNvram,
} from '@emucat/contracts';
import type { FastifyInstance } from 'fastify';
import type { Page } from 'playwright-core';
import sharp from 'sharp';
import { expect, it, vi } from 'vitest';
import { verifyConstructionRuntime } from '../src/browser-workbench/construction-runtime.js';
import { availableRoutes, resolveSeed } from '../src/hardware-configuration/catalog.js';
import { verifyFirmwareBundle } from '../src/firmware/bundle.js';
import { ingestFirmware } from '../src/firmware/library.js';
import { sha256 } from '../src/firmware/originals.js';
import { ADMIN_PASSWORD, startBrowserApp, TestClient } from '../test/browser-app.js';
import { serveFixtureFrontend } from './b5a-release-fixture.js';
import {
  cmosDiagnostic,
  cmosProbeMarkers,
  graphicsDiagnostic,
  hasGraphicsPattern,
  m24TextDiagnostic,
  readCmosDiagnostic,
} from './diagnostic-floppy.js';
import { displayGlyphs } from './firmware-observation.js';
import {
  decodeTextScreen,
  installAndBootReferenceDos,
  readLocalDosReference,
  resumeSetupPrompt,
} from './reference-dos.js';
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
const expansionCases = process.env.EMUCAT_B5G5B_CASES?.split(',');
const ibmDiagnostics = process.env.EMUCAT_B5G5B1_IBM_DIAGNOSTICS_RAW;
const compaqDiagnostics = process.env.EMUCAT_B5G5B1_R1B_COMPAQ_SETUP_RAW;
const requireRawNvram = process.env.EMUCAT_B5G5B1_R1B_EXPECT_RAW === '1';
const rollbackBaseline = process.env.EMUCAT_B5G5B1_R1B_ROLLBACK_BASELINE;
const rollbackArchive = process.env.EMUCAT_B5G5B1_R1B_ROLLBACK_ARCHIVE;
const probeUnqualifiedGraphics = process.env.EMUCAT_B5G5B_GRAPHICS_PROBE === '1';
const ogcFont = process.env.EMUCAT_M24_OGC_FONT;
const ogcBootProbe = process.env.EMUCAT_M24_OGC_BOOT_PROBE;
const ogcBasicDisk = process.env.EMUCAT_M24_OGC_BASIC_DISK;
const ogcProbeName = 'M24 native graphics probe';
const ogcTextName = 'M24 native text attribute probe';
const ogcBasicName = 'Olivetti OEM DOS supplemental';
const hardware = '/admin/hardware-configuration';
const floppyName = 'Generated DOS';
const diagnosticsName = 'IBM Diagnostics 2.00';
const compaqSetupName = 'COMPAQ SETUP 5.05';
const cmosProbeName = 'Read-only CMOS observer';
const cmosWriteName = 'Disposable CMOS marker writer';

it.skipIf(!archivePath || !pinPath || !bundlePath || !frontend)(
  expansionCases
    ? 'exercises the catalogued B5g.5b recipes in the real generated Workbench'
    : visualOnly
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
          expansionCases
            ? 'f5293265685ed691b3817b0f80d2b3e8f3c488aa8a6662c31bd5a08b80fbdae7'
            : 'ef62268cf288891cfce1e050f99eb78d55fe989348327a18c695cf93b67521c9',
          expansionCases
            ? {
                environment: 'production',
                hostname: 'moon',
                baselineCommit: 'a8f77f3238e1fcb2af712d7bcbcbd7d9d429f10e',
                baselineSchema: '0040_generated_hardware_revisions',
                release: 'B5g.4',
              }
            : undefined,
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
        if (ibmDiagnostics) {
          const bytes = await readFile(ibmDiagnostics);
          if (
            bytes.length !== 368_640 ||
            sha256(bytes) !== '5c23cd414fffaa4cf35e79c5c7d2edd90c7f8c3af4a8528936746888f419fe6b'
          )
            throw new Error('IBM Diagnostics does not match the reviewed setup fixture');
          images.push(floppy(diagnosticsName, bytes));
        }
        if (compaqDiagnostics) {
          const bytes = await readFile(compaqDiagnostics);
          if (
            bytes.length !== 368_640 ||
            sha256(bytes) !== '8b5be3d0f2c9b0d4cf6dbd88f41a3dbf19c71896e7ec9ccf65ba8cab41224b5d'
          )
            throw new Error('COMPAQ Diagnostics does not match the reviewed setup fixture');
          images.push(floppy(compaqSetupName, bytes));
        }
        if (ibmDiagnostics || compaqDiagnostics) {
          images.push(
            floppy(cmosProbeName, cmosDiagnostic(false, Boolean(compaqDiagnostics))),
            floppy(cmosWriteName, cmosDiagnostic(true, Boolean(compaqDiagnostics))),
          );
        }
        if (expansionCases)
          for (const mode of [0x06, 0x10, 0x13] as const)
            images.push(floppy(`Graphics probe ${mode}`, graphicsDiagnostic(mode)));
        if (ogcBootProbe) {
          images.push(floppy(ogcProbeName, await readFile(ogcBootProbe)));
          images.push(floppy(ogcTextName, m24TextDiagnostic()));
        }
        if (ogcBasicDisk) {
          const bytes = await readFile(ogcBasicDisk);
          expect(sha256(bytes)).toBe(
            '85801bbc0d9f3bd05db795aa04caf2de0ae54675b92bd5af83a06f6a58f27db3',
          );
          images.push(floppy(ogcBasicName, bytes));
        }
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
      if (ogcFont) {
        const bytes = await readFile(ogcFont);
        expect(sha256(bytes)).toBe(pcx86M24OgcFirmware.characterRom);
        const response = await admin.request({
          method: 'POST',
          url: `${route}/import`,
          payload: {
            filename: 'Olivetti GO380.bin',
            format: 'bin',
            data: bytes.toString('base64'),
            expectedOriginalSha256: pcx86M24OgcFirmware.characterRom,
            expectedDecodedSha256: pcx86M24OgcFirmware.characterRom,
            metadata: { name: 'Olivetti GO380 character ROM', kind: 'character-rom' },
          },
        });
        expect(response.statusCode, response.body).toBe(200);
        expect(firmwareDetail.parse(response.json()).normalized).toEqual({
          bytes: 4096,
          sha256: pcx86M24OgcFirmware.characterRom,
        });
      }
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
      async function create(vmName: string, intent: HardwareIntent, blankDisk: boolean, ui?: Page) {
        const checked = await preview(intent);
        expect(checked.issues).toEqual([]);
        if (
          intent.recipe.id === 'ibm-at-cga' &&
          (intent.display === 'ega' || intent.display === 'vga')
        )
          expect(checked.nvramCapability).toBe(
            verified.identity.generatedNvramVideo?.some(({ model }) => model === intent.display)
              ? 'supported'
              : verified.identity.generatedNvram
                ? 'unqualified'
                : 'not-supported',
          );
        if (ui) {
          await ui.goto(`${appOrigin}/browser-vms/configure`);
          if (intent.recipe.id === 'olivetti-m24') {
            await ui.getByRole('button', { name: /Create from scratch/ }).click();
            await ui.getByLabel('Machine family').selectOption('olivetti-m24');
            await ui.getByLabel('Motherboard / recipe').selectOption('olivetti-m24/1');
          } else {
            await ui.getByRole('button', { name: /Use system preset/ }).click();
            await ui.getByLabel('System preset', { exact: true }).selectOption(intent.recipe.id);
          }
          await ui.getByLabel('VM name', { exact: true }).fill(vmName);
          await ui.getByRole('button', { name: 'Create generated VM', exact: true }).click();
          await ui.getByRole('heading', { name: vmName, exact: true }).waitFor();
        } else {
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
        }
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
          model: display.model,
          font: font.rawPayload,
          layouts: glyphs?.layouts,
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
      if (!guestOnly && !expansionCases)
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
      async function insert(page: Page, name: string, drive = '0', writableLabel?: string) {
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
        if (!writableLabel) {
          await tool.getByRole('button', { name: 'Insert', exact: true }).click();
          return;
        }
        await tool.getByRole('button', { name: 'Create Writable Copy', exact: true }).click();
        const personal = page.getByRole('region', { name: 'Personal Floppy Library', exact: true });
        await personal.getByLabel('Name', { exact: true }).fill(writableLabel);
        await personal.getByLabel('Destination', { exact: true }).selectOption('local');
        await personal.getByRole('button', { name: 'Create Copy', exact: true }).click();
        await personal.getByRole('button', { name: new RegExp(`^${writableLabel} ·`) }).click();
        await personal.getByLabel('Drive', { exact: true }).selectOption(drive);
        await personal.getByRole('button', { name: 'Insert', exact: true }).click();
        await personal.getByText('Mounted in A', { exact: false }).waitFor();
      }
      async function boot(
        page: Page,
        path: string,
        optical = false,
        mediaName = floppyName,
        writableLabel?: string,
      ) {
        await page.goto(`${appOrigin}${path}/workbench`);
        await insert(page, mediaName, '0', writableLabel);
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
      async function verifyGuestNvram(
        target: Page,
        vm: Awaited<ReturnType<typeof create>>,
        deskpro = false,
        adoptionIntent?: HardwareIntent,
      ) {
        const id = vm.launch.storageIdentity?.vmId;
        if (!id) throw new Error('NVRAM qualification requires a stable VM identity');
        const legacyPath = `/browser${vm.path}/nvram/${id}`;
        const raw = browserRawNvramTarget(vm.launch);
        const semantic = browserNvramTarget(vm.launch);
        const deskproCga = deskpro && vm.model === 'cga';
        const rehearseRollback = Boolean(rollbackBaseline && raw && !deskpro && vm.model === 'cga');
        const diskPath = `/browser${vm.path}/server-media/${id}`;
        const readServerDisk = async (client: TestClient) => {
          const response = await client.get(diskPath);
          expect(response.statusCode, response.body).toBe(200);
          return response.json<{ current: unknown }>().current;
        };
        if (requireRawNvram || deskpro) expect(raw, vm.launch.definition.digest).not.toBeNull();
        const readServer = async (rawMode = Boolean(raw)) => {
          const path = rawMode ? `${legacyPath}/raw` : legacyPath;
          const response = await admin.get(path);
          expect(response.statusCode, response.body).toBe(200);
          const value = response.json<unknown>();
          return rawMode
            ? browserRawNvramSourceSchema.parse(value).current
            : browserNvramSourceSchema.parse(value).current;
        };
        async function putLegacy(client: TestClient, legacyTarget = semantic, path = legacyPath) {
          if (!legacyTarget) throw new Error('Expected the compatible legacy NVRAM target');
          const record = {
            codec: legacyTarget.codec,
            definitionDigest: legacyTarget.definitionDigest,
            biosSha256: legacyTarget.biosSha256,
            value: 1 as const,
            sha256: '',
          };
          record.sha256 = sha256(Buffer.from(nvramDigestInput(legacyTarget, record), 'utf8'));
          const stored = await client.request({
            method: 'PUT',
            url: path,
            headers: { origin: appOrigin },
            payload: { target: legacyTarget, record, expected: null, attempt: randomUUID() },
          });
          expect(stored.statusCode, stored.body).toBe(200);
          return record;
        }
        const controls = (page: Page) =>
          page.getByRole('region', { name: 'Machine Control', exact: true });
        const storage = (page: Page) => page.getByRole('group', { name: 'NVRAM settings' });
        const decoded = async (frame: Buffer, columns = 80) =>
          Promise.all(
            (vm.layouts ?? [undefined]).map((layout) =>
              decodeTextScreen(frame, vm.font, columns, layout),
            ),
          );
        async function readFrame(page: Page) {
          const data = await page
            .frameLocator('iframe')
            .locator('#guest canvas')
            .evaluate(
              (canvas) =>
                String(
                  Reflect.apply(Reflect.get(canvas, 'toDataURL'), canvas, ['image/png']),
                ).split(',')[1],
              undefined,
              { timeout: 3_000 },
            );
          if (!data) throw new Error('No guest framebuffer');
          return Buffer.from(data, 'base64');
        }
        async function observe(page: Page, initial: boolean, writeMarkers = false) {
          await boot(page, vm.path, false, writeMarkers ? cmosWriteName : cmosProbeName);
          let resumed = false;
          return vi.waitFor(
            async () => {
              const frame = await readFrame(page);
              const observation = await readCmosDiagnostic(frame);
              if (observation) return observation;
              if (
                initial &&
                !resumed &&
                (await decoded(frame)).some((text) => resumeSetupPrompt.test(text))
              ) {
                await page.getByRole('application', { name: 'Guest display' }).focus();
                await page.keyboard.press('F1', { delay: 75 });
                resumed = true;
              }
              throw new Error(
                `Guest did not reach the ${initial ? 'Initial' : 'restored'} CMOS probe`,
              );
            },
            { timeout: 45_000, interval: 400 },
          );
        }
        async function stop(page: Page) {
          await page
            .locator('.wb-taskbar')
            .getByRole('button', { name: 'Machine Control', exact: true })
            .click();
          await controls(page).getByRole('button', { name: 'Stop', exact: true }).click();
          await expect
            .poll(async () => {
              const state = await page.getByLabel('Machine state').textContent();
              if (state === 'Faulted')
                return (await page.getByRole('alert').allTextContents()).join(' ');
              return state;
            })
            .toBe('Stopped');
          await controls(page)
            .getByRole('button', { name: 'Storage Manager', exact: true })
            .click();
        }
        async function save(page: Page, destination: 'Local' | 'Server' | 'Both') {
          await storage(page)
            .getByRole('button', { name: `Save NVRAM ${destination}`, exact: true })
            .click();
        }
        async function closeSession(page: Page, path = vm.path) {
          await page.getByRole('button', { name: 'Close Session', exact: true }).last().click();
          await page.waitForURL((url) => url.pathname === path, { timeout: 15_000 });
        }

        expect(await readServer()).toBeNull();
        const initial = await observe(target, true);
        if (deskproCga) expect(initial.hardware[2]! & 0x30).not.toBe(0x10);
        else if (deskpro) expect(initial.hardware[7]).toBe(0);
        else expect(initial.setupCompleted).toBe(false);
        if (raw)
          for (const [index, [, value]] of cmosProbeMarkers.entries())
            expect(initial.markers[index]).not.toBe(value);
        console.log(`Initial guest CMOS observed: ${vm.launch.definition.digest}`);
        await stop(target);
        await closeSession(target);
        await boot(target, vm.path, false, deskpro ? compaqSetupName : diagnosticsName);
        const screens = async () => {
          const frame = await readFrame(target);
          return [...(await decoded(frame)), ...(deskpro ? await decoded(frame, 40) : [])];
        };
        const waitText = (match: (screen: string) => boolean, label: string) =>
          vi.waitFor(
            async () => {
              const screen = (await screens()).find(match);
              if (!screen) throw new Error(`Guest did not reach ${label}`);
              return screen;
            },
            { timeout: 45_000, interval: 400 },
          );
        if (deskpro) {
          const prompt = /^A(?::[\\/]?)?>\s*$/im;
          const first = await waitText(
            (screen) => resumeSetupPrompt.test(screen) || prompt.test(screen),
            'initial COMPAQ Setup boot',
          );
          await target.getByRole('application', { name: 'Guest display' }).focus();
          if (resumeSetupPrompt.test(first)) {
            await target.keyboard.press('F1', { delay: 75 });
            await waitText((screen) => prompt.test(screen), 'COMPAQ diagnostics DOS prompt');
          }
          await target.keyboard.type('setup', { delay: 75 });
          await target.keyboard.press('Enter', { delay: 75 });
          const press = async (...keys: string[]) => {
            for (const key of keys) await target.keyboard.press(key, { delay: 75 });
          };
          const options = (screen: string) =>
            /setup version 5\.05/i.test(screen) && /^\s*6\s*-\s*primary monitor/im.test(screen);
          const displayBoard = (screen: string) =>
            /video display[\s\S]*controller board installed/i.test(screen) &&
            !/dual-mode monitor/i.test(screen);
          const monitor = (screen: string) => /dual-mode monitor/i.test(screen);
          await waitText(
            (screen) => /setup version 5\.05[\s\S]*press enter to continue/i.test(screen),
            'COMPAQ SETUP welcome',
          );
          await press('Enter');
          await waitText((screen) => /current date/i.test(screen), 'COMPAQ date prompt');
          await press('Enter');
          await waitText(
            (screen) => /following boards are installed/i.test(screen),
            'COMPAQ memory prompt',
          );
          await press('Enter');
          if (deskproCga) {
            await waitText(displayBoard, 'COMPAQ display board selection');
            await press('Enter');
            await waitText(monitor, 'COMPAQ monitor selection');
            await press('n', 'Enter');
            await waitText(options, 'COMPAQ SETUP option menu');
            await press('6', 'Enter');
            await waitText(
              (screen) =>
                /screen width selection/i.test(screen) &&
                /2\s*-\s*screen width:\s*40 columns/i.test(screen) &&
                /select 1 or 2/i.test(screen),
              'COMPAQ 40-column selection',
            );
            await press('2', 'Enter');
            await waitText(displayBoard, 'COMPAQ display board confirmation');
            await press('Enter');
            await waitText(monitor, 'COMPAQ monitor confirmation');
            await press('n', 'Enter');
            await waitText(
              (screen) => options(screen) && /40 columns/i.test(screen),
              'COMPAQ SETUP with 40 columns selected',
            );
          } else {
            await waitText(
              (screen) => options(screen) && /the current monitor/i.test(screen),
              'COMPAQ SETUP option-ROM monitor',
            );
          }
          await press('Enter');
          await vi.waitFor(
            async () => {
              const text = await screens();
              if (text.some(options) || !text.some((screen) => /\w{3}/.test(screen)))
                throw new Error('Guest did not reach COMPAQ SETUP exit');
            },
            { timeout: 45_000, interval: 400 },
          );
        } else {
          await waitText(
            (screen) => /(?:select an option|system checkout|set[ -]?up)/i.test(screen),
            'IBM Diagnostics',
          );
        }
        await stop(target);
        await save(target, deskpro ? 'Both' : 'Local');
        await storage(target)
          .getByText(/^Local: Available/)
          .waitFor();
        if (deskpro) {
          await expect.poll(async () => Boolean((await readServer())?.record)).toBe(true);
          const record = (await readServer())?.record;
          if (record?.codec !== PCX86_RAW_NVRAM_CODEC)
            throw new Error('Expected raw DeskPro Setup capture');
          const bytes = Buffer.from(record.payloadHex, 'hex');
          if (deskproCga) expect(bytes[0x14 - 0x10]! & 0x30).toBe(0x10);
          else expect(bytes[0x19 - 0x10]).toBe(5);
        } else expect(await readServer()).toBeNull();
        await closeSession(target);

        const cold = await observe(target, false, Boolean(raw));
        const complete = deskpro
          ? cold
          : {
              ...initial,
              setupCompleted: true,
              ...(raw && { markers: cmosProbeMarkers.map(([, value]) => value) }),
            };
        if (deskpro) {
          if (deskproCga) expect(cold.hardware[2]! & 0x30).toBe(0x10);
          expect(cold.markers).toEqual(cmosProbeMarkers.map(([, value]) => value));
        } else expect(cold).toEqual(complete);
        console.log(`Local cold boot guest CMOS matched: ${vm.launch.definition.digest}`);
        await stop(target);
        const previousServer = await readServer();
        await save(target, raw ? 'Both' : 'Server');
        await expect
          .poll(async () => {
            const current = await readServer();
            return !!current?.record && current.revision !== previousServer?.revision;
          })
          .toBe(true);
        const saved = await readServer();
        if (!saved?.record) throw new Error('Expected the verified Server NVRAM record');
        await verifyWorkbenchNvram(saved.target, saved.record);
        if (raw) {
          expect(saved.target).toEqual(raw.target);
          if (saved.record.codec !== PCX86_RAW_NVRAM_CODEC)
            throw new Error('Expected device-level CMOS after saving to the raw target');
          const bytes = Buffer.from(saved.record.payloadHex, 'hex');
          expect(bytes).toHaveLength(47);
          if (deskproCga) expect(bytes[0x14 - 0x10]! & 0x30).toBe(0x10);
          else if (deskpro) expect(bytes[0x19 - 0x10]).toBe(cold.hardware[7]);
          // 0x33 follows the 34 addresses at 0x10..0x31; century 0x32 is not persisted.
          else expect(bytes[34]! & 0x40).toBe(0);
          for (const [address, value] of cmosProbeMarkers)
            expect(bytes[address - 0x11]).toBe(value);
          if (semantic) expect(await readServer(false)).toBeNull();
          else expect((await admin.get(legacyPath)).statusCode).toBe(404);
        } else {
          expect(saved.record).toMatchObject({ value: 1 });
        }
        await closeSession(target);

        const isolated = await browser!.newContext({ viewport: { width: 1440, height: 900 } });
        try {
          const fresh = await isolated.newPage();
          fresh.on('dialog', (dialog) => void dialog.accept());
          expect(
            (
              await fresh.request.post(`${appOrigin}/api/v1/auth/login`, {
                data: { username: 'admin', password: ADMIN_PASSWORD },
              })
            ).status(),
          ).toBe(200);
          expect(await observe(fresh, false)).toEqual(complete);
          console.log(
            `Independent Server cold boot guest CMOS matched: ${vm.launch.definition.digest}`,
          );
          await stop(fresh);
          await storage(fresh).getByText('Local: No saved copy', { exact: true }).waitFor();
          await closeSession(fresh);
          await boot(fresh, vm.path);
          await installAndBootReferenceDos(fresh, vm.font, rehearseRollback ? 'at' : 'pc', {
            abi3: true,
            bootFloppyOnly: !rehearseRollback,
            ...(deskproCga && { textColumns: 40 as const }),
            ...(rehearseRollback && { saveServer: true, marker: 'r1brollback' }),
            fontLayouts: vm.layouts,
          });
          await stop(fresh);
          await closeSession(fresh);
        } finally {
          await isolated.close();
        }
        const diskBeforeReset = rehearseRollback ? await readServerDisk(admin) : null;
        if (rollbackBaseline && rehearseRollback) {
          expect(diskBeforeReset).not.toBeNull();
          if (!rollbackArchive || !backupContainer)
            throw new Error(
              'Supply the published baseline archive and disposable MariaDB for rollback',
            );
          const oldAppModule = pathToFileURL(join(rollbackBaseline, 'apps/api/dist/app.js')).href;
          const oldRuntimeModule = pathToFileURL(
            join(rollbackBaseline, 'apps/api/dist/browser-workbench/construction-runtime.js'),
          ).href;
          const { buildApp: buildBaseline }: typeof import('../src/app.js') = await import(
            /* @vite-ignore */ oldAppModule
          );
          const {
            verifyConstructionRuntime: verifyBaseline,
          }: typeof import('../src/browser-workbench/construction-runtime.js') = await import(
            /* @vite-ignore */ oldRuntimeModule
          );
          const oldPin = JSON.parse(
            await readFile(
              join(rollbackBaseline, 'deploy/browser-construction-runtime-pin.json'),
              'utf8',
            ),
          );
          const oldRuntime = await verifyBaseline(
            await readFile(rollbackArchive),
            oldPin,
            `https://previous.runtime.example.test/${oldPin.archiveSha256}/runtime.html`,
            appOrigin,
            'production',
          );
          const restored = await restoreBrowserFixture(backupContainer, context!, work, mediaRoot);
          let previous: FastifyInstance | undefined;
          let upgraded: FastifyInstance | undefined;
          try {
            const deps = {
              ...context!.dependencies,
              pool: restored.pool,
              browserLibraryMediaRoot: restored.root,
            };
            const build = (
              make: typeof buildBaseline,
              browserConstructionRuntime: typeof oldRuntime,
            ) =>
              make({
                readiness: async () => ({ database: 'ok', migrations: 'ok' }),
                authenticateAgent: async () => null,
                browser: { ...deps, browserConstructionRuntime },
              });
            previous = await build(buildBaseline, oldRuntime);
            const old = new TestClient(previous);
            expect((await old.login('admin', ADMIN_PASSWORD)).statusCode).toBe(200);
            expect(await readServerDisk(old)).toEqual(diskBeforeReset);
            expect((await old.get(`${legacyPath}/raw`)).statusCode).toBe(404);
            expect(
              browserNvramSourceSchema.parse((await old.get(legacyPath)).json()).current,
            ).toBeNull();
            const legacyRecord = await putLegacy(old);
            const oldRevision = browserNvramSourceSchema.parse(
              (await old.get(legacyPath)).json(),
            ).current;
            expect(oldRevision?.record).toEqual(legacyRecord);
            await previous.close();
            previous = undefined;

            const { buildApp } = await import('../src/app.js');
            upgraded = await build(buildApp, verified);
            const next = new TestClient(upgraded);
            expect((await next.login('admin', ADMIN_PASSWORD)).statusCode).toBe(200);
            expect(await readServerDisk(next)).toEqual(diskBeforeReset);
            expect(
              browserRawNvramSourceSchema.parse((await next.get(`${legacyPath}/raw`)).json())
                .current,
            ).toEqual(saved);
            expect(
              browserNvramSourceSchema.parse((await next.get(legacyPath)).json()).current,
            ).toEqual(oldRevision);
            console.log(
              'Restored NVRAM backup, wrote legacy on the previous application, and recovered both exact records after re-upgrade.',
            );
          } finally {
            await previous?.close();
            await upgraded?.close();
            await restored.close();
          }
        }
        expect(await observe(target, false)).toEqual(complete);
        await stop(target);
        await storage(target).getByRole('button', { name: 'Reset NVRAM', exact: true }).click();
        await save(target, 'Both');
        await storage(target)
          .getByText(/^Local: Initial/)
          .waitFor();
        await storage(target)
          .getByText(/^Server: Initial/)
          .waitFor();
        expect(await readServer()).toMatchObject({ target: { vmId: id }, record: null });
        if (diskBeforeReset) expect(await readServerDisk(admin)).toEqual(diskBeforeReset);
        let legacyRevision;
        if (raw && semantic) {
          expect(await readServer(false)).toBeNull();
          const record = await putLegacy(admin);
          legacyRevision = await readServer(false);
          expect(legacyRevision?.record).toEqual(record);
        }
        await closeSession(target);
        expect(await observe(target, true)).toEqual(initial);
        await stop(target);
        await closeSession(target);
        if (legacyRevision) expect(await readServer(false)).toEqual(legacyRevision);
        if (raw && adoptionIntent) {
          const adopted = await create('Explicit legacy CMOS adoption', adoptionIntent, true);
          expect(adopted.launch.definition.digest).toBe(vm.launch.definition.digest);
          const adoptedTarget = browserRawNvramTarget(adopted.launch);
          const adoptedLegacy = browserNvramTarget(adopted.launch);
          if (!adoptedTarget || !adoptedLegacy) throw new Error('Expected both adoption formats');
          const path = `/browser${adopted.path}/nvram/${adoptedTarget.target.vmId}`;
          const record = await putLegacy(admin, adoptedLegacy, path);
          const readAdopted = async (rawMode: boolean) => {
            const response = await admin.get(rawMode ? `${path}/raw` : path);
            expect(response.statusCode, response.body).toBe(200);
            const value = response.json<unknown>();
            return rawMode
              ? browserRawNvramSourceSchema.parse(value).current
              : browserNvramSourceSchema.parse(value).current;
          };
          const old = await readAdopted(false);
          expect(old?.record).toEqual(record);
          await boot(target, adopted.path, false, cmosProbeName);
          await storage(target)
            .getByRole('button', { name: 'Start with Server Legacy NVRAM', exact: true })
            .click();
          await vi.waitFor(
            async () => {
              expect(await readCmosDiagnostic(await readFrame(target))).toMatchObject({
                setupCompleted: true,
              });
            },
            { timeout: 45_000, interval: 400 },
          );
          await stop(target);
          expect(await readAdopted(true)).toBeNull();
          await save(target, 'Server');
          await expect
            .poll(async () => (await readAdopted(true))?.record?.codec)
            .toBe(PCX86_RAW_NVRAM_CODEC);
          expect(await readAdopted(false)).toEqual(old);
          await closeSession(target, adopted.path);
          console.log(
            'Explicit Server legacy adoption captured raw and left the legacy revision unchanged.',
          );
        }
        console.log(
          `${deskpro ? compaqSetupName : diagnosticsName}, cold CMOS readback, DOS and reset passed: ${vm.launch.definition.digest}`,
        );
      }
      if (expansionCases) {
        const failures: string[] = [];
        const cgaRollbackControl = {
          path: generated.path,
          digest: generated.launch.definition.digest,
        };
        async function closeGuest(target: Page, path: string) {
          await target.getByRole('button', { name: 'Close Session', exact: true }).last().click();
          await target.waitForURL((url) => url.pathname === path, { timeout: 15_000 });
        }
        async function ogcPng(target: Page) {
          const screen = target.frameLocator('iframe').locator('#guest canvas');
          const png = await screen.evaluate(
            (canvas) =>
              String(Reflect.apply(Reflect.get(canvas, 'toDataURL'), canvas, ['image/png'])).split(
                ',',
              )[1]!,
          );
          return Buffer.from(png, 'base64');
        }
        async function verifyOgcAttributes(target: Page, path: string) {
          await boot(target, path, false, ogcTextName);
          const observed = new Set<boolean>();
          const raster = async () => {
            const data = await sharp(await ogcPng(target))
              .extract({ left: 0, top: 0, width: 32, height: 16 })
              .removeAlpha()
              .raw()
              .toBuffer();
            return {
              high: data[(2 * 32 + 4) * 3]!,
              low: data[(2 * 32 + 12) * 3]!,
              blink: data[(2 * 32 + 20) * 3]!,
              background: data[24 * 3 + 2]!,
            };
          };
          await vi.waitFor(
            async () => {
              const sample = await raster();
              expect(sample.high).toBeGreaterThan(sample.low);
              expect(sample.low).toBeGreaterThan(0);
              observed.add(sample.blink !== 0);
              expect(
                observed.size,
                `Blink phases ${[...observed]}, last sample ${JSON.stringify(sample)}`,
              ).toBe(2);
            },
            { timeout: 45_000, interval: 100 },
          );
          const darkBlue = (await raster()).background;
          await target.getByRole('application', { name: 'Guest display' }).focus();
          await target.keyboard.press('KeyI', { delay: 75 });
          await vi.waitFor(
            async () => {
              const sample = await raster();
              expect(sample.blink).toBe(sample.high);
              expect(sample.background).toBeGreaterThan(darkBlue);
            },
            { timeout: 3_000, interval: 100 },
          );
          await closeGuest(target, path);
          console.log(
            'Native OGC foreground intensity, blink phases, and background intensity passed.',
          );
        }
        async function applyOgcRevision(target: Page, operation: string) {
          const apply = target.getByRole('button', {
            name: 'Apply hardware revision',
            exact: true,
          });
          await vi.waitFor(
            async () => {
              const check = target.getByRole('button', { name: 'Check again', exact: true });
              if (await check.isVisible()) await check.click();
              expect(
                await apply.isEnabled(),
                `${operation} blocked:\n${await target.locator('.machine-configurator').innerText()}`,
              ).toBe(true);
            },
            { timeout: 12_000, interval: 400 },
          );
          await apply.click();
        }
        async function verifyOgcBasic(target: Page, vm: Awaited<ReturnType<typeof create>>) {
          await boot(target, vm.path, false, ogcBasicName);
          const framePng = () => ogcPng(target);
          const font = vm.layouts?.[0];
          expect(font?.height).toBe(16);
          const text = async () => decodeTextScreen(await framePng(), vm.font, 80, font);
          const waitForText = (pattern: RegExp) =>
            vi.waitFor(
              async () => {
                const screen = await text();
                expect(screen).toMatch(pattern);
                return screen;
              },
              { timeout: 45_000, interval: 400 },
            );
          const prompt = /(?:^|\n)A(?::[\\/]?)?>/i;
          const initial = await waitForText(/Enter new date|(?:^|\n)A(?::[\\/]?)?>/i);
          await target.getByRole('application', { name: 'Guest display' }).focus();
          const press = (key: string) => target.keyboard.press(key, { delay: 75 });
          if (/Enter new date/i.test(initial)) {
            await press('Enter');
            await press('Enter');
          }
          await waitForText(prompt);
          const type = async (command: string) => {
            const keys: Record<string, string> = {
              ' ': 'Space',
              '(': 'Shift+Digit9',
              ')': 'Shift+Digit0',
              ',': 'Comma',
            };
            for (const char of command) {
              await press(keys[char] ?? (/\d/.test(char) ? `Digit${char}` : `Key${char}`));
            }
            await press('Enter');
          };
          await type('GWBASIC');
          await waitForText(/GW.BASIC Rev\. 3\.29/i);
          await type('SCREEN 100');
          if (/Illegal function call/i.test(await text())) {
            console.log(
              'Olivetti GW-BASIC 3.29 started; SCREEN 100 reported Illegal function call.',
            );
            return;
          }
          await type('PSET (638,398),1');
          await type('PSET (639,399),1');
          await vi.waitFor(
            async () => {
              const { data } = await sharp(await framePng())
                .removeAlpha()
                .raw()
                .toBuffer({ resolveWithObject: true });
              expect(data[(398 * 640 + 638) * 3]).toBeGreaterThan(128);
              expect(data[(399 * 640 + 639) * 3]).toBeGreaterThan(128);
            },
            { timeout: 12_000, interval: 250 },
          );
          await type('SCREEN 0');
          await type('SYSTEM');
          await waitForText(prompt);
          console.log(
            'Olivetti GW-BASIC 3.29 SCREEN 100 drew distinct pixels at y=398 and y=399 and returned to DOS.',
          );
        }
        async function verifyOgcRollback(vm: Awaited<ReturnType<typeof create>>, mediaId: string) {
          if (!rollbackBaseline || !rollbackArchive)
            throw new Error('Supply the exact prior app/runtime pair');
          const oldAppModule = pathToFileURL(join(rollbackBaseline, 'apps/api/dist/app.js')).href;
          const oldRuntimeModule = pathToFileURL(
            join(rollbackBaseline, 'apps/api/dist/browser-workbench/construction-runtime.js'),
          ).href;
          const { buildApp: buildBaseline }: typeof import('../src/app.js') = await import(
            /* @vite-ignore */ oldAppModule
          );
          const {
            verifyConstructionRuntime: verifyBaseline,
          }: typeof import('../src/browser-workbench/construction-runtime.js') = await import(
            /* @vite-ignore */ oldRuntimeModule
          );
          const oldPin = JSON.parse(
            await readFile(
              join(rollbackBaseline, 'deploy/browser-construction-runtime-pin.json'),
              'utf8',
            ),
          );
          const oldRuntime = await verifyBaseline(
            await readFile(rollbackArchive),
            oldPin,
            `https://previous.runtime.example.test/${oldPin.archiveSha256}/runtime.html`,
            appOrigin,
            'production',
          );
          const build = (
            make: typeof buildBaseline,
            browserConstructionRuntime: typeof oldRuntime,
          ) =>
            make({
              readiness: async () => ({ database: 'ok', migrations: 'ok' }),
              authenticateAgent: async () => null,
              browser: { ...context!.dependencies, browserConstructionRuntime },
            });
          // An app rollback keeps the disposable database and managed files in place.
          const previous = await build(buildBaseline, oldRuntime);
          try {
            const old = new TestClient(previous);
            expect((await old.login('admin', ADMIN_PASSWORD)).statusCode).toBe(200);
            const native = await old.get(`/browser${vm.path}/launch`);
            expect(native.statusCode).toBe(503);
            expect(native.json().error.code).toBe('generated_binding_invalid');
            const cga = await old.get(`/browser${cgaRollbackControl.path}/launch`);
            expect(cga.statusCode, cga.body).toBe(200);
            expect(generatedBrowserLaunchSchema.parse(cga.json()).definition.digest).toBe(
              cgaRollbackControl.digest,
            );
            expect((await old.get(`/browser/media/${mediaId}/full`)).statusCode).toBe(200);
          } finally {
            await previous.close();
          }
          const { buildApp } = await import('../src/app.js');
          const upgraded = await build(buildApp, verified);
          try {
            const next = new TestClient(upgraded);
            expect((await next.login('admin', ADMIN_PASSWORD)).statusCode).toBe(200);
            const response = await next.get(`/browser${vm.path}/launch`);
            expect(response.statusCode, response.body).toBe(200);
            const launch = generatedBrowserLaunchSchema.parse(response.json());
            expect(launch.definition.digest).toBe(vm.launch.definition.digest);
            expect(launch.storageIdentity).toEqual(vm.launch.storageIdentity);
            expect((await next.get(`/browser/media/${mediaId}/thumbnail`)).statusCode).toBe(200);
            console.log(
              'The previous pair refused native OGC without changing its VM or Gallery; re-upgrade passed.',
            );
          } finally {
            await upgraded.close();
          }
        }
        for (const [index, value] of expansionCases.entries()) {
          const [configuration, firmwareLabel] = value.split(':') as [string, string | undefined];
          const [id, variant, topology] = configuration.split('/') as [
            string,
            string | undefined,
            string | undefined,
          ];
          const recipe = { id, revision: 1 };
          const seed = resolveSeed(recipe);
          if (!seed) throw new Error(`Unknown B5g.5b guest recipe: ${id}`);
          const alternate = firmwareLabel
            ? availableRoutes(seed).find(({ asset }) => asset.label?.includes(firmwareLabel))?.asset
            : undefined;
          if (firmwareLabel && !alternate)
            throw new Error(`Unknown alternative firmware: ${value}`);
          if (variant && variant !== 'ega' && variant !== 'vga')
            throw new Error(`Unknown hardware guest variant: ${value}`);
          if (topology && (topology !== 'mixed' || !ibmDiagnostics || id !== 'ibm-at-cga'))
            throw new Error(`Unknown NVRAM guest topology: ${value}`);
          const intent: HardwareIntent = {
            recipe,
            ...(variant === 'ega' || variant === 'vga' ? { display: variant } : {}),
            ...(topology === 'mixed' && {
              conventionalKiB: 512,
              extendedKiB: 384,
              keyboard: 'us101',
              floppyDrives: [1200, 1440],
              hardDisk: null,
            }),
            ...(alternate && {
              firmware: [
                {
                  use: alternate.use.id,
                  assetId: alternate.assetId,
                  originalSha256: alternate.originalSha256,
                  format: alternate.format,
                },
              ],
            }),
          };
          const target = await browserContext.newPage();
          target.on('dialog', (dialog) => void dialog.accept());
          try {
            const native = id === 'att-6300-ogc' || id === 'olivetti-m24-ogc';
            const writable = native || id === 'att-6300' || id === 'olivetti-m24';
            const vm = await create(
              `Hardware validation ${index + 1}`,
              intent,
              (!!ibmDiagnostics && id === 'ibm-at-cga' && !topology) ||
                (!!compaqDiagnostics && id === 'deskpro-cga'),
              writable ? target : undefined,
            );
            if (ibmDiagnostics && id === 'ibm-at-cga') {
              await verifyGuestNvram(
                target,
                vm,
                false,
                value === 'ibm-at-cga' ? intent : undefined,
              );
              continue;
            }
            if (compaqDiagnostics && id === 'deskpro-cga') {
              await verifyGuestNvram(target, vm, true);
              continue;
            }
            await boot(
              target,
              vm.path,
              false,
              floppyName,
              writable ? `Writable DOS ${index + 1}` : undefined,
            );
            await installAndBootReferenceDos(target, vm.font, 'pc', {
              abi3: true,
              resumeSetup: true,
              ...(id === 'compaq-lte286' && {
                resumeDiagnostic: /304-Keyboard or System Unit Error[\s\S]*RESUME\s*=\s*"F1"/,
              }),
              bootFloppyOnly: true,
              writableBootFloppy: writable,
              marker: `b5g5b${index}`,
              fontLayouts: vm.layouts,
            });
            await target.getByRole('button', { name: 'Capture Screenshot', exact: true }).click();
            const upload = target.waitForResponse(
              (response) =>
                response.request().method() === 'POST' &&
                new URL(response.url()).pathname.endsWith('/screenshots'),
            );
            await target.getByRole('button', { name: 'Save to Gallery', exact: true }).click();
            const response = await upload;
            expect(response.status(), await response.text()).toBe(201);
            const { mediaId } = await response.json();
            expect(
              (
                await target.request.get(`${appOrigin}/api/v1/browser/media/${mediaId}/full`)
              ).status(),
            ).toBe(200);
            console.log(
              `B5g.5b DOS PASS ${value}: firmware ${vm.launch.firmware.find(({ role }) => role === 'bios')?.decoded.sha256}; definition ${vm.launch.definition.digest}`,
            );
            if (native) {
              if (!ogcBootProbe) throw new Error('Provide PCjs original M24 boot probe');
              await closeGuest(target, vm.path);
              await boot(target, vm.path, false, ogcProbeName);
              const screen = target.frameLocator('iframe').locator('#guest canvas');
              const pattern = () =>
                vi.waitFor(
                  async () => {
                    const png = await screen.evaluate(
                      (canvas) =>
                        String(
                          Reflect.apply(Reflect.get(canvas, 'toDataURL'), canvas, ['image/png']),
                        ).split(',')[1]!,
                    );
                    const { data: raster, info } = await sharp(Buffer.from(png, 'base64'))
                      .removeAlpha()
                      .raw()
                      .toBuffer({ resolveWithObject: true });
                    expect([info.width, info.height]).toEqual([640, 400]);
                    const lit = (x: number, y: number) => raster[(y * 640 + x) * 3]! > 128;
                    expect([lit(0, 0), lit(0, 1), lit(1, 1), lit(2, 2), lit(3, 3)]).toEqual([
                      true,
                      false,
                      true,
                      true,
                      true,
                    ]);
                    expect([lit(638, 398), lit(639, 398), lit(639, 399)]).toEqual([
                      true,
                      false,
                      true,
                    ]);
                  },
                  { timeout: 45_000, interval: 300 },
                );
              await pattern();
              const display = target.getByRole('application', { name: 'Guest display' });
              const ratio = async () => {
                const box = await display.boundingBox();
                if (!box) throw new Error('Expected the native guest display');
                return box.width / box.height;
              };
              await target.getByLabel('Aspect').selectOption('Raw Pixels');
              await vi.waitFor(async () => expect(await ratio()).toBeCloseTo(8 / 5, 2));
              const size = target.getByLabel(/^Size\b/);
              await size.selectOption('480');
              await vi.waitFor(async () =>
                expect((await display.boundingBox())?.width).toBeCloseTo(480, 0),
              );
              await pattern();
              await size.selectOption('Default');
              await target.getByLabel('Aspect').selectOption('Historical 4:3');
              await vi.waitFor(async () => expect(await ratio()).toBeCloseTo(4 / 3, 2));
              await target.getByRole('button', { name: 'Fullscreen', exact: true }).click();
              await target.waitForFunction('document.fullscreenElement !== null');
              await target.evaluate('document.exitFullscreen()');
              await target.getByRole('button', { name: 'Reset', exact: true }).click();
              await pattern();
              await target.getByRole('button', { name: 'Capture Screenshot', exact: true }).click();
              const nativeUpload = target.waitForResponse(
                (result) =>
                  result.request().method() === 'POST' &&
                  new URL(result.url()).pathname.endsWith('/screenshots'),
              );
              await target.getByRole('button', { name: 'Save to Gallery', exact: true }).click();
              const saved = await nativeUpload;
              expect(saved.status(), await saved.text()).toBe(201);
              const nativeMedia = (await saved.json()).mediaId;
              const full = await target.request.get(
                `${appOrigin}/api/v1/browser/media/${nativeMedia}/full`,
              );
              expect(full.status()).toBe(200);
              const gallery = await sharp(await full.body()).metadata();
              expect([gallery.width, gallery.height]).toEqual([640, 400]);
              const thumb = await target.request.get(
                `${appOrigin}/api/v1/browser/media/${nativeMedia}/thumbnail`,
              );
              expect(thumb.status()).toBe(200);
              const thumbnail = await sharp(await thumb.body()).metadata();
              expect([thumbnail.width, thumbnail.height]).toEqual([400, 250]);
              if (id === 'olivetti-m24-ogc') {
                await closeGuest(target, vm.path);
                await verifyOgcAttributes(target, vm.path);
                if (rollbackBaseline) await verifyOgcRollback(vm, nativeMedia);
                if (ogcBasicDisk) await verifyOgcBasic(target, vm);
              }
              continue;
            }
            if (id === 'olivetti-m24' && ogcFont) {
              await closeGuest(target, vm.path);
              await target.getByRole('link', { name: 'Edit hardware', exact: true }).click();
              const categories = target.getByRole('navigation', { name: 'Hardware categories' });
              await categories.getByRole('button', { name: 'Display', exact: true }).click();
              await target.getByLabel('Video adapter', { exact: true }).selectOption('m24-ogc');
              await target
                .getByRole('dialog', { name: 'Replace hardware selections?' })
                .getByRole('button', { name: 'Continue', exact: true })
                .click();
              const font = target.getByLabel('Font ROM · Olivetti Graphics Controller', {
                exact: true,
              });
              const option = font.getByRole('option', { name: /GO380.*Built-in/ });
              await option.waitFor({ state: 'attached' });
              const representation = await option.getAttribute('value');
              expect(representation).toBeTruthy();
              await font.selectOption(representation!);
              await categories.getByRole('button', { name: 'Review', exact: true }).click();
              await applyOgcRevision(target, 'Native OGC change');
              await target.getByText('Revision 2', { exact: false }).first().waitFor();
              const launch = async () =>
                generatedBrowserLaunchSchema.parse(
                  (await admin.get(`/browser${vm.path}/launch`)).json(),
                );
              const changed = await launch();
              expect(changed.storageIdentity).toEqual(vm.launch.storageIdentity);
              expect(changed.definition.components).toContainEqual(
                expect.objectContaining({ type: 'video', model: 'm24-ogc' }),
              );
              await target
                .getByRole('link', { name: 'Restore previous hardware', exact: true })
                .click();
              await categories.getByRole('button', { name: 'Review', exact: true }).click();
              await applyOgcRevision(target, 'Restore previous CGA hardware');
              await target.getByText('Revision 3', { exact: false }).first().waitFor();
              expect((await launch()).definition.digest).toBe(vm.launch.definition.digest);
              const detail = await admin.get(`/browser${vm.path}`);
              expect(detail.json().gallery).toContainEqual(
                expect.objectContaining({ id: mediaId }),
              );
              console.log(
                'The stopped M24 accepted OGC hardware and restored the exact prior CGA definition without losing its Gallery.',
              );
              continue;
            }
            const mode =
              vm.model === 'cga'
                ? 0x06
                : vm.model === 'ega'
                  ? 0x10
                  : vm.model === 'vga'
                    ? 0x13
                    : null;
            const verifiedGraphics = writable || id === 'ibm-at-cga' || value === 'deskpro-vga:K.2';
            if (mode && (verifiedGraphics || probeUnqualifiedGraphics)) {
              await target
                .getByRole('button', { name: 'Close Session', exact: true })
                .last()
                .click();
              await boot(target, vm.path, false, `Graphics probe ${mode}`);
              const screen = target.frameLocator('iframe').locator('#guest canvas');
              let lastFrame: Buffer | undefined;
              const checkPattern = () =>
                vi.waitFor(
                  async () => {
                    const png = await screen.evaluate(
                      (canvas) =>
                        String(
                          Reflect.apply(Reflect.get(canvas, 'toDataURL'), canvas, ['image/png']),
                        ).split(',')[1],
                    );
                    lastFrame = Buffer.from(png!, 'base64');
                    expect(await hasGraphicsPattern(lastFrame, mode)).toBe(true);
                  },
                  { timeout: 35_000, interval: 400 },
                );
              try {
                await checkPattern();
                await target.getByRole('button', { name: 'Reset', exact: true }).click();
                await checkPattern();
              } catch (error) {
                const out = process.env.EMUCAT_B5_DOS_EVIDENCE;
                if (out && lastFrame)
                  await writeFile(
                    join(out, `graphics-${value.replace(/[^a-z0-9]+/gi, '-')}.png`),
                    lastFrame,
                  );
                throw error;
              }
              console.log(
                `B5g.5b GRAPHICS PASS ${value}: decoded BIOS mode 0x${mode.toString(16)} pixels after cold start and reset`,
              );
            }
          } catch (error) {
            failures.push(`${value}: ${String(error)}`);
            console.error(failures.at(-1));
          } finally {
            await target.close({ runBeforeUnload: false });
          }
        }
        expect(failures).toEqual([]);
        return;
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
