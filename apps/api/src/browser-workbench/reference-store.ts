import { lstat, link, mkdir, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import {
  PCJS_REFERENCE_BYTES,
  PCJS_REFERENCE_NAME,
  type BrowserVmIdentity,
} from '@emucat/contracts';
import { withTransaction } from '../db/pool.js';
import { vmNotDeleting } from '../cleanup/vm-deletion-reservations.js';
import {
  readBoundedFile,
  referenceRoles,
  sha256,
  type ReferenceRole,
  type VerifiedReference,
} from './reference-package.js';

export interface ReferenceDigests extends RowDataPacket {
  package_sha256: string;
  bios_sha256: string;
  cga_sha256: string;
  install_sha256: string;
  rights_reference: string | null;
}

function assetDirectory(root: string, role: ReferenceRole): string {
  return join(root, role === 'install' ? 'library' : 'firmware');
}

function assetPath(root: string, role: ReferenceRole, digest: string): string {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid browser media storage identity');
  return join(assetDirectory(root, role), `${digest}.bin`);
}

async function syncDirectory(directory: string): Promise<void> {
  if (process.platform === 'win32') return;
  const handle = await open(directory, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function readReferenceAsset(
  root: string,
  role: ReferenceRole,
  digest: string,
): Promise<Buffer> {
  const directory = assetDirectory(root, role);
  if (!(await lstat(directory)).isDirectory()) throw new Error('Invalid browser media directory');
  const expected = PCJS_REFERENCE_BYTES[role];
  const bytes = await readBoundedFile(assetPath(root, role, digest), expected);
  if (bytes.length !== expected || sha256(bytes) !== digest) {
    throw new Error(`Managed browser asset failed integrity verification: ${role}`);
  }
  return bytes;
}

export async function findOwnedReference(
  pool: Pool,
  ownerId: string,
  vm: BrowserVmIdentity,
): Promise<ReferenceDigests | null> {
  const [rows] = await pool.execute<ReferenceDigests[]>(
    `SELECT binding.package_sha256, binding.bios_sha256, binding.cga_sha256,
            binding.install_sha256, binding.rights_reference
     FROM browser_reference_bindings AS binding
     JOIN browser_vms AS browser USING (emulator_type, vm_name)
     JOIN virtual_machines AS vm ON vm.emulator_type = browser.emulator_type
       AND vm.vm_name = browser.vm_name AND vm.execution_model = 'browser'
     WHERE browser.owner_user_id = ?
       AND vm.emulator_type = ? AND vm.vm_name = ? AND ${vmNotDeleting('vm')}`,
    [ownerId, vm.emulatorType, vm.vmName],
  );
  return rows[0] ?? null;
}

export async function bindReference(
  pool: Pool,
  root: string,
  reference: VerifiedReference,
): Promise<'imported' | 'already_imported'> {
  const fingerprints = {
    bios: sha256(reference.assets.bios),
    cga: sha256(reference.assets.cga),
    install: sha256(reference.assets.install),
  };
  return withTransaction(pool, async (db) => {
    const [vms] = await db.execute<RowDataPacket[]>(
      `SELECT browser.vm_name FROM browser_vms AS browser
       JOIN virtual_machines AS vm ON vm.emulator_type = browser.emulator_type
         AND vm.vm_name = browser.vm_name AND vm.execution_model = browser.execution_model
       WHERE browser.emulator_type = 'pcjs' AND browser.vm_name = ? AND vm.visibility = 'private'
         AND ${vmNotDeleting('vm')}
       FOR UPDATE`,
      [PCJS_REFERENCE_NAME],
    );
    if (vms[0]?.vm_name !== PCJS_REFERENCE_NAME) {
      throw new Error('The existing private IBM AT reference VM was not found');
    }
    const [rows] = await db.execute<ReferenceDigests[]>(
      `SELECT package_sha256, bios_sha256, cga_sha256, install_sha256, rights_reference
       FROM browser_reference_bindings WHERE emulator_type = 'pcjs' AND vm_name = ?`,
      [PCJS_REFERENCE_NAME],
    );
    const existing = rows[0];
    if (
      existing &&
      (existing.package_sha256 !== reference.packageDigest ||
        existing.rights_reference !== reference.rightsReference ||
        referenceRoles.some((role) => existing[`${role}_sha256`] !== fingerprints[role]))
    )
      throw new Error('A different reference package is already bound; nothing was overwritten');

    if (!(await lstat(root)).isDirectory()) throw new Error('Invalid browser media root');
    for (const name of ['firmware', 'library', 'staging']) {
      const directory = join(root, name);
      await mkdir(directory, { recursive: true, mode: 0o750 });
      if (!(await lstat(directory)).isDirectory())
        throw new Error('Invalid browser media directory');
    }
    await syncDirectory(root);
    for (const role of referenceRoles) {
      const bytes = reference.assets[role];
      const digest = fingerprints[role];
      if (bytes.length !== PCJS_REFERENCE_BYTES[role]) {
        throw new Error(`Invalid data length for ${role}`);
      }
      const destination = assetPath(root, role, digest);
      if (!existing) {
        // One writer holds the VM row lock. A killed attempt may leave either this staging name or
        // a matching immutable destination. Neither is served until the binding commits.
        const stage = join(root, 'staging', `${role}.partial`);
        await rm(stage, { force: true });
        const handle = await open(stage, 'wx', 0o640);
        try {
          await handle.writeFile(bytes);
          await handle.sync();
        } finally {
          await handle.close();
        }
        try {
          await link(stage, destination);
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
        }
        await readReferenceAsset(root, role, digest);
        await syncDirectory(assetDirectory(root, role));
        await rm(stage);
      } else {
        await readReferenceAsset(root, role, digest);
      }
    }
    if (existing) return 'already_imported';
    await db.execute(
      `INSERT INTO browser_reference_bindings
       (emulator_type, vm_name, package_sha256, bios_sha256, cga_sha256, install_sha256, rights_reference)
       VALUES ('pcjs', ?, ?, ?, ?, ?, ?)`,
      [
        PCJS_REFERENCE_NAME,
        reference.packageDigest,
        fingerprints.bios,
        fingerprints.cga,
        fingerprints.install,
        reference.rightsReference,
      ],
    );
    return 'imported';
  });
}
