import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import { expect, it } from 'vitest';
import {
  generatedBrowserLaunchSchema,
  firmwareMetadata,
  browserNvramTarget,
  browserVmDetailSchema,
  canonicalPcx86Json,
  hardwarePreview,
  hardwarePresetDetail,
  persistentHardDiskBinding,
  persistentSaveReceiptSchema,
  vmHardwareHistory,
  vmHardwareRevision,
  nvramDigestInput,
  type CreateGeneratedBrowserVm,
  type HardwareIntent,
} from '@emucat/contracts';
import { verifyConstructionRuntime } from '../src/browser-workbench/construction-runtime.js';
import { verifyFirmwareBundle } from '../src/firmware/bundle.js';
import { ingestFirmware, prepareFirmware } from '../src/firmware/library.js';
import { sha256 } from '../src/firmware/originals.js';
import { startBrowserApp, TestClient } from './browser-app.js';
import { restoreBrowserFixture } from '../e2e/browser-persistence-restore.js';
import sharp from 'sharp';

const archive = process.env.EMUCAT_B5G3_RUNTIME_ARCHIVE;
const pinPath = process.env.EMUCAT_B5G3_RUNTIME_PIN;
const bundle = process.env.EMUCAT_FIRMWARE_TEST_BUNDLE;
const restoreContainer = process.env.EMUCAT_FIRMWARE_TEST_RESTORE_CONTAINER;
const hardware = '/admin/hardware-configuration';

