import { pcx86Sha256 } from '@emucat/contracts';
import { loadConfig } from '../config.js';
import { loadMigrations, pendingMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { loadDotEnv } from '../env.js';
import { MAX_CONSTRUCTION_PACKAGE, verifyConstructionPackage } from './import-package.js';
import { importConstructionPackage } from './import-store.js';
import { SourceFailure } from './source.js';

async function main() {
  const args = process.argv.slice(2);
  const verifyOnly = args[0] === 'verify';
  const option = verifyOnly ? args[1] : args[0];
  const expected = verifyOnly ? args[2] : args[1];
  if (
    (verifyOnly ? args.length !== 3 : args.length !== 2) ||
    option !== '--expect' ||
    !pcx86Sha256.safeParse(expected).success
  )
    throw new SourceFailure(
      'usage',
      'Use --expect SHA256 for import or verify --expect SHA256 for a read-only package check.',
    );
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    if (!Buffer.isBuffer(chunk) || (length += chunk.length) > MAX_CONSTRUCTION_PACKAGE)
      throw new SourceFailure('package_size', 'Construction package exceeds its input limit.');
    chunks.push(chunk);
  }
  const data = await verifyConstructionPackage(
    JSON.parse(Buffer.concat(chunks, length).toString('utf8')),
  );
  if (data.packageSha256 !== expected)
    throw new SourceFailure(
      'unexpected_package',
      'Construction package does not match the reviewed digest.',
    );
  if (verifyOnly) {
    console.log(JSON.stringify({ records: data.definitions.length, sha256: expected }));
    return;
  }

  loadDotEnv();
  const config = loadConfig();
  const pool = createPool(config.database);
  try {
    if ((await pendingMigrations((sql) => pool.query(sql), await loadMigrations())).length)
      throw new SourceFailure('pending_migrations', 'Database migrations are not current.');
    console.log(
      JSON.stringify(await importConstructionPackage(pool, data, config.browserMediaPath)),
    );
  } finally {
    await pool.end();
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof SourceFailure ? error.message : 'Construction import failed.');
  process.exitCode = 1;
}
