import type { Pool } from 'mysql2/promise';
import { withTransaction } from '../src/db/pool.js';

export const BROWSER_FIXTURE_NAME = 'IBM AT - Reference Machine';
export const BROWSER_FIXTURE_DESCRIPTION =
  'Synthetic private browser catalog fixture (no guest media).';

/** Call only with the disposable test database and an explicitly created owner. */
export async function seedBrowserVm(pool: Pool, ownerId: string): Promise<void> {
  await withTransaction(pool, async (connection) => {
    await connection.execute(
      `INSERT INTO virtual_machines (emulator_type, vm_name, execution_model, description)
       VALUES ('pcjs', ?, 'browser', ?)`,
      [BROWSER_FIXTURE_NAME, BROWSER_FIXTURE_DESCRIPTION],
    );
    await connection.execute(
      "INSERT INTO browser_vms (emulator_type, vm_name, owner_user_id) VALUES ('pcjs', ?, ?)",
      [BROWSER_FIXTURE_NAME, ownerId],
    );
  });
}
