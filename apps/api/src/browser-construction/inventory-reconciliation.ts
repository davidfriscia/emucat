import { canonicalPcx86Json, pcx86Compare, pcx86GeometrySchema } from '@emucat/contracts';
import type { Pcx86ConstructionDefinition } from '@emucat/contracts';
import {
  catalogFirmwareId,
  catalogTupleId,
  SOURCE_COMMIT,
  type VerifiedHardwarePackage,
} from '../browser-library/hardware/package.js';
import {
  evaluatePcx86Capability,
  type authenticatePcx86CapabilityProfile,
} from './capability-profile.js';
import { compilePcx86Definition } from './compiler.js';
import { dryRunPcx86Crosswalk } from './crosswalk.js';
import type { ConstructionPackage, ConstructionReview } from './import-package.js';
import type { InventorySnapshot } from './inventory-snapshot.js';
import { sha256, SourceFailure, type Pcx86Source } from './source.js';

type Association =
  | 'unique-exact-match'
  | 'no-match'
  | 'multiple-matches'
  | 'conflicting-evidence'
  | 'incomplete-source'
  | 'unsupported-construction'
  | 'unresolved-dependency';
type Outcome = { association: Association; reasons: string[] };
type Tuple = VerifiedHardwarePackage['tuples'][number];
type Asset = ConstructionReview['assets'][number];
type Disk = ConstructionReview['disks'][number];

function groupBy<T>(rows: readonly T[], key: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }
  return groups;
}

const tupleRoot = (tuple: Tuple) => (typeof tuple.source === 'string' ? tuple.source : null);

function unprojected(status: string): Outcome {
  return {
    association:
      status === 'unresolved-source'
        ? 'unresolved-dependency'
        : status.startsWith('unsupported-')
          ? 'unsupported-construction'
          : 'incomplete-source',
    reasons: [status],
  };
}

function historicalUses(
  definition: Pcx86ConstructionDefinition,
  tuple: Tuple,
  firmware: Map<string, VerifiedHardwarePackage['firmware'][number]>,
): Asset[] | null {
  const referencedPaths = new Set(definition.firmware.map(({ sourcePath }) => sourcePath));
  if (
    tuple.firmware.length !== referencedPaths.size ||
    tuple.firmware.some((path) => !referencedPaths.has(path))
  )
    return null;
  const result: Asset[] = [];
  for (const use of definition.firmware) {
    const entry = firmware.get(use.sourcePath);
    if (
      entry?.format !== use.format ||
      !entry.original_sha256 ||
      !entry.decoded_bytes ||
      !entry.decoded_sha256
    )
      return null;
    result.push({
      binding: use.id,
      assetId: catalogFirmwareId(definition.source.revision, use.sourcePath),
      repository: definition.source.repository,
      revision: definition.source.revision,
      sourcePath: use.sourcePath,
      originalSha256: entry.original_sha256,
      decoded: { bytes: entry.decoded_bytes, sha256: entry.decoded_sha256 },
    });
  }
  return result;
}

function historicalDisks(
  bindings: readonly VerifiedHardwarePackage['diskBindings'][number][],
  templates: Map<string, VerifiedHardwarePackage['disks'][number]>,
): Disk[] | null {
  const result: Disk[] = [];
  for (const binding of bindings) {
    const template = templates.get(binding.diskId);
    if (!template || binding.controllerIndex !== 0 || binding.driveIndex > 1) return null;
    const geometry = pcx86GeometrySchema.safeParse(template.chs);
    if (!geometry.success) return null;
    result.push({
      slot: binding.driveIndex,
      templateId: template.id,
      table: template.controller,
      type: template.drive_type,
      chs: geometry.data,
    });
  }
  return result;
}

