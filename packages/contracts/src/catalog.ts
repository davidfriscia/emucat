import { z } from 'zod';
import { vmCloneProvenanceSchema } from './clone.js';
import { API_PREFIX } from './api.js';
import { nvramCapabilitySchema } from './browser-nvram.js';
import { emulatorTypeSchema, type EmulatorType } from './emulator.js';
import { tagSchema } from './tags.js';
import { sha256HexSchema, timestampSchema } from './version.js';
import { vmNameSchema, type VmIdentity } from './vm-name.js';
import {
  browserCreatorDiskSchema,
  browserVmHardwareSchema,
  hardwareSelectionSchema,
} from './browser-vm-creator.js';

export const VM_VISIBILITIES = ['private', 'public'] as const;
export const vmVisibilitySchema = z.enum(VM_VISIBILITIES);
export type VmVisibility = z.infer<typeof vmVisibilitySchema>;

export const EMULATOR_LABELS: Readonly<Record<EmulatorType, string>> = {
  '86box': '86Box',
  qemu: 'QEMU',
  virtualbox: 'VirtualBox',
};

export const VM_DISPLAY_NAME_MAX_LENGTH = 255;
/** At four bytes per character this always fits the `TEXT` column. */
export const VM_DESCRIPTION_MAX_LENGTH = 10_000;
export const CATALOG_SEARCH_MAX_LENGTH = 100;
export const CATALOG_PAGE_SIZE_DEFAULT = 24;
export const CATALOG_PAGE_SIZE_MAX = 100;
/** Length of the description excerpt returned in catalog listings. */
export const CATALOG_SUMMARY_LENGTH = 240;

const CONTROL_CHARACTERS = /\p{Cc}/u;
const CONTROL_CHARACTERS_EXCEPT_LINES = /[^\P{Cc}\n\r\t]/u;

export const vmDisplayNameSchema = z
  .string()
  .trim()
  .min(1, 'A display name cannot be blank. Use null to clear it.')
  .max(VM_DISPLAY_NAME_MAX_LENGTH)
  .refine((value) => !CONTROL_CHARACTERS.test(value), 'Control characters are not allowed');

export const vmDescriptionSchema = z
  .string()
  .max(VM_DESCRIPTION_MAX_LENGTH)
  .refine(
    (value) => !CONTROL_CHARACTERS_EXCEPT_LINES.test(value),
    'Control characters are not allowed',
  );

/**
 * The fields of a registered VM that an administrator may change. The identity is not here and
 * unknown keys are rejected, so a request can never rename a VM or move it to another emulator.
 */
export const updateVmMetadataRequestSchema = z
  .strictObject({
    displayName: vmDisplayNameSchema.nullable().optional(),
    description: vmDescriptionSchema.nullable().optional(),
  })
  .refine(
    (value) => value.displayName !== undefined || value.description !== undefined,
    'Provide at least one field to change',
  );
export type UpdateVmMetadataRequest = z.infer<typeof updateVmMetadataRequestSchema>;

export const updateVmVisibilityRequestSchema = z.strictObject({ visibility: vmVisibilitySchema });
export type UpdateVmVisibilityRequest = z.infer<typeof updateVmVisibilityRequestSchema>;

export const selectMainMediaRequestSchema = z.strictObject({ mediaId: z.uuid() });
export type SelectMainMediaRequest = z.infer<typeof selectMainMediaRequestSchema>;

/** More than any VM is expected to hold, and few enough to check in one transaction. */
export const MEDIA_ORDER_MAX = 10_000;

/**
 * The new order of a VM's screenshots: every one of them, exactly once, first to last. A list that is not
 * exactly the VM's current screenshots is refused, so an order made before a screenshot arrived or was
 * deleted cannot silently drop or misplace one. The main image is independent and never changes with it.
 */
export const reorderMediaRequestSchema = z.strictObject({
  mediaIds: z
    .array(z.uuid())
    .min(1)
    .max(MEDIA_ORDER_MAX)
    .refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length, {
      message: 'A screenshot is listed twice',
    }),
});
export type ReorderMediaRequest = z.infer<typeof reorderMediaRequestSchema>;

const pageParameter = z.coerce.number().int().min(1).max(1_000_000).default(1);
const pageSizeParameter = z.coerce
  .number()
  .int()
  .min(1)
  .max(CATALOG_PAGE_SIZE_MAX)
  .default(CATALOG_PAGE_SIZE_DEFAULT);
const searchParameter = z.string().trim().max(CATALOG_SEARCH_MAX_LENGTH).optional();

export const publicCatalogQuerySchema = z.strictObject({
  q: searchParameter,
  emulatorType: emulatorTypeSchema.optional(),
  page: pageParameter,
  pageSize: pageSizeParameter,
});
export type PublicCatalogQuery = z.infer<typeof publicCatalogQuerySchema>;

