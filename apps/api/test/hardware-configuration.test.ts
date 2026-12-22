import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  canonicalGeneratedConstruction,
  firmwareDetail,
  firmwareInspection,
  hardwareCatalogResponse,
  hardwarePreview,
  hardwarePresetDetail,
  hardwareSystemPresets,
  pcx86M24OgcFirmware,
  pcx86RequiredCapabilities,
  validatePcx86Graph,
  verifyGeneratedConstruction,
  type HardwareIntent,
} from '@emucat/contracts';
import { describe, expect, it } from 'vitest';
import { verifyConstructionRuntime } from '../src/browser-workbench/construction-runtime.js';
import { verifyFirmwareBundle } from '../src/firmware/bundle.js';
import { ingestFirmware, verifyFirmwareRepresentation } from '../src/firmware/library.js';
import { restoreBrowserFixture } from '../e2e/browser-persistence-restore.js';
import {
  availableRoutes,
  compatibleDisplaySeeds,
  eligibleFirmwareAlternatives,
  part,
  resolveSeed,
  seeds,
} from '../src/hardware-configuration/catalog.js';
import { TestClient, startBrowserApp } from './browser-app.js';

const endpoint = '/admin/hardware-configuration';
const at = { id: 'ibm-at-cga', revision: 1 };
const deskpro = { id: 'deskpro-vga', revision: 1 };
const archive = process.env.EMUCAT_ABI3_PRODUCTION_ARCHIVE;
const privateBundle = process.env.EMUCAT_FIRMWARE_TEST_BUNDLE;
const restoreContainer = process.env.EMUCAT_FIRMWARE_TEST_RESTORE_CONTAINER;

