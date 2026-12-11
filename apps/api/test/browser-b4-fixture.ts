import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyHardwarePackage } from '../src/browser-library/hardware/package.js';
import { importHardwareLibrary } from '../src/browser-library/hardware/store.js';
import { loadMigrations, migrate } from '../src/db/migrate.js';
import type { BrowserDependencies } from '../src/routes/browser.js';
import { startBrowserApp } from './browser-app.js';

export const b3PackagePath = process.env.EMUCAT_HARDWARE_TEST_PACKAGE;

export async function startB3App(overrides: Partial<BrowserDependencies>) {
  const directory = await mkdtemp(join(tmpdir(), 'emucat-b3-schema-'));
  try {
    for (const migration of await loadMigrations()) {
      if (migration.version < '0027')
        await writeFile(join(directory, `${migration.version}.sql`), migration.sql);
    }
    return await startBrowserApp(overrides, {}, {}, directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function populateAndUpgradeB3(
  context: Awaited<ReturnType<typeof startB3App>>,
  mediaRoot: string,
  migrationsDirectory?: string,
) {
  if (!b3PackagePath) throw new Error('Supply EMUCAT_HARDWARE_TEST_PACKAGE');
  await importHardwareLibrary(
    context.pool,
    mediaRoot,
    verifyHardwarePackage(await readFile(b3PackagePath)),
  );
  await migrate(context.database.options, migrationsDirectory);
}
