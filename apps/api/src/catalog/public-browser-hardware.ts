import {
  generatedConstruction,
  pcx86ConstructionSchema,
  type BrowserVmIdentity,
  type Pcx86GeneratedComponent,
  type PublicBrowserHardware,
} from '@emucat/contracts';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import { curatedMachine } from '../browser-workbench/curated-hardware.js';
import { ApiError } from '../errors.js';
import { vmNotDeleting } from '../cleanup/vm-deletion-reservations.js';

function summarize(title: string, components: readonly Pcx86GeneratedComponent[]) {
  const cpu = components.find((component) => component.type === 'cpu');
  const video = components
    .filter((component) => component.type === 'video')
    .map(({ model }) => model.toUpperCase())
    .join(', ');
  return {
    title,
    cpu: cpu?.model ?? null,
    cpuHz: cpu?.hz ?? null,
    memoryBytes: components
      .filter((component) => component.type === 'ram')
      .reduce((sum, component) => sum + component.length, 0),
    video: video || null,
  };
}

interface PublicHardwareRow extends RowDataPacket {
  tuple_id: string | null;
  tuple_title: string | null;
  legacy_digest: string | null;
  legacy_definition: Buffer | null;
  generated_title: string | null;
  generated_definition: unknown;
}

/** Project actual configured components, never launch readiness, firmware or storage bindings. */
export async function publicBrowserHardware(
  pool: Pool,
  vm: BrowserVmIdentity,
): Promise<PublicBrowserHardware | null> {
  const [[row]] = await pool.execute<PublicHardwareRow[]>(
    `SELECT h.tuple_id, JSON_VALUE(t.evidence, '$.display_name') AS tuple_title,
       LOWER(HEX(c.definition_digest)) AS legacy_digest, legacy.canonical_content AS legacy_definition,
       COALESCE(r.title, g.title) AS generated_title, d.definition AS generated_definition
     FROM virtual_machines AS vm
     JOIN browser_vms AS b USING (emulator_type, vm_name, execution_model)
     LEFT JOIN browser_vm_hardware AS h USING (emulator_type, vm_name)
     LEFT JOIN browser_hardware_tuples AS t ON t.id = h.tuple_id
     LEFT JOIN browser_vm_construction_binding AS c USING (emulator_type, vm_name)
     LEFT JOIN browser_machine_construction_definitions AS legacy ON legacy.definition_digest = c.definition_digest
     LEFT JOIN browser_generated_vm_bindings AS g USING (emulator_type, vm_name)
     LEFT JOIN browser_generated_hardware_revisions AS r ON r.vm_id = b.storage_id
       AND r.revision = (SELECT MAX(revision) FROM browser_generated_hardware_revisions WHERE vm_id = b.storage_id)
     LEFT JOIN browser_generated_definitions AS d ON d.definition_digest = COALESCE(r.definition_digest, g.definition_digest)
     WHERE vm.emulator_type = ? AND vm.vm_name = ? AND vm.visibility = 'public' AND ${vmNotDeleting('vm')}`,
    [vm.emulatorType, vm.vmName],
  );
  if (!row) throw new ApiError(404, 'vm_not_found', 'Virtual machine not found');
  if (row.generated_title !== null) {
    const definition = generatedConstruction.parse(
      typeof row.generated_definition === 'string'
        ? JSON.parse(row.generated_definition)
        : row.generated_definition,
    );
    return summarize(row.generated_title, definition.components);
  }
  if (row.tuple_title === null) return null;
  if (row.legacy_definition) {
    const canonical = z
      .record(z.string(), z.unknown())
      .parse(JSON.parse(row.legacy_definition.toString('utf8')));
    const definition = pcx86ConstructionSchema.parse({ ...canonical, digest: row.legacy_digest });
    return summarize(row.tuple_title, definition.components);
  }
  const machine = row.tuple_id ? curatedMachine(row.tuple_id) : undefined;
  return machine
    ? {
        title: row.tuple_title,
        cpu: machine.cpu,
        cpuHz: machine.cpuHz,
        memoryBytes: machine.conventionalBytes + machine.extendedBytes,
        video: machine.video,
      }
    : null;
}
