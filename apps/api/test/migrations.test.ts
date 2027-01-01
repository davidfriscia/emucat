import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import mysql, { type Pool, type RowDataPacket } from 'mysql2/promise';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { databaseAgentAuthenticator, hashToken } from '../src/auth/agent-auth.js';
import { loadMigrations, migrate, migrationLockName, MigrationError } from '../src/db/migrate.js';
import { databaseReadiness } from '../src/readiness.js';
import { reserveMigration } from '../src/workspaces/version-migration.js';
import { BROWSER_FIXTURE_NAME, seedBrowserVm } from './browser-vm-fixture.js';
import { createTestDatabase, type TestDatabase } from './test-database.js';

const REQUIRED_TABLES = [
  'users',
  'user_sessions',
  'agents',
  'virtual_machines',
  'browser_vms',
  'browser_reference_bindings',
  'browser_machine_construction_definitions',
  'browser_vm_construction_binding',
  'vm_versions',
  'agent_vm_state',
  'vm_sessions',
  'vm_media',
  'repositories',
  'vm_media_suppressions',
  'tags',
  'vm_tags',
  'vm_version_tags',
  'vm_media_tags',
];

let database: TestDatabase;
let pool: Pool;
let repositoryId: string;

const hash = (character: string) => character.repeat(64);

beforeAll(async () => {
  database = await createTestDatabase();
  pool = database.createPool();
});

afterAll(async () => {
  await pool?.end();
  await database?.drop();
});

