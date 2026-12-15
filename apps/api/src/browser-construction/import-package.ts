import {
  canonicalPcx86Json,
  pcx86Compare,
  pcx86ConstructionSchema,
  pcx86Revision,
  pcx86Sha256,
  verifyPcx86Construction,
} from '@emucat/contracts';
import type { Pcx86ConstructionDefinition } from '@emucat/contracts';
import { z } from 'zod';
import { SOURCE_COMMIT, SOURCE_REPOSITORY } from '../browser-library/hardware/package.js';
import {
  dryRunPcx86Crosswalk,
  pcx86CrosswalkAssetSchema,
  pcx86CrosswalkDiskSchema,
  pcx86CrosswalkHistoricalSchema,
  pcx86CrosswalkMembershipSchema,
} from './crosswalk.js';
import type { Pcx86Source } from './source.js';
import { sha256, SourceFailure } from './source.js';

export const MAX_CONSTRUCTION_PACKAGE = 16 * 1024 * 1024;
const compilerVersion = z.literal('1.0.0');
const reference = z.strictObject({
  root: z
    .string()
    .regex(/^(machines|devices)\/pcx86\/[a-zA-Z0-9_/.-]+\.xml$/)
    .max(512),
  status: z
    .string()
    .regex(/^[a-z-]+$/)
    .max(64),
  digest: pcx86Sha256.optional(),
});
const crosswalkSchema = z
  .array(
    z.strictObject({
      definitionDigest: pcx86Sha256,
      assets: z.array(pcx86CrosswalkAssetSchema).max(16),
      disks: z.array(pcx86CrosswalkDiskSchema).max(2),
      inventory: z
        .array(pcx86CrosswalkHistoricalSchema.extend({ tupleEvidenceSha256: pcx86Sha256 }))
        .max(512),
      attach: pcx86CrosswalkMembershipSchema.nullable(),
    }),
  )
  .max(512);
const bodyFields = {
  format: z.literal('emucat.pcx86.construction-inventory'),
  sourceRepository: z.literal(SOURCE_REPOSITORY),
  compilerVersion,
  inventory: z.array(reference).min(1).max(512),
  definitions: z.array(pcx86ConstructionSchema).max(512),
  crosswalk: crosswalkSchema.optional(),
};
const baselineSource = { version: z.literal(1), sourceRevision: z.literal(SOURCE_COMMIT) };
const extensionSource = { version: z.literal(2), sourceRevision: pcx86Revision };
const packageSchema = z.discriminatedUnion('version', [
  z.strictObject({ ...bodyFields, ...baselineSource, packageSha256: pcx86Sha256 }),
  z.strictObject({ ...bodyFields, ...extensionSource, packageSha256: pcx86Sha256 }),
]);
export type ConstructionPackage = z.infer<typeof packageSchema>;
export type ConstructionReview = z.infer<typeof crosswalkSchema>[number];

function digestOf(body: Omit<ConstructionPackage, 'packageSha256'>) {
  return sha256(Buffer.from(canonicalPcx86Json(body)));
}

export async function verifyConstructionPackage(raw: unknown): Promise<ConstructionPackage> {
  const parsed = packageSchema.safeParse(raw);
  if (!parsed.success)
    throw new SourceFailure('invalid_package', 'Invalid construction inventory package shape.');
  const { packageSha256, ...body } = parsed.data;
  if (body.version === 2 && body.sourceRevision === SOURCE_COMMIT)
    throw new SourceFailure(
      'invalid_package',
      'The historical baseline requires package version 1.',
    );
  if (digestOf(body) !== packageSha256)
    throw new SourceFailure('invalid_package_digest', 'Construction package digest mismatch.');

  const definitions = new Map<string, Pcx86ConstructionDefinition>();
  for (const definition of body.definitions) {
    const { root, revision, compiler } = definition.source;
    if (
      definitions.has(root) ||
      revision !== body.sourceRevision ||
      compiler !== body.compilerVersion ||
      !(await verifyPcx86Construction(definition)).ok
    )
      throw new SourceFailure(
        'invalid_definition',
        'Invalid construction package definition.',
        root,
      );
    definitions.set(root, definition);
  }
  let previous = '';
  for (const row of body.inventory) {
    if (
      pcx86Compare(previous, row.root) >= 0 ||
      (row.status === 'fully-projected') !== (row.digest !== undefined) ||
      row.digest !== definitions.get(row.root)?.digest
    )
      throw new SourceFailure(
        'invalid_inventory',
        'Construction inventory does not match its definitions.',
        row.root,
      );
    previous = row.root;
    definitions.delete(row.root);
  }
  if (definitions.size)
    throw new SourceFailure(
      'invalid_inventory',
      'Construction definitions are missing inventory rows.',
    );
  const reviewed = new Set<string>();
  const memberships = new Set<string>();
  const digests = new Set(body.definitions.map(({ digest }) => digest));
  for (const { definitionDigest, attach } of body.crosswalk ?? []) {
    const key = canonicalPcx86Json(attach);
    if (
      !digests.has(definitionDigest) ||
      reviewed.has(definitionDigest) ||
      (attach && memberships.has(key))
    )
      throw new SourceFailure(
        'invalid_crosswalk',
        'Crosswalk targets an unknown or duplicate construction identity.',
      );
    reviewed.add(definitionDigest);
    if (attach) memberships.add(key);
  }
  return parsed.data;
}

