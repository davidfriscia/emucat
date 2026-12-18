import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  generatedBrowserLaunchSchema,
  hardwarePreview,
  hardwarePresetDetail,
  persistentHardDiskBinding,
  type CreateGeneratedBrowserVm,
  type HardwareIntent,
} from '@emucat/contracts';
import { verifyConstructionRuntime } from '../src/browser-workbench/construction-runtime.js';
import { verifyFirmwareBundle } from '../src/firmware/bundle.js';
import { ingestFirmware } from '../src/firmware/library.js';
import { startBrowserApp, TestClient } from './browser-app.js';

const archive = process.env.EMUCAT_B5G3_RUNTIME_ARCHIVE;
const pinPath = process.env.EMUCAT_B5G3_RUNTIME_PIN;
const bundle = process.env.EMUCAT_FIRMWARE_TEST_BUNDLE;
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
      const intent = { recipe: { id: 'ibm-at-cga', revision: 1 }, keyboard: 'us101' as const };
      const result = await preview(intent);
      expect(result.runtime?.executionEnabled).toBe(true);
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
      expect(
        generatedBrowserLaunchSchema.parse(
          (await owner.get('/browser/vms/pcjs/From%20frozen%20revision/launch')).json(),
        ).definition.digest,
      ).toBe(saved.constructionDigest);
      const vm = '/browser/vms/pcjs/Generated%20AT';
      const reply = await owner.get(`${vm}/launch`);
      expect(reply.statusCode, reply.body).toBe(200);
      const launch = generatedBrowserLaunchSchema.parse(reply.json());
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
