import { z } from 'zod';

export const archivedHardwareQuerySchema = z.object({
  release: z.string().min(1).max(63).optional(),
});

export const archivedHardwareIssueSchema = z.enum([
  'busy',
  'repository_unavailable',
  'archive_unavailable',
  'archive_integrity',
  'cfg_missing',
  'cfg_too_large',
  'timeout',
  'not_interpretable',
  'unavailable',
]);

const sectionSchema = z.object({
  id: z.string(),
  title: z.string(),
  groups: z.array(
    z.object({
      title: z.string(),
      fields: z.array(
        z.object({
          label: z.string(),
          value: z.string(),
          resolution: z
            .enum(['explicit', 'defaulted', 'derived', 'inferred', 'unknown', 'unsupported'])
            .optional(),
        }),
      ),
    }),
  ),
});

export const archivedHardwareResponseSchema = z.object({
  versionId: z.uuid(),
  context: z.object({
    release: z.string().nullable(),
    source: z.enum(['publication', 'receipt', 'current_package', 'unknown']),
  }),
  supportedReleases: z.array(z.string()),
  acquiredAt: z.iso.datetime().nullable(),
  issue: archivedHardwareIssueSchema.nullable(),
  description: z
    .object({
      documentVersion: z.literal(1),
      release: z.string().nullable(),
      level: z.enum(['declared', 'staticallyResolved']),
      profile: z.enum(['versionMatched', 'unsupported', 'unknown']),
      sections: z.array(sectionSchema),
    })
    .nullable(),
});

export type ArchivedHardwareIssue = z.infer<typeof archivedHardwareIssueSchema>;
export type ArchivedHardwareResponse = z.infer<typeof archivedHardwareResponseSchema>;
export type ArchivedHardwareSection = z.infer<typeof sectionSchema>;
