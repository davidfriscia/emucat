import { z } from 'zod';
import { repositoryConfigSchema } from './registration.js';

export const PACKAGE_API_PATH = '/agent/emulator-package-operations';
export const PACKAGE_PROTOCOL_HEADER = 'x-emucat-package-version';
export const PACKAGE_MANIFEST_NAME = 'emulator-package.json';
export const PACKAGE_LIMITS = {
  archiveBytes: 1024 ** 3,
  expandedBytes: 2 * 1024 ** 3,
  files: 10_000,
  manifestBytes: 4 * 1024 ** 2,
  pathBytes: 200,
} as const;

export const packageDigestSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const packageVersionSchema = z.string().regex(/^[0-9][A-Za-z0-9.+-]{0,62}$/);
const variantSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine((value) => !/[\p{Cc}]/u.test(value));
const fileCount = z.number().int().min(2).max(PACKAGE_LIMITS.files);
const archiveBytes = z.number().int().positive().max(PACKAGE_LIMITS.archiveBytes);
const expandedBytes = z.number().int().positive().max(PACKAGE_LIMITS.expandedBytes);

function isPayloadPath(path: string): boolean {
  const parts = path.split('/');
  if (
    !parts.every(
      (part) =>
        /^[-A-Za-z0-9._ ()+[\],!&@=%$]+$/.test(part) &&
        !/[. ]$/.test(part) &&
        !/^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9]|lpt[0-9]) *(?:\.|$)/i.test(part),
    )
  )
    return false;
  if (parts.length === 1) {
    if (path === '86Box.exe' || /\.dll$/i.test(path)) return true;
    const lower = path.toLowerCase();
    const hasNoticeExtension = /\.(txt|md|rst|license)$/.test(lower);
    return ['readme', 'license', 'licence', 'copying', 'notice', 'credits', 'authors'].some(
      (stem) => {
        if (!lower.startsWith(stem)) return false;
        const tail = lower.slice(stem.length);
        const label =
          hasNoticeExtension && tail.includes('.') ? tail.slice(0, tail.lastIndexOf('.')) : tail;
        return (
          label === '' ||
          (label.length > 1 && /^[-_ ]/.test(label) && (!tail.includes('.') || hasNoticeExtension))
        );
      },
    );
  }
  return (
    parts[0] === 'roms' &&
    !parts.some((part) => /^(?:nvr|screenshots?)$/i.test(part)) &&
    !/\.(?:cfg|nvr|png|log|img|ima|iso|vhdx?|vmdk|qcow2?|ova|vdi|exe|dll|sys)$/i.test(path)
  );
}

const fileSchema = z.strictObject({
  path: z.string().max(PACKAGE_LIMITS.pathBytes).refine(isPayloadPath),
  sizeBytes: z.number().int().min(0).max(PACKAGE_LIMITS.expandedBytes),
  sha256: packageDigestSchema,
});

export const emulatorPackageManifestSchema = z
  .strictObject({
    formatVersion: z.literal(1),
    emulator: z.literal('86box'),
    architecture: z.literal('x64'),
    emulatorVersion: packageVersionSchema,
    executablePath: z.literal('86Box.exe'),
    romsPath: z.literal('roms'),
    files: z.array(fileSchema).min(2).max(PACKAGE_LIMITS.files),
  })
  .superRefine(({ files }, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message, path: ['files'] });
    const paths = new Map<string, { path: string; directory: boolean }>();
    const add = (path: string, directory: boolean) => {
      const key = path.toLowerCase();
      const previous = paths.get(key);
      if (previous && (previous.path !== path || !directory || !previous.directory)) return false;
      paths.set(key, { path, directory });
      return true;
    };
    let total = 0;
    for (const [index, file] of files.entries()) {
      if (index && files[index - 1]!.path >= file.path)
        return fail('Inventory must be strictly sorted.');
      if (!add(file.path, false)) return fail('Conflicting file paths.');
      let path = file.path;
      while (path.includes('/')) {
        path = path.slice(0, path.lastIndexOf('/'));
        if (!add(path, true)) return fail('Conflicting parent paths.');
      }
      total += file.sizeBytes;
    }
    if (
      !files.some((file) => file.path === '86Box.exe' && file.sizeBytes > 0) ||
      !files.some((file) => file.path.startsWith('roms/') && file.sizeBytes > 0)
    ) {
      return fail('A nonempty executable and ROM tree are required.');
    }
    if (total > PACKAGE_LIMITS.expandedBytes) fail('Expanded payload exceeds the package limit.');
  });
