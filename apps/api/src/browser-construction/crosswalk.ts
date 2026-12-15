import {
  canonicalPcx86Json,
  pcx86Compare,
  pcx86ConstructionSchema,
  pcx86FontRoutes,
  pcx86GeometrySchema,
  pcx86Revision,
  pcx86Sha256,
  pcx86SourcePath,
  verifyPcx86Construction,
} from '@emucat/contracts';
import type { Pcx86ConstructionDefinition } from '@emucat/contracts';
import { z } from 'zod';
import {
  catalogFirmwareId,
  diskIdSchema,
  profileIdSchema,
  tupleIdSchema,
} from '../browser-library/hardware/package.js';
import { SourceFailure } from './source.js';

export const pcx86CrosswalkAssetSchema = z.strictObject({
  binding: z
    .string()
    .max(48)
    .regex(/^[A-Za-z][A-Za-z0-9_-]*$/),
  assetId: z.string().regex(/^firmware-[0-9a-f]{32}$/),
  repository: z.literal('davidfriscia/pcjs'),
  revision: pcx86Revision,
  sourcePath: pcx86SourcePath,
  originalSha256: pcx86Sha256.optional(),
  decoded: z.strictObject({
    bytes: z
      .number()
      .int()
      .min(1)
      .max(512 * 1024),
    sha256: pcx86Sha256,
  }),
});
export const pcx86CrosswalkDiskSchema = z.strictObject({
  slot: z.number().int().min(0).max(1),
  templateId: diskIdSchema,
  table: z.enum(['XT', 'AT', 'COMPAQ']),
  type: z.number().int().min(0).max(47),
  chs: pcx86GeometrySchema,
});
const evidence = {
  definition: pcx86ConstructionSchema,
  assets: z.array(pcx86CrosswalkAssetSchema).max(16),
  disks: z.array(pcx86CrosswalkDiskSchema).max(2),
};
export const pcx86CrosswalkMembershipSchema = z.strictObject({
  profileId: profileIdSchema,
  revision: z.number().int().min(1).max(0xffffffff),
  tupleId: tupleIdSchema,
});
const candidateSchema = z.strictObject(evidence);
export const pcx86CrosswalkHistoricalSchema = z.strictObject({
  ...evidence,
  membership: pcx86CrosswalkMembershipSchema,
  attachedDigest: pcx86Sha256.nullable(),
});
const inputSchema = z.strictObject({
  version: z.literal(1),
  candidate: candidateSchema,
  inventory: z.array(pcx86CrosswalkHistoricalSchema).max(512),
});
type Evidence = z.infer<typeof candidateSchema>;
type Membership = z.infer<typeof pcx86CrosswalkMembershipSchema>;
type Conflict =
  | 'source_provenance'
  | 'hardware_semantics'
  | 'firmware_identity'
  | 'storage_association'
  | 'immutable_attachment'
  | 'duplicate_membership';

function sourceIdentity(value: Pcx86ConstructionDefinition) {
  const { repository, revision, root, closure } = value.source;
  return canonicalPcx86Json({ repository, revision, root, closure });
}
function hardware(value: Pcx86ConstructionDefinition) {
  // Relative construction order, local IDs and all effective fields are significant.
  return canonicalPcx86Json(value.components);
}
function assetIdentity(value: Evidence) {
  return canonicalPcx86Json({
    uses: [...value.definition.firmware]
      .map(({ id, consumer, role, format, sourcePath, required }) => ({
        id,
        consumer,
        role,
        format,
        sourcePath,
        required,
      }))
      .sort((a, b) => pcx86Compare(a.id, b.id)),
    assets: [...value.assets].sort((a, b) => pcx86Compare(a.binding, b.binding)),
  });
}
function diskIdentity(value: Evidence) {
  return canonicalPcx86Json([...value.disks].sort((a, b) => a.slot - b.slot));
}
function validAssets(value: Evidence): boolean {
  const { definition, assets } = value;
  return (
    definition.firmware.length === assets.length &&
    definition.firmware.every((use) => {
      const matches = assets.filter((asset) => asset.binding === use.id);
      const match = matches[0];
      const consumer = definition.components.find((part) => part.id === use.consumer);
      const size =
        consumer?.type === 'rom'
          ? consumer.length
          : consumer?.type === 'video' && consumer.font.kind === 'asset'
            ? pcx86FontRoutes[consumer.font.layout].bytes
            : undefined;
      return (
        matches.length === 1 &&
        match &&
        match.sourcePath === use.sourcePath &&
        match.repository === definition.source.repository &&
        match.revision === definition.source.revision &&
        match.assetId === catalogFirmwareId(definition.source.revision, use.sourcePath) &&
        (size === undefined || match.decoded.bytes === size) &&
        (use.originalSha256 === undefined || match.originalSha256 === use.originalSha256) &&
        (use.decoded === undefined ||
          canonicalPcx86Json(match.decoded) === canonicalPcx86Json(use.decoded))
      );
    })
  );
}
function validDisks(value: Evidence): boolean {
  const controller = value.definition.components.find((part) => part.type === 'hdc');
  if (!controller) return value.disks.length === 0;
  const slots = controller.slots.filter(({ constraint }) => constraint !== null);
  return (
    slots.length === value.disks.length &&
    slots.every(({ index, constraint }) => {
      const matches = value.disks.filter((disk) => disk.slot === index);
      const match = matches[0];
      return (
        matches.length === 1 &&
        match &&
        constraint &&
        match.type === constraint.type &&
        match.table === controller.table &&
        match.templateId === `${match.table.toLowerCase()}-type-${constraint.type}` &&
        match.chs.every((value, slot) => value === constraint.chs[slot])
      );
    })
  );
}

