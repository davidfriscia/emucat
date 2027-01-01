import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  browserCreatorConfigurationsSchema,
  canonicalPcx86Json,
  constructionBrowserLaunchSchema,
  constructionQualificationBatchSchema,
  constructionQualificationReportSchema,
  pcx86Compare,
  pcx86ConstructionSchema,
  pcx86FontRoutes,
} from '@emucat/contracts';
import type { RowDataPacket } from 'mysql2/promise';
import { expect, it, vi } from 'vitest';
import { createSession } from '../src/auth/sessions.js';
import { authenticatePcx86CapabilityProfile } from '../src/browser-construction/capability-profile.js';
import {
  constructionPackageReport,
  reviewedConstructionPackage,
  verifyConstructionPackage,
  type ConstructionReview,
} from '../src/browser-construction/import-package.js';
import { importConstructionPackage } from '../src/browser-construction/import-store.js';
import { auditInventoryFirmware } from '../src/browser-construction/inventory-firmware-audit.js';
import { reconcileHistoricalInventory } from '../src/browser-construction/inventory-reconciliation.js';
import {
  exportInventorySnapshot,
  verifyInventorySnapshot,
} from '../src/browser-construction/inventory-snapshot.js';
import { gitPcx86Source } from '../src/browser-construction/source.js';
import { firmwareId, verifyHardwarePackage } from '../src/browser-library/hardware/package.js';
import { importHardwareLibrary } from '../src/browser-library/hardware/store.js';
import { verifyConstructionRuntime } from '../src/browser-workbench/construction-runtime.js';
import {
  findOwnedVmBinding,
  listCreatorConfigurations,
  resolveSelection,
} from '../src/browser-workbench/hardware-resolution.js';
import { loadMigrations, migrate } from '../src/db/migrate.js';
import { databaseReadiness } from '../src/readiness.js';
import { startBrowserApp, TestClient, type BrowserTestContext } from './browser-app.js';
import { b3PackagePath, populateAndUpgradeB3, startB3App } from './browser-b4-fixture.js';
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
const inventoryPath = process.env.EMUCAT_CONSTRUCTION_TEST_PACKAGE;
const campaign = {
  pcjs: process.env.EMUCAT_B5_PCJS_REPOSITORY,
  profile: process.env.EMUCAT_B5_PRODUCTION_PROFILE,
  profileDigest: process.env.EMUCAT_B5_PRODUCTION_PROFILE_SHA256,
  output: process.env.EMUCAT_B5_RECONCILE_OUTPUT,
};
const extensionPath = process.env.EMUCAT_CONSTRUCTION_EXTENSION_HARDWARE;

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

