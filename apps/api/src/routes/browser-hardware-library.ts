import {
  browserHardwareConfigurationSchema,
  browserHardwareQualificationReviewSchema,
  constructionQualificationBatchSchema,
  publishConstructionQualificationBatchSchema,
  publishConstructionQualificationReleaseSchema,
  type BrowserHardwareConfiguration,
  type BrowserHardwareQualificationReview,
} from '@emucat/contracts';
import type { FastifyInstance } from 'fastify';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import {
  noStore,
  requireAdmin,
  requireSameOrigin,
  requireSession,
  sessionOf,
  type SessionGuardOptions,
} from '../auth/guards.js';
import {
  B2_TUPLE,
  digestSchema,
  diskIdSchema,
  inventoryNames,
  profileIdSchema,
  tupleIdSchema,
} from '../browser-library/hardware/package.js';
import {
  createConfigurationDraft,
  createDraft,
  hardwareNotFound,
  referenceAvailability,
  sourceProvenance,
  transitionRevision,
  updateDraft,
} from '../browser-library/hardware/store.js';
import { curatedMachine } from '../browser-workbench/curated-hardware.js';
import { resolveSelection } from '../browser-workbench/hardware-resolution.js';
import { recordConstructionQualification } from '../browser-workbench/construction-resolution.js';
import type { ConstructionRuntime } from '../browser-workbench/construction-runtime.js';
import {
  publishConstructionQualificationRelease,
  reviewConstructionQualificationBatch,
} from '../browser-workbench/qualification-batch.js';
import { withTransaction } from '../db/pool.js';
import { ApiError } from '../errors.js';

export interface BrowserHardwareLibraryDependencies extends SessionGuardOptions {
  publicOrigin?: string;
  mediaRoot: string;
  runtimeUrl?: string;
  dynamicRuntime?: boolean;
  constructionRuntime?: ConstructionRuntime | undefined;
}

const page = z.strictObject({
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  q: z.string().trim().min(1).max(100).optional(),
});
const qualification = z.enum(['inventoried', 'experimental', 'validated', 'unsupported']);
const revisionState = z.enum(['draft', 'published', 'retired']);
const profileOrder = {
  family: 'p.family, p.id',
  title: 'r.title, p.id',
  recent: 'r.created_at DESC, p.id',
} as const;
const profilePage = page.extend({
  family: z
    .string()
    .regex(/^[a-z0-9-]+\/[a-z0-9-]+$/)
    .max(64)
    .optional(),
  qualification: qualification.optional(),
  state: revisionState.optional(),
  sort: z.enum(['family', 'title', 'recent']).default('family'),
});
const assetPage = page.extend({
  retired: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});
const profileKey = z.strictObject({ id: profileIdSchema });
const qualificationKey = profileKey.extend({ tupleId: tupleIdSchema });
const firmwareKey = z.strictObject({ id: z.string().regex(/^firmware-[0-9a-f]{32}$/) });
const templateKey = z.strictObject({ id: diskIdSchema });
const importKey = z.strictObject({ id: digestSchema });
const inventoryKey = importKey.extend({ document: z.enum(inventoryNames) });
const revisionKey = profileKey.extend({ revision: z.coerce.number().int().min(1).max(0xffffffff) });
const constructionQualificationKey = revisionKey.extend({ tupleId: tupleIdSchema });
const constructionQualificationBody = browserHardwareQualificationReviewSchema.extend({
  definitionDigest: digestSchema,
  archiveSha256: digestSchema,
  profileSha256: digestSchema,
});
const draft = z.strictObject({
  title: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .regex(/^[^\p{Cc}]+$/u),
  defaultTupleId: tupleIdSchema,
  tupleIds: z.array(tupleIdSchema).min(1).max(130),
});
const retirement = z.strictObject({ retired: z.boolean() });
type Page = z.infer<typeof page>;
type Id = { id: string };
type Qualification = z.infer<typeof qualification>;
type RevisionState = z.infer<typeof revisionState>;
type Controller = 'AT' | 'XT' | 'COMPAQ';
type JsonEvidence = Record<string, unknown>;

