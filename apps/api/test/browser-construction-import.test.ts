import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  canonicalPcx86Json,
  pcx86Compare,
  pcx86ConstructionSchema,
  pcx86FontRoutes,
} from '@emucat/contracts';
import type { RowDataPacket } from 'mysql2/promise';
import { expect, it } from 'vitest';
import { createSession } from '../src/auth/sessions.js';
import {
  constructionPackageReport,
  verifyConstructionPackage,
  type ConstructionReview,
} from '../src/browser-construction/import-package.js';
import { importConstructionPackage } from '../src/browser-construction/import-store.js';
import { firmwareId } from '../src/browser-library/hardware/package.js';
import {
  findOwnedVmBinding,
  listCreatorConfigurations,
  resolveSelection,
} from '../src/browser-workbench/hardware-resolution.js';
import { loadMigrations, migrate } from '../src/db/migrate.js';
import { databaseReadiness } from '../src/readiness.js';
import { startBrowserApp, TestClient, type BrowserTestContext } from './browser-app.js';
import { seedBrowserVm } from './browser-vm-fixture.js';
import { createTestDatabase } from './test-database.js';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const definition = (name: string) =>
  pcx86ConstructionSchema.parse(
    JSON.parse(
      readFileSync(
        new URL(
          `../../../packages/contracts/fixtures/pcx86-construction/${name}.json`,
          import.meta.url,
        ),
        'utf8',
      ),
    ),
  );
const ibm = definition('ibm-pc-5150');
const xt = definition('ibm-xt-5160');
const membership = [`profile-${'a'.repeat(20)}`, 1, `config-${'b'.repeat(20)}`] as const;
const tupleEvidence = JSON.stringify({ display_name: 'Fixture tuple', source: ibm.source.root });
const member = { profileId: membership[0], revision: membership[1], tupleId: membership[2] };
const vmName = 'Synthetic B4 owner-private machine';

function signed<T extends object>(body: T) {
  return { ...body, packageSha256: digest(canonicalPcx86Json(body)) };
}

function fixture(...selected: (typeof ibm)[]) {
  const definitions = selected.sort((a, b) => pcx86Compare(a.source.root, b.source.root));
  return {
    format: 'emucat.pcx86.construction-inventory',
    version: 1,
    sourceRepository: ibm.source.repository,
    sourceRevision: ibm.source.revision,
    compilerVersion: ibm.source.compiler,
    inventory: definitions.map((entry) => ({
      root: entry.source.root,
      status: 'fully-projected',
      digest: entry.digest,
    })),
    definitions,
  };
}

it('rejects a reminted package containing an invalid definition or inconsistent inventory', async () => {
  const valid = fixture(ibm);
  await expect(
    verifyConstructionPackage({ ...signed(valid), packageSha256: '0'.repeat(64) }),
  ).rejects.toMatchObject({ code: 'invalid_package_digest' });
  const bad = { ...ibm, digest: '0'.repeat(64) };
  await expect(verifyConstructionPackage(signed(fixture(bad)))).rejects.toMatchObject({
    code: 'invalid_definition',
  });
  await expect(
    verifyConstructionPackage(signed({ ...valid, definitions: [] })),
  ).rejects.toMatchObject({ code: 'invalid_inventory' });
});

