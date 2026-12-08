import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import type { RowDataPacket } from 'mysql2/promise';
import { expect, it } from 'vitest';
import { csrfTokenFor, createSession } from '../src/auth/sessions.js';
import {
  allowedFirmwarePath,
  B2_FIRMWARE,
  B2_PROFILE,
  B2_RUNTIME_DIGEST,
  B2_TUPLE,
  firmwareId,
  logicalDiskBytes,
  verifyHardwarePackage,
} from '../src/browser-library/hardware/package.js';
import {
  importHardwareLibrary,
  verifyB2LibraryReconciliation,
} from '../src/browser-library/hardware/store.js';
import { decodeRom, sha256 } from '../src/browser-workbench/reference-package.js';
import { migrate } from '../src/db/migrate.js';
import { registerErrorHandling } from '../src/errors.js';
import { registerBrowserHardwareLibraryRoutes } from '../src/routes/browser-hardware-library.js';
import { zodValidatorCompiler } from '../src/validation.js';
import { createTestDatabase } from './test-database.js';

it('rejects firmware paths outside the bounded PCx86 source and invalid CHS', () => {
  expect(allowedFirmwarePath('machines/pcx86/ibm/5170/BIOS.BIN')).toBe(true);
  for (const path of [
    'https://example.test/firmware.json5',
    'machines/pcx86/../../rom.bin',
    'machines/pcx86/x\\rom.bin',
    'machines/pcx86/x/rom.bin:alt',
    'machines/pcx86/x//rom.bin',
    'machines/pcx86/x/rom.xml',
  ])
    expect(allowedFirmwarePath(path)).toBe(false);
  expect(logicalDiskBytes([615, 4, 17, 512])).toBe(21_411_840);
  expect(logicalDiskBytes([820, 3, 17, 512])).toBe(21_411_840);
  expect(() => logicalDiskBytes([0, 4, 17, 512])).toThrow();
  expect(() => logicalDiskBytes([65_535, 255, 255, 4096])).toThrow(/limit/);
});

const packagePath = process.env.EMUCAT_HARDWARE_TEST_PACKAGE;
const followupPath = process.env.EMUCAT_HARDWARE_TEST_FOLLOWUP_PACKAGE;
const deployment = process.env.EMUCAT_HARDWARE_TEST_DEPLOYMENT;