interface ProfileRow extends RowDataPacket {
  id: string;
  family: string;
  packageSha256: string;
  sourceCommit: string;
  evidence: string | JsonEvidence;
  latestRevision: number;
  title: string;
  state: RevisionState;
  validated: number;
}
interface FirmwareRow extends RowDataPacket {
  id: string;
  sourcePath: string;
  originalSha256: string | null;
  originalBytes: number | null;
  decodedSha256: string | null;
  decodedBytes: number | null;
  packageSha256: string;
  sourceCommit: string;
  retired: number;
  evidence: string | JsonEvidence;
  referenceRole: 'bios' | 'cga' | null;
}
interface DiskRow extends RowDataPacket {
  id: string;
  packageSha256: string;
  sourceCommit: string;
  controller: Controller;
  driveType: number;
  cylinders: number;
  heads: number;
  sectorsPerTrack: number;
  bytesPerSector: number;
  logicalBytes: number;
  retired: number;
}
interface TupleRow extends RowDataPacket {
  id: string;
  qualification: Qualification;
  runtimeSha256: string | null;
  launchConfig: string | JsonEvidence | null;
  evidence: string | JsonEvidence;
  evidenceSha256: string;
}
interface ConstructionRow extends RowDataPacket {
  revision: number;
  tupleId: string;
  digest: string;
  schemaVersion: number;
  engineRevision: string;
  compilerVersion: string;
  sourceRepository: string;
  sourceRevision: string;
  sourceRoot: string;
  capabilities: string | string[];
  retired: number;
  revisionState: RevisionState;
  qualification: Qualification | null;
  evidenceKind: BrowserHardwareQualificationReview['evidenceKind'] | null;
  qualificationEvidence: string | null;
}
interface RevisionRow extends RowDataPacket {
  revision: number;
  title: string;
  state: RevisionState;
  defaultTupleId: string;
  createdAt: Date;
}
interface ImportRow extends RowDataPacket {
  id: string;
  sourceCommit: string;
  preview: string | JsonEvidence;
  importedAt: Date;
}
function json<T>(value: string | T): T {
  return typeof value === 'string' ? (JSON.parse(value) as T) : value;
}
function resultPage<T>(rows: T[], query: Page) {
  return {
    items: rows.slice(0, query.limit),
    nextOffset: rows.length > query.limit ? query.offset + query.limit : null,
  };
}
function profileDto({ evidence, validated, sourceCommit, ...row }: ProfileRow) {
  const raw = json(evidence);
  return {
    ...row,
    classification: raw.classification as string,
    validated: Boolean(validated),
    provenance: { ...sourceProvenance, commit: sourceCommit },
  };
}
function firmwareDto({ evidence, retired, sourceCommit, ...row }: FirmwareRow) {
  const raw = json(evidence);
  return {
    ...row,
    retired: Boolean(retired),
    format: raw.format as string,
    description: raw.description as string | null,
    role: raw.role as string,
    referenced: Boolean(raw.referenced),
    status: retired ? 'retired' : row.originalSha256 ? 'imported' : 'missing',
    provenance: { ...sourceProvenance, commit: sourceCommit, path: row.sourcePath },
  };
}
function diskDto({ retired, sourceCommit, ...row }: DiskRow) {
  const { cylinders, heads, sectorsPerTrack, bytesPerSector } = row;
  return {
    ...row,
    chs: [cylinders, heads, sectorsPerTrack, bytesPerSector],
    retired: Boolean(retired),
    status: retired ? 'retired' : 'inventoried',
    provenance: { ...sourceProvenance, commit: sourceCommit },
  };
}

const profileSelect = `SELECT p.id, p.family, p.package_sha256 AS packageSha256, p.evidence, i.source_commit AS sourceCommit,
  r.revision AS latestRevision, r.title, r.state,
  EXISTS(SELECT 1 FROM browser_hardware_tuples t WHERE t.profile_id = p.id AND t.qualification = 'validated') AS validated
  FROM browser_hardware_profiles p JOIN browser_hardware_revisions r ON r.profile_id = p.id
  AND r.revision = (SELECT MAX(rr.revision) FROM browser_hardware_revisions rr WHERE rr.profile_id = p.id)
  JOIN browser_hardware_imports i ON i.package_sha256 = p.package_sha256`;
