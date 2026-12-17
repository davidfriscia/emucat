import { z } from 'zod';
import { browserFloppyCapacitySchema } from './browser-floppy.js';
import { sha256HexSchema } from './version.js';

export const BROWSER_SOFTWARE_MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const BROWSER_SOFTWARE_MAX_CONTENT_BYTES = 8 * 1024 ** 3;
export const BROWSER_SOFTWARE_MAX_BATCH_BYTES = 8 * 1024 * 1024;
export const BROWSER_SOFTWARE_MAX_BATCH_FILES = 8;
export const BROWSER_SOFTWARE_MAX_SET_ITEMS = 100;

export const browserSoftwareIdSchema = z.string().regex(/^[a-z0-9-]{1,48}$/);
export const browserSoftwareKindSchema = z.enum([
  'title',
  'release',
  'distribution',
  'set',
  'image',
]);
export const browserSoftwareStatusSchema = z.enum(['draft', 'published', 'retired']);
export const browserSoftwareFormatSchema = z.enum(['raw', 'imd', 'td0', 'iso', 'other']);
export const browserSoftwareMediaKindSchema = z.enum(['floppy', 'optical', 'hard-disk', 'other']);
export const browserSoftwareAvailabilitySchema = z.enum(['available', 'orphaned', 'modified']);
export const browserSoftwareDiagnosticSchema = z.enum([
  'conventional',
  'bpb',
  'iso9660',
  'ambiguous',
  'inconsistent',
  'unsupported',
  'unrecognized',
  'override',
]);
export const browserSoftwareGeometrySchema = z.strictObject({
  cylinders: z.number().int().min(1).max(4096),
  heads: z.number().int().min(1).max(256),
  sectorsPerTrack: z.number().int().min(1).max(256),
  bytesPerSector: z.literal([128, 256, 512, 1024, 2048, 4096]),
});
export const browserSoftwareQuerySchema = z.strictObject({
  q: z.string().trim().max(120).optional(),
  language: z.string().trim().max(120).optional(),
  format: browserSoftwareFormatSchema.optional(),
  mediaKind: browserSoftwareMediaKindSchema.optional(),
  publisher: z.string().trim().max(120).optional(),
  year: z.coerce.number().int().min(1900).max(2200).optional(),
  kind: browserSoftwareKindSchema.optional(),
  parentId: browserSoftwareIdSchema.optional(),
  status: browserSoftwareStatusSchema.optional(),
  availability: browserSoftwareAvailabilitySchema.optional(),
  sort: z.enum(['name', 'name-desc', 'collection']).optional(),
  offset: z.coerce.number().int().min(0).max(10_000).optional(),
  standaloneOffset: z.coerce.number().int().min(0).max(10_000).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

const name = z.string().trim().min(1).max(160);
const short = z.string().trim().min(1).max(120).optional();
const details = z.string().trim().min(1).max(2000).optional();
const year = z.number().int().min(1900).max(2200).optional();
const revision = z.number().int().min(1).max(2_147_483_646);
const info = {
  title: z.strictObject({
    publisher: short,
    developer: short,
    category: short,
    year,
    description: details,
    requirements: details,
    licenseNotes: details,
    tags: name.array().max(16).optional(),
  }),
  release: z.strictObject({ version: short, year, description: details }),
  distribution: z.strictObject({
    edition: short,
    language: short,
    platform: short,
    distributionFormat: short,
    licenseNotes: details,
  }),
  set: z.strictObject({ description: details }),
  image: z.strictObject({
    originalFilename: z
      .string()
      .trim()
      .min(1)
      .max(160)
      .refine(
        (filename) =>
          !/[/\\:]/.test(filename) &&
          [...filename].every(
            (character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127,
          ),
        'Use a plain filename, not a path',
      ),
    format: browserSoftwareFormatSchema,
    mediaKind: browserSoftwareMediaKindSchema,
    geometry: browserSoftwareGeometrySchema.nullable(),
    provenance: details,
    licenseNotes: details,
    bootable: z.boolean().optional(),
  }),
};
const fields = { name, status: browserSoftwareStatusSchema };
const id = browserSoftwareIdSchema;
const identity = { id, revision };
const asset = z.strictObject({
  sha256: sha256HexSchema,
  size: z.number().int().min(0).max(BROWSER_SOFTWARE_MAX_CONTENT_BYTES),
});
const location = z.strictObject({
  relativePath: z.string().max(805),
  availability: browserSoftwareAvailabilitySchema,
  diagnostic: browserSoftwareDiagnosticSchema,
  firstSeen: z.iso.datetime(),
  lastSeen: z.iso.datetime(),
  modifiedMs: z.number().finite(),
});
const itemFields = { imageId: id, label: name.nullable() };
export const browserSoftwareSetItemSchema = z.strictObject({
  id,
  ordinal: z.number().int().min(1).max(BROWSER_SOFTWARE_MAX_SET_ITEMS),
  ...itemFields,
});
export const browserSoftwareRecordSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('title'),
    ...identity,
    ...fields,
    parentId: z.null(),
    metadata: info.title,
  }),
  z.strictObject({
    kind: z.literal('release'),
    ...identity,
    ...fields,
    parentId: id,
    metadata: info.release,
  }),
  z.strictObject({
    kind: z.literal('distribution'),
    ...identity,
    ...fields,
    parentId: id,
    metadata: info.distribution,
  }),
  z.strictObject({
    kind: z.literal('set'),
    ...identity,
    ...fields,
    parentId: id,
    metadata: info.set,
    items: browserSoftwareSetItemSchema.array(),
  }),
  z.strictObject({
    kind: z.literal('image'),
    ...identity,
    ...fields,
    parentId: z.null(),
    metadata: info.image,
    asset,
    location: location.optional(),
    assetPresent: z.boolean().optional(),
    mountCapacity: z.literal([360, 1200]).nullable().optional(),
  }),
]);
const edit = { id: id.optional(), revision: revision.optional(), ...fields };
export const saveBrowserSoftwareRecordSchema = z
  .discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('title'), ...edit, parentId: z.null(), metadata: info.title }),
    z.strictObject({ kind: z.literal('release'), ...edit, parentId: id, metadata: info.release }),
    z.strictObject({
      kind: z.literal('distribution'),
      ...edit,
      parentId: id,
      metadata: info.distribution,
    }),
    z.strictObject({ kind: z.literal('set'), ...edit, parentId: id, metadata: info.set }),
    z.strictObject({
      kind: z.literal('image'),
      ...identity,
      ...fields,
      parentId: z.null(),
      metadata: info.image,
    }),
  ])
  .refine(({ id, revision }) => (id === undefined) === (revision === undefined), {
    message: 'An update requires both an ID and a revision',
  });
