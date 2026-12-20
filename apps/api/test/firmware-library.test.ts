import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import { expect, it } from 'vitest';
import { firmwareDetail, firmwareInspection, firmwareScanResult } from '@emucat/contracts';
import { verifyFirmwareBundle } from '../src/firmware/bundle.js';
import {
  getFirmware,
  ingestFirmware,
  prepareFirmware,
  updateFirmwareMetadata,
} from '../src/firmware/library.js';
import { sha256 } from '../src/firmware/originals.js';
import { reconcileFirmwareVendors } from '../src/firmware/vendor-reconciliation.js';
import { importHardwareLibrary } from '../src/browser-library/hardware/store.js';
import { verifyHardwarePackage } from '../src/browser-library/hardware/package.js';
import { loadMigrations, migrate } from '../src/db/migrate.js';
import { startB3App } from './browser-b4-fixture.js';
import { startBrowserApp, TestClient } from './browser-app.js';

const firmware = '/admin/firmware-library';

it('previews, deduplicates, edits and reconciles firmware privately without browser emulation enabled', async () => {
  const context = await startBrowserApp();
  try {
    const root = join(context.storageRoot, 'roms');
    const staging = join(context.storageRoot, 'inbox');
    await mkdir(root);
    await mkdir(staging);
    const app = await context.buildAnother({
      browserLibraryMediaRoot: root,
      firmwareLibraryEnabled: true,
      firmwareStagingPath: staging,
    });
    const client = new TestClient(app);
    expect((await client.get(firmware)).statusCode).toBe(401);
    expect((await client.setup()).statusCode).toBe(201);
    expect(
      (
        await client.request({
          url: firmware,
          headers: { origin: 'https://isolated.example.test' },
        })
      ).statusCode,
    ).toBe(403);
    const bytes = Buffer.from([1, 2, 3, 4]);
    const upload = { filename: 'test.bin', format: 'bin', data: bytes.toString('base64') };
    const inspected = await client.request({
      method: 'POST',
      url: `${firmware}/inspect`,
      payload: upload,
    });
    expect(inspected.statusCode, inspected.body).toBe(200);
    const result = firmwareInspection.parse(inspected.json());
    expect(result.duplicate).toBe('none');
    const input = {
      ...upload,
      metadata: { name: 'Owner diagnostic', kind: 'system-bios', vendor: 'Fixture' },
      expectedOriginalSha256: result.original.sha256,
      expectedDecodedSha256: result.normalized.sha256,
    };
    expect(
      (
        await client.request({
          method: 'POST',
          url: `${firmware}/import`,
          payload: { ...input, expectedDecodedSha256: '0'.repeat(64) },
        })
      ).statusCode,
    ).toBe(409);
    const committed = await client.request({
      method: 'POST',
      url: `${firmware}/import`,
      payload: input,
    });
    expect(committed.statusCode, committed.body).toBe(200);
    expect(committed.headers['cache-control']).toBe('no-store');
    const asset = firmwareDetail.parse(committed.json());
    expect(asset.id).toBe(result.assetId);
    expect(await readFile(join(root, 'firmware', 'originals', result.original.sha256))).toEqual(
      bytes,
    );

    await writeFile(join(staging, 'mirror.rom'), bytes);
    await writeFile(join(staging, 'mirror.json5'), '{ bytes: [1,2,3,4], }');
    await writeFile(join(staging, 'bad.hex'), 'not hex');
    const scan = async (payload: { mode: 'inspect' | 'commit'; expectedScanSha256?: string }) =>
      client.request({ method: 'POST', url: `${firmware}/scan`, payload });
    const preview = await scan({ mode: 'inspect' });
    expect(preview.statusCode, preview.body).toBe(200);
    const report = firmwareScanResult.parse(preview.json());
    expect(report.items).toMatchObject([
      { filename: 'bad.hex', status: 'invalid' },
      { filename: 'mirror.json5', status: 'valid', inspection: { duplicate: 'equivalent' } },
      { filename: 'mirror.rom', status: 'valid', inspection: { duplicate: 'same-original' } },
    ]);
    await writeFile(join(staging, 'mirror.rom'), Buffer.from([5]));
    expect((await scan({ mode: 'commit', expectedScanSha256: report.sha256 })).statusCode).toBe(
      409,
    );
    await writeFile(join(staging, 'mirror.rom'), bytes);
    for (let i = 0; i < 2; i++)
      expect((await scan({ mode: 'commit', expectedScanSha256: report.sha256 })).statusCode).toBe(
        200,
      );
    await rm(join(staging, 'mirror.rom'));
    const stored = firmwareDetail.parse((await client.get(`${firmware}/${result.assetId}`)).json());
    expect(stored.representations).toHaveLength(3);
    expect(await readdir(join(root, 'firmware', 'originals'))).toHaveLength(2);
    expect(stored.metadata.name).toBe('Owner diagnostic');
    const edit = (revision: number) =>
      client.request({
        method: 'PATCH',
        url: `${firmware}/${asset.id}`,
        payload: { metadata: { name: 'Renamed' }, revision },
      });
    expect((await edit(stored.revision)).statusCode).toBe(200);
    expect((await edit(stored.revision)).statusCode).toBe(409);
  } finally {
    await context.close();
  }
});

