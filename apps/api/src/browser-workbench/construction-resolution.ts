import {
  canonicalPcx86Json,
  constructionFirmwareUseSchema,
  pcx86FontRoutes,
  type BrowserCreatorConfiguration,
  type BrowserCreatorDisk,
  type ConstructionBrowserLaunch,
  type HardwareSelection,
  type Pcx86ConstructionDefinition,
} from '@emucat/contracts';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import {
  constructionFloppyGeometries,
  evaluatePcx86Capability,
} from '../browser-construction/capability-profile.js';
import { sha256 } from '../browser-construction/source.js';
import { readDecodedFirmware } from '../browser-library/hardware/store.js';
import { UploadGate } from '../media/uploads.js';
import type { ConstructionRuntime } from './construction-runtime.js';

type Database = Pool | PoolConnection;
type FirmwareUse = ConstructionBrowserLaunch['firmware'][number];
type Media = ConstructionBrowserLaunch['media'];
export const constructionGeometryBytes = (chs: readonly number[]) =>
  chs.reduce((size, axis) => size * axis, 1);
const equal = (a: unknown, b: unknown) => canonicalPcx86Json(a) === canonicalPcx86Json(b);
const deskProBios = new Map([
  ['256fab4c5e5f76c9e9d029e45030176ab6eadba5e5a162d5a7b576887b1f0921', 'Rev E'],
  ['834ce0ae3865e1be69c81eaedf32e7d663b4927c29dcea38748659bf15da4d43', 'Rev F'],
  ['fe25babe6bc7281f19a90c5bd8d958d35b2c2c98c6897da7773fb20b790e234a', 'Rev J.4'],
]);

interface FirmwareRow extends RowDataPacket {
  use: string;
  assetId: string;
  sourcePath: string;
  sourceRevision: string;
  format: string;
  originalSha256: string | null;
  assetOriginalSha256: string | null;
  originalBytes: number | null;
  decodedSha256: string;
  assetDecodedSha256: string | null;
  decodedBytes: number;
  assetDecodedBytes: number | null;
  retired: number;
}

interface DiskRow extends RowDataPacket {
  id: string;
  controller: BrowserCreatorDisk['controller'];
  driveType: number;
  cylinders: number;
  heads: number;
  sectors: number;
  sectorBytes: number;
  logicalBytes: number;
  retired: number;
}

export interface ResolvedConstruction {
  definition: Pcx86ConstructionDefinition;
  runtime: ConstructionRuntime;
  qualification: 'experimental' | 'validated';
  firmware: FirmwareUse[];
  media: Media;
}

const firmwareReads = new UploadGate(8);
export class ConstructionFirmwareBusy extends Error {}

export async function readConstructionFirmware(root: string, use: FirmwareUse) {
  if (!firmwareReads.tryEnter())
    throw new ConstructionFirmwareBusy('Too many firmware reads; try again');
  try {
    return await readDecodedFirmware(
      root,
      { size: use.originalBytes, sha256: use.originalSha256 },
      { size: use.decoded.bytes, sha256: use.decoded.sha256 },
      use.format,
    );
  } finally {
    firmwareReads.leave();
  }
}