export const saveBrowserSoftwareSetItemsSchema = z.strictObject({
  revision,
  items: z
    .strictObject({ id: id.optional(), ...itemFields })
    .array()
    .max(BROWSER_SOFTWARE_MAX_SET_ITEMS),
});
export const deleteBrowserSoftwareRevisionSchema = z.strictObject({
  revision: z.coerce.number().pipe(revision),
  physical: z.literal('true').optional(),
});
export const browserSoftwareImportSchema = z
  .strictObject({
    mode: z.enum(['preview', 'commit']),
    setId: id.optional(),
    revision: revision.optional(),
    collection: z
      .strictObject({
        title: z.strictObject({ ...fields, metadata: info.title }),
        release: z.strictObject({ ...fields, metadata: info.release }),
        distribution: z.strictObject({ ...fields, metadata: info.distribution }),
        set: z.strictObject({ ...fields, metadata: info.set }),
      })
      .optional(),
    images: z
      .strictObject({
        ...fields,
        metadata: info.image,
        label: name.nullable(),
        sha256: sha256HexSchema,
        base64: z
          .string()
          .min(4)
          .max(Math.ceil(BROWSER_SOFTWARE_MAX_IMAGE_BYTES / 3) * 4),
      })
      .array()
      .min(1)
      .max(BROWSER_SOFTWARE_MAX_BATCH_FILES),
  })
  .refine(({ setId, revision }) => (setId === undefined) === (revision === undefined), {
    message: 'Import into a set requires its ID and revision',
  })
  .refine(({ collection, setId }) => !collection || !setId, {
    message: 'Choose either a new collection or an existing set',
  });