const firmwareSelect = `SELECT f.id, f.source_path AS sourcePath, f.original_sha256 AS originalSha256,
  f.original_bytes AS originalBytes, f.decoded_sha256 AS decodedSha256, f.decoded_bytes AS decodedBytes,
  f.retired, f.package_sha256 AS packageSha256, f.evidence, a.reference_role AS referenceRole, i.source_commit AS sourceCommit
  FROM browser_firmware_assets f LEFT JOIN browser_firmware_reference_assets a ON a.firmware_id = f.id
  JOIN browser_hardware_imports i ON i.package_sha256 = f.package_sha256`;
const diskSelect = `SELECT id, d.package_sha256 AS packageSha256, controller, drive_type AS driveType, cylinders, heads,
  sectors_per_track AS sectorsPerTrack, bytes_per_sector AS bytesPerSector, logical_bytes AS logicalBytes,
  retired, i.source_commit AS sourceCommit`;
const diskFrom = `FROM browser_disk_templates d JOIN browser_hardware_imports i ON i.package_sha256 = d.package_sha256`;
const importSelect = `SELECT package_sha256 AS id, source_commit AS sourceCommit, preview, imported_at AS importedAt
  FROM browser_hardware_imports`;

export function registerBrowserHardwareLibraryRoutes(
  parent: FastifyInstance,
  dependencies: BrowserHardwareLibraryDependencies,
): void {
  const { pool, mediaRoot, runtimeUrl, publicOrigin, constructionRuntime } = dependencies;
  const runtime = constructionRuntime?.identity;
  const idRoute = (key: z.ZodType<Id>) => ({ schema: { params: key } });
  const pageRoute = { schema: { querystring: page } };
  const base = '/admin/browser-library/hardware';
  void parent.register(
    async (api) => {
      api.addHook('onRequest', noStore);
      api.addHook('onRequest', requireSameOrigin(publicOrigin));
      api.addHook('onRequest', requireSession(dependencies));
      api.addHook('onRequest', requireAdmin);

      api.get<{ Querystring: Page }>('/imports', pageRoute, async ({ query }) => {
        const [rows] = await pool.execute<ImportRow[]>(
          `${importSelect} WHERE LOCATE(?, package_sha256) OR LOCATE(?, source_commit)
         ORDER BY imported_at DESC, package_sha256 LIMIT ? OFFSET ?`,
          [query.q ?? '', query.q ?? '', query.limit + 1, query.offset],
        );
        return resultPage(
          rows.map((row) => ({ ...row, preview: json(row.preview) })),
          query,
        );
      });
      api.get<{ Params: Id }>('/imports/:id', idRoute(importKey), async ({ params }) => {
        const [rows] = await pool.execute<ImportRow[]>(`${importSelect} WHERE package_sha256 = ?`, [
          params.id,
        ]);
        const row = rows[0];
        if (!row) throw hardwareNotFound();
        return { ...row, preview: json(row.preview) };
      });
      api.get<{ Params: z.infer<typeof inventoryKey> }>(
        '/imports/:id/evidence/:document',
        { schema: { params: inventoryKey } },
        async ({ params }) => {
          const [rows] = await pool.execute<(RowDataPacket & { evidence: string })[]>(
            'SELECT evidence FROM browser_hardware_inventory WHERE package_sha256 = ? AND document = ?',
            [params.id, params.document],
          );
          if (!rows[0]) throw hardwareNotFound();
          return { document: params.document, evidence: json(rows[0].evidence) };
        },
      );
      api.get<{ Querystring: z.infer<typeof profilePage> }>(
        '/profiles',
        { schema: { querystring: profilePage } },
        async ({ query }) => {
          const [rows] = await pool.execute<ProfileRow[]>(
            `${profileSelect} WHERE (LOCATE(LOWER(?), p.family) OR LOCATE(LOWER(?), LOWER(r.title)))
             AND (? IS NULL OR p.family = ?) AND (? IS NULL OR r.state = ?)
             AND (? IS NULL OR EXISTS(SELECT 1 FROM browser_hardware_tuples t
               WHERE t.profile_id = p.id AND t.qualification = ?))
             ORDER BY ${profileOrder[query.sort]} LIMIT ? OFFSET ?`,
            [
              query.q ?? '',
              query.q ?? '',
              query.family ?? null,
              query.family ?? null,
              query.state ?? null,
              query.state ?? null,
              query.qualification ?? null,
              query.qualification ?? null,
              query.limit + 1,
              query.offset,
            ],
          );
          return resultPage(rows.map(profileDto), query);
        },
      );
      api.get<{ Params: Id }>('/profiles/:id', idRoute(profileKey), async ({ params, log }) => {
        const [rows] = await pool.execute<ProfileRow[]>(`${profileSelect} WHERE p.id = ?`, [
          params.id,
        ]);
        const row = rows[0];
        if (!row) throw hardwareNotFound();
        const [
          [revisions],
          [tuples],
          [revisionTuples],
          [firmware],
          [disks],
          [selection],
          [reviews],
          [constructions],
          [constructionUses],
        ] = await Promise.all([
          pool.execute<RevisionRow[]>(
            `SELECT revision, title, state, default_tuple_id AS defaultTupleId, created_at AS createdAt
           FROM browser_hardware_revisions WHERE profile_id = ? ORDER BY revision DESC LIMIT 100`,
            [params.id],
          ),
          pool.execute<TupleRow[]>(
            `SELECT id, qualification, runtime_sha256 AS runtimeSha256, launch_config AS launchConfig, evidence,
              SHA2(CAST(evidence AS BINARY), 256) AS evidenceSha256
           FROM browser_hardware_tuples WHERE profile_id = ? ORDER BY id`,
            [params.id],
          ),
          pool.execute<(RowDataPacket & { revision: number; tupleId: string })[]>(
            `SELECT revision, tuple_id AS tupleId FROM browser_hardware_revision_tuples WHERE profile_id = ?
           ORDER BY revision DESC, tuple_id LIMIT 13000`,
            [params.id],
          ),
          pool.execute<
            (RowDataPacket & { tupleId: string; firmwareId: string; ordinal: number })[]
          >(
            `SELECT f.tuple_id AS tupleId, f.firmware_id AS firmwareId, f.ordinal
           FROM browser_hardware_tuple_firmware f JOIN browser_hardware_tuples t ON t.id = f.tuple_id
           WHERE t.profile_id = ? ORDER BY f.tuple_id, f.ordinal`,
            [params.id],
          ),
          pool.execute<
            (RowDataPacket & {
              tupleId: string;
              templateId: string;
              controllerIndex: number;
              driveIndex: number;
            })[]
          >(
            `SELECT d.tuple_id AS tupleId, d.disk_id AS templateId, d.controller_index AS controllerIndex,
                  d.drive_index AS driveIndex
           FROM browser_hardware_tuple_disks d JOIN browser_hardware_tuples t ON t.id = d.tuple_id
           WHERE t.profile_id = ? ORDER BY d.tuple_id, d.controller_index, d.drive_index`,
            [params.id],
          ),
          pool.execute<RowDataPacket[]>(
            `SELECT 1 FROM browser_hardware_revision_tuples m JOIN browser_hardware_revisions r
           ON r.profile_id = m.profile_id AND r.revision = m.revision
           WHERE m.profile_id = ? AND m.tuple_id = ? AND r.state = 'published' LIMIT 1`,
            [params.id, B2_TUPLE],
          ),
          pool.execute<
            (RowDataPacket & BrowserHardwareQualificationReview & { tupleId: string })[]
          >(
            `SELECT q.tuple_id AS tupleId, q.qualification, q.evidence_kind AS evidenceKind, q.evidence
               FROM browser_hardware_tuples t
               JOIN browser_hardware_qualification_reviews q ON q.id = (
                 SELECT MAX(h.id) FROM browser_hardware_qualification_reviews h WHERE h.tuple_id = t.id
               ) WHERE t.profile_id = ?`,
            [params.id],
          ),
          pool.execute<ConstructionRow[]>(
            `SELECT c.revision, c.tuple_id AS tupleId, LOWER(HEX(c.definition_digest)) AS digest,
               d.schema_version AS schemaVersion, d.engine_revision AS engineRevision,
               d.compiler_version AS compilerVersion, d.required_capabilities AS capabilities,
               JSON_VALUE(d.source_provenance, '$.repository') AS sourceRepository,
               JSON_VALUE(d.source_provenance, '$.revision') AS sourceRevision,
               JSON_VALUE(d.source_provenance, '$.root') AS sourceRoot,
               (r.state = 'retired' OR l.retired_at IS NOT NULL) AS retired, r.state AS revisionState,
               q.qualification, q.evidence_kind AS evidenceKind, q.evidence AS qualificationEvidence
             FROM browser_hardware_membership_construction c
             JOIN browser_hardware_revisions r USING (profile_id, revision)
             JOIN browser_machine_construction_definitions d USING (definition_digest)
             JOIN browser_machine_construction_lifecycle l USING (definition_digest)
             LEFT JOIN browser_construction_qualification_reviews q ON q.id = (
               SELECT MAX(review.id) FROM browser_construction_qualification_reviews review
               WHERE review.profile_id = c.profile_id AND review.revision = c.revision
                 AND review.tuple_id = c.tuple_id AND review.definition_digest = c.definition_digest
                 AND review.archive_digest = UNHEX(?) AND review.capability_digest = UNHEX(?)
             )
             WHERE c.profile_id = ? ORDER BY c.revision DESC, c.tuple_id LIMIT 13000`,
            [runtime?.archiveSha256 ?? null, runtime?.profile.sha256 ?? null, params.id],
          ),
          pool.execute<
            (RowDataPacket & { revision: number; tupleId: string; use: string; assetId: string })[]
          >(
            `SELECT revision, tuple_id AS tupleId, use_id AS \`use\`, firmware_id AS assetId
             FROM browser_hardware_construction_asset_uses
             WHERE profile_id = ? ORDER BY revision DESC, tuple_id, use_id LIMIT 208000`,
            [params.id],
          ),
        ]);
        const constructionFirmware = new Map<string, { use: string; assetId: string }[]>();
        for (const { revision, tupleId, use, assetId } of constructionUses) {
          const key = `${revision}:${tupleId}`;
          const list = constructionFirmware.get(key) ?? [];
          list.push({ use, assetId });
          constructionFirmware.set(key, list);
        }
        const reference =
          !dependencies.dynamicRuntime && selection.length
            ? await referenceAvailability(pool, mediaRoot, runtimeUrl)
            : null;
        const dynamicAvailability = new Map<
          string,
          { available: boolean; reason: string | null }
        >();
        if (dependencies.dynamicRuntime) {
          const published = new Set(
            revisions.filter(({ state }) => state === 'published').map(({ revision }) => revision),
          );
          for (const tuple of tuples) {
            const revision = revisionTuples.find(
              (member) => member.tupleId === tuple.id && published.has(member.revision),
            )?.revision;
            if (!curatedMachine(tuple.id) || revision === undefined) {
              dynamicAvailability.set(tuple.id, {
                available: false,
                reason: curatedMachine(tuple.id)
                  ? 'revision_not_published'
                  : 'machine_not_representable',
              });
              continue;
            }
            const { configuration } = await resolveSelection(
              pool,
              { profileId: params.id, revision, tupleId: tuple.id },
              {
                mediaRoot,
                dynamicRuntime: true,
                onFirmwareError: (err, firmwareId) =>
                  log.warn({ err, firmwareId }, 'Browser firmware verification failed'),
              },
              true,
            );
            const reason = configuration.reasons[0] ?? null;
            dynamicAvailability.set(tuple.id, { available: reason === null, reason });
          }
        }
        return {
          ...profileDto(row),
          evidence: json(row.evidence),
          revisions: revisions.map((revision) => ({
            ...revision,
            tupleIds: revisionTuples
              .filter((member) => member.revision === revision.revision)
              .map(({ tupleId }) => tupleId),
          })),
          tuples: tuples.map((tuple) => {
            const evidence = json(tuple.evidence);
            const review = reviews.find(({ tupleId }) => tupleId === tuple.id);
            return {
              id: tuple.id,
              qualification: tuple.qualification,
              qualificationReview: review
                ? {
                    qualification: review.qualification,
                    evidenceKind: review.evidenceKind,
                    evidence: review.evidence,
                  }
                : null,
              runtimeSha256: tuple.runtimeSha256,
              title: evidence.display_name as string,
              manufacturer: evidence.manufacturer as string | null,
              model: evidence.model as string | null,
              sourcePath: evidence.source as string,
              cpu: evidence.cpu as number | null,
              cpuHz: evidence.cpu_hz as number | null,
              conventionalBytes: evidence.conventional_bytes as number | null,
              extendedBytes: evidence.extended_bytes as number | null,
              runtimeVersions: evidence.runtime_versions as string[],
              launchConfig: tuple.launchConfig === null ? null : json(tuple.launchConfig),
              evidence,
              evidenceSha256: tuple.evidenceSha256,
              constructions: constructions
                .filter(
                  ({ tupleId, revision }) =>
                    tupleId === tuple.id && revisions.some((row) => row.revision === revision),
                )
                .map(
                  ({
                    tupleId,
                    retired,
                    revisionState,
                    capabilities,
                    qualification,
                    evidenceKind,
                    qualificationEvidence,
                    ...entry
                  }) => ({
                    ...entry,
                    capabilities: json(capabilities),
                    firmware: constructionFirmware.get(`${entry.revision}:${tupleId}`) ?? [],
                    qualificationScope: runtime
                      ? {
                          archiveSha256: runtime.archiveSha256,
                          profileSha256: runtime.profile.sha256,
                        }
                      : null,
                    qualificationReview:
                      qualification && evidenceKind && qualificationEvidence
                        ? { qualification, evidenceKind, evidence: qualificationEvidence }
                        : null,
                    revisionState,
                    availability: retired
                      ? 'configuration_retired'
                      : !runtime
                        ? 'runtime_unavailable'
                        : revisionState !== 'published'
                          ? 'revision_not_published'
                          : tuple.qualification === 'unsupported' || qualification === 'unsupported'
                            ? 'unsupported'
                            : qualification === 'experimental' || qualification === 'validated'
                              ? 'eligibility_requires_asset_checks'
                              : 'qualification_pending',
                  }),
                ),
              firmware: firmware
                .filter(({ tupleId }) => tupleId === tuple.id)
                .map(({ firmwareId, ordinal }) => ({ firmwareId, ordinal })),
              disks: disks
                .filter(({ tupleId }) => tupleId === tuple.id)
                .map(({ templateId, controllerIndex, driveIndex }) => ({
                  templateId,
                  controllerIndex,
                  driveIndex,
                })),
              availability:
                dynamicAvailability.get(tuple.id) ??
                (tuple.id === B2_TUPLE && reference
                  ? reference
                  : {
                      available: false,
                      reason:
                        tuple.id === B2_TUPLE ? 'no_published_revision' : 'tuple_not_validated',
                    }),
            };
          }),
        };
      });
      api.post<{
        Params: z.infer<typeof qualificationKey>;
        Body: BrowserHardwareQualificationReview;
      }>(
        '/profiles/:id/tuples/:tupleId/qualification',
        { schema: { params: qualificationKey, body: browserHardwareQualificationReviewSchema } },
        async (request, reply) => {
          const { id, tupleId } = request.params;
          const { qualification, evidenceKind, evidence } = request.body;
          await withTransaction(pool, async (db) => {
            const [rows] = await db.execute<TupleRow[]>(
              'SELECT qualification FROM browser_hardware_tuples WHERE profile_id = ? AND id = ? FOR UPDATE',
              [id, tupleId],
            );
            const current = rows[0]?.qualification;
            if (!current) throw hardwareNotFound();
            if (
              current !== qualification &&
              (current === 'validated' ||
                qualification === 'validated' ||
                (qualification === 'experimental' && !curatedMachine(tupleId)))
            ) {
              throw new ApiError(
                422,
                'hardware_qualification_not_supported',
                'Validated status requires a qualified release; experimental status requires a supported machine mapping',
              );
            }
            if (current !== qualification)
              await db.execute(
                'UPDATE browser_hardware_tuples SET qualification = ? WHERE id = ?',
                [qualification, tupleId],
              );
            await db.execute(
              `INSERT INTO browser_hardware_qualification_reviews
                 (tuple_id, previous_status, qualification, evidence_kind, evidence, reviewed_by)
               VALUES (?, ?, ?, ?, ?, ?)`,
              [tupleId, current, qualification, evidenceKind, evidence, sessionOf(request).user.id],
            );
          });
          return reply.code(204).send();
        },
      );
      api.post<{
        Params: z.infer<typeof constructionQualificationKey>;
        Body: z.infer<typeof constructionQualificationBody>;
      }>(
        '/profiles/:id/revisions/:revision/tuples/:tupleId/construction-qualification',
        { schema: { params: constructionQualificationKey, body: constructionQualificationBody } },
        async (request, reply) => {
          const { id: profileId, revision, tupleId } = request.params;
          const recorded = await withTransaction(pool, (db) =>
            recordConstructionQualification(
              db,
              { profileId, revision, tupleId },
              request.body,
              sessionOf(request).user.id,
            ),
          );
          if (!recorded) throw hardwareNotFound();
          return reply.code(204).send();
        },
      );
      api.post<{ Body: z.infer<typeof constructionQualificationBatchSchema> }>(
        '/construction-qualification/dry-run',
        { schema: { body: constructionQualificationBatchSchema } },
        (request) =>
          withTransaction(pool, (db) =>
            reviewConstructionQualificationBatch(db, request.body, constructionRuntime),
          ),
      );
      api.post<{ Body: z.infer<typeof publishConstructionQualificationBatchSchema> }>(
        '/construction-qualification/publish',
        { schema: { body: publishConstructionQualificationBatchSchema } },
        (request) =>
          withTransaction(pool, (db) =>
            reviewConstructionQualificationBatch(db, request.body.evidence, constructionRuntime, {
              sha256: request.body.approveSha256,
              reviewer: sessionOf(request).user.id,
            }),
          ),
      );
      api.post<{ Body: z.infer<typeof constructionQualificationBatchSchema> }>(
        '/construction-qualification/batch/dry-run',
        { schema: { body: constructionQualificationBatchSchema } },
        (request) =>
          withTransaction(pool, (db) =>
            publishConstructionQualificationRelease(db, request.body, constructionRuntime),
          ),
      );
      api.post<{ Body: z.infer<typeof publishConstructionQualificationReleaseSchema> }>(
        '/construction-qualification/batch/publish',
        { schema: { body: publishConstructionQualificationReleaseSchema } },
        (request) =>
          withTransaction(pool, (db) =>
            publishConstructionQualificationRelease(
              db,
              request.body.evidence,
              constructionRuntime,
              {
                sha256: request.body.approveSha256,
                revisionImpactSha256: request.body.revisionImpactSha256,
                reviewer: sessionOf(request).user.id,
              },
            ),
          ),
      );
      api.get<{ Params: z.infer<typeof revisionKey> }>(
        '/profiles/:id/revisions/:revision',
        { schema: { params: revisionKey } },
        async ({ params }) => {
          const [[revisions], [members]] = await Promise.all([
            pool.execute<RevisionRow[]>(
              `SELECT revision, title, state, default_tuple_id AS defaultTupleId, created_at AS createdAt
             FROM browser_hardware_revisions WHERE profile_id = ? AND revision = ?`,
              [params.id, params.revision],
            ),
            pool.execute<(RowDataPacket & { tupleId: string })[]>(
              `SELECT tuple_id AS tupleId FROM browser_hardware_revision_tuples
             WHERE profile_id = ? AND revision = ? ORDER BY tuple_id`,
              [params.id, params.revision],
            ),
          ]);
          if (!revisions[0]) throw hardwareNotFound();
          return { ...revisions[0], tupleIds: members.map(({ tupleId }) => tupleId) };
        },
      );
      api.post<{ Params: Id; Body: BrowserHardwareConfiguration }>(
        '/profiles/:id/configuration-drafts',
        { schema: { params: profileKey, body: browserHardwareConfigurationSchema } },
        async (request, reply) =>
          reply.code(201).send({
            revision: await createConfigurationDraft(
              pool,
              request.params.id,
              request.body,
              sessionOf(request).user.id,
            ),
          }),
      );
      api.post<{ Params: Id; Body: z.infer<typeof draft> }>(
        '/profiles/:id/revisions',
        { schema: { params: profileKey, body: draft } },
        async ({ params, body }, reply) =>
          reply.code(201).send({ revision: await createDraft(pool, params.id, body) }),
      );
      api.patch<{ Params: z.infer<typeof revisionKey>; Body: z.infer<typeof draft> }>(
        '/profiles/:id/revisions/:revision',
        { schema: { params: revisionKey, body: draft } },
        async ({ params, body }, reply) => {
          await updateDraft(pool, params.id, params.revision, body);
          return reply.code(204).send();
        },
      );
      for (const action of ['publish', 'retire'] as const) {
        api.post<{ Params: z.infer<typeof revisionKey> }>(
          `/profiles/:id/revisions/:revision/${action}`,
          { schema: { params: revisionKey } },
          async ({ params }, reply) => {
            await transitionRevision(pool, params.id, params.revision, action);
            return reply.code(204).send();
          },
        );
      }
      api.get<{ Querystring: z.infer<typeof assetPage> }>(
        '/firmware',
        { schema: { querystring: assetPage } },
        async ({ query }) => {
          const [rows] = await pool.execute<FirmwareRow[]>(
            `${firmwareSelect} WHERE LOCATE(LOWER(?), LOWER(f.source_path)) AND (? IS NULL OR f.retired = ?)
         ORDER BY f.source_path, f.id LIMIT ? OFFSET ?`,
            [
              query.q ?? '',
              query.retired ?? null,
              query.retired ?? null,
              query.limit + 1,
              query.offset,
            ],
          );
          return resultPage(rows.map(firmwareDto), query);
        },
      );
      api.get<{ Params: Id }>('/firmware/:id', idRoute(firmwareKey), async ({ params }) => {
        const [rows] = await pool.execute<FirmwareRow[]>(`${firmwareSelect} WHERE f.id = ?`, [
          params.id,
        ]);
        const row = rows[0];
        if (!row) throw hardwareNotFound();
        return { ...firmwareDto(row), evidence: json(row.evidence) };
      });
      api.get<{ Querystring: z.infer<typeof assetPage> }>(
        '/disk-templates',
        { schema: { querystring: assetPage } },
        async ({ query }) => {
          const [rows] = await pool.execute<DiskRow[]>(
            `${diskSelect} ${diskFrom} WHERE LOCATE(LOWER(?), id) AND (? IS NULL OR retired = ?)
           ORDER BY controller, drive_type LIMIT ? OFFSET ?`,
            [
              query.q ?? '',
              query.retired ?? null,
              query.retired ?? null,
              query.limit + 1,
              query.offset,
            ],
          );
          return resultPage(rows.map(diskDto), query);
        },
      );
      api.get<{ Params: Id }>('/disk-templates/:id', idRoute(templateKey), async ({ params }) => {
        const [rows] = await pool.execute<(DiskRow & { evidence: string | JsonEvidence })[]>(
          `${diskSelect}, evidence ${diskFrom} WHERE id = ?`,
          [params.id],
        );
        const row = rows[0];
        if (!row) throw hardwareNotFound();
        const { evidence, ...disk } = row;
        return { ...diskDto(disk), evidence: json(evidence) };
      });
      for (const [path, key, table] of [
        ['firmware', firmwareKey, 'browser_firmware_assets'],
        ['disk-templates', templateKey, 'browser_disk_templates'],
      ] as const) {
        api.patch<{ Params: Id; Body: z.infer<typeof retirement> }>(
          `/${path}/:id`,
          { schema: { params: key, body: retirement } },
          async ({ params, body }, reply) => {
            const [result] = await pool.execute<ResultSetHeader>(
              `UPDATE ${table} SET retired = ? WHERE id = ?`,
              [body.retired, params.id],
            );
            if (!result.affectedRows) throw hardwareNotFound();
            return reply.code(204).send();
          },
        );
      }
    },
    { prefix: base },
  );
}