it('preserves populated B4 through the current schema and enforces immutable construction references', async () => {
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
    const snapshot = (beforeBinding = false) =>
      Promise.all([
        ...tables.map(
          async (table) =>
            (
              await pool.query(
                `SELECT t.*${beforeBinding && table === 'virtual_machines' ? ', NULL AS emulator_package_id, 0 AS local_restore_generation' : ''} FROM ${table} AS t`,
              )
            )[0],
        ),
        pool
          .query(
            `SELECT emulator_type, vm_name, execution_model, owner_user_id
             FROM browser_vms ORDER BY emulator_type, vm_name`,
          )
          .then(([rows]) => rows),
      ]);
    const before = await snapshot(true);
    const readiness = databaseReadiness(pool, migrations, () => undefined);
    expect(await readiness()).toEqual({ database: 'ok', migrations: 'failed' });
    expect((await migrate(database.options)).applied).toEqual([
      '0029_browser_machine_construction',
      '0030_browser_construction_qualification',
      '0031_browser_local_storage_identity',
      '0032_browser_server_media',
      '0033_browser_nvram',
      '0034_browser_software_filesystem',
      '0035_firmware_library',
      '0036_hardware_configuration',
      '0037_generated_browser_machines',
      '0038_firmware_vendor_reconciliation',
      '0039_nvram_definition_identity',
      '0040_generated_hardware_revisions',
      '0041_browser_vm_publication',
      '0042_emulator_packages',
      '0043_emulator_package_workflow',
      '0044_managed_86box_execution',
      '0045_native_version_clones',
      '0046_volatile_emulator_sessions',
      '0047_native_dry_runs',
      '0048_dry_run_completion',
      '0049_tested_workspace_clone',
      '0050_c1d_session_receipts',
      '0051_dry_run_version_migration',
      '0052_vm_notes_publication',
      '0053_vm_deletion_reservations',
      '0054_agent_archive_cache_cleanup',
      '0055_native_vm_deletion_progress',
      '0056_archived_86box_cfg',
    ]);
    expect(await snapshot()).toEqual(before);
    const storageIdentities = async () => {
      const [vms] = await pool.query<(RowDataPacket & { storage_id: string })[]>(
        'SELECT vm_name, storage_id FROM browser_vms ORDER BY vm_name',
      );
      const [namespace] = await pool.query<RowDataPacket[]>(
        'SELECT singleton, id FROM browser_storage_namespace',
      );
      return { vms, namespace };
    };
    const storage = await storageIdentities();
    const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
    expect(storage.vms).toHaveLength(2);
    for (const { storage_id } of storage.vms) expect(storage_id).toMatch(uuid);
    expect(new Set(storage.vms.map(({ storage_id }) => storage_id)).size).toBe(2);
    expect(storage.namespace).toEqual([{ singleton: 1, id: expect.stringMatching(uuid) }]);
    expect((await pool.query('SELECT * FROM browser_server_media'))[0]).toEqual([]);
    expect((await pool.query('SELECT * FROM browser_server_media_receipts'))[0]).toEqual([]);
    expect(await readiness()).toEqual({ database: 'ok', migrations: 'ok' });
    expect((await migrate(database.options)).applied).toEqual([]);
    expect(await storageIdentities()).toEqual(storage);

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
    const census = await exportInventorySnapshot(pool);
    expect(verifyInventorySnapshot(census)).toEqual(census);
    expect(census.tuples).toEqual([
      {
        tupleId: member.tupleId,
        profileId: member.profileId,
        evidenceSha256: historical.tupleEvidenceSha256,
        sourceRevision: ibm.source.revision,
        sourceRoot: ibm.source.root,
        qualification: 'experimental',
      },
    ]);
    expect(census.memberships).toEqual([{ ...member, state: 'published', attachedDigest: null }]);
    expect(census.firmware).toEqual(
      assets.map((asset, ordinal) =>
        expect.objectContaining({
          tupleId: member.tupleId,
          ordinal,
          assetId: asset.assetId,
          originalSha256: asset.originalSha256,
          decodedSha256: asset.decoded.sha256,
        }),
      ),
    );
    expect(() => verifyInventorySnapshot({ ...census, memberships: [] })).toThrow(
      /snapshot digest mismatch/,
    );
    const audit = await auditInventoryFirmware(census, old);
    expect(audit.uses.map(({ status }) => status)).toEqual(assets.map(() => 'verified'));
    const firstAsset = assets[0]!;
    const assetPath = join(originals, firstAsset.originalSha256);
    const original = await readFile(assetPath);
    await rm(assetPath);
    expect((await auditInventoryFirmware(census, old)).uses[0]?.status).toBe('missing');
    await writeFile(assetPath, Buffer.alloc(original.length));
    expect((await auditInventoryFirmware(census, old)).uses[0]?.status).toBe('integrity-failed');
    await writeFile(assetPath, original);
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
    expect((await exportInventorySnapshot(pool)).memberships).toEqual([
      { ...member, state: 'published', attachedDigest: ibm.digest },
    ]);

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
}, 60_000);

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
}, 60_000);