const originalB3 = process.env.EMUCAT_HARDWARE_TEST_PACKAGE;
const privateBundle = process.env.EMUCAT_FIRMWARE_TEST_BUNDLE;
it.skipIf(!originalB3 || !privateBundle)(
  'reuses every B3 original after schema upgrade and reconciles the complete pinned firmware bundle twice',
  async () => {
    const app = await startB3App({});
    const staged = await mkdtemp(join(tmpdir(), 'emucat-before-firmware-vendors-'));
    try {
      const root = join(app.storageRoot, 'managed');
      await mkdir(root);
      const b3 = verifyHardwarePackage(await readFile(originalB3!));
      await importHardwareLibrary(app.pool, root, b3);
      const snapshot = () =>
        app.pool
          .query<RowDataPacket[]>(
            'SELECT id, original_sha256, decoded_sha256 FROM browser_firmware_assets ORDER BY id',
          )
          .then(([rows]) => rows);
      const before = await snapshot();
      for (const migration of await loadMigrations()) {
        if (migration.version < '0038')
          await writeFile(join(staged, `${migration.version}.sql`), migration.sql);
      }
      const sequence = await migrate(app.database.options, staged);
      expect(sequence.applied).toContain('0035_firmware_library');
      const source = await readFile(privateBundle!);
      const approved = 'ef62268cf288891cfce1e050f99eb78d55fe989348327a18c695cf93b67521c9';
      expect(sha256(source)).toBe(approved);
      expect(() => verifyFirmwareBundle(source.subarray(1), approved)).toThrow(/reviewed/);
      const prepared = verifyFirmwareBundle(source, approved);
      expect(prepared).toHaveLength(118);
      const results = new Map(
        prepared.flatMap(({ representation, normalized, source }) =>
          representation
            ? [[source.label, { original: representation.sha256, normalized: normalized?.sha256 }]]
            : [],
        ),
      );
      for (const asset of b3.firmware.filter(({ original_sha256 }) => original_sha256)) {
        expect(results.get(asset.path)?.original).toBe(asset.original_sha256);
        if (asset.decoded_sha256)
          expect(results.get(asset.path)?.normalized).toBe(asset.decoded_sha256);
      }
      for (let n = 0; n < 2; n++) await ingestFirmware(app.pool, root, prepared);
      expect(await snapshot()).toEqual(before);
      const [rows] = await app.pool.query<RowDataPacket[]>(
        'SELECT COUNT(*) AS count FROM firmware_library_sources',
      );
      expect(rows[0]?.count).toBe(118);
      const at = prepared.find(({ source }) => source.label.endsWith('ATBIOS-REV3.json5'))!;
      const pc = prepared.find(({ source }) => source.label.endsWith('PCBIOS-REV1.json5'))!;
      const later = prepared.find(({ source }) => source.label.endsWith('PCBIOS-REV3.json5'))!;
      await ingestFirmware(app.pool, root, [
        prepareFirmware({
          ...later,
          source: {
            kind: 'upload',
            label: 'Owner copy.rom',
            repository: null,
            revision: null,
            runtimeEvidence: 'unverified',
          },
        }),
      ]);
      expect((await getFirmware(app.pool, at.id)).metadata.vendor).toBeNull();
      await updateFirmwareMetadata(app.pool, pc.id, 1, {
        ...pc.metadata,
        name: 'Owner diagnostic name',
        vendor: null,
      });
      await migrate(app.database.options);
      const after = await getFirmware(app.pool, at.id);
      expect(after.metadata.vendor).toMatch(/IBM/i);
      expect(after.revision).toBe(2);
      expect(after.normalized).toEqual(at.normalized);
      expect((await getFirmware(app.pool, pc.id)).metadata).toMatchObject({
        name: 'Owner diagnostic name',
        vendor: null,
      });
      expect((await getFirmware(app.pool, later.id)).metadata.vendor).toBeNull();
      expect(await snapshot()).toEqual(before);

      // Reproduce MOON's ordering: migrations are current before these system records arrive.
      const option = prepared.find(({ source }) => source.label.endsWith('IBM-XEBEC-1982.rom'))!;
      if (!option.normalized) throw new Error('Expected the normalized controller ROM fixture');
      await app.pool.execute(
        `UPDATE browser_firmware_assets SET evidence = JSON_REMOVE(evidence, '$.copyright_notices')
         WHERE decoded_sha256 = ?`,
        [option.normalized.sha256],
      );
      for (const { id } of [at, option]) {
        await app.pool.execute('DELETE FROM firmware_library_sources WHERE asset_id = ?', [id]);
        await app.pool.execute('DELETE FROM firmware_library_representations WHERE asset_id = ?', [
          id,
        ]);
        await app.pool.execute('DELETE FROM firmware_library_assets WHERE id = ?', [id]);
      }
      await ingestFirmware(app.pool, root, [at, option]);
      expect((await getFirmware(app.pool, at.id)).metadata.vendor).toBeNull();
      for (let n = 0; n < 2; n++)
        await ingestFirmware(app.pool, root, prepared, reconcileFirmwareVendors);
      expect((await getFirmware(app.pool, at.id)).metadata.vendor).toBe(after.metadata.vendor);
      expect((await getFirmware(app.pool, at.id)).revision).toBe(2);
      expect((await getFirmware(app.pool, pc.id)).metadata.name).toBe('Owner diagnostic name');
      expect((await getFirmware(app.pool, later.id)).metadata.vendor).toBeNull();
      expect((await getFirmware(app.pool, option.id)).metadata.vendor).toBeNull();
      expect(await snapshot()).toEqual(before);
    } finally {
      await app.close();
      await rm(staged, { recursive: true, force: true });
    }
  },
  90_000,
);
