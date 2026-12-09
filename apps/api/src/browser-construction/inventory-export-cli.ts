import { loadConfig } from '../config.js';
import { loadMigrations, pendingMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { loadDotEnv } from '../env.js';
import { exportInventorySnapshot } from './inventory-snapshot.js';
import { SourceFailure } from './source.js';

try {
  if (process.argv.length !== 2)
    throw new SourceFailure(
      'usage',
      'Inventory export takes no arguments and writes JSON to stdout.',
    );
  loadDotEnv();
  const pool = createPool(loadConfig().database);
  try {
    if ((await pendingMigrations((sql) => pool.query(sql), await loadMigrations())).length)
      throw new SourceFailure('pending_migrations', 'Database migrations are not current.');
    console.log(JSON.stringify(await exportInventorySnapshot(pool)));
  } finally {
    await pool.end();
  }
} catch (error) {
  console.error(error instanceof SourceFailure ? error.message : 'Catalog snapshot export failed.');
  process.exitCode = 1;
}
