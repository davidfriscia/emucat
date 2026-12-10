import { basename, dirname, join } from 'node:path';
import { canonicalPcx86Json, pcx86Compare, pcx86Revision, pcx86Sha256 } from '@emucat/contracts';
import { z } from 'zod';
import {
  diskIdSchema,
  profileIdSchema,
  tupleIdSchema,
} from '../browser-library/hardware/package.js';
import { constructionQualificationBatchSchema } from '../browser-workbench/qualification-batch.js';
import type { ConstructionPackage } from './import-package.js';
import { readBounded, sha256, SourceFailure } from './source.js';

const membership = z.strictObject({
  profileId: profileIdSchema,
  revision: z.number().int().min(1).max(0xffffffff),
  tupleId: tupleIdSchema,
});
const record = z.object({
  version: z.literal(1),
  procedure: z.enum(['pcx86-abi3-real-firmware-v1', 'pcx86-abi3-pc-dos-workbench-v1']),
  runtime: z.object({
    archiveSha256: pcx86Sha256,
    profileSha256: pcx86Sha256,
    sourceRevision: pcx86Revision,
  }),
  attempt: z.object({
    level: z.enum(['L2', 'L3']),
    result: z.literal('passed'),
    sourceRoot: z.string().max(512),
    membership,
    definitionDigest: pcx86Sha256,
    firmware: z
      .array(
        z.object({
          use: z.string().max(48),
          assetId: z.string().max(48),
          originalSha256: pcx86Sha256,
          decoded: z.object({ sha256: pcx86Sha256 }).optional(),
          decodedSha256: pcx86Sha256.optional(),
        }),
      )
      .min(1)
      .max(16),
    screenshot: z
      .string()
      .regex(/^[0-9a-f]{64}\.png$/)
      .optional(),
    screenshotSha256: pcx86Sha256.optional(),
    primaryDisk: z
      .object({
        templateId: diskIdSchema,
        chs: z.array(z.number().int()).length(4),
        type: z.number().int(),
        table: z.enum(['AT', 'XT', 'COMPAQ']),
      })
      .optional(),
    floppySha256: pcx86Sha256.optional(),
  }),
});

export function prepareQualificationPackage(
  proposal: ConstructionPackage,
  paths: readonly string[],
) {
  const refuse = (reason: string): never => {
    throw new SourceFailure('invalid_qualification_evidence', reason);
  };
  if (!paths.length || paths.length > 130)
    refuse('Supply between one and 130 exact passing records.');
  const selected = new Set<string>();
  const entries = [];
  let runtime: z.infer<typeof record>['runtime'] | undefined;
  for (const path of paths) {
    const raw = readBounded(path, 64 * 1024);
    const parsed = record.safeParse(JSON.parse(raw.toString('utf8')));
    if (!parsed.success)
      return refuse('Evidence record is incomplete, unsupported, or not a passing attempt.');
    const { attempt, procedure, runtime: identity } = parsed.data;
    if (runtime && canonicalPcx86Json(runtime) !== canonicalPcx86Json(identity))
      refuse('All evidence must use one exact runtime and capability profile.');
    runtime = identity;
    const definition = proposal.definitions.find(
      ({ digest }) => digest === attempt.definitionDigest,
    );
    const review = proposal.crosswalk?.find(
      ({ definitionDigest }) => definitionDigest === attempt.definitionDigest,
    );
    if (
      !definition ||
      !review?.attach ||
      definition.source.root !== attempt.sourceRoot ||
      canonicalPcx86Json(review.attach) !== canonicalPcx86Json(attempt.membership)
    )
      return refuse('Evidence does not match an exact attached historical proposal.');
    const key = canonicalPcx86Json(attempt.membership);
    if (selected.has(key)) refuse('Supply one passing attempt per exact membership.');
    selected.add(key);
    const firmware = review.assets
      .map(({ binding, assetId, originalSha256, decoded }) => ({
        use: binding,
        assetId,
        originalSha256,
        decodedSha256: decoded.sha256,
      }))
      .sort((a, b) => pcx86Compare(a.use, b.use));
    const evidenceAssets = attempt.firmware
      .map(({ use, assetId, originalSha256, decoded, decodedSha256 }) => {
        const item = firmware.find((x) => x.use === use);
        if (
          !item ||
          item.assetId !== assetId ||
          item.originalSha256 !== originalSha256 ||
          (decoded?.sha256 ?? decodedSha256) !== item.decodedSha256
        )
          return refuse('Evidence firmware differs from the verified proposal.');
        return item;
      })
      .sort((a, b) => pcx86Compare(a.use, b.use));
    if (canonicalPcx86Json(firmware) !== canonicalPcx86Json(evidenceAssets))
      refuse('Evidence firmware is incomplete or duplicated.');
    if (attempt.level === 'L2') {
      if (
        procedure !== 'pcx86-abi3-real-firmware-v1' ||
        attempt.screenshot !== `${definition.digest}.png` ||
        sha256(readBounded(join(dirname(path), attempt.screenshot), 8 * 1024 * 1024)) !==
          attempt.screenshotSha256
      )
        refuse('The L2 screen evidence is missing or does not match its digest.');
    } else {
      const disk = review.disks.find(({ slot }) => slot === 0);
      if (
        procedure !== 'pcx86-abi3-pc-dos-workbench-v1' ||
        !disk ||
        !attempt.primaryDisk ||
        !attempt.floppySha256 ||
        canonicalPcx86Json(attempt.primaryDisk) !==
          canonicalPcx86Json({
            templateId: disk.templateId,
            table: disk.table,
            type: disk.type,
            chs: disk.chs,
          })
      )
        refuse('The L3 Workbench media identities differ from the exact proposal.');
    }
    entries.push({
      ...attempt.membership,
      definitionDigest: attempt.definitionDigest,
      firmware,
      level: attempt.level,
      result: attempt.result,
      evidenceSha256: sha256(raw),
      evidenceReference: `${procedure}: ${basename(path)}`,
      expectedReview: null,
      diskTemplateId: attempt.primaryDisk?.templateId ?? null,
    });
  }
  return constructionQualificationBatchSchema.parse({
    format: 'emucat.pcx86.qualification-review',
    version: 1,
    archiveSha256: runtime?.archiveSha256,
    profileSha256: runtime?.profileSha256,
    entries: entries.sort((a, b) => pcx86Compare(canonicalPcx86Json(a), canonicalPcx86Json(b))),
  });
}