it('preserves populated B4 and enforces exact immutable construction references on upgrade', async () => {
  const old = await mkdtemp(join(tmpdir(), 'emucat-b42-old-'));
  let context: BrowserTestContext | undefined;
  try {
    const migrations = await loadMigrations();
    for (const migration of migrations.filter(({ version }) => version < '0029')) {
      await writeFile(join(old, `${migration.version}.sql`), migration.sql);
    }
    context = await startBrowserApp({}, {}, {}, old);
    const { pool, database } = context;
    const owner = randomUUID();
    await pool.execute(
      `INSERT INTO users (id, username, display_name, role, password_hash)
       VALUES (?, 'fixture-owner', 'Fixture owner', 'admin', 'test-only')`,
      [owner],
    );
    await seedBrowserVm(pool, owner);
    await pool.execute(
      "INSERT INTO virtual_machines (emulator_type, vm_name) VALUES ('qemu', 'Fixture native')",
    );
    await pool.execute(
      "INSERT INTO virtual_machines (emulator_type, vm_name, execution_model) VALUES ('pcjs', ?, 'browser')",
      [vmName],
    );
    await pool.execute(
      "INSERT INTO browser_vms (emulator_type, vm_name, owner_user_id) VALUES ('pcjs', ?, ?)",
      [vmName, owner],
    );
    await pool.execute(
      'INSERT INTO browser_hardware_imports (package_sha256, source_commit, preview) VALUES (?, ?, ?)',
      ['1'.repeat(64), ibm.source.revision, '{}'],
    );
    await pool.execute(
      'INSERT INTO browser_hardware_profiles (id, package_sha256, family, evidence) VALUES (?, ?, ?, ?)',
      [membership[0], '1'.repeat(64), 'ibm/5150', '{}'],
    );
    await pool.execute(
      "INSERT INTO browser_hardware_tuples (id, profile_id, qualification, evidence) VALUES (?, ?, 'experimental', ?)",
      [membership[2], membership[0], tupleEvidence],
    );
    await pool.execute(
      'INSERT INTO browser_hardware_revisions (profile_id, revision, default_tuple_id, title) VALUES (?, ?, ?, ?)',
      [...membership, 'Fixture revision'],
    );
    await pool.execute(
      'INSERT INTO browser_hardware_revision_tuples (profile_id, revision, tuple_id) VALUES (?, ?, ?)',
      [...membership],
    );
    await pool.execute(
      "UPDATE browser_hardware_revisions SET state = 'published' WHERE profile_id = ?",
      [membership[0]],
    );
    await pool.execute(
      `INSERT INTO browser_vm_hardware
      (emulator_type, vm_name, profile_id, revision, tuple_id, creation_sha256) VALUES ('pcjs', ?, ?, ?, ?, ?)`,
      [vmName, ...membership, '2'.repeat(64)],
    );
    await pool.execute(
      `INSERT INTO browser_hardware_qualification_reviews
       (tuple_id, previous_status, qualification, evidence_kind, evidence, reviewed_by)
       VALUES (?, 'inventoried', 'experimental', 'automated', 'Synthetic fixture', ?)`,
      [membership[2], owner],
    );
    const originals = join(old, 'firmware', 'originals');
    await mkdir(originals, { recursive: true });
    const assets = [];
    for (const [index, use] of ibm.firmware.entries()) {
      const part = ibm.components.find(({ id }) => id === use.consumer);
      const bytes =
        part?.type === 'rom'
          ? part.length
          : part?.type === 'video' && part.font.kind === 'asset'
            ? pcx86FontRoutes[part.font.layout].bytes
            : 0;
      const original = JSON.stringify({ bytes: Array<number>(bytes).fill(index) });
      const originalSha256 = digest(original);
      const decodedSha256 = createHash('sha256').update(Buffer.alloc(bytes, index)).digest('hex');
      const asset = {
        binding: use.id,
        assetId: firmwareId(use.sourcePath),
        repository: ibm.source.repository,
        revision: ibm.source.revision,
        sourcePath: use.sourcePath,
        originalSha256,
        decoded: { bytes, sha256: decodedSha256 },
      };
      assets.push(asset);
      await writeFile(join(originals, originalSha256), original);
      await pool.execute(
        `INSERT INTO browser_firmware_assets
          (id, package_sha256, source_path, original_sha256, original_bytes,
           decoded_sha256, decoded_bytes, evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          asset.assetId,
          '1'.repeat(64),
          use.sourcePath,
          originalSha256,
          Buffer.byteLength(original),
          decodedSha256,
          bytes,
          JSON.stringify({ format: use.format }),
        ],
      );
      await pool.execute('INSERT INTO browser_hardware_tuple_firmware VALUES (?, ?, ?)', [
        membership[2],
        asset.assetId,
        index,
      ]);
    }
    const tables = [
      'virtual_machines',
      'browser_vms',
      'browser_hardware_imports',
      'browser_hardware_profiles',
      'browser_hardware_tuples',
      'browser_hardware_revisions',
      'browser_hardware_revision_tuples',
      'browser_vm_hardware',
      'browser_hardware_qualification_reviews',
      'browser_firmware_assets',
      'browser_hardware_tuple_firmware',
    ];
    const snapshot = () =>
      Promise.all(tables.map(async (table) => (await pool.query(`SELECT * FROM ${table}`))[0]));
    const before = await snapshot();
    const readiness = databaseReadiness(pool, migrations, () => undefined);
    expect(await readiness()).toEqual({ database: 'ok', migrations: 'failed' });
    expect((await migrate(database.options)).applied).toEqual([
      '0029_browser_machine_construction',
      '0030_browser_construction_qualification',
    ]);
    expect(await snapshot()).toEqual(before);
    expect(await readiness()).toEqual({ database: 'ok', migrations: 'ok' });
    expect((await migrate(database.options)).applied).toEqual([]);

    const first = signed(fixture(ibm));
    expect(await importConstructionPackage(pool, first)).toMatchObject({
      inserted: 1,
      recorded: 1,
    });
    expect(await importConstructionPackage(pool, first)).toMatchObject({
      inserted: 0,
      recorded: 0,
    });
    expect(await importConstructionPackage(pool, signed(fixture(ibm, xt)))).toMatchObject({
      inserted: 1,
      recorded: 2,
    });

    const key = Buffer.from(ibm.digest, 'hex');
    await expect(
      pool.execute(
        "UPDATE browser_machine_construction_definitions SET canonical_content = 'other' WHERE definition_digest = ?",
        [key],
      ),
    ).rejects.toThrow(/immutable/);
    await expect(
      pool.execute('INSERT INTO browser_vm_construction_binding VALUES (?, ?, ?, ?, ?, ?)', [
        'pcjs',
        vmName,
        ...membership,
        key,
      ]),
    ).rejects.toMatchObject({ code: 'ER_NO_REFERENCED_ROW_2' });
    const historical = {
      definition: ibm,
      assets,
      disks: [],
      membership: member,
      attachedDigest: null,
      tupleEvidenceSha256: digest(tupleEvidence),
    };
    const review = {
      definitionDigest: ibm.digest,
      assets,
      disks: [],
      inventory: [historical],
      attach: member,
    };
    const reviewedFixture = (entry: ConstructionReview) =>
      signed({ ...fixture(ibm), crosswalk: [entry] });
    const ambiguous = reviewedFixture({
      ...review,
      inventory: [historical, { ...historical, membership: { ...member, revision: 2 } }],
    });
    const report = await constructionPackageReport(await verifyConstructionPackage(ambiguous));
    expect(report.associations[0]).toMatchObject({ status: 'multiple-matches', attachable: false });
    await expect(importConstructionPackage(pool, ambiguous, old)).rejects.toMatchObject({
      code: 'crosswalk_refused',
    });
    const stale = reviewedFixture({
      ...review,
      inventory: [{ ...historical, tupleEvidenceSha256: 'f'.repeat(64) }],
    });
    await expect(importConstructionPackage(pool, stale, old)).rejects.toMatchObject({
      code: 'crosswalk_stale',
    });
    const missing = reviewedFixture({ ...review, assets: [] });
    await expect(importConstructionPackage(pool, missing, old)).rejects.toMatchObject({
      code: 'crosswalk_refused',
    });
    const reviewed = reviewedFixture(review);
    expect(await importConstructionPackage(pool, reviewed, old)).toMatchObject({
      inserted: 0,
      recorded: 1,
      attached: 1,
    });
    expect(await importConstructionPackage(pool, reviewed, old)).toMatchObject({
      inserted: 0,
      recorded: 0,
      attached: 0,
    });
    expect(await snapshot()).toEqual(before);

    const runtimeUrl = `https://runtime.example.test/${'a'.repeat(64)}/runtime.html`;
    const app = await context.buildAnother({
      browserEmulationEnabled: true,
      browserWorkbench: { mediaRoot: old, runtimeUrl, protocol: 2 },
    });
    const session = context.dependencies.session;
    const profile = `/admin/browser-library/hardware/profiles/${member.profileId}`;
    const anonymous = new TestClient(app);
    expect((await anonymous.get(profile)).statusCode).toBe(401);
    const { token } = await createSession(
      pool,
      { id: owner, username: 'fixture-owner', displayName: 'Fixture owner', role: 'admin' },
      session,
    );
    const client = new TestClient(app);
    client.cookie = token;
    const response = await client.get(profile);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({
      tuples: [
        {
          id: member.tupleId,
          qualification: 'experimental',
          evidenceSha256: digest(tupleEvidence),
          availability: { available: false },
          constructions: [
            {
              digest: ibm.digest,
              revision: member.revision,
              sourceRoot: ibm.source.root,
              capabilities: ibm.capabilities,
              availability: 'runtime_unavailable',
              firmware: expect.arrayContaining(
                assets.map(({ binding: use, assetId }) => ({ use, assetId })),
              ),
            },
          ],
        },
      ],
    });
    const resolution = {
      mediaRoot: old,
      dynamicRuntime: true,
      onFirmwareError: (error: unknown) => {
        throw error;
      },
    };
    const configurations = await listCreatorConfigurations(
      pool,
      { offset: 0, limit: 10 },
      resolution,
    );
    expect(configurations.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ...member,
          reasons: ['construction_runtime_unavailable'],
          cpu: 8088,
          video: 'CGA',
          conventionalBytes: 262_144,
          construction: {
            definitionDigest: ibm.digest,
            busAddressBits: 20,
            chipset: '5150',
            keyboard: 'us83',
            diskController: null,
            diskTable: null,
            peripherals: ['serial', 'parallel'],
            firmwareUses: ibm.firmware.map(({ role }) => role),
          },
          floppyBays: [
            { id: 'A', capacityKiB: 360, mediaKiB: [] },
            { id: 'B', capacityKiB: 360, mediaKiB: [] },
          ],
        }),
      ]),
    );
    await expect(
      pool.execute('INSERT INTO browser_vm_construction_binding VALUES (?, ?, ?, ?, ?, ?)', [
        'pcjs',
        vmName,
        ...membership,
        Buffer.from(xt.digest, 'hex'),
      ]),
    ).rejects.toMatchObject({ code: 'ER_NO_REFERENCED_ROW_2' });
    await pool.execute('INSERT INTO browser_vm_construction_binding VALUES (?, ?, ?, ?, ?, ?)', [
      'pcjs',
      vmName,
      ...membership,
      key,
    ]);
    const identity = { emulatorType: 'pcjs' as const, vmName };
    const bound = await findOwnedVmBinding(pool, owner, identity);
    expect(bound?.constructionDigest).toBe(ibm.digest);
    expect(await findOwnedVmBinding(pool, randomUUID(), identity)).toBeUndefined();
    const rebound = await resolveSelection(pool, member, resolution, false, false, ibm.digest);
    expect(rebound.machine).toBeUndefined();
    expect(rebound.configuration.reasons).toEqual(['construction_runtime_unavailable']);
    const incorrect = await resolveSelection(pool, member, resolution, false, false, xt.digest);
    expect(incorrect.configuration.reasons).toContain('construction_definition_invalid');
    const vm = `/browser/vms/pcjs/${encodeURIComponent(vmName)}`;
    const launch = await client.get(`${vm}/launch`);
    expect(launch.statusCode, launch.body).toBe(503);
    expect(launch.json()).toMatchObject({ error: { code: 'construction_runtime_unavailable' } });
    expect(launch.headers['cache-control']).toBe('no-store');
    const legacyAsset = await client.get(`${vm}/runtime-assets/bios`);
    expect(legacyAsset.statusCode).toBe(503);
    expect((await anonymous.get(`${vm}/launch`)).statusCode).toBe(401);
    await expect(
      pool.execute('DELETE FROM browser_vm_construction_binding WHERE vm_name = ?', [vmName]),
    ).rejects.toThrow(/Delete the browser VM hardware binding instead/);
    await pool.execute('DELETE FROM browser_vm_hardware WHERE vm_name = ?', [vmName]);
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT * FROM browser_vm_construction_binding',
    );
    expect(rows).toEqual([]);
  } finally {
    await context?.close();
    await rm(old, { recursive: true, force: true });
  }
}, 30_000);

