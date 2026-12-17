import { execFileSync } from 'node:child_process';
import { lstat, mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Pool } from 'mysql2/promise';
import { expect } from 'vitest';
import { SoftwareFilesystem, softwareFsCode } from '../src/browser-library/software/filesystem.js';
import { verifyPersistentMedia } from '../src/browser-workbench/persistent-media-maintenance.js';
import type { BrowserTestContext } from '../test/browser-app.js';
import { createTestDatabase } from '../test/test-database.js';

async function inventory(pool: Pool, mediaRoot: string) {
  const entries = [];
  for await (const entry of verifyPersistentMedia(pool, mediaRoot)) entries.push(entry);
  return entries;
}

/** Disposable-only paired backup/restore; the caller drains every API writer before calling. */
export async function restoreBrowserFixture(
  container: string,
  context: BrowserTestContext,
  work: string,
  mediaRoot: string,
  legacy = false,
) {
  if (!/^emucat-(?:b5b|b5g)-[a-z0-9-]+-disposable$/.test(container))
    throw new Error('Supply a dedicated emucat-b5b or emucat-b5g disposable MariaDB container.');
  const source = context.database.options.database;
  const password = process.env.MARIADB_ROOT_PASSWORD;
  if (!source?.startsWith('emucat_test_') || !password)
    throw new Error('Expected a disposable test database.');
  const backupStarted = performance.now();
  const stored = legacy ? [] : await inventory(context.pool, mediaRoot);
  if (!legacy) expect(stored).not.toHaveLength(0);
  const sql = execFileSync(
    'docker',
    [
      'exec',
      '-e',
      'MYSQL_PWD',
      container,
      'mariadb-dump',
      '-uroot',
      '--single-transaction',
      '--hex-blob',
      source,
    ],
    { env: { ...process.env, MYSQL_PWD: password }, timeout: 60_000, maxBuffer: 64 * 1024 * 1024 },
  );
  const archive = join(work, 'browser-media.tar.gz');
  const immutable: string[] = [];
  for (const path of ['firmware', 'library']) {
    const info = await lstat(join(mediaRoot, path)).catch((error: unknown) => {
      if (path === 'library' && softwareFsCode(error) === 'ENOENT') return null;
      throw error;
    });
    if (!info) continue;
    if (!info.isDirectory()) throw new Error(`Unexpected ${path} backup source.`);
    immutable.push(path);
  }
  execFileSync(
    'tar',
    ['-czf', archive, '-C', mediaRoot, ...immutable, ...stored.map(({ path }) => path)],
    { timeout: 60_000 },
  );
  const contents = execFileSync('tar', ['-tzf', archive], { timeout: 60_000, encoding: 'utf8' });
  expect(contents).not.toContain('software-library/');
  const software = new SoftwareFilesystem(join(mediaRoot, 'software-library'));
  const files = await software.inventory().catch((error: unknown) => {
    if (softwareFsCode(error) === 'ENOENT') return null;
    throw error;
  });
  const softwareArchive = join(work, 'software-library.tar.gz');
  if (files) {
    expect(files.complete).toBe(true);
    execFileSync('tar', ['-czf', softwareArchive, '-C', software.root, '.'], { timeout: 60_000 });
  }
  await writeFile(
    join(work, 'browser-media.ndjson'),
    stored.map((entry) => JSON.stringify(entry)).join('\n'),
    { mode: 0o600 },
  );
  const metrics = {
    backupMs: Math.round(performance.now() - backupStarted),
    browserArchiveBytes: (await stat(archive)).size,
    compressedSqlBytes: gzipSync(sql).length,
    reachableMediaBytes: stored.reduce((size, entry) => size + entry.size, 0),
  };
  const restoreStarted = performance.now();
  const target = await createTestDatabase();
  const pool = target.createPool();
  try {
    const database = target.options.database;
    if (!database?.startsWith('emucat_test_') || database === source)
      throw new Error('Expected a fresh restore database.');
    execFileSync(
      'docker',
      ['exec', '-i', '-e', 'MYSQL_PWD', container, 'mariadb', '-uroot', database],
      { env: { ...process.env, MYSQL_PWD: password }, input: sql, timeout: 60_000 },
    );
    const root = join(work, 'restored-media');
    await mkdir(root);
    execFileSync('tar', ['-xzf', archive, '-C', root], { timeout: 60_000 });
    if (!legacy) expect(await inventory(pool, root)).toEqual(stored);
    if (files) {
      const target = new SoftwareFilesystem(join(root, 'software-library'));
      await mkdir(target.root);
      execFileSync('tar', ['-xzf', softwareArchive, '-C', target.root], { timeout: 60_000 });
      const restored = await target.inventory();
      expect(restored.complete).toBe(true);
      expect(restored.files.map(({ relative }) => relative)).toEqual(
        files.files.map(({ relative }) => relative),
      );
      for (const [index, file] of files.files.entries()) {
        expect(await target.inspect(restored.files[index]!, Infinity)).toEqual(
          await software.inspect(file, Infinity),
        );
      }
    }
    const [after] = await pool.query('SELECT version FROM schema_migrations ORDER BY version');
    const [before] = await context.pool.query(
      'SELECT version FROM schema_migrations ORDER BY version',
    );
    expect(after).toEqual(before);
    return {
      pool,
      database: target,
      root,
      metrics: { ...metrics, restoreMs: Math.round(performance.now() - restoreStarted) },
      close: async () => {
        await pool.end();
        await target.drop();
      },
    };
  } catch (error) {
    await pool.end();
    await target.drop();
    throw error;
  }
}