describe('hardware configuration API', () => {
  it('keeps the original 6300 graph and preserves separate M24 firmware attribution', () => {
    const att = resolveSeed({ id: 'att-6300', revision: 1 })!;
    const m24 = resolveSeed({ id: 'olivetti-m24', revision: 1 })!;
    expect(m24.components).toEqual(att.components);
    const bios = (seed: typeof att) => seed.firmware.find(({ use }) => use.role === 'bios')!;
    expect(bios(m24)).toMatchObject({
      assetId: bios(att).assetId,
      originalSha256: bios(att).originalSha256,
      sourcePath: 'machines/pcx86/olivetti/m24/rom/BIOS-143.json5',
    });
    expect(bios(att).sourcePath).toBe('machines/pcx86/att/6300/rom/BIOS-143.json5');
  });

  it('offers opt-in native OGC only on the reviewed M24 and 6300 recipes', () => {
    for (const id of ['att-6300', 'olivetti-m24']) {
      const base = resolveSeed({ id, revision: 1 })!;
      const native = resolveSeed({ id: `${id}-ogc`, revision: 1 })!;
      expect(part(base.components, 'video')).toMatchObject({ model: 'cga', memoryBytes: 16384 });
      expect(part(native.components, 'video')).toMatchObject({
        model: 'm24-ogc',
        memoryBytes: 32768,
        screenWidth: 640,
        screenHeight: 400,
        font: { kind: 'asset', layout: 'm24-ogc-4k' },
      });
      expect(compatibleDisplaySeeds(base).map(({ id }) => id)).toEqual([id, `${id}-ogc`]);
      const bios = native.firmware.find(({ use }) => use.role === 'bios')!;
      expect(bios).toMatchObject(base.firmware.find(({ use }) => use.role === 'bios')!);
      const firmware = native.firmware.map(({ use }) => use);
      expect(firmware.find(({ role }) => role === 'video-font')?.decoded).toEqual({
        bytes: 4096,
        sha256: pcx86M24OgcFirmware.characterRom,
      });
      const graph = {
        components: native.components,
        firmware,
        capabilities: pcx86RequiredCapabilities(native.components),
      };
      expect(validatePcx86Graph(graph)).toEqual([]);
      const invalid = structuredClone(graph);
      part(invalid.components, 'chipset')!.monitor = 'mono';
      invalid.firmware.find(({ role }) => role === 'video-font')!.decoded.sha256 = 'a'.repeat(64);
      expect(validatePcx86Graph(invalid).map(({ code }) => code)).toEqual(
        expect.arrayContaining(['video_topology', 'video_rom_route']),
      );
    }
    expect(compatibleDisplaySeeds(resolveSeed(at)!).map(({ id }) => id)).not.toContain(
      'att-6300-ogc',
    );
  });

  it('restricts alternative firmware to its reviewed board and video route', () => {
    const lte = resolveSeed({ id: 'compaq-lte286', revision: 1 })!;
    const labels = (seed: typeof lte) => availableRoutes(seed).map(({ asset }) => asset.label);
    expect(labels(lte)).not.toContain('COMPAQ DeskPro 386 Rev K.2');
    expect(labels(resolveSeed({ id: 'deskpro-ega', revision: 1 })!)).not.toContain(
      'COMPAQ DeskPro 386 Rev K.2',
    );
    const deskproVga = resolveSeed({ id: 'deskpro-vga', revision: 1 })!;
    expect(labels(deskproVga)).toContain('COMPAQ DeskPro 386 Rev K.2');
    const changed = structuredClone(deskproVga.components);
    part(changed, 'ram')!.length -= 128 * 1024;
    expect(eligibleFirmwareAlternatives(deskproVga, changed)).toEqual([]);
    const deskproEga = resolveSeed({ id: 'deskpro-ega', revision: 1 })!;
    expect(eligibleFirmwareAlternatives(deskproEga, deskproEga.components)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: expect.stringContaining('Rev B'),
          videoMemoryBytes: 262144,
        }),
        expect.objectContaining({
          label: expect.stringContaining('Rev G'),
          videoMemoryBytes: 262144,
        }),
      ]),
    );
  });

  it('keeps the original recipe addressable and separates two evidenced IBM 5150 models', () => {
    const old = resolveSeed({ id: 'ibm-pc-cga', revision: 1 })!;
    const single = resolveSeed({ id: 'ibm-pc-cga-1981', revision: 1 })!;
    const later = resolveSeed({ id: 'ibm-pc-mda-rev3', revision: 1 })!;
    expect(part(old.components, 'fdc')?.slots.map(({ capacityKiB }) => capacityKiB)).toEqual([
      360, 360,
    ]);
    expect(part(single.components, 'fdc')?.slots.map(({ capacityKiB }) => capacityKiB)).toEqual([
      180, 180,
    ]);
    expect(part(single.components, 'ram')?.length).toBe(64 * 1024);
    expect(part(later.components, 'ram')?.length).toBe(256 * 1024);
    expect(later.firmware.find(({ use }) => use.role === 'bios')?.sourcePath).toContain(
      '1982-10-27',
    );
  });

  it('refuses unknown intent fields and presents unavailable firmware without creating a VM', async () => {
    const app = await startBrowserApp();
    try {
      const service = await app.buildAnother({
        browserEmulationEnabled: true,
        hardwareConfigurationEnabled: true,
        browserLibraryMediaRoot: app.storageRoot,
      });
      const client = new TestClient(service);
      expect((await client.get(`${endpoint}/catalog`)).statusCode).toBe(401);
      expect((await client.setup()).statusCode).toBe(201);
      expect(
        hardwareCatalogResponse
          .parse((await client.get(`${endpoint}/catalog`)).json())
          .recipes.map(({ board }) => board),
      ).toEqual(
        expect.arrayContaining([
          '5170',
          'deskpro386',
          '5150',
          '5160',
          'z150',
          'att6300',
          'mpc1600',
        ]),
      );
      const invalid = await client.request({
        method: 'POST',
        url: `${endpoint}/preview`,
        payload: { recipe: at, xml: '<machine />' },
      });
      expect(invalid.statusCode, invalid.body).toBe(400);
      const preview = await client.request({
        method: 'POST',
        url: `${endpoint}/preview`,
        payload: { recipe: at },
      });
      expect(preview.statusCode, preview.body).toBe(200);
      expect(hardwarePreview.parse(preview.json())).toMatchObject({
        status: 'inventory-only',
        definition: null,
        issues: expect.arrayContaining([
          expect.objectContaining({ code: 'firmware_representation_unavailable' }),
        ]),
      });
      const incompatible = await client.request({
        method: 'POST',
        url: `${endpoint}/preview`,
        payload: {
          recipe: { id: 'olivetti-m24', revision: 1 },
          cpu: { model: 8088, hz: 4_772_727 },
          display: 'ega',
        },
      });
      expect(incompatible.statusCode, incompatible.body).toBe(200);
      expect(hardwarePreview.parse(incompatible.json())).toMatchObject({
        status: 'unsupported',
        definition: null,
        issues: expect.arrayContaining([
          expect.objectContaining({ code: 'source_cpu_fixed' }),
          expect.objectContaining({ code: 'display_not_supported' }),
        ]),
      });
    } finally {
      await app.close();
    }
  });

  it.skipIf(!archive || !privateBundle)(
    'matches offline XML graphs, keeps preview-only qualification honest and revisions restorable',
    async () => {
      const pin = JSON.parse(
        await readFile(
          new URL('../../../deploy/browser-construction-runtime-pin.json', import.meta.url),
          'utf8',
        ),
      );
      const runtime = await verifyConstructionRuntime(
        await readFile(archive!),
        pin,
        `https://runtime.example.test/${pin.archiveSha256}/runtime.html`,
        'https://app.example.test',
        'production',
      );
      const app = await startBrowserApp();
      try {
        const root = join(app.storageRoot, 'firmware-fixture');
        await mkdir(root);
        const input = verifyFirmwareBundle(
          await readFile(privateBundle!),
          'ef62268cf288891cfce1e050f99eb78d55fe989348327a18c695cf93b67521c9',
        );
        await ingestFirmware(app.pool, root, input);
        const service = await app.buildAnother({
          browserEmulationEnabled: true,
          hardwareConfigurationEnabled: true,
          firmwareLibraryEnabled: true,
          browserLibraryMediaRoot: root,
          browserConstructionRuntime: runtime,
        });
        const client = new TestClient(service);
        expect((await client.setup()).statusCode).toBe(201);
        const presets = hardwareSystemPresets.parse(
          (await client.get(`${endpoint}/system-presets`)).json(),
        );
        expect(presets.map(({ kind }) => kind)).toEqual(
          expect.arrayContaining(['historical', 'extended', 'experimental']),
        );
        const preview = async (intent: HardwareIntent) => {
          const response = await client.request({
            method: 'POST',
            url: `${endpoint}/preview`,
            payload: intent,
          });
          expect(response.statusCode, response.body).toBe(200);
          return hardwarePreview.parse(response.json());
        };
        for (const seed of seeds.filter(({ sourceHardware }) => !sourceHardware)) {
          const projected = await preview({ recipe: { id: seed.id, revision: 1 } });
          if (
            part(seed.components, 'fdc')!.slots.some(({ capacityKiB }) => capacityKiB === 180) &&
            !runtime.profile.parameters.floppy.driveMediaKiB?.[180]
          ) {
            expect(projected.runtime?.graphAdmitted).toBe(false);
            continue;
          }
          expect(projected.issues, seed.id).toEqual([]);
          expect(projected.definition?.components, seed.id).toEqual(seed.components);
          expect(projected.runtime).toMatchObject({ graphAdmitted: true, executionEnabled: false });
        }
        const a = await preview({ recipe: at });
        expect(a.status).toBe('experimental-untested');
        const b = await preview({ recipe: at });
        expect(a.definition).toEqual(b.definition);
        const definition = a.definition!;
        expect(canonicalGeneratedConstruction(definition)).not.toMatch(
          /\.xml|sourcePath|repository/,
        );
        expect(await verifyGeneratedConstruction(definition)).toMatchObject({ ok: true });
        expect(
          await verifyGeneratedConstruction({ ...definition, digest: '0'.repeat(64) }),
        ).toEqual({ ok: false, reason: 'digest_mismatch' });
        const conflict = await preview({ recipe: deskpro, soundBlaster: true, parallel: [1] });
        expect(conflict.issues).toContainEqual(
          expect.objectContaining({
            code: 'audio_resources',
            components: expect.arrayContaining(['configuredSb2', 'parallel1']),
          }),
        );
        const vga = await preview({
          recipe: at,
          display: 'vga',
          keyboard: 'us101',
          hardDisk: { driveType: 4 },
        });
        expect(vga.effective.displays).toEqual(['vga']);
        expect(vga.runtime?.graphAdmitted).toBe(true);

        const catalog = hardwareCatalogResponse.parse(
          (await client.get(`${endpoint}/catalog`)).json(),
        );
        const bios = catalog.recipes
          .find(({ recipe }) => recipe.id === at.id)!
          .firmwareRoutes.find(({ role }) => role === 'bios')!;
        const selection = a.firmware.find(({ use }) => use === 'fw-romBIOS')!;
        const firmware = '/admin/firmware-library';
        const upload = {
          filename: 'synthetic-bios.bin',
          format: 'bin',
          data: Buffer.alloc(bios.bytes, 0x42).toString('base64'),
        };
        const inspected = firmwareInspection.parse(
          (
            await client.request({ method: 'POST', url: `${firmware}/inspect`, payload: upload })
          ).json(),
        );
        const imported = firmwareDetail.parse(
          (
            await client.request({
              method: 'POST',
              url: `${firmware}/import`,
              payload: {
                ...upload,
                metadata: { name: 'Synthetic BIOS' },
                expectedOriginalSha256: inspected.original.sha256,
                expectedDecodedSha256: inspected.normalized.sha256,
              },
            })
          ).json(),
        );
        const replacement = {
          ...selection,
          assetId: imported.id,
          originalSha256: inspected.original.sha256,
          format: 'bin' as const,
        };
        const intent: HardwareIntent = { recipe: at, firmware: [replacement], keyboard: 'us101' };
        expect((await preview(intent)).issues).toContainEqual(
          expect.objectContaining({ code: 'firmware_mapping_unverified' }),
        );
        const { assetId, originalSha256, format } = replacement;
        const approval = await client.request({
          method: 'POST',
          url: `${endpoint}/firmware-associations`,
          payload: { assetId, originalSha256, format, recipe: at, route: bios.route },
        });
        expect(approval.statusCode, approval.body).toBe(200);
        const changed = await preview(intent);
        expect(changed.status).toBe('experimental-untested');
        expect(changed.definition?.digest).not.toBe(definition.digest);
        expect(changed.runtime?.archiveSha256).toBe(a.runtime?.archiveSha256);

        const saved = await client.request({
          method: 'POST',
          url: `${endpoint}/user-presets`,
          payload: { name: 'First', intent },
        });
        expect(saved.statusCode, saved.body).toBe(200);
        const first = hardwarePresetDetail.parse(saved.json());
        const revise = () =>
          client.request({
            method: 'POST',
            url: `${endpoint}/user-presets/${first.id}/revisions`,
            payload: {
              name: 'Second',
              intent: { ...intent, keyboard: 'us84' },
              expectedRevision: first.revision,
            },
          });
        const second = hardwarePresetDetail.parse((await revise()).json());
        expect(second.revision).toBe(2);
        expect((await revise()).statusCode).toBe(409);
        expect(
          hardwarePresetDetail.parse(
            (await client.get(`${endpoint}/user-presets/${first.id}?revision=1`)).json(),
          ),
        ).toEqual(first);
        const [[vm]] = await app.pool.query<import('mysql2/promise').RowDataPacket[]>(
          'SELECT COUNT(*) AS count FROM browser_vms',
        );
        expect(vm?.count).toBe(0);
        if (restoreContainer) {
          await service.close();
          const restored = await restoreBrowserFixture(
            restoreContainer,
            app,
            app.storageRoot,
            root,
            true,
          );
          try {
            const replicated = await verifyFirmwareRepresentation(
              restored.pool,
              restored.root,
              imported.id,
              inspected.original.sha256,
              'bin',
            );
            expect(replicated.normalized).toEqual(inspected.normalized);
            const [[row]] = await restored.pool.execute<import('mysql2/promise').RowDataPacket[]>(
              'SELECT construction_digest FROM hardware_user_preset_revisions WHERE preset_id = ? AND revision = 1',
              [first.id],
            );
            expect(row?.construction_digest).toBe(first.constructionDigest);
          } finally {
            await restored.close();
          }
        }
      } finally {
        await app.close();
      }
    },
    120_000,
  );
});