export interface Pcx86CrosswalkReport {
  status: 'zero-matches' | 'unique-match' | 'multiple-matches' | 'conflict';
  candidateDigest: string;
  matches: Membership[];
  conflicts: { membership: Membership; reasons: Conflict[] }[];
  disposition: 'none' | 'review-attachment' | 'already-attached';
}

export async function dryRunPcx86Crosswalk(raw: unknown): Promise<Pcx86CrosswalkReport> {
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success)
    throw new SourceFailure(
      'invalid_crosswalk',
      'Crosswalk evidence has an invalid or incomplete shape.',
    );
  const { candidate, inventory } = parsed.data;
  if (
    !(await verifyPcx86Construction(candidate.definition)).ok ||
    !validAssets(candidate) ||
    !validDisks(candidate)
  )
    throw new SourceFailure(
      'invalid_candidate',
      'Candidate must have an exact verified definition and asset and storage evidence.',
    );
  const key = (membership: Membership) => canonicalPcx86Json(membership);
  const identities = new Map<string, number>();
  for (const { membership } of inventory) {
    const id = key(membership);
    identities.set(id, (identities.get(id) ?? 0) + 1);
  }
  const matches: Pcx86CrosswalkReport['matches'] = [];
  const conflicts: Pcx86CrosswalkReport['conflicts'] = [];
  let attached = false;
  for (const row of [...inventory].sort((a, b) =>
    pcx86Compare(key(a.membership), key(b.membership)),
  )) {
    if (row.definition.source.root !== candidate.definition.source.root) continue;
    const reasons: Conflict[] = [];
    if ((identities.get(key(row.membership)) ?? 0) > 1) reasons.push('duplicate_membership');
    if (sourceIdentity(row.definition) !== sourceIdentity(candidate.definition))
      reasons.push('source_provenance');
    if (
      !(await verifyPcx86Construction(row.definition)).ok ||
      hardware(row.definition) !== hardware(candidate.definition)
    )
      reasons.push('hardware_semantics');
    if (!validAssets(row) || assetIdentity(row) !== assetIdentity(candidate))
      reasons.push('firmware_identity');
    if (!validDisks(row) || diskIdentity(row) !== diskIdentity(candidate))
      reasons.push('storage_association');
    if (row.attachedDigest !== null && row.attachedDigest !== candidate.definition.digest)
      reasons.push('immutable_attachment');
    if (reasons.length) conflicts.push({ membership: row.membership, reasons });
    else {
      matches.push(row.membership);
      attached ||= row.attachedDigest !== null;
    }
  }
  // Treat conflicting rows conservatively, even if a separate row is an exact match.
  const status =
    matches.length > 1
      ? 'multiple-matches'
      : conflicts.length
        ? 'conflict'
        : matches.length === 1
          ? 'unique-match'
          : 'zero-matches';
  conflicts.sort((a, b) => pcx86Compare(canonicalPcx86Json(a), canonicalPcx86Json(b)));
  return {
    status,
    candidateDigest: candidate.definition.digest,
    matches,
    conflicts,
    disposition:
      status === 'unique-match' ? (attached ? 'already-attached' : 'review-attachment') : 'none',
  };
}
