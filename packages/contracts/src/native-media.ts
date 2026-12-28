import { z } from 'zod';

export const mediaChallengeIdSchema = z.strictObject({ challengeId: z.uuid() });
export const mediaChallengeSchema = mediaChallengeIdSchema.extend({
  operationId: z.uuid(),
  kind: z.enum(['launch', 'archive']),
  warnings: z.array(z.string().min(1).max(800)).min(1).max(97),
});
export type MediaChallenge = z.infer<typeof mediaChallengeSchema>;

export const mediaChoiceSchema = z.strictObject({ proceed: z.boolean() });
export const mediaDecisionSchema = mediaChallengeIdSchema.extend(mediaChoiceSchema.shape);
export type MediaDecision = z.infer<typeof mediaDecisionSchema>;

export const mediaConfirmationSchema = mediaChallengeSchema.omit({ kind: true }).extend({
  vmName: z.string(),
  operation: z.enum(['start', 'volatile', 'dry_run', 'register', 'publish', 'clone']),
  publication: z.enum(['snapshot', 'remaster', 'apply']).optional(),
  expiresAt: z.iso.datetime(),
  blocking: z.literal(true).optional(),
});
export type MediaConfirmation = z.infer<typeof mediaConfirmationSchema>;
export const mediaConfirmationsSchema = z.array(mediaConfirmationSchema);
