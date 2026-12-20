import { firmwareSha256 } from '@emucat/contracts';
import { loadConfig } from '../config.js';
import { loadMigrations, pendingMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { loadDotEnv } from '../env.js';
import {
  MAX_FIRMWARE_BUNDLE_BYTES,
  parseFirmwareBundleTarget,
  verifyFirmwareBundle,
} from './bundle.js';
import { ingestFirmware } from './library.js';
import { reconcileFirmwareVendors } from './vendor-reconciliation.js';

async function main() {
  const [
    mode,
    flag,
    expected,
    targetFlag,
    environment,
    hostname,
    baselineCommit,
    baselineSchema,
    release,
  ] = process.argv.slice(2);
  const hasTarget = targetFlag === '--target';
  if (
    (process.argv.length !== 5 && process.argv.length !== 11) ||
    (mode !== 'verify' && mode !== 'import') ||
    flag !== '--expect' ||
    !expected ||
    !firmwareSha256.safeParse(expected).success ||
    (process.argv.length === 11 &&
      (!hasTarget || !environment || !hostname || !baselineCommit || !baselineSchema || !release))
  )
    throw new Error(
      'Use verify|import --expect SHA256 [--target ENV HOST COMMIT SCHEMA RELEASE] with the private bundle on stdin',
    );
  const target = hasTarget
    ? parseFirmwareBundleTarget({ environment, hostname, baselineCommit, baselineSchema, release })
    : undefined;
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    if (!Buffer.isBuffer(chunk) || (length += chunk.length) > MAX_FIRMWARE_BUNDLE_BYTES)
      throw new Error('Firmware bundle exceeds its input limit');
    chunks.push(chunk);
  }
  const data = verifyFirmwareBundle(Buffer.concat(chunks, length), expected, target);
  if (mode === 'import') {
    loadDotEnv();
    const config = loadConfig();
    if (target ? config.environment !== target.environment : config.environment !== 'test')
      throw new Error(
        target
          ? 'The approved firmware bundle does not match the application environment'
          : 'The approved PCx86 firmware bundle is restricted to the test/MARS environment',
      );
    const pool = createPool(config.database);
    try {
      if ((await pendingMigrations((sql) => pool.query(sql), await loadMigrations())).length)
        throw new Error('Database migrations are not current');
      await ingestFirmware(pool, config.browserMediaPath, data, reconcileFirmwareVendors);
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
