import { firmwareSha256 } from '@emucat/contracts';
import { loadConfig } from '../config.js';
import { loadMigrations, pendingMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { loadDotEnv } from '../env.js';
import { MAX_FIRMWARE_BUNDLE_BYTES, verifyFirmwareBundle } from './bundle.js';
import { ingestFirmware } from './library.js';

async function main() {
  const [mode, flag, expected] = process.argv.slice(2);
  if (
    process.argv.length !== 5 ||
    (mode !== 'verify' && mode !== 'import') ||
    flag !== '--expect' ||
    !expected ||
    !firmwareSha256.safeParse(expected).success
  )
    throw new Error('Use verify|import --expect SHA256 with the private bundle on stdin');
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    if (!Buffer.isBuffer(chunk) || (length += chunk.length) > MAX_FIRMWARE_BUNDLE_BYTES)
      throw new Error('Firmware bundle exceeds its input limit');
    chunks.push(chunk);
  }
  const data = verifyFirmwareBundle(Buffer.concat(chunks, length), expected);
  if (mode === 'import') {
    loadDotEnv();
    const config = loadConfig();
    if (config.environment !== 'test')
      throw new Error(
        'The approved PCx86 firmware bundle is restricted to the test/MARS environment',
      );
    const pool = createPool(config.database);
    try {
      if ((await pendingMigrations((sql) => pool.query(sql), await loadMigrations())).length)
        throw new Error('Database migrations are not current');
      await ingestFirmware(pool, config.browserMediaPath, data);
    } finally {
      await pool.end();
    }
  }
  console.log(JSON.stringify({ records: data.length, sha256: expected }));
}

await main().catch((error: unknown) => {
  console.error(
    error instanceof Error && error.name !== 'ZodError'
      ? error.message
      : 'Invalid firmware library bundle',
  );
  process.exitCode = 1;
});