it.skipIf(!packagePath)(
  'imports the verified full package into MariaDB, preserves B2 media and keeps revisions immutable',
  async () => {
    const bytes = await readFile(packagePath!);
    const verified = verifyHardwarePackage(bytes);
    expect(verified.preview).toMatchObject({
      profiles: 81,
      tuples: 130,
      v2Tuples: 129,
      localOriginals: 104,
      referencedDecoded: 26,
      diskTemplates: 72,
      distinctGeometries: 54,
      missingFirmware: ['devices/pcx86/ibm/4860/rom/JRBIOS.json5'],
    });
    const originalDigests = Array.from(verified.originals.keys());
    const firstDigest = originalDigests[0];
    const lastDigest = originalDigests.at(-1);
    if (!firstDigest || !lastDigest) throw new Error('Expected original digests');
    const text = bytes.toString('utf8');
    const payload = verified.originals.get(firstDigest)!.toString('base64');
    expect(() =>
      verifyHardwarePackage(
        Buffer.from(text.replace(payload, `${payload[0] === 'A' ? 'B' : 'A'}${payload.slice(1)}`)),
      ),
    ).toThrow(/integrity/);
    expect(() =>
      verifyHardwarePackage(Buffer.from(text.replace('EXTENSION REQUIRED', 'VALIDATED'))),
    ).toThrow(/pinned inventory digest/);
    expect(() => verifyHardwarePackage(Buffer.concat([bytes, Buffer.from('\n')]))).toThrow(
      /canonical/,
    );

    const database = await createTestDatabase();
    const mediaRoot = resolve('var', `hardware-test-${randomUUID()}`);
    const pool = database.createPool();
    const app = Fastify();
    try {
      const migrated = await migrate(
        database.options,
        deployment === undefined ? undefined : join(deployment, 'migrations'),
      );
      expect(migrated.applied).toContain('0025_browser_hardware_library');
      const [server] = await pool.query<(RowDataPacket & { version: string })[]>(
        'SELECT VERSION() AS version',
      );
      expect(server[0]?.version).toMatch(/MariaDB/);
      const firmwareRoot = join(mediaRoot, 'firmware');
      const originals = join(firmwareRoot, 'originals');
      await mkdir(originals, { recursive: true });
      const legacy = new Map<string, { bytes: Buffer; modified: number }>();
      for (const { path, decodedSha256 } of Object.values(B2_FIRMWARE)) {
        const asset = verified.firmware.find((item) => item.path === path);
        if (!asset?.original_sha256 || !asset.decoded_bytes) throw new Error('Missing B2 source');
        const decoded = decodeRom(
          verified.originals.get(asset.original_sha256)!,
          asset.decoded_bytes,
        );
        const filename = join(firmwareRoot, `${decodedSha256}.bin`);
        await writeFile(filename, decoded);
        legacy.set(filename, { bytes: decoded, modified: (await stat(filename)).mtimeMs });
      }
      const count = async (table: string) => {
        const [rows] = await pool.query<(RowDataPacket & { total: number })[]>(
          `SELECT COUNT(*) AS total FROM ${table}`,
        );
        return rows[0]?.total;
      };
      const initialVms = await count('browser_vms');
      await writeFile(
        join(originals, lastDigest),
        Buffer.alloc(verified.originals.get(lastDigest)!.length, 1),
      );
      await expect(importHardwareLibrary(pool, mediaRoot, verified)).rejects.toThrow(/integrity/);
      const referenceBinding = {
        bios_sha256: B2_FIRMWARE.bios.decodedSha256,
        cga_sha256: B2_FIRMWARE.cga.decodedSha256,
      };
      await expect(
        verifyB2LibraryReconciliation(pool, mediaRoot, referenceBinding),
      ).resolves.toEqual({
        status: 'not_imported',
      });
      expect(await count('browser_hardware_imports')).toBe(0);
      expect(await count('browser_hardware_tuples')).toBe(0);
      expect(await readFile(join(originals, firstDigest))).toEqual(
        verified.originals.get(firstDigest),
      );
      await rm(join(originals, lastDigest));

      const config = database.options;
      const invokeImport = (input: Buffer, ...args: string[]) => {
        return spawnSync(
          process.execPath,
          ['dist/browser-library/hardware/cli.js', 'import', ...args],
          {
            cwd: deployment,
            input,
            encoding: 'utf8',
            timeout: 20_000,
            env: {
              ...process.env,
              DB_HOST: config.host,
              DB_PORT: String(config.port),
              DB_NAME: config.database,
              DB_USER: config.user,
              DB_PASSWORD: config.password,
              BROWSER_MEDIA_PATH: mediaRoot,
            },
          },
        );
      };
      const cli = (input = bytes, ...args: string[]) => {
        const result = invokeImport(input, ...args);
        if (result.error || result.status !== 0)
          throw new Error(`CLI failed: ${result.error ?? result.stderr}`);
        return JSON.parse(result.stdout) as { status: string };
      };
      expect(cli().status).toBe('imported');
      await rm(join(originals, firstDigest));
      expect(cli().status).toBe('already_imported');
      await expect(
        Promise.all([
          importHardwareLibrary(pool, mediaRoot, verified),
          importHardwareLibrary(pool, mediaRoot, verified),
        ]),
      ).resolves.toEqual(['already_imported', 'already_imported']);
      expect(await readFile(join(originals, firstDigest))).toEqual(
        verified.originals.get(firstDigest),
      );
      expect(await count('browser_hardware_imports')).toBe(1);
      expect(await count('browser_hardware_inventory')).toBe(12);
      expect(await count('browser_hardware_profiles')).toBe(81);
      expect(await count('browser_hardware_tuples')).toBe(130);
      expect(await count('browser_firmware_assets')).toBe(105);
      expect(await count('browser_disk_templates')).toBe(72);
      expect(await count('browser_hardware_tuple_firmware')).toBe(357);
      expect(await count('browser_hardware_tuple_disks')).toBe(96);
      expect(await count('browser_vms')).toBe(initialVms);
      const [distribution] = await pool.query<RowDataPacket[]>(
        `SELECT qualification, COUNT(*) AS total FROM browser_hardware_tuples GROUP BY qualification`,
      );
      expect(
        Object.fromEntries(distribution.map(({ qualification, total }) => [qualification, total])),
      ).toEqual({
        inventoried: 66,
        experimental: 62,
        validated: 1,
        unsupported: 1,
      });
      const [qualified] = await pool.query<RowDataPacket[]>(
        `SELECT id FROM browser_hardware_tuples WHERE qualification = 'validated'`,
      );
      expect(qualified).toEqual([{ id: B2_TUPLE }]);
      expect(await count('browser_firmware_reference_assets')).toBe(2);
      await expect(
        verifyB2LibraryReconciliation(pool, mediaRoot, referenceBinding),
      ).resolves.toEqual({
        status: 'verified',
      });
      await expect(
        verifyB2LibraryReconciliation(pool, mediaRoot, {
          ...referenceBinding,
          cga_sha256: 'f'.repeat(64),
        }),
      ).resolves.toEqual({ status: 'unavailable', reason: 'reference_digest_mismatch' });
      for (const [path, value] of legacy) {
        expect(await readFile(path)).toEqual(value.bytes);
        expect((await stat(path)).mtimeMs).toBe(value.modified);
      }

      void app.register(cookie);
      app.setValidatorCompiler(zodValidatorCompiler);
      registerErrorHandling(app);
      const session = { idleTtlSeconds: 3600, absoluteTtlSeconds: 7200 };
      const runtimeUrl = `https://runtime.example.test/${B2_RUNTIME_DIGEST}/runtime.html`;
      registerBrowserHardwareLibraryRoutes(app, {
        pool,
        session,
        cookie: { secure: false, maxAgeSeconds: 7200 },
        mediaRoot,
        runtimeUrl,
      });
      const headers = async (role: 'admin' | 'user') => {
        const user = { id: randomUUID(), username: role, role, displayName: role };
        await pool.execute(
          'INSERT INTO users (id, username, display_name, role, password_hash) VALUES (?, ?, ?, ?, ?)',
          [user.id, user.username, user.displayName, user.role, 'fixture'],
        );
        const { token } = await createSession(pool, user, session);
        return { cookie: `emucat_session=${token}`, 'x-csrf-token': csrfTokenFor(token) };
      };
      const admin = await headers('admin');
      const user = await headers('user');
      const base = '/admin/browser-library/hardware';
      const profile = `${base}/profiles/${B2_PROFILE}`;
      const get = (url: string) => app.inject({ method: 'GET', url, headers: admin });
      expect((await app.inject(`${base}/profiles`)).statusCode).toBe(401);
      expect((await app.inject({ url: `${base}/firmware`, headers: user })).statusCode).toBe(403);
      expect((await get(`${base}/profiles?limit=1`)).json()).toMatchObject({
        nextOffset: 1,
        items: [expect.anything()],
      });
      expect(
        (
          await get(
            `${base}/profiles?family=ibm%2F5170&qualification=validated&state=published&sort=recent`,
          )
        ).json(),
      ).toMatchObject({ items: [{ id: B2_PROFILE }], nextOffset: null });
      expect((await get(`${base}/firmware?retired=true`)).json()).toEqual({
        items: [],
        nextOffset: null,
      });
      expect((await get(`${base}/disk-templates?retired=0`)).statusCode).toBe(400);
      expect((await get(`${base}/imports/${verified.preview.packageSha256}`)).json()).toMatchObject(
        {
          preview: { tuples: 130, localOriginals: 104 },
        },
      );
      expect(
        (
          await get(
            `${base}/imports/${verified.preview.packageSha256}/evidence/firmware-dependencies`,
          )
        ).json(),
      ).toMatchObject({
        evidence: {
          format: 'csv',
          text: expect.stringContaining('configuration,source,path,attribute,role'),
        },
      });
      const dto = async () => (await get(profile)).json();
      expect(await dto()).toMatchObject({
        state: 'published',
        tuples: [
          {
            qualification: 'validated',
            availability: { available: true },
          },
        ],
      });
      const publish = (revision: number) =>
        app.inject({
          method: 'POST',
          url: `${profile}/revisions/${revision}/publish`,
          headers: admin,
        });
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `${profile}/revisions/1/publish`,
            headers: { cookie: admin.cookie },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (await app.inject({ method: 'POST', url: `${profile}/revisions/2/retire`, headers: admin }))
          .statusCode,
      ).toBe(204);
      expect(await dto()).toMatchObject({
        tuples: [{ availability: { available: false, reason: 'no_published_revision' } }],
      });
      expect((await publish(1)).statusCode).toBe(204);
      await expect(
        pool.execute(
          'UPDATE browser_hardware_revisions SET title = ? WHERE profile_id = ? AND revision = 1',
          ['Changed published content', B2_PROFILE],
        ),
      ).rejects.toThrow(/immutable/);
      expect(await dto()).toMatchObject({
        tuples: [
          {
            id: B2_TUPLE,
            qualification: 'validated',
            availability: { available: true },
          },
        ],
      });
      const draft = (tupleIds: string[]) =>
        app.inject({
          method: 'POST',
          url: `${profile}/revisions`,
          headers: admin,
          payload: { title: 'Curated AT', tupleIds, defaultTupleId: B2_TUPLE },
        });
      expect((await draft([B2_TUPLE, verified.tuples[0]!.id])).statusCode).toBe(422);
      expect((await draft([B2_TUPLE])).json()).toEqual({ revision: 3 });
      expect(await dto()).toMatchObject({
        revisions: [
          { revision: 3, title: 'Curated AT', state: 'draft' },
          { revision: 2, state: 'retired' },
          { revision: 1, state: 'published' },
        ],
      });
      const editAt = async (revision: number, tupleIds: string[]) =>
        app.inject({
          method: 'PATCH',
          url: `${profile}/revisions/${revision}`,
          headers: admin,
          payload: { title: 'Reviewed AT', tupleIds, defaultTupleId: B2_TUPLE },
        });
      expect((await editAt(1, [B2_TUPLE])).statusCode).toBe(409);
      expect((await editAt(3, [verified.tuples[0]!.id])).statusCode).toBe(422);
      expect((await get(`${profile}/revisions/3`)).json()).toMatchObject({ title: 'Curated AT' });
      expect((await editAt(3, [B2_TUPLE])).statusCode).toBe(204);
      expect((await get(`${profile}/revisions/3`)).json()).toMatchObject({ title: 'Reviewed AT' });
      const group = verified.profiles.find((entry) => entry.members.length > 1)!;
      const alternateTuple = group.members.find((id) => id !== group.default)!;
      const groupDraft = `${base}/profiles/${group.id}/revisions/1`;
      expect(
        (
          await app.inject({
            method: 'PATCH',
            url: groupDraft,
            headers: admin,
            payload: {
              title: 'One observed tuple',
              tupleIds: [alternateTuple],
              defaultTupleId: alternateTuple,
            },
          })
        ).statusCode,
      ).toBe(204);
      expect((await get(groupDraft)).json()).toMatchObject({
        defaultTupleId: alternateTuple,
        tupleIds: [alternateTuple],
      });
      const retire = await app.inject({
        method: 'POST',
        url: `${profile}/revisions/1/retire`,
        headers: admin,
      });
      expect(retire.statusCode).toBe(204);
      expect((await publish(1)).statusCode).toBe(409);
      expect((await publish(3)).statusCode).toBe(204);
      expect((await get(`${base}/disk-templates/at-type-2`)).json()).toMatchObject({
        chs: [615, 4, 17, 512],
        logicalBytes: 21_411_840,
      });
      expect((await get(`${base}/disk-templates/at-type-10`)).json()).toMatchObject({
        chs: [820, 3, 17, 512],
        logicalBytes: 21_411_840,
      });
      expect(
        (
          await app.inject({
            method: 'PATCH',
            url: `${base}/disk-templates/at-type-2`,
            headers: admin,
            payload: { retired: true },
          })
        ).statusCode,
      ).toBe(204);
      expect(await dto()).toMatchObject({
        tuples: [{ availability: { available: false, reason: 'dependency_unavailable' } }],
      });
      expect((await get(`${base}/disk-templates?retired=true`)).json()).toMatchObject({
        items: [{ id: 'at-type-2', retired: true }],
        nextOffset: null,
      });
      const configuration = {
        title: 'Administrator documented AT variant',
        source: 'Synthetic technical evidence',
        cpu: 80286,
        cpuHz: 10_000_000,
        conventionalBytes: 655_360,
        extendedBytes: 393_216,
        video: 'CGA',
        floppyKiB: [360, 1200],
        firmwareIds: [firmwareId(B2_FIRMWARE.bios.path)],
        diskTemplateIds: ['at-type-10'],
      };
      const author = (headers: typeof admin, payload: typeof configuration) =>
        app.inject({ method: 'POST', url: `${profile}/configuration-drafts`, headers, payload });
      expect((await author(user, configuration)).statusCode).toBe(403);
      expect(
        (await author(admin, { ...configuration, diskTemplateIds: ['at-type-2'] })).statusCode,
      ).toBe(422);
      const authored = await author(admin, configuration);
      expect(authored.statusCode, authored.body).toBe(201);
      const { revision } = authored.json<{ revision: number }>();
      const revised = await dto();
      expect(revised.revisions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ revision, state: 'draft', title: configuration.title }),
        ]),
      );
      expect(revised.tuples).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            title: configuration.title,
            qualification: 'experimental',
            firmware: [{ firmwareId: configuration.firmwareIds[0], ordinal: 0 }],
            disks: [{ templateId: 'at-type-10', controllerIndex: 0, driveIndex: 0 }],
            availability: { available: false, reason: 'tuple_not_validated' },
          }),
        ]),
      );
      expect(await count('browser_vms')).toBe(initialVms);
      if (followupPath) {
        const followupBytes = await readFile(followupPath);
        const followup = verifyHardwarePackage(followupBytes);
        expect(followup.preview.validatedTuple).toBeNull();
        expect(invokeImport(followupBytes).stderr).toContain('reviewed matching package SHA-256');
        expect(invokeImport(followupBytes, '--expect', 'f'.repeat(64)).stderr).toContain(
          'reviewed matching package SHA-256',
        );
        expect(cli(followupBytes, '--expect', followup.preview.packageSha256).status).toBe(
          'imported',
        );
        expect(cli(followupBytes, '--expect', followup.preview.packageSha256).status).toBe(
          'already_imported',
        );
        expect(await count('browser_hardware_imports')).toBe(2);
        expect(await count('browser_firmware_reference_assets')).toBe(2);
        expect(await count('browser_vms')).toBe(initialVms);
        const after = await dto();
        expect(after.revisions).toEqual(expect.arrayContaining(revised.revisions));
        expect(after.revisions[0]).toMatchObject({ revision: revision + 1, state: 'draft' });
        const [qualifiedAfter] = await pool.query<RowDataPacket[]>(
          `SELECT id FROM browser_hardware_tuples WHERE qualification = 'validated'`,
        );
        expect(qualifiedAfter).toEqual([{ id: B2_TUPLE }]);
        expect((await get(`${base}/disk-templates/at-type-2`)).json()).toMatchObject({
          retired: true,
        });
        const conflict = JSON.parse(followupBytes.toString('utf8')) as {
          source: { commit: string };
          inventoryDigests: Record<string, string>;
          inventory: { 'hard-disk-geometries': { id: string; chs: number[]; bytes: number }[] };
        };
        const disk = conflict.inventory['hard-disk-geometries'].find(
          ({ id }) => id === 'at-type-2',
        );
        if (!disk) throw new Error('Expected the reference disk in the second revision');
        disk.chs = [616, 4, 17, 512];
        disk.bytes = 616 * 4 * 17 * 512;
        conflict.inventoryDigests['hard-disk-geometries'] = sha256(
          Buffer.from(JSON.stringify(conflict.inventory['hard-disk-geometries'])),
        );
        const pack = () => Buffer.from(`${JSON.stringify(conflict)}\n`);
        const sameSource = pack();
        expect(invokeImport(sameSource, '--expect', sha256(sameSource)).stderr).toContain(
          'Conflicting hardware package for source',
        );
        conflict.source.commit = 'a'.repeat(40);
        const changedSource = pack();
        expect(invokeImport(changedSource, '--expect', sha256(changedSource)).stderr).toContain(
          'Conflicting geometry for disk template at-type-2',
        );
        expect(await count('browser_hardware_imports')).toBe(2);
        expect((await dto()).revisions).toEqual(after.revisions);
      }
    } finally {
      await app.close();
      await pool.end();
      await database.drop();
      await rm(mediaRoot, { recursive: true, force: true });
    }
  },
  180_000,
);