it.skipIf(!archive || !pinPath || !bundle)(
  'binds only a fresh generated preview and authorizes private launch and raw reads',
  async () => {
    const pin = JSON.parse(await readFile(pinPath!, 'utf8'));
    const origin = 'https://runtime.example.test';
    const runtime = await verifyConstructionRuntime(
      await readFile(archive!),
      pin,
      `${origin}/${pin.archiveSha256}/runtime.html`,
      'https://emucat.test',
      'production',
    );
    expect(runtime.constructionVersions).toEqual([1, 2]);
    const context = await startBrowserApp();
    try {
      const root = join(context.storageRoot, 'firmware');
      await mkdir(root);
      await ingestFirmware(
        context.pool,
        root,
        verifyFirmwareBundle(
          await readFile(bundle!),
          'ef62268cf288891cfce1e050f99eb78d55fe989348327a18c695cf93b67521c9',
        ),
      );
      const app = await context.buildAnother({
        browserEmulationEnabled: true,
        firmwareLibraryEnabled: true,
        hardwareConfigurationEnabled: true,
        generatedBrowserExecutionEnabled: true,
        browserConstructionRuntime: runtime,
        browserLibraryMediaRoot: root,
        browserServerPersistenceEnabled: true,
      });
      const owner = new TestClient(app);
      expect((await owner.setup()).statusCode).toBe(201);
      const preview = async (intent: HardwareIntent) => {
        const response = await owner.request({
          method: 'POST',
          url: `${hardware}/preview`,
          payload: intent,
        });
        expect(response.statusCode, response.body).toBe(200);
        return hardwarePreview.parse(response.json());
      };
      const intent: HardwareIntent = {
        recipe: { id: 'ibm-at-cga', revision: 1 },
        keyboard: 'us101',
        ...(runtime.identity.generatedNvramVideo?.some(({ model }) => model === 'ega') && {
          display: 'ega',
        }),
      };
      const result = await preview(intent);
      expect(result.runtime?.executionEnabled).toBe(true);
      expect(result.nvramCapability).toBe(
        runtime.identity.generatedNvram ? 'supported' : 'not-supported',
      );
      expect(result.blankDisk?.bytes).toBe(21411840);
      const body: CreateGeneratedBrowserVm = {
        vmName: 'Generated AT',
        displayName: null,
        description: null,
        intent,
        blankDisk: true,
        expectedPreviewToken: result.creationToken!,
      };
      const create = (payload: CreateGeneratedBrowserVm) =>
        owner.request({ method: 'POST', url: `${hardware}/create`, payload });
      expect((await create({ ...body, intent: { ...intent, keyboard: 'us84' } })).statusCode).toBe(
        409,
      );
      expect((await create({ ...body, expectedPreviewToken: '0'.repeat(64) })).statusCode).toBe(
        409,
      );
      const created = await create(body);
      expect(created.statusCode, created.body).toBe(201);
      expect((await create(body)).statusCode).toBe(200);
      const savedResult = await owner.request({
        method: 'POST',
        url: `${hardware}/user-presets`,
        payload: { name: 'Frozen AT', intent },
      });
      expect(savedResult.statusCode, savedResult.body).toBe(200);
      const saved = hardwarePresetDetail.parse(savedResult.json());
      const newRevision = await owner.request({
        method: 'POST',
        url: `${hardware}/user-presets/${saved.id}/revisions`,
        payload: {
          name: 'Revised AT',
          intent: { ...intent, keyboard: 'us84' },
          expectedRevision: saved.revision,
        },
      });
      expect(newRevision.statusCode, newRevision.body).toBe(200);
      const frozenPreview = await preview(saved.intent);
      const frozen = await create({
        ...body,
        vmName: 'From frozen revision',
        intent: saved.intent,
        expectedPreviewToken: frozenPreview.creationToken!,
        preset: { kind: 'custom', id: saved.id, revision: saved.revision },
      });
      expect(frozen.statusCode, frozen.body).toBe(201);
      const frozenLaunch = await owner.get('/browser/vms/pcjs/From%20frozen%20revision/launch');
      expect(frozenLaunch.statusCode, frozenLaunch.body).toBe(200);
      expect(generatedBrowserLaunchSchema.parse(frozenLaunch.json()).definition.digest).toBe(
        saved.constructionDigest,
      );
      const vm = '/browser/vms/pcjs/Generated%20AT';
      const reply = await owner.get(`${vm}/launch`);
      expect(reply.statusCode, reply.body).toBe(200);
      const launch = generatedBrowserLaunchSchema.parse(reply.json());
      const capture = async (background: string) => {
        const png = await sharp({ create: { width: 16, height: 12, channels: 3, background } })
          .png()
          .toBuffer();
        return owner.request({
          method: 'POST',
          url: `${vm}/screenshots?sha256=${sha256(png)}`,
          headers: { 'content-type': 'application/octet-stream' },
          payload: png,
        });
      };
      const firstCapture = await capture('#284158');
      expect(firstCapture.statusCode, firstCapture.body).toBe(201);
      const firstMediaId = firstCapture.json().mediaId;
      expect((await capture('#284158')).json()).toMatchObject({
        mediaId: firstMediaId,
        created: false,
      });
      expect(browserVmDetailSchema.parse((await owner.get(vm)).json()).nvramCapability).toBe(
        result.nvramCapability,
      );
      expect(launch.qualification).toBe('experimental');
      expect(launch.definition.version).toBe(2);
      expect(persistentHardDiskBinding(launch)?.chs).toEqual([615, 4, 17, 512]);
      const path = `${vm}/construction-assets/firmware/${launch.firmware[0]!.use}`;
      expect((await new TestClient(app).get(path)).statusCode).toBe(401);
      expect((await owner.request({ url: path, headers: { origin } })).statusCode).toBe(403);
      const raw = await owner.get(path);
      expect(raw.statusCode).toBe(200);
      expect(raw.rawPayload.length).toBe(launch.firmware[0]!.decoded.bytes);
      expect((await owner.get(`${vm}/library`)).statusCode).toBe(200);
      const pathRevision = `${hardware}/vms/pcjs/Generated%20AT/revision`;
      const initial = vmHardwareRevision.parse((await owner.get(pathRevision)).json());
      expect(initial.revision).toBe(1);
      expect(initial.definition.digest).toBe(launch.definition.digest);
      const previousDisk = persistentHardDiskBinding(launch)!;
      const mediaPath = `${vm}/server-media/${previousDisk.vmId}`;
      const media = {
        kind: 'hard-disk',
        vmId: previousDisk.vmId,
        slot: 0,
        chs: previousDisk.chs,
        binding: sha256(Buffer.from(canonicalPcx86Json(previousDisk.binding))),
      };
      const bytes = Buffer.alloc(result.blankDisk!.bytes);
      bytes.write('retain-current-guest-disk', 512);
      const published = await owner.request({
        method: 'PUT',
        url: mediaPath,
        headers: {
          'content-type': 'application/octet-stream',
          'content-length': String(bytes.length),
          'x-emucat-media-save': Buffer.from(
            JSON.stringify({
              media,
              expected: null,
              attempt: randomUUID(),
              sha256: sha256(bytes),
            }),
          ).toString('base64url'),
        },
        payload: bytes,
      });
      expect(published.statusCode, published.body).toBe(200);
      const disk = persistentSaveReceiptSchema.parse(published.json());
      const changed = { ...initial.intent, keyboard: 'us84' as const, conventionalKiB: 512 };
      const update = await preview(changed);
      const commit = (
        expectedRevision: number,
        draft: HardwareIntent,
        token: string,
        diskDisposition: 'keep' | 'detach' = 'keep',
        restoreFrom?: number,
        serverRevision: string | null = disk.revision,
      ) =>
        owner.request({
          method: 'POST',
          url: pathRevision,
          payload: {
            expectedRevision,
            intent: draft,
            expectedPreviewToken: token,
            expectedServerDiskRevision: serverRevision,
            diskDisposition,
            ...(restoreFrom ? { restoreFrom } : {}),
          },
        });
      const lease = { revision: 1, token: randomUUID() };
      const leaseRequest = (method: 'PUT' | 'DELETE', epoch: number) =>
        owner.request({ method, url: `${vm}/hardware-lease`, payload: { ...lease, epoch } });
      expect((await leaseRequest('PUT', 1)).statusCode).toBe(204);
      expect((await leaseRequest('PUT', 2)).statusCode).toBe(204);
      expect((await leaseRequest('DELETE', 1)).statusCode).toBe(204);
      expect((await leaseRequest('PUT', 1)).statusCode).toBe(409);
      expect((await commit(1, changed, update.creationToken!)).json().error.code).toBe(
        'hardware_workbench_active',
      );
      expect((await leaseRequest('DELETE', 2)).statusCode).toBe(204);
      expect(
        (await commit(1, changed, update.creationToken!, 'keep', undefined, null)).statusCode,
      ).toBe(409);

      const nvramTarget = browserNvramTarget(launch);
      const nvramPath = `${vm}/nvram/${previousDisk.vmId}`;
      if (runtime.identity.generatedNvram) {
        expect(nvramTarget?.definitionVersion).toBe(2);
        const { codec, definitionDigest, biosSha256 } = nvramTarget!;
        const record = { codec, definitionDigest, biosSha256, value: 1 as const, sha256: '' };
        record.sha256 = sha256(Buffer.from(nvramDigestInput(nvramTarget!, record)));
        const saved = await owner.request({
          method: 'PUT',
          url: nvramPath,
          payload: { target: nvramTarget, expected: null, attempt: randomUUID(), record },
        });
        expect(saved.statusCode, saved.body).toBe(200);
      }

      const applied = await commit(1, changed, update.creationToken!);
      expect(applied.statusCode, applied.body).toBe(200);
      expect(applied.json()).toEqual({ revision: 2 });
      expect((await commit(1, changed, update.creationToken!)).statusCode).toBe(409);
      const after = generatedBrowserLaunchSchema.parse((await owner.get(`${vm}/launch`)).json());
      const secondCapture = await capture('#702535');
      expect(secondCapture.statusCode, secondCapture.body).toBe(201);
      const gallery = browserVmDetailSchema.parse((await owner.get(vm)).json());
      expect(gallery.mainImage?.id).toBe(firstMediaId);
      expect(gallery.gallery.map(({ id }) => id)).toEqual(
        expect.arrayContaining([firstMediaId, secondCapture.json().mediaId]),
      );
      expect(after.hardwareRevision).toBe(2);
      expect(after.definition.digest).not.toBe(launch.definition.digest);
      expect(persistentHardDiskBinding(after)).toEqual(previousDisk);
      expect((await owner.get(mediaPath)).json().value.sha256).toBe(disk.sha256);
      if (nvramTarget) expect((await owner.get(nvramPath)).json()).toEqual({ current: null });
      const withSound = { ...changed, soundBlaster: true, parallel: [] };
      const soundPreview = await preview(withSound);
      expect((await commit(2, withSound, soundPreview.creationToken!)).json()).toEqual({
        revision: 3,
      });
      const expanded = generatedBrowserLaunchSchema.parse((await owner.get(`${vm}/launch`)).json());
      expect(expanded.definition.components.some(({ type }) => type === 'soundblaster')).toBe(true);
      expect(persistentHardDiskBinding(expanded)).toEqual(previousDisk);
      expect((await owner.get(mediaPath)).json().value.revision).toBe(disk.revision);
      const incompatible = { ...withSound, hardDisk: { driveType: 1 } };
      const invalid = await preview(incompatible);
      expect((await commit(3, incompatible, invalid.creationToken!)).json().error.code).toBe(
        'hardware_disk_incompatible',
      );
      expect((await commit(3, incompatible, invalid.creationToken!, 'detach')).json()).toEqual({
        revision: 4,
      });
      expect((await owner.get(mediaPath)).statusCode).toBe(404);
      if (nvramTarget) {
        const bios = launch.firmware.find(({ role }) => role === 'bios')!;
        const biosPath = `${vm}/construction-assets/firmware/${bios.use}`;
        const biosAsset = await owner.get(biosPath);
        expect(biosAsset.statusCode).toBe(200);
        const bytes = Buffer.from(biosAsset.rawPayload);
        bytes.writeUInt8(bytes.readUInt8(0) ^ 1, 0);
        const alternative = prepareFirmware({
          original: bytes,
          format: 'rom',
          source: {
            kind: 'upload',
            label: 'Different BIOS.rom',
            repository: null,
            revision: null,
            runtimeEvidence: 'unverified',
          },
          metadata: firmwareMetadata.parse({ name: 'Different BIOS', kind: 'system-bios' }),
        });
        await ingestFirmware(context.pool, root, [alternative]);
        const route = result.firmwareRoutes!.find(({ use }) => use === bios.use)!;
        const choice = {
          assetId: alternative.id,
          originalSha256: alternative.representation!.sha256,
          format: 'rom' as const,
        };
        const approved = await owner.request({
          method: 'POST',
          url: `${hardware}/firmware-associations`,
          payload: { recipe: initial.intent.recipe, route: route.route, ...choice },
        });
        expect(approved.statusCode, approved.body).toBe(200);
        const intentWithBios = {
          ...incompatible,
          firmware: [
            ...(incompatible.firmware ?? []).filter(({ use }) => use !== bios.use),
            { use: bios.use, ...choice },
          ],
        };
        const biosPreview = await preview(intentWithBios);
        expect(
          (await commit(4, intentWithBios, biosPreview.creationToken!, 'detach')).json(),
        ).toEqual({ revision: 5 });
        expect((await owner.get(nvramPath)).statusCode).toBe(404);
      }
      const initialPreview = await preview(initial.intent);
      const lastRevision = nvramTarget ? 6 : 5;
      expect(
        (
          await commit(lastRevision - 1, initial.intent, initialPreview.creationToken!, 'keep', 1)
        ).json(),
      ).toEqual({ revision: lastRevision });
      expect((await owner.get(mediaPath)).json().value).toMatchObject({
        sha256: disk.sha256,
        revision: disk.revision,
      });
      if (nvramTarget)
        expect((await owner.get(nvramPath)).json().current.target).toEqual(nvramTarget);
      const history = vmHardwareHistory.parse(
        (await owner.get(`${hardware}/vms/pcjs/Generated%20AT/revisions`)).json(),
      );
      expect(history.items.map(({ revision }) => revision)).toEqual(
        Array.from({ length: lastRevision }, (_, index) => lastRevision - index),
      );
      expect(history.items[0]?.restoredFrom).toBe(1);
      if (restoreContainer) {
        const checkpoint = join(context.storageRoot, 'reconfiguration-checkpoint');
        await mkdir(checkpoint);
        const restored = await restoreBrowserFixture(restoreContainer, context, checkpoint, root);
        try {
          const [[head]] = await restored.pool.execute<RowDataPacket[]>(
            `SELECT revision, definition_digest, restored_from FROM browser_generated_hardware_revisions
             WHERE vm_id = ? ORDER BY revision DESC LIMIT 1`,
            [previousDisk.vmId],
          );
          expect(head).toMatchObject({
            revision: lastRevision,
            definition_digest: launch.definition.digest,
            restored_from: 1,
          });
        } finally {
          await restored.close();
        }
      }
      await writeFile(
        join(root, 'firmware', 'originals', launch.firmware[0]!.originalSha256),
        'changed',
      );
      expect((await owner.get(path)).statusCode).toBe(503);
      expect((await owner.get(`${vm}/launch`)).statusCode).toBe(503);
    } finally {
      await context.close();
    }
  },
  120_000,
);