export type EmulatorPackageManifest = z.infer<typeof emulatorPackageManifestSchema>;

/** UTF-8 encoding of this string, with no trailing newline, is the v1 identity preimage. */
export function canonicalEmulatorPackageManifest(manifest: EmulatorPackageManifest): string {
  return JSON.stringify(emulatorPackageManifestSchema.parse(manifest));
}

export const packageMetadataSchema = z.strictObject({
  packageId: packageDigestSchema,
  emulatorVersion: packageVersionSchema,
  architecture: z.literal('x64'),
  formatVersion: z.literal(1),
  archiveSha256: packageDigestSchema,
  archiveSizeBytes: archiveBytes,
  expandedSizeBytes: expandedBytes,
  fileCount,
});
export type PackageMetadata = z.infer<typeof packageMetadataSchema>;
export const packageCatalogItemSchema = packageMetadataSchema.extend({
  repositoryId: z.uuid(),
  repositoryName: z.string(),
  variant: variantSchema,
  state: z.enum(['ready', 'deleting', 'deleted']),
  verification: z.enum(['verified', 'failed']),
  verifiedAt: z.iso.datetime({ offset: true }),
});
export type PackageCatalogItem = z.infer<typeof packageCatalogItemSchema>;

export const packageFailureSchema = z.enum([
  'sftp_unavailable',
  'repository_conflict',
  'verification_failed',
]);
const packageDiagnosticSchema = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/u);
export const packageSourceSchema = z.union([
  z.literal('@configured'),
  z
    .string()
    .max(512)
    .regex(/^[A-Za-z]:\\[^\p{Cc}<>:"/|?*]+$/u)
    .refine(
      (path) =>
        path
          .slice(3)
          .replace(/\\$/u, '')
          .split('\\')
          .every((part) => part.length > 0 && !/[. ]$/u.test(part)),
      'Select an absolute local directory without traversal.',
    ),
]);
export const packageReviewSchema = z.strictObject({
  packageId: packageDigestSchema,
  emulatorVersion: packageVersionSchema,
  fileCount,
  excludedCount: z.number().int().min(0).max(20_000),
  expandedSizeBytes: expandedBytes,
  dlls: z.array(z.string().max(PACKAGE_LIMITS.pathBytes)).max(32),
  dllCount: z.number().int().min(0).max(PACKAGE_LIMITS.files),
  sourcePath: packageSourceSchema,
});
export const packageTransportSchema = z.enum(['sftp', 'relay']);
export const packagePhaseSchema = z.enum([
  'inspecting',
  'review',
  'queued',
  'building',
  'validating',
  'connecting',
  'uploading',
  'verifying',
  'registering',
  'failed',
]);
export const packageWorkflowErrorSchema = z.enum([
  'source_unavailable',
  'source_changed',
  'local_archive_failed',
  'repository_failed',
  'commit_unconfirmed',
  'local_archive_required',
]);
export const packageProgressSchema = z.strictObject({
  phase: packagePhaseSchema.extract([
    'building',
    'validating',
    'connecting',
    'uploading',
    'verifying',
    'registering',
  ]),
  transport: packageTransportSchema.optional(),
  bytes: archiveBytes.or(z.literal(0)).optional(),
  total: archiveBytes.optional(),
  fallback: z.boolean().optional(),
});
export const packageRunReportSchema = z.strictObject({
  runId: z.uuid(),
  update: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('review'), review: packageReviewSchema }),
    z.strictObject({ type: z.literal('progress'), progress: packageProgressSchema }),
    z.strictObject({ type: z.literal('failure'), code: packageWorkflowErrorSchema }),
  ]),
});
export type PackageRunReport = z.infer<typeof packageRunReportSchema>;
export const packageRunActionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('inspect'), source: packageSourceSchema }),
  z.strictObject({ action: z.literal('confirm'), packageId: packageDigestSchema }),
  z.strictObject({ action: z.literal('retry') }),
]);
export type PackageRunAction = z.infer<typeof packageRunActionSchema>;
export const packageWorkflowSchema = z.strictObject({
  phase: packagePhaseSchema.nullable(),
  runId: z.uuid().nullable(),
  source: packageSourceSchema.nullable(),
  review: packageReviewSchema.nullable(),
  duplicate: z.boolean(),
  error: packageWorkflowErrorSchema.nullable(),
  progress: packageProgressSchema.nullable(),
});
export const packageOperationSchema = z.strictObject({
  transportParity: z.literal(true).optional(),
  id: z.uuid(),
  kind: z.enum(['import', 'verify', 'delete']),
  state: z.enum(['pending', 'prepared', 'succeeded', 'cancelled']),
  agentId: z.uuid(),
  repositoryId: z.uuid(),
  package: packageMetadataSchema.nullable(),
  variant: variantSchema.nullable(),
  lastError: packageFailureSchema.nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  workflow: packageWorkflowSchema.optional(),
  transport: packageTransportSchema.optional(),
  diagnostic: packageDiagnosticSchema.optional(),
});
export type PackageOperation = z.infer<typeof packageOperationSchema>;