export const adminCatalogQuerySchema = publicCatalogQuerySchema.extend({
  visibility: vmVisibilitySchema.optional(),
});
export type AdminCatalogQuery = z.infer<typeof adminCatalogQuerySchema>;

export const vmPathParamsSchema = z.strictObject({
  emulatorType: emulatorTypeSchema,
  vmName: vmNameSchema,
});

export const paginationSchema = z.object({
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
  totalPages: z.number().int().nonnegative(),
});
export type Pagination = z.infer<typeof paginationSchema>;

export const MEDIA_VARIANTS = ['thumbnail', 'full'] as const;
export const mediaVariantSchema = z.enum(MEDIA_VARIANTS);
export type MediaVariant = z.infer<typeof mediaVariantSchema>;

/** Administrators can also fetch the uploaded file itself. The public never can. */
export const ADMIN_MEDIA_VARIANTS = [...MEDIA_VARIANTS, 'original'] as const;
export const adminMediaVariantSchema = z.enum(ADMIN_MEDIA_VARIANTS);
export type AdminMediaVariant = z.infer<typeof adminMediaVariantSchema>;

/** What the public may know about an image: no filenames, hashes or storage keys. */
export const publicMediaSchema = z.strictObject({
  id: z.uuid(),
  widthPx: z.number().int().positive(),
  heightPx: z.number().int().positive(),
});
export type PublicMedia = z.infer<typeof publicMediaSchema>;

/** A screenshot in a public VM's gallery, with its own tags. */
export const publicGalleryMediaSchema = publicMediaSchema.extend({
  tags: z.array(tagSchema).default([]),
});
export type PublicGalleryMedia = z.infer<typeof publicGalleryMediaSchema>;

export const publicVmCardSchema = z.strictObject({
  emulatorType: emulatorTypeSchema,
  vmName: z.string(),
  displayName: z.string().nullable(),
  summary: z.string().nullable(),
  /** The main image when every rule allows it. `null` means show the placeholder. */
  mainImage: publicMediaSchema.nullable(),
  /** The VM's own tags. Never those of its screenshots or versions. */
  tags: z.array(tagSchema).default([]),
});
export type PublicVmCard = z.infer<typeof publicVmCardSchema>;

export const publicCatalogResponseSchema = z.strictObject({
  items: z.array(publicVmCardSchema),
  pagination: paginationSchema,
});
export type PublicCatalogResponse = z.infer<typeof publicCatalogResponseSchema>;

export const publicVmDetailSchema = z.strictObject({
  emulatorType: emulatorTypeSchema,
  vmName: z.string(),
  displayName: z.string().nullable(),
  description: z.string().nullable(),
  mainImage: publicMediaSchema.nullable(),
  tags: z.array(tagSchema).default([]),
  /**
   * Every image of this VM, including the main image, in the order an administrator chose. A public VM's
   * images are all public, and so are their tags.
   */
  gallery: z.array(publicGalleryMediaSchema),
});
export type PublicVmDetail = z.infer<typeof publicVmDetailSchema>;

export const browserEmulatorTypeSchema = z.literal('pcjs');
export type BrowserEmulatorType = z.infer<typeof browserEmulatorTypeSchema>;
export const catalogEmulatorTypeSchema = z.union([emulatorTypeSchema, browserEmulatorTypeSchema]);
export type CatalogEmulatorType = z.infer<typeof catalogEmulatorTypeSchema>;
export const catalogExecutionModelSchema = z.enum(['native', 'browser']);
export type CatalogExecutionModel = z.infer<typeof catalogExecutionModelSchema>;

export const browserVmIdentitySchema = vmPathParamsSchema.extend({
  emulatorType: browserEmulatorTypeSchema,
});
export type BrowserVmIdentity = z.infer<typeof browserVmIdentitySchema>;
export const createBrowserVmSchema = browserVmIdentitySchema.extend({
  hardware: hardwareSelectionSchema,
  constructionDigest: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  diskTemplateId: browserCreatorDiskSchema.shape.id.nullable(),
  displayName: vmDisplayNameSchema.nullable(),
  description: vmDescriptionSchema.nullable(),
});
export type CreateBrowserVm = z.infer<typeof createBrowserVmSchema>;
export const catalogVmIdentitySchema = vmPathParamsSchema.extend({
  emulatorType: catalogEmulatorTypeSchema,
});
export type CatalogVmIdentity = z.infer<typeof catalogVmIdentitySchema>;

