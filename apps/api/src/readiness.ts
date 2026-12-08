import type { ReadyResponse } from '@emucat/contracts';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { pendingMigrations, type Migration } from './db/migrate.js';

export type ReadinessCheck = () => Promise<ReadyResponse['checks']>;

const CHECK_TIMEOUT_MS = 2_000;

function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Readiness check timed out')), CHECK_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Checks that MariaDB answers and that the schema is what this build of the API expects. */
export function databaseReadiness(
  pool: Pool,
  migrations: Migration[],
  onError: (error: unknown) => void,
): ReadinessCheck {
  const hasBrowserSubtype = migrations.some(
    (migration) => migration.version === '0022_browser_vm_foundation',
  );
  return async () => {
    try {
      await withTimeout(pool.query('SELECT 1'));
    } catch (error) {
      onError(error);
      return { database: 'failed', migrations: 'skipped' };
    }
    try {
      const pending = await withTimeout(pendingMigrations((sql) => pool.query(sql), migrations));
      if (pending.length > 0) return { database: 'ok', migrations: 'failed' };
      if (hasBrowserSubtype) {
        const [orphans] = await withTimeout(
          pool.query<RowDataPacket[]>(
            `SELECT 1 FROM virtual_machines AS vm
           WHERE vm.execution_model = 'browser' AND NOT EXISTS (
             SELECT 1 FROM browser_vms AS browser
             WHERE browser.emulator_type = vm.emulator_type AND browser.vm_name = vm.vm_name
           ) LIMIT 1`,
          ),
        );
        if (orphans.length > 0) throw new Error('Browser VM without its ownership subtype');
      }
      return { database: 'ok', migrations: 'ok' };
    } catch (error) {
      onError(error);
      return { database: 'ok', migrations: 'failed' };
    }
  };
}
