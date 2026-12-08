import { writeFile } from 'node:fs/promises';
import { loadConfig } from '../config.js';
import { loadMigrations, pendingMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { bindReference } from './reference-store.js';
import {
  MARS_REFERENCE_ENV,
  MAX_PACKAGE_BYTES,
  preparePackage,
  readBoundedFile,
  verifyPackage,
} from './reference-package.js';

try {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'prepare' && args.length === 4) {
    const [bios, cga, install, destination] = args;
    if (!bios || !cga || !install || !destination) {
      throw new Error('BIOS, CGA, installation floppy and destination paths are required');
    }
    const contents = await preparePackage({ bios, cga, install });
    await writeFile(destination, contents, { flag: 'wx', mode: 0o600 });
    console.log('Verified reference package v2 prepared for MARS; keep it outside Git');
  } else if (command === 'verify' && args.length === 1 && args[0]) {
    const result = verifyPackage(await readBoundedFile(args[0], MAX_PACKAGE_BYTES));
    console.log(`Verified reference package SHA-256: ${result.packageDigest}`);
  } else if (command === 'import' && args.length === 0) {
    const config = loadConfig();
    if (config.environment !== MARS_REFERENCE_ENV || !config.browserRuntimeUrl) {
      throw new Error('Reference import requires the matching deployed B2 runtime on MARS (test)');
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const block of process.stdin) {
      if (!Buffer.isBuffer(block)) throw new Error('Expected a binary reference package');
      size += block.length;
      if (size > MAX_PACKAGE_BYTES) throw new Error('Browser reference package is too large');
      chunks.push(block);
    }
    const packageData = verifyPackage(Buffer.concat(chunks, size));
    const pool = createPool(config.database);
    try {
      if ((await pendingMigrations((sql) => pool.query(sql), await loadMigrations())).length > 0) {
        throw new Error('Database migrations are not current for the deployed API');
      }
      console.log(await bindReference(pool, config.browserMediaPath, packageData));
    } finally {
      await pool.end();
    }
  } else {
    throw new Error('Usage: prepare BIOS CGA FLOPPY OUTPUT | verify PACKAGE | import < PACKAGE');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Reference package operation failed');
  process.exitCode = 1;
}