export async function prepareConstructionPackage(
  source: Pcx86Source,
  expected: unknown,
): Promise<ConstructionPackage> {
  const { compilePcx86Definition } = await import('./compiler.js');
  const baseline = z
    .object({
      revision: pcx86Revision,
      compiler: compilerVersion,
      results: z.array(reference.loose()).min(1).max(512),
    })
    .parse(expected);
  if (source.revision !== baseline.revision)
    throw new SourceFailure(
      'invalid_revision',
      'Projection evidence must match the pinned source.',
    );
  const definitions: Pcx86ConstructionDefinition[] = [];
  const inventory = [...baseline.results]
    .sort((a, b) => pcx86Compare(a.root, b.root))
    .map(({ root, status, digest }) => {
      const result = compilePcx86Definition(source, root, baseline.compiler);
      if (result.status !== status || result.definition?.digest !== digest)
        throw new SourceFailure(
          'projection_mismatch',
          'Compiled projection differs from the inventory evidence.',
          root,
        );
      if (result.definition) definitions.push(result.definition);
      return { root, status, digest };
    });
  const body = {
    format: 'emucat.pcx86.construction-inventory',
    version: baseline.revision === SOURCE_COMMIT ? 1 : 2,
    sourceRepository: SOURCE_REPOSITORY,
    sourceRevision: baseline.revision,
    compilerVersion: baseline.compiler,
    inventory,
    definitions,
  } as const;
  return verifyConstructionPackage({ ...body, packageSha256: digestOf(body) });
}

export async function reviewedConstructionPackage(data: ConstructionPackage, raw: unknown) {
  const { packageSha256: previous, ...base } = data;
  if (!previous || base.crosswalk)
    throw new SourceFailure('invalid_crosswalk', 'Review must start with an unreviewed package.');
  const body = { ...base, crosswalk: crosswalkSchema.parse(raw) };
  return verifyConstructionPackage({ ...body, packageSha256: digestOf(body) });
}

export async function reviewConstructionAssociation(
  definition: Pcx86ConstructionDefinition,
  review: ConstructionReview,
) {
  const { assets, disks, inventory, attach } = review;
  try {
    const report = await dryRunPcx86Crosswalk({
      version: 1,
      candidate: { definition, assets, disks },
      inventory: inventory.map((entry) => {
        const historical: Partial<typeof entry> = { ...entry };
        delete historical.tupleEvidenceSha256;
        return historical;
      }),
    });
    return {
      status: report.status,
      matches: report.matches,
      conflicts: report.conflicts,
      attachable:
        attach !== null &&
        report.status === 'unique-match' &&
        canonicalPcx86Json(attach) === canonicalPcx86Json(report.matches[0]),
    };
  } catch (error) {
    if (!(error instanceof SourceFailure) || error.code !== 'invalid_candidate') throw error;
    return { status: 'unresolved-asset-or-storage-association', attachable: false } as const;
  }
}

export async function constructionPackageReport(data: ConstructionPackage) {
  const reviews = new Map(data.crosswalk?.map((review) => [review.definitionDigest, review]));
  const definitions = new Map(
    data.definitions.map((definition) => [definition.digest, definition]),
  );
  return {
    packageSha256: data.packageSha256,
    sourceRevision: data.sourceRevision,
    compilerVersion: data.compilerVersion,
    roots: data.inventory.length,
    definitions: data.definitions.length,
    associations: await Promise.all(
      data.inventory.map(async ({ root, status, digest }) => {
        const review = digest ? reviews.get(digest) : undefined;
        const definition = digest ? definitions.get(digest) : undefined;
        return {
          root,
          digest,
          ...(review && definition
            ? await reviewConstructionAssociation(definition, review)
            : { status: digest ? 'crosswalk-unresolved' : status }),
        };
      }),
    ),
  };
}
