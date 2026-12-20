import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  browserCreatorConfigurationsSchema,
  browserVmDetailSchema,
  dynamicBrowserLaunchSchema,
  publicBrowserVmDetailSchema,
} from '@emucat/contracts';
import { expect, it } from 'vitest';
import sharp from 'sharp';
import { b3PackagePath, populateAndUpgradeB3, startB3App } from './browser-b4-fixture.js';
import { verifyHardwarePackage } from '../src/browser-library/hardware/package.js';
import { importHardwareLibrary } from '../src/browser-library/hardware/store.js';
import { startBrowserApp, TestClient } from './browser-app.js';

it.skipIf(!b3PackagePath)(
  'enables only the exact Creator tuples on first import and preserves retirement on retry',
  async () => {
    const mediaRoot = await mkdtemp(join(tmpdir(), 'emucat-b4-fresh-assets-'));
    const app = await startBrowserApp({
      browserEmulationEnabled: true,
      browserWorkbench: {
        protocol: 2,
        mediaRoot,
        runtimeUrl: `http://127.0.0.1/${'a'.repeat(64)}/runtime.html`,
      },
    });
    try {
      const data = verifyHardwarePackage(await readFile(b3PackagePath!));
      expect(await importHardwareLibrary(app.pool, mediaRoot, data)).toBe('imported');
      const [revisions] = await app.pool.query(
        `SELECT t.id, t.qualification FROM browser_hardware_tuples t
         JOIN browser_hardware_revision_tuples m ON m.tuple_id = t.id
         JOIN browser_hardware_revisions r ON r.profile_id = m.profile_id AND r.revision = m.revision
         WHERE r.state = 'published' ORDER BY t.id`,
      );
      expect(revisions).toEqual([
        { id: 'config-82fd7b5061557fcf79ef', qualification: 'experimental' },
        { id: 'config-9fbbe8a61850c1a18cd8', qualification: 'experimental' },
        { id: 'config-f8611ecfdd546471bc08', qualification: 'validated' },
      ]);
      const owner = new TestClient(app.app);
      expect((await owner.setup()).statusCode).toBe(201);
      const inventory = new Map<string, boolean>();
      let offset: number | null = 0;
      while (offset !== null) {
        const page = await owner.get(`/browser/configurations?limit=100&offset=${offset}`);
        expect(page.statusCode, page.body).toBe(200);
        const { items, nextOffset } = browserCreatorConfigurationsSchema.parse(page.json());
        for (const { tupleId, reasons } of items)
          inventory.set(tupleId, inventory.get(tupleId) === true || reasons.length === 0);
        offset = nextOffset;
      }
      expect(inventory.size).toBe(130);
      expect([...inventory.values()].filter(Boolean)).toHaveLength(3);
      const profile = '/admin/browser-library/hardware/profiles/profile-d5e49982692087f370bf';
      const reviewUrl = `${profile}/tuples/config-9fbbe8a61850c1a18cd8/qualification`;
      const review = (qualification: string, evidenceKind: string) =>
        owner.request({
          method: 'POST',
          url: reviewUrl,
          payload: { qualification, evidenceKind, evidence: 'Test qualification evidence' },
        });
      expect((await review('validated', 'automated')).statusCode).toBe(422);
      expect((await review('unsupported', 'owner_reported')).statusCode).toBe(204);
      expect((await owner.get(profile)).json().tuples).toContainEqual(
        expect.objectContaining({
          id: 'config-9fbbe8a61850c1a18cd8',
          qualification: 'unsupported',
          availability: { available: false, reason: 'unsupported' },
          qualificationReview: {
            qualification: 'unsupported',
            evidenceKind: 'owner_reported',
            evidence: 'Test qualification evidence',
          },
        }),
      );
      expect((await review('experimental', 'automated')).statusCode).toBe(204);
      const [history] = await app.pool.query(
        'SELECT previous_status, qualification, evidence_kind FROM browser_hardware_qualification_reviews ORDER BY id',
      );
      expect(history).toEqual([
        {
          previous_status: 'experimental',
          qualification: 'unsupported',
          evidence_kind: 'owner_reported',
        },
        {
          previous_status: 'unsupported',
          qualification: 'experimental',
          evidence_kind: 'automated',
        },
      ]);
      await app.pool.execute(
        "UPDATE browser_hardware_revisions SET state = 'retired' WHERE profile_id = ? AND revision = 2",
        ['profile-d5e49982692087f370bf'],
      );
      expect(await importHardwareLibrary(app.pool, mediaRoot, data)).toBe('already_imported');
      const response = await owner.get('/browser/configurations?q=ibm%2F5150');
      expect(response.statusCode, response.body).toBe(200);
      const { items } = browserCreatorConfigurationsSchema.parse(response.json());
      expect(items.some(({ reasons }) => reasons.length === 0)).toBe(false);
      expect(
        items.find(({ tupleId }) => tupleId === 'config-9fbbe8a61850c1a18cd8')?.reasons,
      ).toContain('revision_not_published');
    } finally {
      await app.close();
      await rm(mediaRoot, { recursive: true, force: true });
    }
  },
  90_000,
);

