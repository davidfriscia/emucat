import { pcx86Sha256 } from '@emucat/contracts';
import { loadConfig } from '../config.js';
import { loadMigrations, pendingMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { loadDotEnv } from '../env.js';
import { MAX_CONSTRUCTION_PACKAGE, verifyConstructionPackage } from './import-package.js';
import { importConstructionPackage } from './import-store.js';
import { SourceFailure } from './source.js';

async function main() {
  const [option, expected] = process.argv.slice(2);
  if (
    process.argv.length !== 4 ||
    option !== '--expect' ||
    !pcx86Sha256.safeParse(expected).success
  )
    throw new SourceFailure('usage', 'Use --expect SHA256 with the reviewed package on stdin.');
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