export async function resolveConstruction(
  db: Database,
  configuration: BrowserCreatorConfiguration,
  definition: Pcx86ConstructionDefinition,
  runtime: ConstructionRuntime,
  options: {
    mediaRoot: string;
    onFirmwareError: (error: unknown, firmwareId: string) => void;
    verifyFirmware?: boolean | undefined;
  },
  lock: boolean,
): Promise<ResolvedConstruction | undefined> {
  const { reasons, profileId, revision, tupleId } = configuration;
  const selection = [profileId, revision, tupleId];
  const digest = Buffer.from(definition.digest, 'hex');
  const suffix = lock ? ' FOR UPDATE' : '';
  const [[reviews], admission] = await Promise.all([
    db.execute<(RowDataPacket & { qualification: BrowserCreatorConfiguration['qualification'] })[]>(
      `SELECT qualification FROM browser_construction_qualification_reviews
       WHERE profile_id = ? AND revision = ? AND tuple_id = ? AND definition_digest = ?
         AND archive_digest = ? AND capability_digest = ? ORDER BY id DESC LIMIT 1${suffix}`,
      [
        ...selection,
        digest,
        Buffer.from(runtime.identity.archiveSha256, 'hex'),
        Buffer.from(runtime.identity.profile.sha256, 'hex'),
      ],
    ),
    evaluatePcx86Capability(definition, runtime.profile),
  ]);
  const qualification = reviews[0]?.qualification;
  configuration.qualification =
    configuration.qualification === 'unsupported'
      ? 'unsupported'
      : (qualification ?? 'inventoried');
  if (!admission.admitted) {
    const code = admission.reason.code;
    reasons.push(code === 'definition_invalid' ? 'construction_definition_invalid' : code);
  }
  if (qualification !== 'experimental' && qualification !== 'validated') {
    reasons.push(qualification === 'unsupported' ? 'unsupported' : 'qualification_pending');
  }
  const deskPro =
    configuration.family === 'compaq/deskpro386' &&
    configuration.construction?.chipset === 'deskpro386' &&
    configuration.construction.diskTable === 'COMPAQ';
  const previewStorage =
    deskPro &&
    reasons.every(
      (reason) => reason === 'revision_not_published' || reason === 'qualification_pending',
    );
  if (reasons.length && !previewStorage) return;
  const { parameters, budgets } = runtime.profile;
  const fdc = definition.components.find((part) => part.type === 'fdc');
  const hdc = definition.components.find((part) => part.type === 'hdc');
  if (!fdc) {
    reasons.push('construction_definition_invalid');
    return;
  }
  const floppy: Media['floppy'] = {
    controller: fdc.id,
    slots: fdc.slots.map(({ id, capacityKiB }) => ({
      id,
      capacityKiB,
      supportedGeometries: constructionFloppyGeometries(runtime.profile, capacityKiB),
      selected: null,
    })),
  };
  if (floppy.slots.some((slot) => !slot.supportedGeometries.length)) {
    reasons.push('unsupported_media_geometry');
    return;
  }
  configuration.floppyBays = floppy.slots.map(({ id, capacityKiB, supportedGeometries }) => ({
    id,
    capacityKiB,
    mediaKiB: supportedGeometries.map((geometry) => constructionGeometryBytes(geometry) / 1024),
  }));
  const hardDisk: Media['hardDisk'] = hdc
    ? {
        controller: hdc.id,
        model: hdc.model,
        table: hdc.table,
        interface: hdc.interface,
        slots: hdc.slots.flatMap(({ index, constraint }) =>
          index === 0 || index === 1
            ? [
                {
                  index,
                  constraint,
                  selectable:
                    index === 0 &&
                    constraint !== null &&
                    parameters.hardDisk.selectable.includes(index),
                  selected: null,
                },
              ]
            : [],
        ),
      }
    : null;
  const [[assets], [disks]] = await Promise.all([
    db.execute<FirmwareRow[]>(
      `SELECT a.use_id AS \`use\`, f.id AS assetId, f.source_path AS sourcePath,
       i.source_commit AS sourceRevision, JSON_VALUE(f.evidence, '$.format') AS format,
       LOWER(HEX(a.original_sha256)) AS originalSha256, f.original_sha256 AS assetOriginalSha256,
       LOWER(HEX(a.decoded_sha256)) AS decodedSha256, f.decoded_sha256 AS assetDecodedSha256,
       f.original_bytes AS originalBytes, a.decoded_bytes AS decodedBytes,
       f.decoded_bytes AS assetDecodedBytes, f.retired
       FROM browser_hardware_construction_asset_uses a
       JOIN browser_firmware_assets f ON f.id = a.firmware_id
       JOIN browser_hardware_imports i ON i.package_sha256 = f.package_sha256
       WHERE a.profile_id = ? AND a.revision = ? AND a.tuple_id = ? AND a.definition_digest = ?
       LIMIT 17${suffix}`,
      [...selection, digest],
    ),
    hardDisk?.slots.some((slot) => slot.selectable)
      ? db.execute<DiskRow[]>(
          `SELECT d.id, d.controller, d.drive_type AS driveType, d.cylinders, d.heads,
           d.sectors_per_track AS sectors, d.bytes_per_sector AS sectorBytes,
           d.logical_bytes AS logicalBytes, d.retired FROM browser_hardware_tuple_disks td
           JOIN browser_disk_templates d ON d.id = td.disk_id
           WHERE td.tuple_id = ? AND td.controller_index = 0 AND td.drive_index = 0
           LIMIT 49${suffix}`,
          [tupleId],
        )
      : Promise.resolve<[DiskRow[]]>([[]]),
  ]);
  const issue = (code: BrowserCreatorConfiguration['reasons'][number]) => {
    if (!reasons.includes(code)) reasons.push(code);
  };
  const primary = hardDisk?.slots.find(({ selectable }) => selectable);
  if (hardDisk && primary) {
    for (const disk of disks) {
      const chs = parameters.hardDisk.shapes[hardDisk.table][disk.driveType];
      if (
        !disk.retired &&
        disk.controller === hardDisk.table &&
        parameters.hardDisk.types[hardDisk.table].includes(disk.driveType) &&
        chs &&
        equal(chs, [disk.cylinders, disk.heads, disk.sectors, disk.sectorBytes]) &&
        constructionGeometryBytes(chs) === disk.logicalBytes &&
        disk.logicalBytes <= Math.min(budgets.hardDiskBytes, budgets.selectedMediaBytes) &&
        (!primary.constraint ||
          (primary.constraint.type === disk.driveType && equal(primary.constraint.chs, chs)))
      )
        configuration.diskSlots[0]?.templates.push({
          id: disk.id,
          controller: disk.controller,
          driveType: disk.driveType,
          chs,
          logicalBytes: disk.logicalBytes,
        });
    }
  }
  if (assets.length !== definition.firmware.length) issue('firmware_binding_mismatch');
  const firmware: FirmwareUse[] = [];
  for (const use of definition.firmware) {
    const asset = assets.find((row) => row.use === use.id);
    if (!asset || asset.retired || !asset.originalBytes) {
      issue('firmware_unavailable');
      continue;
    }
    const expected = constructionFirmwareUseSchema.safeParse({
      use: use.id,
      assetId: asset.assetId,
      consumer: use.consumer,
      role: use.role,
      sourcePath: asset.sourcePath,
      sourceRevision: asset.sourceRevision,
      format: asset.format,
      originalSha256: asset.originalSha256,
      originalBytes: asset.originalBytes,
      decoded: { bytes: asset.decodedBytes, sha256: asset.decodedSha256 },
    });
    const consumer = definition.components.find((part) => part.id === use.consumer);
    const size =
      consumer?.type === 'rom'
        ? consumer.length
        : consumer?.type === 'video' && consumer.font.kind === 'asset'
          ? pcx86FontRoutes[consumer.font.layout].bytes
          : undefined;
    if (
      !expected.success ||
      asset.sourceRevision !== definition.source.revision ||
      asset.sourcePath !== use.sourcePath ||
      asset.format !== use.format ||
      asset.originalSha256 !== asset.assetOriginalSha256 ||
      (use.originalSha256 !== undefined && asset.originalSha256 !== use.originalSha256) ||
      asset.decodedSha256 !== asset.assetDecodedSha256 ||
      asset.decodedBytes !== asset.assetDecodedBytes ||
      asset.decodedBytes !== size ||
      (use.decoded !== undefined && !equal(expected.data.decoded, use.decoded))
    ) {
      issue('firmware_binding_mismatch');
      continue;
    }
    try {
      if (options.verifyFirmware !== false && !reasons.length)
        await readConstructionFirmware(options.mediaRoot, expected.data);
      firmware.push(expected.data);
    } catch (error) {
      if (error instanceof ConstructionFirmwareBusy) {
        issue('firmware_verification_busy');
        break;
      }
      options.onFirmwareError(error, asset.assetId);
      issue(
        (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? 'firmware_unavailable'
          : 'firmware_integrity_failed',
      );
    }
  }
  const firmwareBytes = firmware.reduce((total, use) => total + use.decoded.bytes, 0);
  if (firmwareBytes > budgets.firmwareBytes) issue('resource_budget_exceeded');
  if (configuration.diskSlots[0])
    configuration.diskSlots[0].templates = configuration.diskSlots[0].templates.filter(
      (disk) => disk.logicalBytes + firmwareBytes <= budgets.transferBytes,
    );
  if (
    deskPro &&
    configuration.construction &&
    firmware.length === definition.firmware.length &&
    configuration.diskSlots[0]?.templates.length === 1 &&
    hdc?.slots[0]?.constraint &&
    hdc.slots[1]?.constraint === null
  ) {
    const bios = firmware.find(({ role }) => role === 'bios');
    const revision = bios && deskProBios.get(bios.decoded.sha256);
    if (revision) configuration.construction.biosRevision = revision;
    // Group only exact hardware twins. Source provenance and primary-disk type are not hardware.
    configuration.construction.deskProStorageGroup = sha256(
      canonicalPcx86Json({
        engine: definition.engine,
        components: definition.components.map((part) => {
          const fields = Object.fromEntries(
            Object.entries(part).filter(([field]) => field !== 'sourcePath'),
          );
          return part.type === 'hdc'
            ? {
                ...fields,
                slots: part.slots.map((slot) =>
                  slot.index === 0 ? { ...slot, constraint: null } : slot,
                ),
              }
            : fields;
        }),
        firmware: firmware.map(
          ({
            use,
            consumer,
            role,
            sourcePath,
            format,
            originalSha256,
            originalBytes,
            decoded,
          }) => ({
            use,
            consumer,
            role,
            sourcePath,
            format,
            originalSha256,
            originalBytes,
            decoded,
          }),
        ),
      }),
    );
  }
  if (reasons.length) return;
  if (qualification !== 'experimental' && qualification !== 'validated') return;
  return { definition, runtime, qualification, firmware, media: { floppy, hardDisk } };
}

export async function recordConstructionQualification(
  db: PoolConnection,
  selection: HardwareSelection,
  review: {
    definitionDigest: string;
    archiveSha256: string;
    profileSha256: string;
    qualification: BrowserCreatorConfiguration['qualification'];
    evidenceKind: 'owner_reported' | 'automated';
    evidence: string;
  },
  reviewer: string,
) {
  const key = [
    selection.profileId,
    selection.revision,
    selection.tupleId,
    Buffer.from(review.definitionDigest, 'hex'),
  ];
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT 1 FROM browser_hardware_membership_construction
     WHERE profile_id = ? AND revision = ? AND tuple_id = ? AND definition_digest = ? FOR UPDATE`,
    key,
  );
  if (!rows.length) return false;
  await db.execute(
    `INSERT INTO browser_construction_qualification_reviews
     (profile_id, revision, tuple_id, definition_digest, archive_digest, capability_digest,
      qualification, evidence_kind, evidence, reviewed_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      ...key,
      Buffer.from(review.archiveSha256, 'hex'),
      Buffer.from(review.profileSha256, 'hex'),
      review.qualification,
      review.evidenceKind,
      review.evidence,
      reviewer,
    ],
  );
  return true;
}