export async function reconcileHistoricalInventory(
  construction: ConstructionPackage,
  baseline: VerifiedHardwarePackage,
  snapshot: InventorySnapshot,
  source: Pcx86Source,
  profile: ReturnType<typeof authenticatePcx86CapabilityProfile>,
) {
  const { packageSha256: historicalSha256, source: provenance } = baseline.preview;
  if (
    provenance.commit !== construction.sourceRevision ||
    provenance.repository !== construction.sourceRepository ||
    source.revision !== provenance.commit ||
    !snapshot.imports.some(
      ({ packageSha256, sourceRevision }) =>
        packageSha256 === historicalSha256 && sourceRevision === provenance.commit,
    )
  )
    throw new SourceFailure(
      'historical_receipt_mismatch',
      'Snapshot, construction and hardware inventory must share the exact verified receipt and source.',
    );
  const historicalByRoot = groupBy(baseline.tuples, (tuple) => tupleRoot(tuple) ?? '');
  const storedByRoot = groupBy(snapshot.tuples, ({ sourceRoot }) => sourceRoot ?? '');
  const membershipsByTuple = groupBy(snapshot.memberships, ({ tupleId }) => tupleId);
  const firmwareByTuple = groupBy(snapshot.firmware, ({ tupleId }) => tupleId);
  const disksByTuple = groupBy(snapshot.disks, ({ tupleId }) => tupleId);
  const originalDisks = groupBy(baseline.diskBindings, ({ tupleId }) => tupleId);
  const firmware = new Map(baseline.firmware.map((entry) => [entry.path, entry]));
  const templates = new Map(baseline.disks.map((entry) => [entry.id, entry]));
  const reviewed: ConstructionReview[] = [];
  const definitions = new Map(construction.definitions.map((entry) => [entry.digest, entry]));

  async function assess(definition: Pcx86ConstructionDefinition): Promise<Outcome> {
    const {
      digest,
      source: { root },
    } = definition;
    const historical = historicalByRoot.get(root) ?? [];
    if (!historical.length)
      return { association: 'no-match', reasons: ['no-exact-historical-source-root'] };
    if (historical.length !== 1)
      return { association: 'multiple-matches', reasons: ['multiple-historical-source-tuples'] };
    const tuple = historical[0]!;
    const tupleId = catalogTupleId(provenance.commit, tuple.id);
    const stored = storedByRoot.get(root) ?? [];
    const current = stored.find(
      (row) => row.tupleId === tupleId && row.profileId === tuple.normalized_profile,
    );
    if (!current) return { association: 'no-match', reasons: ['historical-tuple-not-in-snapshot'] };
    const evidence =
      provenance.commit === SOURCE_COMMIT ? tuple : { ...tuple, sourceCommit: provenance.commit };
    if (
      current.sourceRevision !== provenance.commit ||
      current.evidenceSha256 !== sha256(JSON.stringify(evidence)) ||
      stored.some((row) => row.sourceRevision === provenance.commit && row.tupleId !== tupleId)
    )
      return {
        association: 'conflicting-evidence',
        reasons: ['tuple-source-or-stored-evidence-mismatch'],
      };
    const memberships = membershipsByTuple.get(tupleId) ?? [];
    if (!memberships.length)
      return { association: 'no-match', reasons: ['tuple-has-no-revision-membership'] };
    if (!tuple.runtime_versions.includes('2.30'))
      return {
        association: 'unsupported-construction',
        reasons: ['historical-source-is-not-pcx86-2.30'],
      };

    const independentlyCompiled = compilePcx86Definition(
      source,
      root,
      construction.compilerVersion,
    );
    if (independentlyCompiled.definition?.digest !== digest)
      return {
        association: 'conflicting-evidence',
        reasons: ['pinned-source-closure-or-topology-differs'],
      };

    const uses = historicalUses(independentlyCompiled.definition, tuple, firmware);
    const disks = historicalDisks(originalDisks.get(tuple.id) ?? [], templates);
    if (!uses || !disks)
      return {
        association: 'unresolved-dependency',
        reasons: ['incomplete-historical-firmware-or-storage'],
      };
    const storedUses = firmwareByTuple.get(tupleId) ?? [];
    if (
      storedUses.length !== new Set(uses.map(({ assetId }) => assetId)).size ||
      uses.some((use) => {
        const entry = storedUses.find(({ assetId }) => assetId === use.assetId);
        const original = firmware.get(use.sourcePath);
        return (
          !entry ||
          entry.sourcePath !== use.sourcePath ||
          entry.sourceRevision !== use.revision ||
          entry.format !== original?.format ||
          entry.originalBytes !== original?.original_bytes ||
          entry.originalSha256 !== use.originalSha256 ||
          entry.decodedBytes !== use.decoded.bytes ||
          entry.decodedSha256 !== use.decoded.sha256
        );
      })
    )
      return {
        association: 'conflicting-evidence',
        reasons: ['stored-firmware-associations-differ'],
      };
    const storedDisks = disksByTuple.get(tupleId) ?? [];
    if (
      storedDisks.length !== disks.length ||
      disks.some(
        (disk) =>
          !storedDisks.some(
            (storedDisk) =>
              storedDisk.controllerIndex === 0 &&
              storedDisk.slot === disk.slot &&
              storedDisk.templateId === disk.templateId &&
              storedDisk.table === disk.table &&
              storedDisk.type === disk.type &&
              canonicalPcx86Json(storedDisk.chs) === canonicalPcx86Json(disk.chs),
          ),
      )
    )
      return {
        association: 'conflicting-evidence',
        reasons: ['stored-controller-slot-type-or-chs-differs'],
      };
    if (memberships.length > 512)
      return { association: 'multiple-matches', reasons: ['same-source-membership-review-limit'] };
    const candidate = { definition, assets: uses, disks };
    const inventory = memberships.map(({ profileId, revision, tupleId, attachedDigest }) => ({
      definition: independentlyCompiled.definition!,
      assets: uses,
      disks,
      membership: { profileId, revision, tupleId },
      attachedDigest,
    }));
    let report;
    try {
      report = await dryRunPcx86Crosswalk({ version: 1, candidate, inventory });
    } catch (error) {
      if (error instanceof SourceFailure && error.code === 'invalid_candidate')
        return {
          association: 'conflicting-evidence',
          reasons: ['firmware-uses-or-geometry-do-not-match-definition'],
        };
      throw error;
    }
    if (report.status !== 'unique-match') {
      return report.status === 'multiple-matches'
        ? { association: 'multiple-matches', reasons: ['multiple-exact-revision-memberships'] }
        : {
            association: 'conflicting-evidence',
            reasons: [...new Set(report.conflicts.flatMap(({ reasons }) => reasons))],
          };
    }
    const match = report.matches[0]!;
    const reasons = [
      ...(memberships[0]?.state === 'retired' ? ['retired-revision'] : []),
      ...(storedUses.some(({ retired }) => retired) ? ['retired-firmware'] : []),
      ...(storedDisks.some(({ retired }) => retired) ? ['retired-disk-template'] : []),
    ];
    if (!reasons.length)
      reviewed.push({
        definitionDigest: digest,
        assets: uses,
        disks,
        inventory: inventory.map((entry) => ({
          ...entry,
          tupleEvidenceSha256: current.evidenceSha256,
        })),
        attach: match,
      });
    return { association: 'unique-exact-match', reasons };
  }

  const roots = [];
  for (const { root, status: projection, digest } of construction.inventory) {
    const definition = digest ? definitions.get(digest) : undefined;
    const admission = definition ? await evaluatePcx86Capability(definition, profile) : null;
    const outcome: Outcome = !definition
      ? unprojected(projection)
      : !admission?.admitted
        ? {
            association: 'unsupported-construction',
            reasons: [admission?.reason.code ?? 'not-evaluated'],
          }
        : await assess(definition);
    roots.push({
      root,
      digest: digest ?? null,
      projection,
      runtimeAdmission: admission?.admitted
        ? 'admitted'
        : (admission?.reason.code ?? 'not-evaluated'),
      ...outcome,
    });
  }
  const byRoot = new Map(roots.map((row) => [row.root, row]));
  const configurations = [...baseline.tuples]
    .sort((a, b) => pcx86Compare(a.id, b.id))
    .map((tuple) => {
      const tupleId = catalogTupleId(provenance.commit, tuple.id);
      const sourceRoot = tupleRoot(tuple);
      const row = sourceRoot ? byRoot.get(sourceRoot) : undefined;
      return {
        tupleId,
        profileId: tuple.normalized_profile,
        sourceRoot,
        definitionDigest: row?.digest ?? null,
        association: row?.association ?? 'no-match',
        reasons: row?.reasons ?? [
          sourceRoot?.endsWith('.json')
            ? 'legacy-json-source-not-an-xml-root'
            : 'no-inventory-root',
        ],
        memberships: (membershipsByTuple.get(tupleId) ?? []).map(
          ({ revision, state, attachedDigest }) => ({
            revision,
            state,
            attachedDigest,
          }),
        ),
        l2: 'not-run',
        l3: 'not-run',
        abi3LaunchEligibility: 'not-established',
      };
    });
  return {
    report: {
      format: 'emucat.pcx86.inventory-reconciliation',
      version: 1,
      historicalSha256,
      snapshotSha256: snapshot.snapshotSha256,
      constructionSha256: construction.packageSha256,
      sourceRevision: provenance.commit,
      profileSha256: profile.sha256,
      roots,
      configurations,
    },
    reviewed,
  };
}