it.skipIf(!extensionPath)(
  'rehearses an incremental reviewed construction import without changing historical bindings',
  async () => {
    const { pcjs, profile, profileDigest, output } = campaign;
    const historical = process.env.EMUCAT_B5_QUALIFICATION_PACKAGE;
    const input = process.env.EMUCAT_CONSTRUCTION_EXTENSION_INVENTORY;
    if (!extensionPath || !historical || !input || !pcjs || !profile || !profileDigest || !output)
      throw new Error('Supply the private incremental and historical catalog inputs');
    const mediaRoot = await mkdtemp(join(tmpdir(), 'emucat-extension-media-'));
    let context: BrowserTestContext | undefined;
    try {
      context = await startB3App({});
      await populateAndUpgradeB3(context, mediaRoot);
      const { pool } = context;
      const old = await verifyConstructionPackage(JSON.parse(await readFile(historical, 'utf8')));
      await importConstructionPackage(pool, old, mediaRoot);
      const priorHardware = process.env.EMUCAT_CONSTRUCTION_PRIOR_HARDWARE;
      const priorReviewed = process.env.EMUCAT_CONSTRUCTION_PRIOR_REVIEWED;
      if (priorHardware || priorReviewed) {
        if (!priorHardware || !priorReviewed)
          throw new Error('Supply both prior extension packages');
        await importHardwareLibrary(
          pool,
          mediaRoot,
          verifyHardwarePackage(await readFile(priorHardware)),
        );
        await importConstructionPackage(
          pool,
          JSON.parse(await readFile(priorReviewed, 'utf8')),
          mediaRoot,
        );
      }
      const before = verifyInventorySnapshot(await exportInventorySnapshot(pool));
      const hardware = verifyHardwarePackage(await readFile(extensionPath));
      const inventory = await verifyConstructionPackage(JSON.parse(await readFile(input, 'utf8')));
      const capability = authenticatePcx86CapabilityProfile(
        JSON.parse(await readFile(profile, 'utf8')),
        profileDigest,
      );
      expect(hardware.preview.tuples).toBe(inventory.definitions.length);
      expect(await importHardwareLibrary(pool, mediaRoot, hardware)).toBe('imported');
      const snapshot = verifyInventorySnapshot(await exportInventorySnapshot(pool));
      const { report, reviewed } = await reconcileHistoricalInventory(
        inventory,
        hardware,
        snapshot,
        gitPcx86Source(pcjs, inventory.sourceRevision),
        capability,
      );
      const admitted = report.roots.filter(
        ({ runtimeAdmission }) => runtimeAdmission === 'admitted',
      );
      expect(admitted.length).toBeGreaterThan(0);
      expect(reviewed).toHaveLength(admitted.length);
      const proposal = await reviewedConstructionPackage(inventory, reviewed);
      expect(await importConstructionPackage(pool, proposal, mediaRoot)).toMatchObject({
        attached: admitted.length,
      });
      expect(await importHardwareLibrary(pool, mediaRoot, hardware)).toBe('already_imported');
      expect(await importConstructionPackage(pool, proposal, mediaRoot)).toMatchObject({
        attached: 0,
      });
      const after = verifyInventorySnapshot(await exportInventorySnapshot(pool));
      const oldTupleIds = new Set(before.tuples.map(({ tupleId }) => tupleId));
      expect(after.tuples.filter(({ tupleId }) => oldTupleIds.has(tupleId))).toEqual(before.tuples);
      expect(after.memberships.filter(({ tupleId }) => oldTupleIds.has(tupleId))).toEqual(
        before.memberships,
      );
      const runtimeArchive = process.env.EMUCAT_ABI3_PRODUCTION_ARCHIVE;
      const qualificationFiles = process.env.EMUCAT_DESKPRO_CREATOR_REVIEWS?.split(';');
      if (
        qualificationFiles &&
        (!runtimeArchive || !priorReviewed || qualificationFiles.length !== 3)
      )
        throw new Error(
          'Supply the B5c.2 runtime and all three reviewed DeskPro campaign packages',
        );
      if (priorReviewed && runtimeArchive) {
        const pin = JSON.parse(
          await readFile(
            new URL('../../../deploy/browser-construction-runtime-pin.json', import.meta.url),
            'utf8',
          ),
        );
        const constructionRuntime = await verifyConstructionRuntime(
          await readFile(runtimeArchive),
          pin,
          `https://runtime.example.test/${capability.sha256 === pin.profile.sha256 ? pin.archiveSha256 : 'invalid'}/runtime.html`,
          'https://app.example.test',
          'production',
        );
        const { items } = await listCreatorConfigurations(
          pool,
          { offset: 0, limit: 200, q: 'compaq/deskpro386' },
          {
            mediaRoot,
            constructionRuntime,
            dynamicRuntime: true,
            verifyFirmware: false,
            onFirmwareError: (error) => {
              throw error;
            },
          },
        );
        for (const definition of inventory.definitions) {
          const row = items.find(
            (item) => item.construction?.definitionDigest === definition.digest,
          );
          const group = row?.construction?.deskProStorageGroup;
          expect(group, definition.source.root).toBeTruthy();
          expect(row?.reasons).toContain('qualification_pending');
          const sizes = new Set(
            items
              .filter((item) => item.construction?.deskProStorageGroup === group)
              .flatMap(
                (item) => item.diskSlots[0]?.templates.map(({ driveType }) => driveType) ?? [],
              ),
          );
          expect([...sizes].sort(), definition.source.root).toEqual([1, 2, 5]);
          const expectedBays = definition.source.root.includes('fdc-a1200-b1440')
            ? [
                [360, 720, 1200],
                [360, 720, 1200, 1440],
              ]
            : definition.source.root.includes('fdc-a1440-b1200')
              ? [
                  [360, 720, 1200, 1440],
                  [360, 720, 1200],
                ]
              : [
                  [360, 720, 1200],
                  [360, 720, 1200],
                ];
          expect(
            row?.floppyBays.map(({ mediaKiB }) => mediaKiB),
            definition.source.root,
          ).toEqual(expectedBays);
        }
        if (qualificationFiles) {
          const app = await context.buildAnother({
            browserEmulationEnabled: true,
            browserLibraryMediaRoot: mediaRoot,
            browserConstructionRuntime: constructionRuntime,
          });
          const client = new TestClient(app);
          expect((await client.setup()).statusCode).toBe(201);
          const entries = [];
          for (const file of qualificationFiles) {
            const evidence = constructionQualificationBatchSchema.parse(
              JSON.parse(await readFile(file, 'utf8')),
            );
            const path = '/admin/browser-library/hardware/construction-qualification/batch';
            const result = await client.request({
              method: 'POST',
              url: `${path}/dry-run`,
              payload: evidence,
            });
            expect(result.statusCode, result.body).toBe(200);
            const plan = constructionQualificationReportSchema.parse(result.json());
            expect(plan.conflicts).toEqual([]);
            const published = await client.request({
              method: 'POST',
              url: `${path}/publish`,
              payload: {
                evidence,
                approveSha256: plan.packageSha256,
                revisionImpactSha256: plan.revisionImpactSha256,
              },
            });
            expect(published.statusCode, published.body).toBe(200);
            expect(constructionQualificationReportSchema.parse(published.json()).verified).toBe(
              true,
            );
            entries.push(
              ...evidence.entries.filter(({ diskTemplateId }) =>
                ['compaq-type-1', 'compaq-type-2', 'compaq-type-5'].includes(diskTemplateId ?? ''),
              ),
            );
          }
          const items = [];
          let offset: number | null = 0;
          while (offset !== null) {
            const result = await client.get(`/browser/configurations?offset=${offset}`);
            expect(result.statusCode, result.body).toBe(200);
            const page = browserCreatorConfigurationsSchema.parse(result.json());
            items.push(...page.items);
            offset = page.nextOffset;
          }
          expect(entries).toHaveLength(21);
          const recipeGroups = new Set();
          for (const {
            profileId,
            revision,
            tupleId,
            definitionDigest,
            diskTemplateId,
          } of entries) {
            const item = items.find(
              (item) =>
                item.profileId === profileId &&
                item.revision === revision &&
                item.tupleId === tupleId &&
                item.construction?.definitionDigest === definitionDigest,
            );
            expect(item, tupleId).toMatchObject({ qualification: 'validated', reasons: [] });
            expect(item?.construction?.deskProStorageGroup, tupleId).toBeTruthy();
            recipeGroups.add(item?.construction?.deskProStorageGroup);
            const disks = item?.diskSlots[0]?.templates;
            expect(
              disks?.map(({ id }) => id),
              tupleId,
            ).toEqual([diskTemplateId]);
            const vmName = `Creator matrix ${tupleId}`;
            const binding = { profileId, revision, tupleId };
            const result = await client.request({
              method: 'POST',
              url: '/browser/vms',
              payload: {
                emulatorType: 'pcjs',
                vmName,
                displayName: null,
                description: null,
                hardware: binding,
                constructionDigest: definitionDigest,
                diskTemplateId,
              },
            });
            expect(result.statusCode, result.body).toBe(201);
            const launch = await client.get(
              `/browser/vms/pcjs/${encodeURIComponent(vmName)}/launch`,
            );
            expect(launch.statusCode, launch.body).toBe(200);
            const descriptor = constructionBrowserLaunchSchema.parse(launch.json());
            expect(descriptor.binding).toEqual({ ...binding, definitionDigest });
            expect(descriptor.media.hardDisk?.slots[0]?.selected).toMatchObject({
              id: diskTemplateId,
              chs: disks?.[0]?.chs,
            });
          }
          expect(recipeGroups.size).toBe(7);
          await writeFile(join(output, 'deskpro-creator-inventory.json'), JSON.stringify(items), {
            flag: 'wx',
          });
        }
      }
      await writeFile(join(output, 'b5f3-crosswalk-report.json'), JSON.stringify(report), {
        flag: 'wx',
      });
      await writeFile(join(output, 'b5f3-reviewed.json'), JSON.stringify(proposal), { flag: 'wx' });
    } finally {
      await context?.close();
      await rm(mediaRoot, { recursive: true, force: true });
    }
  },
  120_000,
);