export const packageOperationCreateSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    requestId: z.uuid(),
    kind: z.literal('import'),
    agentId: z.uuid(),
    repositoryId: z.uuid(),
    variant: variantSchema,
    source: packageSourceSchema.optional(),
  }),
  z.strictObject({
    requestId: z.uuid(),
    kind: z.literal('verify'),
    agentId: z.uuid(),
    packageId: packageDigestSchema,
    frontend: z.literal(true).optional(),
  }),
  z.strictObject({
    requestId: z.uuid(),
    kind: z.literal('delete'),
    agentId: z.uuid(),
    packageId: packageDigestSchema,
    frontend: z.literal(true).optional(),
  }),
]);
export type PackageOperationCreate = z.infer<typeof packageOperationCreateSchema>;

export const packageClaimSchema = z.strictObject({
  repository: repositoryConfigSchema.strict().nullable(),
  package: packageMetadataSchema.nullable(),
});
export type PackageClaim = z.infer<typeof packageClaimSchema>;

export const packageCompleteSchema = z.discriminatedUnion('result', [
  z.strictObject({
    result: z.literal('verified'),
    archiveSha256: packageDigestSchema,
    archiveSizeBytes: archiveBytes,
    transport: packageTransportSchema.optional(),
  }),
  z.strictObject({ result: z.literal('deleted'), transport: packageTransportSchema.optional() }),
  z.strictObject({
    result: z.literal('failed'),
    code: packageFailureSchema,
    diagnostic: packageDiagnosticSchema.optional(),
  }),
]);
export type PackageComplete = z.infer<typeof packageCompleteSchema>;

export const packageCatalogResponseSchema = z.strictObject({
  packages: z.array(packageCatalogItemSchema),
  next: packageDigestSchema.nullable(),
});
export const packageOperationsResponseSchema = z.strictObject({
  operations: z.array(packageOperationSchema),
});
export const packageAgentsSchema = z.strictObject({ agentIds: z.array(z.uuid()) });

export const box86BindingSchema = z.strictObject({ packageId: packageDigestSchema.nullable() });
export const box86AssociationSchema = z.strictObject({
  packageId: packageDigestSchema,
  confirmed: z.literal(true),
});
export const box86ModeResponseSchema = z.strictObject({
  mode: z.enum(['managed', 'external']).nullable(),
});
export const packageReferencesSchema = z.strictObject({
  vms: z.array(z.string().max(64)),
  truncated: z.boolean(),
});
export const localPackageStatusSchema = z.enum([
  'verified',
  'missing',
  'invalid',
  'preparing',
  'unknown',
]);
export const localPackageResponseSchema = z.strictObject({ status: localPackageStatusSchema });
export type LocalPackageStatus = z.infer<typeof localPackageStatusSchema>;
export const localPackageProbeSchema = z.strictObject({
  requestId: z.uuid(),
  package: packageMetadataSchema,
});
export const localPackageReportSchema = z.strictObject({
  requestId: z.uuid(),
  status: localPackageStatusSchema,
});