export const browserSoftwareImportResultSchema = z.strictObject({
  committed: z.boolean(),
  revision: revision.nullable(),
  setId: id.nullable().optional(),
  items: z
    .strictObject({
      index: z.number().int().nonnegative(),
      asset: asset.nullable(),
      duplicateAsset: z.boolean(),
      conflict: z
        .enum([
          'duplicate_name',
          'digest_mismatch',
          'invalid_bytes',
          'invalid_geometry',
          'invalid_format',
        ])
        .nullable(),
      imageId: id.nullable(),
    })
    .array(),
});
export const browserSoftwareAdminPageSchema = z.strictObject({
  items: browserSoftwareRecordSchema.array(),
  nextOffset: z.number().int().nonnegative().nullable(),
});
const summary = z.strictObject({ id, name });
export const browserSoftwareMountImageSchema = summary.extend({
  ...asset.shape,
  originalFilename: z.string().max(255),
  format: browserSoftwareFormatSchema,
  geometry: browserSoftwareGeometrySchema.nullable(),
  capacity: browserFloppyCapacitySchema.nullable(),
  availability: z.enum([
    'available',
    'missing',
    'modified',
    'incompatible',
    'unrecognized',
    'ambiguous',
  ]),
  compatibleDrives: z.literal([0, 1, 2, 3]).array().max(4),
  opticalMountable: z.literal(true).optional(),
});
export const browserSoftwareMountItemSchema = z.strictObject({
  title: summary,
  release: summary,
  distribution: summary.extend({ language: z.string().nullable() }),
  set: summary,
  item: browserSoftwareSetItemSchema.omit({ imageId: true }),
  image: browserSoftwareMountImageSchema,
});
export const browserSoftwareWorkbenchPageSchema = z.strictObject({
  items: browserSoftwareMountItemSchema.array(),
  nextOffset: z.number().int().nonnegative().nullable(),
  referenceImageId: id,
  reference: browserSoftwareMountItemSchema.nullable(),
  standaloneImages: browserSoftwareMountImageSchema.array(),
  standaloneNextOffset: z.number().int().nonnegative().nullable(),
});

export const browserSoftwareScanSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  localTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  timeZone: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .refine((timeZone) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone });
        return !/^[+-]/.test(timeZone);
      } catch {
        return false;
      }
    }, 'Use an IANA time zone'),
});
const count = z.number().int().nonnegative();
export const browserSoftwareScanCountsSchema = z.strictObject({
  discovered: count,
  processed: count,
  collections: count,
  releases: count,
  distributions: count,
  sets: count,
  newItems: count,
  unchanged: count,
  modified: count,
  orphaned: count,
  restored: count,
  relocated: count,
  unrecognized: count,
  deferred: count,
  errors: count,
  warnings: count,
});
export const browserSoftwareScanReportSchema = z.strictObject({
  id: z.uuid(),
  trigger: z.enum(['manual', 'scheduled']),
  status: z.enum(['running', 'completed', 'partial', 'failed']),
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime().nullable(),
  durationMs: count.nullable(),
  counts: browserSoftwareScanCountsSchema,
  messages: z.array(z.string()).max(100),
});
export const browserSoftwareOverviewSchema = z.strictObject({
  root: z.string(),
  available: z.boolean(),
  settings: browserSoftwareScanSettingsSchema,
  nextScanAt: z.iso.datetime().nullable(),
  totals: z.strictObject({
    collections: count,
    releases: count,
    distributions: count,
    sets: count,
    items: count,
    available: count,
    orphaned: count,
    modified: count,
    unrecognized: count,
  }),
  scans: browserSoftwareScanReportSchema.array().max(30),
});
export const browserSoftwareScanRequestSchema = z.strictObject({
  verify: z.boolean().default(false),
});
export const browserSoftwareReconcileSchema = z.strictObject({
  revision,
  replacementId: id.optional(),
});

export type BrowserSoftwareGeometry = z.infer<typeof browserSoftwareGeometrySchema>;
export type BrowserSoftwareQuery = z.input<typeof browserSoftwareQuerySchema> & {
  offset?: number;
  standaloneOffset?: number;
  limit?: number;
  year?: number;
};
export type BrowserSoftwareKind = z.infer<typeof browserSoftwareKindSchema>;
export type BrowserSoftwareRecord = z.infer<typeof browserSoftwareRecordSchema>;
export type BrowserSoftwareAdminPage = z.infer<typeof browserSoftwareAdminPageSchema>;
export type BrowserSoftwareSetItem = z.infer<typeof browserSoftwareSetItemSchema>;
export type SaveBrowserSoftwareRecord = z.infer<typeof saveBrowserSoftwareRecordSchema>;
export type SaveBrowserSoftwareSetItems = z.infer<typeof saveBrowserSoftwareSetItemsSchema>;
export type BrowserSoftwareImport = z.infer<typeof browserSoftwareImportSchema>;
export type BrowserSoftwareImportResult = z.infer<typeof browserSoftwareImportResultSchema>;
export type BrowserSoftwareMountItem = z.infer<typeof browserSoftwareMountItemSchema>;
export type BrowserSoftwareMountImage = z.infer<typeof browserSoftwareMountImageSchema>;
export type BrowserSoftwareWorkbenchPage = z.infer<typeof browserSoftwareWorkbenchPageSchema>;
export type BrowserSoftwareScanSettings = z.infer<typeof browserSoftwareScanSettingsSchema>;
export type BrowserSoftwareScanReport = z.infer<typeof browserSoftwareScanReportSchema>;
