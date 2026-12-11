import { once } from 'node:events';
import type { RowDataPacket } from 'mysql2/promise';
import { loadConfig } from '../config.js';
import { createPool } from '../db/pool.js';
import { collectPersistentMedia, verifyPersistentMedia } from './persistent-media-maintenance.js';

async function line(value: unknown) {
  if (!process.stdout.write(`${JSON.stringify(value)}\n`)) await once(process.stdout, 'drain');
}

async function main() {
  const [operation, ...args] = process.argv.slice(2);
  if (
    args.length !== 1 ||
    args[0] !== '--quiesced' ||
    (operation !== 'verify' && operation !== 'gc')
  )
    throw new Error('Expected persistent-media-cli.js verify|gc --quiesced');
  const config = loadConfig();
  const pool = createPool(config.database);
  try {
    if (operation === 'gc') {
      await line({ reclaimed: await collectPersistentMedia(pool, config.browserMediaPath) });
    } else {
      const [schema] = await pool.execute<(RowDataPacket & { version: string })[]>(
        'SELECT version FROM schema_migrations ORDER BY version',
      );
      await line({
        version: 1,
        schema: schema.map(({ version }) => version),
        release: process.env.EMUCAT_BUILD_COMMIT ?? null,
      });
      for await (const media of verifyPersistentMedia(pool, config.browserMediaPath))
        await line(media);
    }
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