it.skipIf(!b3PackagePath)(
  'upgrades B3 and atomically creates, resolves and deletes owner-private machines',
  async () => {
    const mediaRoot = await mkdtemp(join(tmpdir(), 'emucat-b4-assets-'));
    const app = await startB3App({
      browserEmulationEnabled: true,
      browserWorkbench: {
        protocol: 2,
        mediaRoot,
        runtimeUrl: `http://127.0.0.1/${'a'.repeat(64)}/runtime.html`,
      },
    });
    try {
      await populateAndUpgradeB3(app, mediaRoot);
      const pool = app.pool;
      const fixtures = await pool.query(
        'SELECT COUNT(*) AS profiles FROM browser_hardware_profiles',
      );
      expect(fixtures[0]).toEqual([{ profiles: 81 }]);
      const owner = new TestClient(app.app);
      expect((await owner.setup()).statusCode).toBe(201);
      const other = new TestClient(app.app);
      const password = 'fixture-other-account-password';
      await pool.execute(
        "INSERT INTO users (id, username, display_name, role, password_hash) VALUES (?, 'other', 'Other', 'user', ?)",
        [randomUUID(), await app.dependencies.passwords.hash(password)],
      );
      expect((await other.login('other', password)).statusCode).toBe(200);
      const disabled = new TestClient(await app.buildAnother({ browserEmulationEnabled: false }));
      disabled.cookie = owner.cookie;
      expect((await disabled.get('/browser/configurations')).statusCode).toBe(404);
      expect((await new TestClient(app.app).get('/browser/configurations')).statusCode).toBe(401);

      const create = async ({
        family,
        vmName,
        template,
      }: {
        family: string;
        vmName: string;
        template: string | null;
      }) => {
        const page = await owner.get(`/browser/configurations?q=${encodeURIComponent(family)}`);
        expect(page.statusCode, page.body).toBe(200);
        const item = browserCreatorConfigurationsSchema
          .parse(page.json())
          .items.find(({ reasons }) => reasons.length === 0);
        if (!item) throw new Error(`No eligible ${family} configuration: ${page.body}`);
        const hardware = {
          profileId: item.profileId,
          revision: item.revision,
          tupleId: item.tupleId,
        };
        const input = {
          emulatorType: 'pcjs',
          vmName,
          hardware,
          diskTemplateId: template,
          displayName: null,
          description: null,
        };
        const post = (client: TestClient, payload = input) =>
          client.request({ method: 'POST', url: '/browser/vms', payload });
        const result = await post(owner);
        expect(result.statusCode, result.body).toBe(201);
        expect((await post(owner)).statusCode).toBe(200);
        expect((await post(other)).statusCode).toBe(409);
        expect(
          (await post(owner, { ...input, vmName: 'Bad disk', diskTemplateId: 'at-type-99' }))
            .statusCode,
        ).toBe(422);
        const url = `/browser/vms/pcjs/${encodeURIComponent(vmName)}`;
        expect((await other.get(`${url}/launch`)).statusCode).toBe(404);
        expect((await other.request({ method: 'DELETE', url })).statusCode).toBe(404);
        const detail = browserVmDetailSchema.parse((await owner.get(url)).json());
        expect(detail).toMatchObject({
          visibility: 'private',
          actions: { execution: 'workbench' },
          hardware: { configuration: hardware },
        });
        expect(detail.hardware?.disk?.id ?? null).toBe(template);
        const launched = await owner.get(`${url}/launch`);
        expect(launched.statusCode, launched.body).toBe(200);
        const boot = dynamicBrowserLaunchSchema.parse(launched.json());
        const screenshot = await sharp({
          create: { width: 16, height: 12, channels: 3, background: '#31383d' },
        })
          .png()
          .toBuffer();
        const capture = await owner.request({
          method: 'POST',
          url: `${url}/screenshots?sha256=${createHash('sha256').update(screenshot).digest('hex')}`,
          headers: { 'content-type': 'application/octet-stream' },
          payload: screenshot,
        });
        expect(capture.statusCode, capture.body).toBe(201);
        const withCapture = browserVmDetailSchema.parse((await owner.get(url)).json());
        expect(withCapture.mainImage?.id).toBe(capture.json().mediaId);
        expect(withCapture.nvramCapability).toBe('not-applicable');
        expect(boot.storageIdentity).toBeDefined();
        expect(boot.runtime.protocol).toBe(2);
        const visibility = (value: 'private' | 'public') =>
          owner.request({
            method: 'PUT',
            url: `${url}/visibility`,
            payload: { visibility: value },
          });
        expect((await visibility('public')).statusCode).toBe(204);
        const visitor = new TestClient(app.app);
        const published = await visitor.get(
          `${url.replace('/browser/', '/catalog/')}?view=unified`,
        );
        expect(published.statusCode, published.body).toBe(200);
        expect(publicBrowserVmDetailSchema.parse(published.json())).toMatchObject({
          hardware: { cpu: item.cpu, video: item.video },
          mainImage: { id: capture.json().mediaId },
        });
        expect((await visitor.get(`${url}/runtime-assets/bios`)).statusCode).toBe(401);
        expect((await other.get(`${url}/launch`)).statusCode).toBe(404);
        const bios = await owner.get(`${url}/runtime-assets/bios`);
        expect(bios.statusCode).toBe(200);
        expect(createHash('sha256').update(bios.rawPayload).digest('hex')).toBe(
          boot.assets.bios.sha256,
        );
        expect((await visibility('private')).statusCode).toBe(204);
        const disk = await owner.get(`${url}/runtime-assets/disk`);
        if (template && detail.hardware?.disk) {
          expect(disk.statusCode).toBe(200);
          expect(disk.rawPayload.equals(Buffer.alloc(detail.hardware.disk.logicalBytes))).toBe(
            true,
          );
        } else expect(disk.statusCode).toBe(404);
        expect((await owner.get(`${url}/library`)).statusCode).toBe(200);
        expect(
          (await owner.request({ method: 'PATCH', url, payload: { displayName: 'Edited' } }))
            .statusCode,
        ).toBe(204);
        expect((await owner.get(url)).json()).toMatchObject({ displayName: 'Edited' });
        const renamed = dynamicBrowserLaunchSchema.parse((await owner.get(`${url}/launch`)).json());
        expect(renamed.storageIdentity).toEqual(boot.storageIdentity);
        expect((await owner.request({ method: 'DELETE', url })).statusCode).toBe(204);
        expect((await owner.get(url)).statusCode).toBe(404);
        if (template) {
          expect((await post(owner)).statusCode).toBe(201);
          const replacement = dynamicBrowserLaunchSchema.parse(
            (await owner.get(`${url}/launch`)).json(),
          );
          expect(replacement.storageIdentity?.deploymentId).toBe(
            boot.storageIdentity?.deploymentId,
          );
          expect(replacement.storageIdentity?.vmId).not.toBe(boot.storageIdentity?.vmId);
          expect((await owner.request({ method: 'DELETE', url })).statusCode).toBe(204);
        }
        return detail.hardware?.configuration.qualification;
      };
      expect(await create({ family: 'ibm/5150', vmName: 'Floppy PC', template: null })).toBe(
        'experimental',
      );
      expect(
        await create({ family: 'ibm/5160', vmName: 'Hard disk XT', template: 'xt-type-3' }),
      ).toBe('experimental');
      expect(await create({ family: 'ibm/5170', vmName: 'Empty AT', template: null })).toBe(
        'validated',
      );
      expect(
        (await pool.query('SELECT COUNT(*) AS firmware FROM browser_firmware_assets'))[0],
      ).toEqual([{ firmware: 105 }]);
      expect((await pool.query('SELECT COUNT(*) AS vms FROM browser_vms'))[0]).toEqual([
        { vms: 0 },
      ]);
    } finally {
      await app.close();
      await rm(mediaRoot, { recursive: true, force: true });
    }
  },
  90_000,
);