export const publicCatalogViewQuerySchema = z.union([
  publicCatalogQuerySchema.extend({ view: z.literal('unified').optional() }),
  publicCatalogQuerySchema.extend({
    view: z.literal('unified'),
    emulatorType: browserEmulatorTypeSchema,
  }),
]);
export type PublicCatalogViewQuery = z.infer<typeof publicCatalogViewQuerySchema>;
export const browserCatalogQuerySchema = publicCatalogQuerySchema
  .omit({ emulatorType: true })
  .extend({
    visibility: vmVisibilitySchema.optional(),
  });
export type BrowserCatalogQuery = z.infer<typeof browserCatalogQuerySchema>;

const browserCatalogFields = {
  ...browserVmIdentitySchema.shape,
  executionModel: z.literal('browser'),
  visibility: vmVisibilitySchema,
};
export const browserVmCardSchema = publicVmCardSchema.extend({
  ...browserCatalogFields,
  mainImage: z.null(),
});
export type BrowserVmCard = z.infer<typeof browserVmCardSchema>;

export const browserVmDetailSchema = publicVmDetailSchema.extend({
  ...browserCatalogFields,
  actions: z.strictObject({ execution: z.enum(['unavailable', 'workbench']) }),
  nvramCapability: nvramCapabilitySchema.optional(),
  hardware: browserVmHardwareSchema.optional(),
  generatedHardware: z
    .strictObject({
      title: z.string(),
      digest: z.string().regex(/^[a-f0-9]{64}$/),
      revision: z.number().int().positive().optional(),
      hasBlankDisk: z.boolean(),
      unavailableReason: z.string().nullable(),
    })
    .optional(),
});
export type BrowserVmDetail = z.infer<typeof browserVmDetailSchema>;

const nativeVmCardSchema = publicVmCardSchema.extend({ executionModel: z.literal('native') });
const nativeVmDetailSchema = publicVmDetailSchema.extend({
  executionModel: z.literal('native'),
  actions: z.strictObject({ execution: z.literal('administrator') }),
});
const publicBrowserVmFields = {
  emulatorType: browserEmulatorTypeSchema,
  executionModel: z.literal('browser'),
};
const publicBrowserVmCardSchema = publicVmCardSchema.extend(publicBrowserVmFields);
export const publicBrowserHardwareSchema = z.strictObject({
  title: z.string(),
  cpu: z.number().int().positive().nullable(),
  cpuHz: z.number().int().positive().nullable(),
  memoryBytes: z.number().int().nonnegative().nullable(),
  video: z.string().nullable(),
});
export type PublicBrowserHardware = z.infer<typeof publicBrowserHardwareSchema>;
export const publicBrowserVmDetailSchema = publicVmDetailSchema.extend({
  ...publicBrowserVmFields,
  hardware: publicBrowserHardwareSchema.nullable(),
});
export type PublicBrowserVmDetail = z.infer<typeof publicBrowserVmDetailSchema>;
export const catalogVmCardSchema = z.discriminatedUnion('executionModel', [
  nativeVmCardSchema,
  publicBrowserVmCardSchema,
]);
export type CatalogVmCard = z.infer<typeof catalogVmCardSchema>;
export const catalogVmDetailSchema = z.discriminatedUnion('executionModel', [
  nativeVmDetailSchema,
  publicBrowserVmDetailSchema,
]);
export type CatalogVmDetail = z.infer<typeof catalogVmDetailSchema>;
export const unifiedCatalogResponseSchema = publicCatalogResponseSchema.extend({
  items: z.array(catalogVmCardSchema),
});
export type UnifiedCatalogResponse = z.infer<typeof unifiedCatalogResponseSchema>;
export const browserCatalogResponseSchema = publicCatalogResponseSchema.extend({
  items: z.array(browserVmCardSchema),
});
export type BrowserCatalogResponse = z.infer<typeof browserCatalogResponseSchema>;

/**
 * What the public catalog shows as this VM's cover, and why. Publication is decided by the VM alone, so
 * a public VM with a main image always shows it.
 */
export const PUBLIC_COVER_STATUSES = ['shown', 'vm_private', 'no_main_image'] as const;
export const publicCoverStatusSchema = z.enum(PUBLIC_COVER_STATUSES);
export type PublicCoverStatus = z.infer<typeof publicCoverStatusSchema>;

export const adminVmCardSchema = z.strictObject({
  emulatorType: emulatorTypeSchema,
  vmName: z.string(),
  displayName: z.string().nullable(),
  summary: z.string().nullable(),
  visibility: vmVisibilitySchema,
  /** The selected main image, whether or not the public can see it. */
  mainMediaId: z.uuid().nullable(),
  publicCover: publicCoverStatusSchema,
  mediaCount: z.number().int().nonnegative(),
  /** Sessions that may have an emulator running now, on any agent. Never in the public catalog. */
  activeSessions: z.number().int().nonnegative(),
  tags: z.array(tagSchema).default([]),
  updatedAt: timestampSchema,
});
export type AdminVmCard = z.infer<typeof adminVmCardSchema>;