it('rolls back every write on import conflict and permits an exact retry after recovery', async () => {
  const database = await createTestDatabase();
  const pool = database.createPool();
  try {
    await migrate(database.options);
    const data = signed(fixture(ibm, xt));
    const failedDigest = [ibm.digest, xt.digest].sort().at(-1)!;
    await pool.query(`CREATE TRIGGER test_fail_construction BEFORE INSERT ON browser_machine_construction_definitions FOR EACH ROW
      BEGIN
        IF NEW.definition_digest = UNHEX('${failedDigest}') THEN
          SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Synthetic import interruption';
        END IF;
      END`);
    await expect(importConstructionPackage(pool, data)).rejects.toThrow(
      /Synthetic import interruption/,
    );
    for (const table of [
      'browser_machine_construction_imports',
      'browser_machine_construction_definitions',
      'browser_machine_construction_import_definitions',
      'browser_machine_construction_lifecycle',
    ]) {
      const [rows] = await pool.query<RowDataPacket[]>(`SELECT * FROM ${table}`);
      expect(rows, table).toEqual([]);
    }
    await pool.query('DROP TRIGGER test_fail_construction');
    expect(await importConstructionPackage(pool, data)).toMatchObject({ inserted: 2, recorded: 2 });
  } finally {
    await pool.end();
    await database.drop();
  }
}, 30_000);

const inventoryPath = process.env.EMUCAT_CONSTRUCTION_TEST_PACKAGE;
it.skipIf(!inventoryPath)(
  'imports and exactly retries the reproduced historical inventory on MariaDB',
  async () => {
    const database = await createTestDatabase();
    const pool = database.createPool();
    try {
      await migrate(database.options);
      const data = await verifyConstructionPackage(
        JSON.parse(await readFile(inventoryPath!, 'utf8')),
      );
      expect(data.inventory).toHaveLength(109);
      expect(await importConstructionPackage(pool, data)).toMatchObject({
        inserted: 88,
        recorded: 88,
        attached: 0,
      });
      expect(await importConstructionPackage(pool, data)).toMatchObject({
        inserted: 0,
        recorded: 0,
        attached: 0,
      });
      const [rows] = await pool.query<(RowDataPacket & { definitions: number })[]>(
        'SELECT COUNT(*) AS definitions FROM browser_machine_construction_definitions',
      );
      expect(rows[0]?.definitions).toBe(88);
      const [bindings] = await pool.query('SELECT * FROM browser_hardware_membership_construction');
      expect(bindings).toEqual([]);
    } finally {
      await pool.end();
      await database.drop();
    }
  },
  30_000,
);