it.skipIf(!campaign.pcjs)(
  'reconciles and rehearses the exact historical B3 population against a consistent upgraded census',
  async () => {
    const { pcjs, profile, profileDigest, output } = campaign;
    if (!pcjs || !profile || !profileDigest || !output || !b3PackagePath || !inventoryPath)
      throw new Error('Supply the B5 reconciliation inputs and private output directory');
    const mediaRoot = await mkdtemp(join(tmpdir(), 'emucat-b5-b3-media-'));
    let context: BrowserTestContext | undefined;
    try {
      context = await startB3App({});
      await populateAndUpgradeB3(context, mediaRoot);
      const { pool } = context;
      const baseline = verifyHardwarePackage(await readFile(b3PackagePath));
      const inventory = await verifyConstructionPackage(
        JSON.parse(await readFile(inventoryPath, 'utf8')),
      );
      const source = gitPcx86Source(pcjs, baseline.preview.source.commit);
      const capability = authenticatePcx86CapabilityProfile(
        JSON.parse(await readFile(profile, 'utf8')),
        profileDigest,
      );
      const census = verifyInventorySnapshot(await exportInventorySnapshot(pool));
      expect(census.tuples).toHaveLength(130);
      expect(census.firmware.length).toBeGreaterThan(256);
      expect(census).toEqual(await exportInventorySnapshot(pool));
      const firmware = await auditInventoryFirmware(census, mediaRoot);
      const { report, reviewed } = await reconcileHistoricalInventory(
        inventory,
        baseline,
        census,
        source,
        capability,
      );
      expect(report.roots).toHaveLength(109);
      expect(report.configurations).toHaveLength(130);
      expect(report.roots.filter(({ digest }) => digest)).toHaveLength(88);
      expect(reviewed.length).toBeGreaterThan(0);
      expect(reviewed.every(({ attach }) => attach !== null)).toBe(true);
      const proposal = await reviewedConstructionPackage(inventory, reviewed);
      for (const [name, data] of Object.entries({ census, firmware, report, proposal }))
        await writeFile(join(output, `${name}.json`), JSON.stringify(data), {
          flag: 'wx',
          mode: 0o600,
        });
      if (process.env.EMUCAT_B5_INTERRUPT_IMPORT === '1') {
        const first = [...reviewed].sort((a, b) =>
          pcx86Compare(a.definitionDigest, b.definitionDigest),
        )[0]?.attach;
        const { database, host, port, user, password } = context.database.options;
        if (!first || !database || !/^emucat_test_[0-9a-f]{12}$/.test(database))
          throw new Error('Interruption requires a disposable populated database');
        const blocker = await pool.getConnection();
        try {
          await blocker.beginTransaction();
          await blocker.execute(
            `SELECT tuple_id FROM browser_hardware_revision_tuples
             WHERE profile_id = ? AND revision = ? AND tuple_id = ? FOR UPDATE`,
            [first.profileId, first.revision, first.tupleId],
          );
          const child = spawn(
            process.execPath,
            [
              '--import',
              'tsx',
              'src/browser-construction/import-cli.ts',
              '--expect',
              proposal.packageSha256,
            ],
            {
              env: {
                ...process.env,
                DB_HOST: String(host),
                DB_PORT: String(port),
                DB_NAME: database,
                DB_USER: String(user),
                DB_PASSWORD: String(password),
                BROWSER_MEDIA_PATH: mediaRoot,
              },
              stdio: ['pipe', 'ignore', 'pipe'],
            },
          );
          const exited = once(child, 'exit');
          let diagnostics = '';
          child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
            diagnostics = (diagnostics + chunk).slice(-400);
          });
          child.stdin?.on('error', (error) => {
            diagnostics = `${diagnostics} stdin: ${error.message}`.slice(-400);
          });
          child.stdin?.end(JSON.stringify(proposal));
          try {
            await vi.waitFor(
              async () => {
                expect(child.exitCode, diagnostics).toBeNull();
                const [waiting] = await pool.execute<RowDataPacket[]>(
                  `SELECT trx.trx_mysql_thread_id
                 FROM information_schema.INNODB_TRX trx
                 JOIN information_schema.PROCESSLIST p ON p.ID = trx.trx_mysql_thread_id
                 WHERE p.DB = ? AND trx.trx_state = 'LOCK WAIT' AND trx.trx_rows_modified > 0`,
                  [database],
                );
                expect(waiting).toHaveLength(1);
              },
              { timeout: 20_000, interval: 200 },
            );
            expect(child.kill('SIGKILL')).toBe(true);
            await exited;
          } finally {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
            await exited;
          }
        } finally {
          await blocker.rollback();
          blocker.release();
        }
        expect(await exportInventorySnapshot(pool)).toEqual(census);
        for (const table of [
          'browser_machine_construction_imports',
          'browser_machine_construction_definitions',
          'browser_machine_construction_import_definitions',
        ] as const) {
          const [counts] = await pool.query<(RowDataPacket & { total: number })[]>(
            `SELECT COUNT(*) AS total FROM ${table}`,
          );
          expect(counts[0]?.total).toBe(0);
        }
        await writeFile(
          join(output, 'interruption.json'),
          JSON.stringify({
            packageSha256: proposal.packageSha256,
            stage: 'transaction-lock-wait-after-writes',
            interrupted: true,
            censusUnchanged: true,
            constructionRows: 0,
          }),
          { flag: 'wx', mode: 0o600 },
        );
      }
      const imported = await importConstructionPackage(pool, proposal, mediaRoot);
      expect(imported).toMatchObject({ inserted: 88, attached: reviewed.length });
      expect(await importConstructionPackage(pool, proposal, mediaRoot)).toMatchObject({
        inserted: 0,
        attached: 0,
        recorded: 0,
      });
      const after = await exportInventorySnapshot(pool);
      expect(after.tuples).toEqual(census.tuples);
      expect(after.memberships.filter(({ attachedDigest }) => attachedDigest)).toHaveLength(
        reviewed.length,
      );
      expect(after.firmware).toEqual(census.firmware);
      expect(after.disks).toEqual(census.disks);
      await writeFile(join(output, 'import-result.json'), JSON.stringify(imported), {
        flag: 'wx',
        mode: 0o600,
      });
    } finally {
      await context?.close();
      await rm(mediaRoot, { recursive: true, force: true });
    }
  },
  240_000,
);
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