export const adminCatalogResponseSchema = z.strictObject({
  items: z.array(adminVmCardSchema),
  pagination: paginationSchema,
});
export type AdminCatalogResponse = z.infer<typeof adminCatalogResponseSchema>;

export const adminVmDetailSchema = z.strictObject({
  emulatorType: emulatorTypeSchema,
  vmName: z.string(),
  displayName: z.string().nullable(),
  description: z.string().nullable(),
  visibility: vmVisibilitySchema,
  mainMediaId: z.uuid().nullable(),
  publicCover: publicCoverStatusSchema,
  mediaCount: z.number().int().nonnegative(),
  versionCount: z.number().int().nonnegative(),
  tags: z.array(tagSchema).default([]),
  /** Where this VM was cloned from, as information only (decision 0052). `null` for a VM that is not a clone. */
  clonedFrom: vmCloneProvenanceSchema.nullable().default(null),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type AdminVmDetail = z.infer<typeof adminVmDetailSchema>;

/** A media item has no visibility of its own. It is public exactly while its VM is. */
export const adminMediaSchema = z.strictObject({
  id: z.uuid(),
  isMain: z.boolean(),
  originalFilename: z.string(),
  originalSizeBytes: z.number().int().nonnegative(),
  widthPx: z.number().int().positive(),
  heightPx: z.number().int().positive(),
  capturedAt: timestampSchema.nullable(),
  createdAt: timestampSchema,
  /** Whether the public catalog shows this item as the main image right now. */
  shownAsPublicMain: z.boolean(),
  /** This screenshot's own tags. */
  tags: z.array(tagSchema).default([]),
});
export type AdminMedia = z.infer<typeof adminMediaSchema>;

/** One item in full. The list leaves out what only this view needs. */
export const adminMediaDetailSchema = adminMediaSchema.extend({
  originalSha256: sha256HexSchema,
  /** Worked out from the bytes when they were uploaded. `null` for media that predates uploads. */
  originalMimeType: z.string().nullable(),
  /** The agent that uploaded it, while that agent still exists. */
  uploadedByAgentId: z.uuid().nullable(),
  uploadedByAgentName: z.string().nullable(),
});
export type AdminMediaDetail = z.infer<typeof adminMediaDetailSchema>;

export const adminMediaListResponseSchema = z.strictObject({ media: z.array(adminMediaSchema) });
export type AdminMediaListResponse = z.infer<typeof adminMediaListResponseSchema>;

export const adminSummaryResponseSchema = z.strictObject({
  vms: z.strictObject({
    total: z.number().int().nonnegative(),
    public: z.number().int().nonnegative(),
    private: z.number().int().nonnegative(),
  }),
  /** Media count as public or private by the visibility of their VM. */
  media: z.strictObject({
    total: z.number().int().nonnegative(),
    public: z.number().int().nonnegative(),
    private: z.number().int().nonnegative(),
  }),
});
export type AdminSummaryResponse = z.infer<typeof adminSummaryResponseSchema>;

/** The catalog title: the display name when there is one, otherwise the VM name. */
export function vmTitle(vm: { displayName: string | null; vmName: string }): string {
  return vm.displayName ?? vm.vmName;
}

function vmSegments({ emulatorType, vmName }: CatalogVmIdentity): string {
  return `${emulatorType}/${encodeURIComponent(vmName)}`;
}

export function publicMediaPath(mediaId: string, variant: MediaVariant): string {
  return `${API_PREFIX}/catalog/media/${mediaId}/${variant}`;
}

export function adminMediaPath(
  vm: VmIdentity,
  mediaId: string,
  variant: AdminMediaVariant,
): string {
  return `${API_PREFIX}/admin/vms/${vmSegments(vm)}/media/${mediaId}/${variant}`;
}

export function publicVmApiPath(vm: CatalogVmIdentity): string {
  return `${API_PREFIX}/catalog/vms/${vmSegments(vm)}`;
}

export function adminVmApiPath(vm: VmIdentity): string {
  return `${API_PREFIX}/admin/vms/${vmSegments(vm)}`;
}

/** Web application routes. */
export function publicVmRoute(vm: CatalogVmIdentity): string {
  return `${vm.emulatorType === 'pcjs' ? '/catalog' : ''}/vms/${vmSegments(vm)}`;
}

export function browserVmRoute(vm: BrowserVmIdentity): string {
  return `/vms/${vmSegments(vm)}`;
}

export function browserVmApiPath(vm: BrowserVmIdentity): string {
  return `${API_PREFIX}/browser/vms/${vmSegments(vm)}`;
}

export function adminVmRoute(vm: VmIdentity): string {
  return `/admin/vms/${vmSegments(vm)}`;
}