describe('migration runner', () => {
  it('reports pending migrations on a fresh database', async () => {
    const readiness = databaseReadiness(pool, await loadMigrations(), () => undefined);
    await expect(readiness()).resolves.toEqual({ database: 'ok', migrations: 'failed' });
  });

  it('applies all migrations to a fresh database', async () => {
    const all = (await loadMigrations()).map((migration) => migration.version);
    const result = await migrate(database.options);
    expect(result.applied).toEqual(all);
    expect(result.alreadyApplied).toEqual([]);
  });

  it('creates every table in the schema', async () => {
    const [rows] = await pool.query<RowDataPacket[]>(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'",
    );
    expect(rows.map((row) => row.name)).toEqual(expect.arrayContaining(REQUIRED_TABLES));
  });

  it('does not seed any users or credentials', async () => {
    for (const table of ['users', 'user_sessions', 'agents']) {
      const [rows] = await pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS count FROM ${table}`);
      expect(Number(rows[0]?.count), table).toBe(0);
    }
  });

  it('does nothing on a second run', async () => {
    const result = await migrate(database.options);
    expect(result.applied).toEqual([]);
    expect(result.alreadyApplied).toHaveLength((await loadMigrations()).length);
  });

  it('makes readiness pass once applied', async () => {
    const readiness = databaseReadiness(pool, await loadMigrations(), () => undefined);
    await expect(readiness()).resolves.toEqual({ database: 'ok', migrations: 'ok' });
  });

  describe('with a scratch database', () => {
    let scratch: TestDatabase;
    let directory: string;

    beforeEach(async () => {
      scratch = await createTestDatabase();
      directory = await mkdtemp(join(tmpdir(), 'emucat-migrations-'));
      return async () => {
        await scratch.drop();
        await rm(directory, { recursive: true, force: true });
      };
    });

    it('refuses a migration that changed after being applied', async () => {
      const file = join(directory, '0001_a.sql');
      await writeFile(file, 'CREATE TABLE a (id INT);');
      await migrate(scratch.options, directory);
      await writeFile(file, 'CREATE TABLE b (id INT);');
      await expect(migrate(scratch.options, directory)).rejects.toThrow(/changed after/);
    });

    it('upgrades a populated C1c schema without rewriting existing package bindings or clone receipts', async () => {
      for (const migration of (await loadMigrations()).filter(({ version }) => version < '0045')) {
        await writeFile(join(directory, `${migration.version}.sql`), migration.sql);
      }
      expect((await migrate(scratch.options, directory)).applied.at(-1)).toBe(
        '0044_managed_86box_execution',
      );
      const db = scratch.createPool();
      try {
        await db.query(
          "INSERT INTO repositories (id, name, kind) VALUES (UUID(), 'Fixture repository', 'sftp')",
        );
        await db.query(
          `INSERT INTO emulator_packages
             (package_id, emulator_version, repository_id, variant, archive_sha256,
              archive_size_bytes, expanded_size_bytes, file_count, state, verification, verified_at)
           SELECT REPEAT('a', 64), '4.2.1', id, 'Fixture', REPEAT('b', 64),
                  100, 200, 2, 'ready', 'verified', UTC_TIMESTAMP(3) FROM repositories`,
        );
        await db.query(
          `INSERT INTO virtual_machines (emulator_type, vm_name, emulator_package_id)
           VALUES ('86box', 'C1c source', REPEAT('a', 64)), ('86box', 'C1c clone', REPEAT('a', 64))`,
        );
        await db.query(
          `INSERT INTO registration_operations
             (id, repository_id, request_id, emulator_type, vm_name, mode, state, version_id, archive_key,
              clone_source_vm_name, clone_source_version_id, clone_source_archive_key,
              clone_source_archive_sha256, clone_source_archive_size_bytes, emulator_package_id)
           SELECT UUID(), id, UUID(), '86box', 'C1c clone', 'clone', 'queued', UUID(), 'clone.zip',
                  'C1c source', UUID(), 'source.zip', REPEAT('c', 64), 42, REPEAT('a', 64)
           FROM repositories`,
        );
        const vms = 'SELECT vm_name, emulator_package_id FROM virtual_machines ORDER BY vm_name';
        const receipt =
          'SELECT id, request_id, emulator_package_id, clone_source_version_id FROM registration_operations';
        const before = await Promise.all([db.query(vms), db.query(receipt)]);
        expect((await migrate(scratch.options)).applied).toEqual([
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
        const after = await Promise.all([db.query(vms), db.query(receipt)]);
        expect(after.map(([results]) => results)).toEqual(before.map(([results]) => results));
        expect(
          (await db.query('SELECT clone_to_emulator_version FROM registration_operations'))[0],
        ).toEqual([{ clone_to_emulator_version: 0 }]);
        await expect(
          db.query(
            'UPDATE registration_operations SET emulator_package_id = NULL, clone_to_emulator_version = TRUE',
          ),
        ).rejects.toThrow('ck_clone_to_emulator_version');
      } finally {
        await db.end();
      }
    });

    it('upgrades populated 0050 data without reclassifying existing Dry Runs or dropping receipts', async () => {
      for (const migration of (await loadMigrations()).filter(({ version }) => version < '0051')) {
        await writeFile(join(directory, `${migration.version}.sql`), migration.sql);
      }
      expect((await migrate(scratch.options, directory)).applied.at(-1)).toBe(
        '0050_c1d_session_receipts',
      );
      const db = scratch.createPool();
      const [repository, agent, master, snapshot, workspace, session, media] = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ] as const;
      try {
        await db.execute(
          "INSERT INTO repositories (id,name,kind) VALUES (?, '0050 fixture', 'sftp')",
          [repository],
        );
        await db.execute(
          "INSERT INTO agents (id,name,platform,architecture) VALUES (?, '0050 fixture', 'windows', 'x86_64')",
          [agent],
        );
        for (const [packageId, variant] of [
          [hash('a'), 'Original'],
          [hash('b'), 'Tested'],
        ] as const) {
          await db.execute(
            `INSERT INTO emulator_packages
              (package_id,emulator_version,repository_id,variant,archive_sha256,archive_size_bytes,
               expanded_size_bytes,file_count,state,verification,verified_at)
             VALUES (?, '4.2.1', ?, ?, ?, 100, 200, 2, 'ready', 'verified', UTC_TIMESTAMP(3))`,
            [packageId, repository, variant, hash('c')],
          );
        }
        await db.execute(
          `INSERT INTO virtual_machines (emulator_type,vm_name,emulator_package_id)
           VALUES ('86box','Managed',?),('86box','Unbound',NULL)`,
          [hash('a')],
        );
        for (const [id, kind, parent, snapshotName] of [
          [master, 'master', null, null],
          [snapshot, 'snapshot', master, 'Historical'],
        ] as const) {
          await db.execute(
            `INSERT INTO vm_versions (id,emulator_type,vm_name,kind,parent_version_id,snapshot_name,
               repository_id,archive_key,archive_sha256,archive_size_bytes)
             VALUES (?,'86box','Managed',?,?,?,?,?,?,1)`,
            [id, kind, parent, snapshotName, repository, `${id}.zip`, hash('d')],
          );
        }
        await db.execute(
          `INSERT INTO vm_workspaces (id,agent_id,emulator_type,vm_name,base_version_id,source_version_id,
             purpose,state,dry_run_package_id,dry_run_source_package_id,dry_run_archive_sha256)
           VALUES (?,?,'86box','Managed',?,?,'dry_run','held',?,?,?)`,
          [workspace, agent, snapshot, snapshot, hash('b'), hash('a'), hash('d')],
        );
        await db.execute(
          `INSERT INTO vm_sessions (id,agent_id,emulator_type,vm_name,source_version_id,workspace_id,
             execution_state,mode,dry_run,emulator_package_id,package_placement,package_transport)
           VALUES (?,?,'86box','Managed',?,?,'unknown','remote_volatile',TRUE,?,'temporary','sftp')`,
          [session, agent, snapshot, workspace, hash('b')],
        );
        await db.execute('UPDATE vm_workspaces SET session_id = ? WHERE id = ?', [
          session,
          workspace,
        ]);
        await db.execute(
          `INSERT INTO vm_media (id,emulator_type,vm_name,original_filename,original_sha256,
             original_size_bytes,jpeg_key,thumbnail_key,width_px,height_px,is_main)
           VALUES (?,'86box','Managed','fixture.png',?,1,'fixture/full.jpg','fixture/thumb.jpg',64,48,TRUE)`,
          [media, hash('e')],
        );
        const selections = [
          'SELECT vm_name,emulator_package_id FROM virtual_machines ORDER BY vm_name',
          'SELECT id,archive_key,parent_version_id,archive_sha256 FROM vm_versions ORDER BY id',
          'SELECT id,state,session_id,dry_run_archive_sha256 FROM vm_workspaces',
          'SELECT id,execution_state,package_placement,package_transport FROM vm_sessions',
          'SELECT id,original_filename,is_main,jpeg_key FROM vm_media',
        ];
        const inspect = () =>
          Promise.all(selections.map(async (query) => (await db.query(query))[0]));
        const before = await inspect();
        expect((await migrate(scratch.options)).applied).toEqual([
          '0051_dry_run_version_migration',
          '0052_vm_notes_publication',
          '0053_vm_deletion_reservations',
          '0054_agent_archive_cache_cleanup',
          '0055_native_vm_deletion_progress',
          '0056_archived_86box_cfg',
        ]);
        expect(await inspect()).toEqual(before);
        expect(
          (await db.query('SELECT dry_run_master_id,dry_run_migration FROM vm_workspaces'))[0],
        ).toEqual([{ dry_run_master_id: null, dry_run_migration: null }]);
        await expect(
          db.execute("UPDATE virtual_machines SET emulator_package_id=? WHERE vm_name='Managed'", [
            hash('b'),
          ]),
        ).rejects.toThrow('binding is immutable');
        await expect(
          db.execute(
            "UPDATE virtual_machines SET local_restore_generation=1 WHERE vm_name='Managed'",
          ),
        ).rejects.toThrow('binding is immutable');
        const administrator = randomUUID();
        await db.execute(
          `INSERT INTO users (id,username,display_name,role,password_hash)
           VALUES (?,'migration-admin','Migration admin','admin','fixture')`,
          [administrator],
        );
        await db.execute('INSERT INTO agent_repositories (agent_id,repository_id) VALUES (?,?)', [
          agent,
          repository,
        ]);
        await db.execute(
          `UPDATE vm_sessions SET execution_state='exited', started_at=UTC_TIMESTAMP(3),
             ended_at=UTC_TIMESTAMP(3) WHERE id=?`,
          [session],
        );
        await db.execute(
          'UPDATE vm_workspaces SET requested_by_user_id=?, dry_run_master_id=? WHERE id=?',
          [administrator, snapshot, workspace],
        );
        const request = randomUUID();
        await expect(
          reserveMigration(db, workspace!, request, 'change', administrator, () => true),
        ).rejects.toMatchObject({ code: 'dry_run_source_changed' });
        await db.execute('UPDATE vm_workspaces SET dry_run_master_id=? WHERE id=?', [
          master,
          workspace,
        ]);
        const fixture = await db.getConnection();
        try {
          await fixture.beginTransaction();
          await fixture.execute(
            `UPDATE vm_workspaces SET state='publish_failed', dry_run_completion_id=?,
               dry_run_migration='change' WHERE id=?`,
            [randomUUID(), workspace],
          );
          await expect(
            fixture.execute('UPDATE vm_workspaces SET abandoned_at=UTC_TIMESTAMP(3) WHERE id=?', [
              workspace,
            ]),
          ).rejects.toThrow('ck_workspace_dry_run_migration');
          await fixture.execute(
            `UPDATE vm_workspaces SET state='discarding', abandoned_at=UTC_TIMESTAMP(3)
             WHERE id=?`,
            [workspace],
          );
        } finally {
          await fixture.rollback();
          fixture.release();
        }
        await expect(
          reserveMigration(db, workspace!, request, 'change', administrator, () => true),
        ).resolves.toBeNull();
        expect(
          (
            await db.query(
              "SELECT emulator_package_id,local_restore_generation FROM virtual_machines WHERE vm_name='Managed'",
            )
          )[0],
        ).toEqual([{ emulator_package_id: hash('b'), local_restore_generation: 0 }]);
        expect((await db.query(selections[1]!))[0]).toEqual(before[1]);
      } finally {
        await db.end();
      }
    });

    it('does not opt existing 0051 VMs into notes publication', async () => {
      for (const { version, sql } of await loadMigrations()) {
        if (version < '0052') await writeFile(join(directory, `${version}.sql`), sql);
      }
      expect((await migrate(scratch.options, directory)).applied.at(-1)).toBe(
        '0051_dry_run_version_migration',
      );
      const db = scratch.createPool();
      try {
        await db.execute(
          `INSERT INTO virtual_machines (emulator_type, vm_name, visibility)
           VALUES ('86box', 'Previously public', 'public'), ('qemu', 'Previously private', 'private')`,
        );
        expect((await migrate(scratch.options)).applied).toEqual([
          '0052_vm_notes_publication',
          '0053_vm_deletion_reservations',
          '0054_agent_archive_cache_cleanup',
          '0055_native_vm_deletion_progress',
          '0056_archived_86box_cfg',
        ]);
        expect((await db.query('SELECT * FROM public_vm_notes'))[0]).toEqual([]);
        expect(
          (await db.query('SELECT vm_name, visibility FROM virtual_machines ORDER BY vm_name'))[0],
        ).toEqual([
          { vm_name: 'Previously private', visibility: 'private' },
          { vm_name: 'Previously public', visibility: 'public' },
        ]);
      } finally {
        await db.end();
      }
    });

    it('backfills exact obsolete and unfinished whole-VM cache tasks from 0053', async () => {
      for (const { version, sql } of await loadMigrations()) {
        if (version < '0054') await writeFile(join(directory, `${version}.sql`), sql);
      }
      expect((await migrate(scratch.options, directory)).applied.at(-1)).toBe(
        '0053_vm_deletion_reservations',
      );
      const db = scratch.createPool();
      try {
        const agent = randomUUID();
        const repository = randomUUID();
        const reservation = randomUUID();
        const active = randomUUID();
        const tombstone = randomUUID();
        const pending = randomUUID();
        await db.execute(
          `INSERT INTO agents (id, name, platform, architecture, paired_at)
           VALUES (?, 'Prior holder', 'windows', 'x86_64', UTC_TIMESTAMP(3)),
                  (UUID(), 'Never paired', 'windows', 'x86_64', NULL)`,
          [agent],
        );
        await db.execute("INSERT INTO repositories (id,name,kind) VALUES (?, 'Fixture', 'sftp')", [
          repository,
        ]);
        await db.execute(
          `INSERT INTO virtual_machines (emulator_type,vm_name)
           VALUES ('qemu','Still active'), ('qemu','Pending')`,
        );
        for (const [id, name, kind, parent] of [
          [active, 'Still active', 'master', null],
          [tombstone, 'Still active', 'snapshot', active],
          [pending, 'Pending', 'master', null],
        ] as const) {
          await db.execute(
            `INSERT INTO vm_versions (id,emulator_type,vm_name,kind,parent_version_id,snapshot_name,
               repository_id,archive_key,archive_sha256,archive_size_bytes)
             VALUES (?,'qemu',?,?,?,?,?,?,?,1)`,
            [
              id,
              name,
              kind,
              parent,
              parent ? 'Historical' : null,
              repository,
              `${id}.zip`,
              hash('f'),
            ],
          );
        }
        await db.execute(
          `INSERT INTO vm_version_deletions
             (version_id, emulator_type, vm_name, request_id, repository_id, archive_key,
              archive_sha256, archive_size_bytes)
           SELECT id, emulator_type, vm_name, UUID(), repository_id, archive_key,
                  archive_sha256, archive_size_bytes FROM vm_versions WHERE id = ?`,
          [tombstone],
        );
        await db.execute(
          `INSERT INTO vm_deletion_reservations (id, request_id, emulator_type, vm_name, manifest)
           VALUES (?, UUID(), 'qemu', 'Pending', '{}')`,
          [reservation],
        );
        expect((await migrate(scratch.options)).applied).toEqual([
          '0054_agent_archive_cache_cleanup',
          '0055_native_vm_deletion_progress',
          '0056_archived_86box_cfg',
        ]);
        const [tasks] = await db.query<RowDataPacket[]>(
          `SELECT agent_id, version_id, archive_sha256, reservation_id
           FROM agent_archive_cache_cleanup`,
        );
        expect(tasks).toHaveLength(2);
        expect(tasks).toEqual(
          expect.arrayContaining([
            {
              agent_id: agent,
              version_id: tombstone,
              archive_sha256: hash('f'),
              reservation_id: null,
            },
            {
              agent_id: agent,
              version_id: pending,
              archive_sha256: hash('f'),
              reservation_id: reservation,
            },
          ]),
        );
      } finally {
        await db.end();
      }
    });

    it('makes a stalled 0054 ZIP deletion immediately eligible without rewriting its receipts', async () => {
      for (const { version, sql } of await loadMigrations()) {
        if (version < '0055') await writeFile(join(directory, `${version}.sql`), sql);
      }
      expect((await migrate(scratch.options, directory)).applied.at(-1)).toBe(
        '0054_agent_archive_cache_cleanup',
      );
      const db = scratch.createPool();
      try {
        const zip = randomUUID();
        const vbox = randomUUID();
        await db.execute(
          `INSERT INTO vm_deletion_reservations
           (id, request_id, emulator_type, vm_name, manifest, state, last_error_code,
            next_retry_at, server_media_cleaned_at)
           VALUES (?, UUID(), '86box', 'Pending ZIP', '{}', 'deleting',
                     'old_delay', UTC_TIMESTAMP(3) + INTERVAL 1 HOUR, UTC_TIMESTAMP(3)),
                  (?, UUID(), 'virtualbox', 'Pending OVA', '{}', 'reserved',
                     'unchanged', UTC_TIMESTAMP(3) + INTERVAL 1 HOUR, NULL)`,
          [zip, vbox],
        );
        expect((await migrate(scratch.options)).applied).toEqual([
          '0055_native_vm_deletion_progress',
          '0056_archived_86box_cfg',
        ]);
        const [rows] = await db.execute<RowDataPacket[]>(
          `SELECT state, last_error_code, next_retry_at, server_media_cleaned_at, repository_dirs_cleaned_at
           FROM vm_deletion_reservations ORDER BY emulator_type`,
        );
        expect(rows).toEqual([
          {
            state: 'deleting',
            last_error_code: null,
            next_retry_at: null,
            server_media_cleaned_at: expect.any(Date),
            repository_dirs_cleaned_at: null,
          },
          {
            state: 'reserved',
            last_error_code: 'unchanged',
            next_retry_at: expect.any(Date),
            server_media_cleaned_at: null,
            repository_dirs_cleaned_at: null,
          },
        ]);
      } finally {
        await db.end();
      }
    });

    it('refuses to replay 0029 after interrupted DDL and keeps readiness failed', async () => {
      const migrations = await loadMigrations();
      const construction = migrations.find(
        ({ version }) => version === '0029_browser_machine_construction',
      );
      if (!construction) throw new Error('Expected construction migration');
      for (const migration of migrations.filter(({ version }) => version < construction.version))
        await writeFile(join(directory, `${migration.version}.sql`), migration.sql);
      await migrate(scratch.options, directory);
      const db = scratch.createPool();
      try {
        await db.execute('INSERT INTO schema_migrations (version, checksum) VALUES (?, ?)', [
          construction.version,
          construction.checksum,
        ]);
        await db.query(construction.sql.split(';', 1)[0]!);
        await expect(migrate(scratch.options)).rejects.toThrow(/did not finish|failed|incomplete/i);
        const readiness = databaseReadiness(db, migrations, () => undefined);
        await expect(readiness()).resolves.toEqual({ database: 'ok', migrations: 'failed' });
      } finally {
        await db.end();
      }
    });

    it('upgrades populated 0021 data without changing native keys, rows or relationships', async () => {
      const migrations = (await loadMigrations()).filter(({ version }) => version < '0023');
      for (const migration of migrations.filter(({ version }) => version < '0022')) {
        await writeFile(join(directory, `${migration.version}.sql`), migration.sql);
      }
      expect((await migrate(scratch.options, directory)).applied.at(-1)).toBe(
        '0021_server_repository_access',
      );
      const db = scratch.createPool();
      try {
        await db.query(
          "INSERT INTO users (id, username, display_name, password_hash, role) VALUES (UUID(), 'b1-owner', 'B1 Owner', 'not-a-credential', 'user')",
        );
        await db.query(
          "INSERT INTO agents (id, owner_user_id, name) SELECT UUID(), id, 'Fixture agent' FROM users",
        );
        await db.query(
          "INSERT INTO repositories (id, name, kind) VALUES (UUID(), 'Fixture repository', 'sftp')",
        );
        await db.query(`INSERT INTO virtual_machines
          (emulator_type, vm_name, display_name, description, visibility, registered_by_user_id, discovered_by_agent_id)
          SELECT 'qemu', 'Win98', 'Windows 98', 'Native fixture', 'public', users.id, agents.id FROM users CROSS JOIN agents`);
        await db.query(
          "INSERT INTO virtual_machines (emulator_type, vm_name) VALUES ('86box', 'Win98'), ('virtualbox', 'Win98')",
        );
        await db.query(`INSERT INTO vm_versions
          (id, emulator_type, vm_name, kind, repository_id, archive_key, archive_sha256, archive_size_bytes, created_by_agent_id)
          SELECT UUID(), 'qemu', 'Win98', 'master', repositories.id, 'fixture.zip', REPEAT('a', 64), 42, agents.id
          FROM repositories CROSS JOIN agents`);
        await db.query(`INSERT INTO agent_vm_state (agent_id, emulator_type, vm_name, local_source_version_id)
          SELECT agents.id, vm_versions.emulator_type, vm_versions.vm_name, vm_versions.id FROM agents CROSS JOIN vm_versions`);
        await db.query(`INSERT INTO vm_media
          (id, emulator_type, vm_name, is_main, original_filename, original_sha256, original_size_bytes, jpeg_key, thumbnail_key,
           width_px, height_px, sort_order, uploaded_by_agent_id)
          SELECT UUID(), 'qemu', 'Win98', TRUE, 'fixture.png', REPEAT('b', 64), 5, 'full', 'thumb', 640, 480, 3, agents.id FROM agents`);
        const nativeColumns =
          'emulator_type, vm_name, display_name, description, visibility, registered_by_user_id, discovered_by_agent_id, created_at, updated_at';
        const populateSnapshot = async () => {
          const tables = [
            `SELECT ${nativeColumns} FROM virtual_machines ORDER BY emulator_type, vm_name`,
            'SELECT * FROM vm_versions',
            'SELECT * FROM vm_media',
            'SELECT * FROM agents',
            'SELECT * FROM repositories',
            'SELECT * FROM agent_vm_state',
            'SELECT * FROM public_catalog_card_media',
            `SELECT TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
             FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL
               AND TABLE_NAME <> 'browser_vms' ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION`,
          ];
          return Promise.all(tables.map(async (sql) => (await db.query(sql))[0]));
        };
        const before = await populateSnapshot();
        const browserMigration = migrations.find(({ version }) => version.startsWith('0022_'));
        if (!browserMigration) throw new Error('Missing B1 migration');
        await writeFile(join(directory, `${browserMigration.version}.sql`), browserMigration.sql);
        expect((await migrate(scratch.options, directory)).applied).toEqual([
          '0022_browser_vm_foundation',
        ]);
        expect(await populateSnapshot()).toEqual(before);
        expect(
          (await db.query('SELECT DISTINCT execution_model FROM virtual_machines'))[0],
        ).toEqual([{ execution_model: 'native' }]);
        await expect(
          db.query(
            "INSERT INTO virtual_machines (emulator_type, vm_name) VALUES ('qemu', 'wiN98')",
          ),
        ).rejects.toThrow(/Duplicate/);
        await expect(
          db.query(
            "INSERT INTO virtual_machines (emulator_type, vm_name) VALUES ('pcjs', 'Invalid')",
          ),
        ).rejects.toThrow(/engine_model/);
        await expect(
          db.query(
            "INSERT INTO virtual_machines (emulator_type, vm_name, execution_model) VALUES ('qemu', 'Invalid', 'browser')",
          ),
        ).rejects.toThrow(/engine_model/);
        await expect(
          db.query(
            "INSERT INTO virtual_machines (emulator_type, vm_name, execution_model, visibility) VALUES ('pcjs', 'Invalid', 'browser', 'public')",
          ),
        ).rejects.toThrow(/engine_model/);
        const [[owner]] = await db.query<RowDataPacket[]>('SELECT id FROM users');
        const ownerId = String(owner?.id);
        await expect(
          db.query("INSERT INTO browser_vms VALUES ('qemu', 'Win98', 'browser', ?)", [ownerId]),
        ).rejects.toThrow(/fk_browser_vms_identity/);
        await expect(
          db.query("INSERT INTO browser_vms VALUES ('qemu', 'Win98', 'native', ?)", [ownerId]),
        ).rejects.toThrow(/ck_browser_vms_model/);
        await expect(seedBrowserVm(db, randomUUID())).rejects.toThrow(/fk_browser_vms_owner/);
        await seedBrowserVm(db, ownerId);
        await expect(db.query('DELETE FROM users WHERE id = ?', [ownerId])).rejects.toThrow(
          /fk_browser_vms_owner/,
        );
        await expect(
          db.query(
            "INSERT INTO browser_vms (emulator_type, vm_name, owner_user_id) VALUES ('pcjs', LOWER(?), ?)",
            [BROWSER_FIXTURE_NAME, ownerId],
          ),
        ).rejects.toThrow(/Duplicate/);
        await expect(
          db.query(
            `INSERT INTO vm_versions
          (id, emulator_type, vm_name, kind, repository_id, archive_key, archive_sha256, archive_size_bytes)
          SELECT UUID(), 'pcjs', ?, 'master', id, 'invalid.zip', REPEAT('a', 64), 1 FROM repositories`,
            [BROWSER_FIXTURE_NAME],
          ),
        ).rejects.toThrow(/ck_vm_versions_native/);
        await expect(
          db.query(
            "INSERT INTO agent_vm_state (agent_id, emulator_type, vm_name) SELECT id, 'pcjs', ? FROM agents",
            [BROWSER_FIXTURE_NAME],
          ),
        ).rejects.toThrow(/ck_agent_vm_state_native/);
        await expect(
          db.query(
            "INSERT INTO vm_sessions (id, emulator_type, vm_name) VALUES (UUID(), 'pcjs', ?)",
            [BROWSER_FIXTURE_NAME],
          ),
        ).rejects.toThrow(/ck_vm_sessions_native/);
        const readinessErrors: unknown[] = [];
        const readiness = databaseReadiness(db, migrations, (error) => readinessErrors.push(error));
        expect(await readiness()).toEqual({ database: 'ok', migrations: 'ok' });
        await db.query(
          "INSERT INTO virtual_machines (emulator_type, vm_name, execution_model) VALUES ('pcjs', 'Orphan', 'browser')",
        );
        expect(await readiness()).toEqual({ database: 'ok', migrations: 'failed' });
        expect(readinessErrors).toEqual([
          expect.objectContaining({ message: 'Browser VM without its ownership subtype' }),
        ]);
        expect((await migrate(scratch.options, directory)).applied).toEqual([]);
      } finally {
        await db.end();
      }
    });

    it('upgrades B1 without changing the reference VM, assigning ownership or seeding its assets', async () => {
      for (const migration of (await loadMigrations()).filter(({ version }) => version < '0023')) {
        await writeFile(join(directory, `${migration.version}.sql`), migration.sql);
      }
      expect((await migrate(scratch.options, directory)).applied.at(-1)).toBe(
        '0022_browser_vm_foundation',
      );
      const db = scratch.createPool();
      try {
        const owner = randomUUID();
        await db.execute(
          "INSERT INTO users (id, username, display_name, role, password_hash) VALUES (?, 'owner', 'Owner', 'user', 'synthetic')",
          [owner],
        );
        await seedBrowserVm(db, owner);
        const vmSnapshot = (beforeBinding = false) =>
          Promise.all([
            db.query(
              'SELECT emulator_type, vm_name, execution_model, owner_user_id FROM browser_vms',
            ),
            db.query(
              `SELECT v.*${beforeBinding ? ', NULL AS emulator_package_id, 0 AS local_restore_generation' : ''} FROM virtual_machines AS v`,
            ),
          ]).then((queries) => queries.map(([rows]) => rows));
        const before = await vmSnapshot(true);
        expect((await migrate(scratch.options)).applied).toEqual([
          '0023_browser_reference_workbench',
          '0024_browser_reference_optional_declaration',
          '0025_browser_hardware_library',
          '0026_browser_software_library',
          '0027_browser_vm_hardware_binding',
          '0028_browser_hardware_qualification_reviews',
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
        expect(await vmSnapshot()).toEqual(before);
        const [identity] = await db.query(
          'SELECT storage_id AS vmId, id AS deploymentId FROM browser_vms CROSS JOIN browser_storage_namespace',
        );
        expect(identity).toEqual([
          {
            vmId: expect.stringMatching(/^[0-9a-f-]{36}$/),
            deploymentId: expect.stringMatching(/^[0-9a-f-]{36}$/),
          },
        ]);
        expect((await migrate(scratch.options)).applied).toEqual([]);
        expect(
          (
            await db.query(
              'SELECT storage_id AS vmId, id AS deploymentId FROM browser_vms CROSS JOIN browser_storage_namespace',
            )
          )[0],
        ).toEqual(identity);
        expect((await db.query('SELECT * FROM browser_reference_bindings'))[0]).toEqual([]);
      } finally {
        await db.end();
      }
    });

    it('preserves historical declarations on upgrade and accepts a binding without one', async () => {
      for (const migration of (await loadMigrations()).filter(({ version }) => version < '0024')) {
        await writeFile(join(directory, `${migration.version}.sql`), migration.sql);
      }
      await migrate(scratch.options, directory);
      const db = scratch.createPool();
      try {
        const owner = randomUUID();
        await db.execute(
          "INSERT INTO users (id, username, display_name, role, password_hash) VALUES (?, 'owner', 'Owner', 'user', 'synthetic')",
          [owner],
        );
        await seedBrowserVm(db, owner);
        const insert = `INSERT INTO browser_reference_bindings
          (emulator_type, vm_name, package_sha256, bios_sha256, cga_sha256, install_sha256, rights_reference)
          VALUES ('pcjs', ?, ?, ?, ?, ?, ?)`;
        const binding = [BROWSER_FIXTURE_NAME, hash('a'), hash('b'), hash('c'), hash('d')];
        await db.execute(insert, [...binding, 'Historical declaration']);
        const snapshot = async (beforeBinding = false) =>
          Promise.all(
            [
              'SELECT * FROM browser_reference_bindings',
              'SELECT emulator_type, vm_name, execution_model, owner_user_id FROM browser_vms',
              `SELECT v.*${beforeBinding ? ', NULL AS emulator_package_id, 0 AS local_restore_generation' : ''} FROM virtual_machines AS v`,
            ].map(async (statement) => (await db.query(statement))[0]),
          );
        const before = await snapshot(true);
        expect((await migrate(scratch.options)).applied).toEqual([
          '0024_browser_reference_optional_declaration',
          '0025_browser_hardware_library',
          '0026_browser_software_library',
          '0027_browser_vm_hardware_binding',
          '0028_browser_hardware_qualification_reviews',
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
        await db.execute('DELETE FROM browser_reference_bindings WHERE vm_name = ?', [
          BROWSER_FIXTURE_NAME,
        ]);
        await db.execute(insert, [...binding, null]);
        expect(
          (await db.query('SELECT rights_reference FROM browser_reference_bindings'))[0],
        ).toEqual([{ rights_reference: null }]);
      } finally {
        await db.end();
      }
    });

    it('resets only the legacy Software Library once and preserves independent cloned-media provenance', async () => {
      for (const migration of (await loadMigrations()).filter(({ version }) => version < '0034')) {
        await writeFile(join(directory, `${migration.version}.sql`), migration.sql);
      }
      expect((await migrate(scratch.options, directory)).applied.at(-1)).toBe('0033_browser_nvram');
      const db = scratch.createPool();
      try {
        const owner = randomUUID();
        const identity = hash('a');
        await db.execute(
          "INSERT INTO users (id, username, display_name, role, password_hash) VALUES (?, 'owner', 'Owner', 'user', 'synthetic')",
          [owner],
        );
        await seedBrowserVm(db, owner);
        const [[vm]] = await db.query<(RowDataPacket & { id: string })[]>(
          'SELECT storage_id AS id FROM browser_vms WHERE owner_user_id = ?',
          [owner],
        );
        const nvramTarget = {
          vmId: vm!.id,
          codec: 'pcx86-at-cmos-v1',
          definitionDigest: hash('c'),
          biosSha256: hash('b'),
        };
        const nvramRevision = randomUUID();
        const nvramAttempt = randomUUID();
        await db.execute(
          'INSERT INTO browser_nvram (vm_id, revision, target, record) VALUES (?, ?, ?, NULL)',
          [vm!.id, nvramRevision, JSON.stringify(nvramTarget)],
        );
        const receipt = {
          target: nvramTarget,
          revision: nvramRevision,
          record: null,
          attempt: nvramAttempt,
        };
        await db.execute(
          'INSERT INTO browser_nvram_receipts (vm_id, attempt, fingerprint, receipt) VALUES (?, ?, ?, ?)',
          [vm!.id, nvramAttempt, hash('d'), JSON.stringify(receipt)],
        );
        await db.execute(`INSERT INTO browser_software_assets VALUES (?, 368640)`, [identity]);
        await db.execute(
          `INSERT INTO browser_software_records (id, kind, parent_id, parent_kind, name, status, metadata, asset_sha256) VALUES
          ('old-title', 'title', NULL, NULL, 'Old title', 'published', '{}', NULL),
          ('old-release', 'release', 'old-title', 'title', 'Old release', 'published', '{}', NULL),
          ('old-distribution', 'distribution', 'old-release', 'release', 'Old distribution', 'published', '{}', NULL),
          ('old-set', 'set', 'old-distribution', 'distribution', 'Old set', 'published', '{}', NULL),
          ('old-image', 'image', NULL, NULL, 'Old image', 'published', '{}', ?)`,
          [identity],
        );
        await db.execute(
          "INSERT INTO browser_software_set_items (id, set_id, image_id, ordinal) VALUES ('old-item', 'old-set', 'old-image', 1)",
        );
        const mediaId = randomUUID();
        const media = {
          kind: 'personal-floppy',
          id: mediaId,
          chs: [40, 2, 9, 512],
          label: 'Retained copy',
          provenance: {
            kind: 'library',
            imageId: 'old-image',
            releaseId: 'old-release',
            sha256: identity,
          },
        };
        await db.execute(
          `INSERT INTO browser_server_media
          (owner_id, kind, media_id, revision, metadata, file_id, sha256, byte_length)
          VALUES (?, 'personal-floppy', ?, UUID(), ?, UUID(), ?, 368640)`,
          [owner, mediaId, JSON.stringify(media), identity],
        );
        await db.execute(
          `INSERT INTO browser_reference_bindings
          (emulator_type, vm_name, package_sha256, bios_sha256, cga_sha256, install_sha256)
          VALUES ('pcjs', ?, ?, ?, ?, ?)`,
          [BROWSER_FIXTURE_NAME, identity, identity, identity, identity],
        );
        const externalTables = [
          'virtual_machines',
          'browser_vms',
          'users',
          'browser_reference_bindings',
          'browser_server_media',
          'browser_storage_namespace',
          'browser_machine_construction_definitions',
          'vm_media',
        ];
        const snapshot = (beforeBinding = false) =>
          Promise.all(
            externalTables.map(
              async (table) =>
                (
                  await db.query(
                    `SELECT t.*${beforeBinding && table === 'virtual_machines' ? ', NULL AS emulator_package_id, 0 AS local_restore_generation' : ''}${beforeBinding && table === 'vm_versions' ? ', NULL AS published_86box_release' : ''} FROM ${table} AS t`,
                  )
                )[0],
            ),
          );
        const before = await snapshot(true);
        expect((await migrate(scratch.options)).applied).toEqual([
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
        const [[legacyNvram]] = await db.query<RowDataPacket[]>(
          'SELECT revision, LOWER(HEX(definition_digest)) AS digest, codec, record FROM browser_nvram WHERE vm_id = ?',
          [vm!.id],
        );
        expect(legacyNvram).toMatchObject({
          revision: nvramRevision,
          digest: nvramTarget.definitionDigest,
          codec: nvramTarget.codec,
          record: null,
        });
        const [[savedReceipt]] = await db.query<RowDataPacket[]>(
          'SELECT receipt FROM browser_nvram_receipts WHERE vm_id = ? AND definition_digest = UNHEX(?) AND codec = ? AND attempt = ?',
          [vm!.id, nvramTarget.definitionDigest, nvramTarget.codec, nvramAttempt],
        );
        expect(
          typeof savedReceipt?.receipt === 'string'
            ? JSON.parse(savedReceipt.receipt)
            : savedReceipt?.receipt,
        ).toEqual(receipt);
        for (const table of [
          'browser_software_records',
          'browser_software_set_items',
          'browser_software_assets',
        ])
          expect((await db.query(`SELECT * FROM ${table}`))[0]).toEqual([]);
        await db.execute(`INSERT INTO browser_software_records (id, kind, name, status, metadata)
          VALUES ('new-title', 'title', 'New title', 'published', '{}')`);
        await db.execute(
          "INSERT INTO browser_software_locations (record_id, relative_path) VALUES ('new-title', 'New title')",
        );
        expect((await migrate(scratch.options)).applied).toEqual([]);
        expect((await db.query('SELECT record_id FROM browser_software_locations'))[0]).toEqual([
          { record_id: 'new-title' },
        ]);
      } finally {
        await db.end();
      }
    });

    it('treats line endings as the same content', async () => {
      const file = join(directory, '0001_a.sql');
      await writeFile(file, 'CREATE TABLE a (id INT);\n');
      await migrate(scratch.options, directory);
      await writeFile(file, 'CREATE TABLE a (id INT);\r\n');
      await expect(migrate(scratch.options, directory)).resolves.toMatchObject({ applied: [] });
    });

    it('refuses to continue after a failed migration', async () => {
      await writeFile(join(directory, '0001_bad.sql'), 'CREATE TABLE a (id INT); NOT VALID SQL;');
      await expect(migrate(scratch.options, directory)).rejects.toThrow();
      await expect(migrate(scratch.options, directory)).rejects.toThrow(/did not finish/);
    });

    it('refuses a database with an unknown migration', async () => {
      await writeFile(join(directory, '0001_a.sql'), 'CREATE TABLE a (id INT);');
      await migrate(scratch.options, directory);
      await rm(join(directory, '0001_a.sql'));
      await expect(migrate(scratch.options, directory)).rejects.toThrow(/unknown migration/);
    });

    describe('concurrent runs', () => {
      /** Stands in for a run in progress, for as long as a test wants, so nothing depends on timing. */
      const holdLockOf = async (target: TestDatabase) => {
        const holder = await pool.getConnection();
        const name = migrationLockName(target.options.database as string);
        const [rows] = await holder.query<RowDataPacket[]>('SELECT GET_LOCK(?, 0) AS acquired', [
          name,
        ]);
        expect(rows[0]?.acquired).toBe(1);
        return {
          name,
          release: async () => {
            await holder.query('SELECT RELEASE_LOCK(?)', [name]);
            holder.release();
          },
        };
      };

      const waitForLockWaiter = async (name: string) => {
        await expect
          .poll(
            async () => {
              const [rows] = await pool.query<RowDataPacket[]>(
                "SELECT COUNT(*) AS waiting FROM information_schema.processlist WHERE info LIKE 'SELECT GET_LOCK%' AND info LIKE ?",
                [`%${name}%`],
              );
              return Number(rows[0]?.waiting);
            },
            { timeout: 20_000, interval: 20 },
          )
          .toBeGreaterThan(0);
      };

      it('does not make a database wait for a run on another database', async () => {
        const other = await createTestDatabase();
        const lock = await holdLockOf(other);
        try {
          await writeFile(join(directory, '0001_a.sql'), 'CREATE TABLE a (id INT);');
          await expect(migrate(scratch.options, directory)).resolves.toMatchObject({
            applied: ['0001_a'],
          });
        } finally {
          await lock.release();
          await other.drop();
        }
      });

      it('makes a run wait for another on the same database, so each migration applies once', async () => {
        await writeFile(join(directory, '0001_a.sql'), 'CREATE TABLE a (id INT);');
        const lock = await holdLockOf(scratch);
        let waiting: Promise<unknown> | undefined;
        try {
          waiting = migrate(scratch.options, directory);
          await waitForLockWaiter(lock.name);

          const [tables] = await pool.query<RowDataPacket[]>(
            'SELECT 1 FROM information_schema.tables WHERE table_schema = ?',
            [scratch.options.database],
          );
          expect(tables).toEqual([]);
        } finally {
          await lock.release();
        }

        await expect(waiting).resolves.toMatchObject({ applied: ['0001_a'] });
        await expect(migrate(scratch.options, directory)).resolves.toEqual({
          applied: [],
          alreadyApplied: ['0001_a'],
        });
      });
    });

    it('rejects a badly named file', async () => {
      await writeFile(join(directory, 'latest.sql'), 'SELECT 1;');
      await expect(migrate(scratch.options, directory)).rejects.toThrow(MigrationError);
    });
  });
});

describe('schema rules', () => {
  const addVm = (emulatorType: string, vmName: string) =>
    pool.execute('INSERT INTO virtual_machines (emulator_type, vm_name) VALUES (?, ?)', [
      emulatorType,
      vmName,
    ]);

  interface VersionOverrides {
    id?: string;
    emulatorType?: string;
    vmName?: string;
    kind?: string;
    parent?: string | null;
    snapshotName?: string | null;
  }

  async function addVersion(overrides: VersionOverrides = {}): Promise<string> {
    const id = overrides.id ?? randomUUID();
    await pool.execute(
      `INSERT INTO vm_versions (id, emulator_type, vm_name, kind, parent_version_id, snapshot_name,
         repository_id, archive_key, archive_sha256, archive_size_bytes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        overrides.emulatorType ?? 'qemu',
        overrides.vmName ?? 'Win98',
        overrides.kind ?? 'snapshot',
        overrides.parent ?? null,
        overrides.snapshotName ?? null,
        repositoryId,
        `archives/${id}.zip`,
        hash('a'),
        1,
      ],
    );
    return id;
  }

  async function addMedia(
    emulatorType: string,
    vmName: string,
    values: { sha?: string; visibility?: string; isMain?: boolean } = {},
  ): Promise<string> {
    const id = randomUUID();
    await pool.execute(
      `INSERT INTO vm_media (id, emulator_type, vm_name, visibility, is_main, original_filename,
         original_sha256, original_size_bytes, jpeg_key, thumbnail_key, width_px, height_px)
       VALUES (?, ?, ?, ?, ?, 'a.ppm', ?, 1, 'j', 't', 1, 1)`,
      [
        id,
        emulatorType,
        vmName,
        values.visibility ?? 'private',
        values.isMain ?? false,
        values.sha ?? uniqueSha(),
      ],
    );
    return id;
  }

  const uniqueSha = () =>
    (randomUUID() + randomUUID()).replaceAll('-', '').padEnd(64, '0').slice(0, 64);

  beforeAll(async () => {
    repositoryId = randomUUID();
    await pool.execute("INSERT INTO repositories (id, name, kind) VALUES (?, 'test', 'test')", [
      repositoryId,
    ]);
    await addVm('qemu', 'Win98');
    await addVm('qemu', 'Other');
    await addVm('86box', 'Win98');
  });

  describe('VM identity', () => {
    it('allows the same name under different emulators', async () => {
      await expect(addVm('86box', 'SameName')).resolves.toBeDefined();
      await expect(addVm('qemu', 'SameName')).resolves.toBeDefined();
    });

    it('treats names differing only by case as the same VM', async () => {
      await expect(addVm('qemu', 'WIN98')).rejects.toThrow(/Duplicate/);
    });

    it.each(['vmware', '86BOX', ''])('rejects the emulator type %j', async (emulatorType) => {
      await expect(addVm(emulatorType, 'Valid')).rejects.toThrow();
    });

    it.each(['../evil', 'a/b', 'a\\b', '.hidden', 'trailing.', '-rf', 'a..b', 'café', 'C:'])(
      'rejects the unsafe name %j',
      async (name) => {
        await expect(addVm('qemu', name)).rejects.toThrow();
      },
    );

    it('rejects a child row for a VM that is not registered', async () => {
      await expect(addVersion({ vmName: 'Missing', kind: 'master' })).rejects.toThrow(
        /foreign key/i,
      );
    });
  });

  describe('versions', () => {
    let master: string;

    beforeAll(async () => {
      master = await addVersion({ kind: 'master' });
    });

    it('allows one master per VM', async () => {
      await expect(addVersion({ kind: 'master' })).rejects.toThrow(/Duplicate/);
    });

    it('allows a master for another VM', async () => {
      await expect(addVersion({ vmName: 'Other', kind: 'master' })).resolves.toBeDefined();
    });

    it('rejects a master with a parent', async () => {
      await expect(addVersion({ kind: 'master', parent: master })).rejects.toThrow();
    });

    it('rejects a snapshot without a parent or a name', async () => {
      await expect(addVersion({ snapshotName: 'Win98_202601010000' })).rejects.toThrow();
      await expect(addVersion({ parent: master })).rejects.toThrow();
    });

    it('allows branching and same-minute snapshot names, with distinct IDs', async () => {
      const name = 'Win98_202601010000';
      const a = await addVersion({ parent: master, snapshotName: name });
      const b = await addVersion({ parent: master, snapshotName: name });
      const c = await addVersion({ parent: a, snapshotName: 'Win98_202601010001' });
      expect(new Set([a, b, c]).size).toBe(3);
    });

    it('rejects a parent from another VM, even with the same name under another emulator', async () => {
      const foreign = await addVersion({ emulatorType: '86box', kind: 'master' });
      await expect(
        addVersion({ parent: foreign, snapshotName: 'Win98_202601010000' }),
      ).rejects.toThrow(/foreign key/i);
    });

    it('rejects a snapshot that is its own parent', async () => {
      const id = randomUUID();
      await expect(
        addVersion({ id, parent: id, snapshotName: 'Win98_202601010000' }),
      ).rejects.toThrow();
    });

    it('rejects changes to a version', async () => {
      await expect(
        pool.execute('UPDATE vm_versions SET archive_sha256 = ? WHERE id = ?', [hash('b'), master]),
      ).rejects.toThrow(/immutable/);
    });

    it('rejects reparenting, which could form a cycle', async () => {
      const child = await addVersion({ parent: master, snapshotName: 'Win98_202602010000' });
      await expect(
        pool.execute('UPDATE vm_versions SET parent_version_id = ? WHERE id = ?', [
          randomUUID(),
          child,
        ]),
      ).rejects.toThrow(/immutable/);
    });

    it('rejects deleting a version that has descendants', async () => {
      await expect(pool.execute('DELETE FROM vm_versions WHERE id = ?', [master])).rejects.toThrow(
        /foreign key/i,
      );
    });

    it('keeps a version when the agent that created it is removed', async () => {
      const agent = randomUUID();
      await pool.execute("INSERT INTO agents (id, name) VALUES (?, 'to-remove')", [agent]);
      const id = randomUUID();
      await pool.execute(
        `INSERT INTO vm_versions (id, emulator_type, vm_name, kind, parent_version_id, snapshot_name,
           repository_id, archive_key, archive_sha256, archive_size_bytes, created_by_agent_id)
         VALUES (?, 'qemu', 'Win98', 'snapshot', ?, 'Win98_202603010000', ?, ?, ?, 1, ?)`,
        [id, master, repositoryId, `archives/${id}.zip`, hash('c'), agent],
      );
      await pool.execute('DELETE FROM agents WHERE id = ?', [agent]);
      const [rows] = await pool.query<RowDataPacket[]>(
        'SELECT created_by_agent_id FROM vm_versions WHERE id = ?',
        [id],
      );
      expect(rows[0]?.created_by_agent_id).toBeNull();
    });
  });

  describe('agent state', () => {
    it('defaults a new local copy to unverified', async () => {
      const agent = randomUUID();
      await pool.execute("INSERT INTO agents (id, name) VALUES (?, 'state')", [agent]);
      await pool.execute(
        "INSERT INTO agent_vm_state (agent_id, emulator_type, vm_name) VALUES (?, 'qemu', 'Win98')",
        [agent],
      );
      const [rows] = await pool.query<RowDataPacket[]>(
        'SELECT content_status, execution_state FROM agent_vm_state WHERE agent_id = ?',
        [agent],
      );
      expect(rows[0]).toEqual({ content_status: 'unverified', execution_state: 'unknown' });
    });

    it('rejects a source version from another VM', async () => {
      const agent = randomUUID();
      await pool.execute("INSERT INTO agents (id, name) VALUES (?, 'state2')", [agent]);
      const [masters] = await pool.query<RowDataPacket[]>(
        "SELECT id FROM vm_versions WHERE emulator_type = 'qemu' AND vm_name = 'Other' AND kind = 'master'",
      );
      await expect(
        pool.execute(
          `INSERT INTO agent_vm_state (agent_id, emulator_type, vm_name, local_source_version_id)
           VALUES (?, 'qemu', 'Win98', ?)`,
          [agent, masters[0]?.id],
        ),
      ).rejects.toThrow(/foreign key/i);
    });

    it('rejects a verified status with no verification time', async () => {
      const agent = randomUUID();
      await pool.execute("INSERT INTO agents (id, name) VALUES (?, 'state3')", [agent]);
      await expect(
        pool.execute(
          `INSERT INTO agent_vm_state (agent_id, emulator_type, vm_name, content_status)
           VALUES (?, 'qemu', 'Win98', 'verified')`,
          [agent],
        ),
      ).rejects.toThrow();
    });
  });

  describe('sessions', () => {
    it('allows one active session per agent and VM', async () => {
      const agent = randomUUID();
      await pool.execute("INSERT INTO agents (id, name) VALUES (?, 'sessions')", [agent]);
      const insert = () =>
        pool.execute(
          "INSERT INTO vm_sessions (id, agent_id, emulator_type, vm_name) VALUES (?, ?, 'qemu', 'Win98')",
          [randomUUID(), agent],
        );
      await insert();
      await expect(insert()).rejects.toThrow(/Duplicate/);
      await pool.execute(
        "UPDATE vm_sessions SET execution_state = 'stopped', ended_at = CURRENT_TIMESTAMP(3) WHERE agent_id = ?",
        [agent],
      );
      await expect(insert()).resolves.toBeDefined();
    });

    it('keeps the state and the end in agreement, and one session per launch request', async () => {
      const agent = randomUUID();
      await pool.execute("INSERT INTO agents (id, name) VALUES (?, 'sessions-2')", [agent]);
      const id = randomUUID();
      const request = randomUUID();
      await pool.execute(
        "INSERT INTO vm_sessions (id, agent_id, request_id, emulator_type, vm_name) VALUES (?, ?, ?, 'qemu', 'Win98')",
        [id, agent, request],
      );
      const [rows] = await pool.query<RowDataPacket[]>(
        'SELECT execution_state, mode FROM vm_sessions WHERE id = ?',
        [id],
      );
      expect(rows[0]).toMatchObject({ execution_state: 'requested', mode: 'local' });
      // Ended, yet running: refused. Running is not a state that can end.
      await expect(
        pool.execute('UPDATE vm_sessions SET ended_at = CURRENT_TIMESTAMP(3) WHERE id = ?', [id]),
      ).rejects.toThrow(/ck_vm_sessions_active/);
      await expect(
        pool.execute("UPDATE vm_sessions SET execution_state = 'exploded' WHERE id = ?", [id]),
      ).rejects.toThrow(/ck_vm_sessions_state/);
      await expect(
        pool.execute("UPDATE vm_sessions SET mode = 'shell' WHERE id = ?", [id]),
      ).rejects.toThrow(/ck_vm_sessions_mode/);
      await pool.execute(
        "UPDATE vm_sessions SET execution_state = 'failed', ended_at = CURRENT_TIMESTAMP(3) WHERE id = ?",
        [id],
      );
      await expect(
        pool.execute(
          "INSERT INTO vm_sessions (id, agent_id, request_id, emulator_type, vm_name) VALUES (?, ?, ?, 'qemu', 'Win98')",
          [randomUUID(), agent, request],
        ),
      ).rejects.toThrow(/Duplicate/);
    });
  });

  describe('media', () => {
    const cardMedia = async (vmName: string) => {
      const [rows] = await pool.query<RowDataPacket[]>(
        'SELECT media_id FROM public_catalog_card_media WHERE vm_name = ?',
        [vmName],
      );
      return rows.map((row) => row.media_id as string);
    };

    const newVm = async (visibility = 'public') => {
      const name = `vm${randomUUID().slice(0, 8)}`;
      await pool.execute(
        "INSERT INTO virtual_machines (emulator_type, vm_name, visibility) VALUES ('qemu', ?, ?)",
        [name, visibility],
      );
      return name;
    };

    it('defaults to private and not main', async () => {
      const vm = await newVm();
      const id = await addMedia('qemu', vm, { sha: uniqueSha() });
      const [rows] = await pool.query<RowDataPacket[]>(
        'SELECT visibility, is_main FROM vm_media WHERE id = ?',
        [id],
      );
      expect(rows[0]).toEqual({ visibility: 'private', is_main: 0 });
    });

    it('deduplicates by VM identity and original hash', async () => {
      const [a, b] = [await newVm(), await newVm()];
      const sha = uniqueSha();
      await addMedia('qemu', a, { sha });
      await expect(addMedia('qemu', a, { sha })).rejects.toThrow(/Duplicate/);
      await expect(addMedia('qemu', b, { sha })).resolves.toBeDefined();
    });

    it('allows at most one main item per VM', async () => {
      const vm = await newVm();
      await addMedia('qemu', vm, { sha: uniqueSha(), isMain: true });
      await expect(addMedia('qemu', vm, { sha: uniqueSha(), isMain: true })).rejects.toThrow(
        /Duplicate/,
      );
      await expect(addMedia('qemu', vm, { sha: uniqueSha() })).resolves.toBeDefined();
    });

    it("shows a public VM's main item publicly, whatever its legacy visibility", async () => {
      const vm = await newVm();
      const id = await addMedia('qemu', vm, { sha: uniqueSha(), isMain: true });
      await expect(cardMedia(vm)).resolves.toEqual([id]);
      await pool.execute("UPDATE vm_media SET visibility = 'published' WHERE id = ?", [id]);
      await expect(cardMedia(vm)).resolves.toEqual([id]);
      await pool.execute('UPDATE vm_media SET is_main = FALSE WHERE id = ?', [id]);
      await expect(cardMedia(vm)).resolves.toEqual([]);
    });

    it('never falls back to other media after deleting the main item', async () => {
      const vm = await newVm();
      const main = await addMedia('qemu', vm, { sha: uniqueSha(), isMain: true });
      await addMedia('qemu', vm, { sha: uniqueSha(), visibility: 'published' });
      await expect(cardMedia(vm)).resolves.toEqual([main]);
      await pool.execute('DELETE FROM vm_media WHERE id = ?', [main]);
      await expect(cardMedia(vm)).resolves.toEqual([]);
    });

    it('does not expose media of a private VM, whatever its legacy visibility', async () => {
      const vm = await newVm('private');
      await addMedia('qemu', vm, { sha: uniqueSha(), isMain: true, visibility: 'published' });
      await expect(cardMedia(vm)).resolves.toEqual([]);
    });

    it('still refuses an unknown legacy value, so the column stays meaningful history', async () => {
      const vm = await newVm();
      await expect(
        addMedia('qemu', vm, { sha: uniqueSha(), visibility: 'public' }),
      ).rejects.toThrow(/CONSTRAINT|check/i);
    });

    it('rejects media for an unregistered VM', async () => {
      await expect(addMedia('qemu', 'Missing', { sha: uniqueSha() })).rejects.toThrow(
        /foreign key/i,
      );
    });
  });

  describe('agent credentials', () => {
    it('authenticates by token hash and honors revocation', async () => {
      const id = randomUUID();
      const token = 'a-long-random-agent-token';
      await pool.execute("INSERT INTO agents (id, name, credential_hash) VALUES (?, 'auth', ?)", [
        id,
        hashToken(token),
      ]);
      const authenticate = databaseAgentAuthenticator(pool);
      await expect(authenticate(token)).resolves.toEqual({ agentId: id });
      await expect(authenticate('another-long-random-token')).resolves.toBeNull();
      await pool.execute('UPDATE agents SET revoked_at = CURRENT_TIMESTAMP(3) WHERE id = ?', [id]);
      await expect(authenticate(token)).resolves.toBeNull();
    });

    it('never matches an agent that has no credential', async () => {
      await pool.execute("INSERT INTO agents (id, name) VALUES (?, 'unpaired')", [randomUUID()]);
      await expect(databaseAgentAuthenticator(pool)('')).resolves.toBeNull();
    });
  });
});

describe('upgrading to VM-level publication (0008)', () => {
  let scratch: TestDatabase;
  let directory: string;
  let upgradePool: Pool;

  beforeAll(async () => {
    scratch = await createTestDatabase();
    directory = await mkdtemp(join(tmpdir(), 'emucat-migrations-'));
    const all = await loadMigrations();
    for (const migration of all.filter((item) => item.version < '0008')) {
      await writeFile(join(directory, `${migration.version}.sql`), migration.sql);
    }
    await migrate(scratch.options, directory);
    upgradePool = mysql.createPool(scratch.options);
  });

  afterAll(async () => {
    await upgradePool?.end();
    await scratch?.drop();
    await rm(directory, { recursive: true, force: true });
  });

  it('keeps every legacy value, and lets the VM alone decide afterwards', async () => {
    const insertVm = (name: string, visibility: string) =>
      upgradePool.execute(
        "INSERT INTO virtual_machines (emulator_type, vm_name, visibility) VALUES ('qemu', ?, ?)",
        [name, visibility],
      );
    const insertMedia = async (vmName: string, visibility: string, isMain: boolean) => {
      const id = randomUUID();
      await upgradePool.execute(
        `INSERT INTO vm_media (id, emulator_type, vm_name, visibility, is_main, original_filename,
           original_sha256, original_size_bytes, jpeg_key, thumbnail_key, width_px, height_px)
         VALUES (?, 'qemu', ?, ?, ?, 'a.ppm', ?, 1, 'j', 't', 1, 1)`,
        [id, vmName, visibility, isMain, createHash('sha256').update(id).digest('hex')],
      );
      return id;
    };
    const card = async (vmName: string) => {
      const [rows] = await upgradePool.query<RowDataPacket[]>(
        'SELECT media_id FROM public_catalog_card_media WHERE vm_name = ?',
        [vmName],
      );
      return rows.map((row) => row.media_id as string);
    };

    await insertVm('LegacyPublic', 'public');
    await insertVm('LegacyPrivate', 'private');
    const privateMainOfPublicVm = await insertMedia('LegacyPublic', 'private', true);
    const publishedOfPublicVm = await insertMedia('LegacyPublic', 'published', false);
    const publishedMainOfPrivateVm = await insertMedia('LegacyPrivate', 'published', true);

    // Before: both had to agree.
    await expect(card('LegacyPublic')).resolves.toEqual([]);
    await expect(card('LegacyPrivate')).resolves.toEqual([]);

    const result = await migrate(scratch.options);
    expect(result.applied[0]).toBe('0008_vm_level_publication');

    // After: the VM decides, for the cover and for everything else.
    await expect(card('LegacyPublic')).resolves.toEqual([privateMainOfPublicVm]);
    await expect(card('LegacyPrivate')).resolves.toEqual([]);

    // Nothing was rewritten or lost.
    const [rows] = await upgradePool.query<RowDataPacket[]>(
      'SELECT id, visibility, is_main FROM vm_media ORDER BY id',
    );
    expect(Object.fromEntries(rows.map((row) => [row.id, [row.visibility, row.is_main]]))).toEqual({
      [privateMainOfPublicVm]: ['private', 1],
      [publishedOfPublicVm]: ['published', 0],
      [publishedMainOfPrivateVm]: ['published', 1],
    });
    const [vms] = await upgradePool.query<RowDataPacket[]>(
      'SELECT vm_name, visibility FROM virtual_machines ORDER BY vm_name',
    );
    expect(vms.map((row) => [row.vm_name, row.visibility])).toEqual([
      ['LegacyPrivate', 'private'],
      ['LegacyPublic', 'public'],
    ]);

    // The column says what it has become.
    const [columns] = await upgradePool.query<RowDataPacket[]>(
      `SELECT COLUMN_COMMENT AS comment FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'vm_media' AND COLUMN_NAME = 'visibility'`,
    );
    expect(columns[0]?.comment).toMatch(/Legacy, ignored/);

    // And it runs once.
    await expect(migrate(scratch.options)).resolves.toMatchObject({ applied: [] });
  });
});

describe('upgrading to screenshot order and tags (0019)', () => {
  let scratch: TestDatabase;
  let directory: string;
  let upgradePool: Pool;

  beforeAll(async () => {
    scratch = await createTestDatabase();
    directory = await mkdtemp(join(tmpdir(), 'emucat-migrations-'));
    const all = await loadMigrations();
    for (const migration of all.filter((item) => item.version < '0019')) {
      await writeFile(join(directory, `${migration.version}.sql`), migration.sql);
    }
    await migrate(scratch.options, directory);
    upgradePool = mysql.createPool(scratch.options);
  });

  afterAll(async () => {
    await upgradePool?.end();
    await scratch?.drop();
    await rm(directory, { recursive: true, force: true });
  });

  it('gives existing screenshots the order galleries already showed, and changes nothing else', async () => {
    await upgradePool.execute(
      "INSERT INTO virtual_machines (emulator_type, vm_name) VALUES ('qemu', 'Old'), ('qemu', 'Other')",
    );
    const insertMedia = async (
      vmName: string,
      isMain: boolean,
      capturedAt: string | null,
      createdAt: string,
    ) => {
      const id = randomUUID();
      await upgradePool.execute(
        `INSERT INTO vm_media (id, emulator_type, vm_name, is_main, original_filename, original_sha256,
           original_size_bytes, jpeg_key, thumbnail_key, width_px, height_px, captured_at, created_at,
           updated_at)
         VALUES (?, 'qemu', ?, ?, 'a.ppm', ?, 1, 'j', 't', 1, 1, ?, ?, '2026-01-01 00:00:00.000')`,
        [id, vmName, isMain, createHash('sha256').update(id).digest('hex'), capturedAt, createdAt],
      );
      return id;
    };
    const late = await insertMedia('Old', false, null, '2026-03-01 00:00:00');
    const early = await insertMedia('Old', false, '2026-01-01 00:00:00', '2026-04-01 00:00:00');
    const main = await insertMedia('Old', true, null, '2026-05-01 00:00:00');
    const alone = await insertMedia('Other', false, null, '2026-02-01 00:00:00');

    // Only up to 0019, so that later migrations do not change what this upgrade is shown to do.
    const upgrade = (await loadMigrations()).find((item) => item.version.startsWith('0019'));
    if (!upgrade) throw new Error('Migration 0019 is missing');
    await writeFile(join(directory, `${upgrade.version}.sql`), upgrade.sql);
    const result = await migrate(scratch.options, directory);
    expect(result.applied).toEqual(['0019_media_order_and_tags']);

    const [rows] = await upgradePool.query<RowDataPacket[]>(
      `SELECT id, vm_name, sort_order, updated_at FROM vm_media ORDER BY vm_name, sort_order, id`,
    );
    expect(rows.map((row) => [row.vm_name, row.id, row.sort_order])).toEqual([
      ['Old', main, 1],
      ['Old', early, 2],
      ['Old', late, 3],
      ['Other', alone, 1],
    ]);
    // The backfill is not an edit.
    for (const row of rows) {
      expect((row.updated_at as Date).toISOString()).toBe('2026-01-01T00:00:00.000Z');
    }
    for (const table of [
      'tags',
      'vm_tags',
      'vm_version_tags',
      'vm_media_tags',
      'vm_media_suppressions',
    ]) {
      const [found] = await upgradePool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS n FROM ${table}`,
      );
      expect(Number(found[0]?.n), table).toBe(0);
    }
    await expect(migrate(scratch.options, directory)).resolves.toMatchObject({ applied: [] });
  });
});

describe('upgrading to VM clones (0020)', () => {
  let scratch: TestDatabase;
  let directory: string;
  let upgradePool: Pool;

  beforeAll(async () => {
    scratch = await createTestDatabase();
    directory = await mkdtemp(join(tmpdir(), 'emucat-migrations-'));
    for (const migration of (await loadMigrations()).filter((item) => item.version < '0020')) {
      await writeFile(join(directory, `${migration.version}.sql`), migration.sql);
    }
    await migrate(scratch.options, directory);
    upgradePool = mysql.createPool(scratch.options);
  });

  afterAll(async () => {
    await upgradePool?.end();
    await scratch?.drop();
    await rm(directory, { recursive: true, force: true });
  });

  it('keeps every existing operation as it was, and makes clones say exactly what they copy', async () => {
    const agentId = randomUUID();
    const repositoryId = randomUUID();
    await upgradePool.execute(
      "INSERT INTO agents (id, name, paired_at) VALUES (?, 'A', UTC_TIMESTAMP(3))",
      [agentId],
    );
    await upgradePool.execute(
      "INSERT INTO repositories (id, name, kind, config, enabled) VALUES (?, 'NAS', 'sftp', '{}', TRUE)",
      [repositoryId],
    );
    const copy = randomUUID();
    await upgradePool.execute(
      `INSERT INTO registration_operations (id, agent_id, repository_id, emulator_type, vm_name, mode, state,
         version_id, archive_key) VALUES (?, ?, ?, 'qemu', 'Old', 'copy', 'failed', ?, 'k')`,
      [copy, agentId, repositoryId, randomUUID()],
    );

    const upgrade = (await loadMigrations()).find((item) => item.version.startsWith('0020'));
    if (!upgrade) throw new Error('Migration 0020 is missing');
    await writeFile(join(directory, `${upgrade.version}.sql`), upgrade.sql);
    expect((await migrate(scratch.options, directory)).applied).toEqual(['0020_vm_clones']);

    const [rows] = await upgradePool.query<RowDataPacket[]>(
      'SELECT mode, clone_source_vm_name FROM registration_operations WHERE id = ?',
      [copy],
    );
    expect(rows[0]).toEqual({ mode: 'copy', clone_source_vm_name: null });

    const insertClone = (values: Record<string, unknown>) => {
      const row = {
        id: randomUUID(),
        agent_id: agentId,
        repository_id: repositoryId,
        request_id: randomUUID(),
        emulator_type: 'qemu',
        vm_name: 'Copy',
        mode: 'clone',
        version_id: randomUUID(),
        archive_key: 'archives/qemu/copy/x.zip',
        clone_source_vm_name: 'Old',
        clone_source_version_id: randomUUID(),
        clone_source_archive_key: 'archives/qemu/old/y.zip',
        clone_source_archive_sha256: 'a'.repeat(64),
        clone_source_archive_size_bytes: 1,
        ...values,
      };
      const columns = Object.keys(row);
      return upgradePool.execute(
        `INSERT INTO registration_operations (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
        Object.values(row) as string[],
      );
    };
    // Each of these is missing what a clone must say, or says what it must not.
    for (const broken of [
      { clone_source_version_id: null },
      { clone_source_archive_sha256: 'not a hash' },
      { request_id: null },
      { clone_source_vm_name: 'copy' },
      { virtualbox_uuid: randomUUID() },
    ]) {
      await expect(insertClone(broken), JSON.stringify(broken)).rejects.toThrow(/CONSTRAINT/);
    }
    // A copy cannot carry a clone's source.
    await expect(
      upgradePool.execute(
        `INSERT INTO registration_operations (id, agent_id, repository_id, emulator_type, vm_name, mode,
           version_id, archive_key, clone_source_vm_name) VALUES (?, ?, ?, 'qemu', 'X', 'copy', ?, 'k2', 'Old')`,
        [randomUUID(), agentId, repositoryId, randomUUID()],
      ),
    ).rejects.toThrow(/CONSTRAINT/);
    // A VirtualBox clone names no machine, and is allowed.
    await insertClone({ emulator_type: 'virtualbox', vm_name: 'VB-Copy', archive_key: 'k3' });
    await insertClone({ state: 'failed' });

    // The provenance only refers to the clone itself, and goes with it.
    await upgradePool.execute(
      "INSERT INTO virtual_machines (emulator_type, vm_name) VALUES ('qemu', 'Copy')",
    );
    await upgradePool.execute(
      `INSERT INTO vm_clone_provenance (emulator_type, vm_name, source_vm_name, source_version_id,
         source_version_kind, operation_id) VALUES ('qemu', 'Copy', 'Gone', ?, 'snapshot', ?)`,
      [randomUUID(), randomUUID()],
    );
    await upgradePool.execute("DELETE FROM virtual_machines WHERE vm_name = 'Copy'");
    const [left] = await upgradePool.query<RowDataPacket[]>(
      'SELECT COUNT(*) AS n FROM vm_clone_provenance',
    );
    expect(Number(left[0]?.n)).toBe(0);
  });
});
