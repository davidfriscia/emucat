import { mediaChallengeIdSchema, mediaChoiceSchema, type MediaDecision } from '@emucat/contracts';
import type { FastifyInstance } from 'fastify';
import {
  noStore,
  requireAdmin,
  requireSameOrigin,
  requireSession,
  sessionOf,
} from '../auth/guards.js';
import type { MediaConfirmations } from '../box86/media-confirmations.js';
import type { BrowserDependencies } from './browser.js';

export function registerAdminMediaConfirmations(
  parent: FastifyInstance,
  { pool, session, cookie, publicOrigin }: BrowserDependencies,
  confirmations: MediaConfirmations,
): void {
  void parent.register(
    async (api) => {
      api.addHook('onRequest', requireSameOrigin(publicOrigin));
      api.addHook('onRequest', noStore);
      api.addHook('onRequest', requireSession({ pool, session, cookie }));
      api.addHook('onRequest', requireAdmin);

      api.get('/86box-media-confirmations', async (request) =>
        confirmations.list(sessionOf(request).user.id),
      );
      api.post(
        '/86box-media-confirmations/:challengeId',
        {
          schema: { params: mediaChallengeIdSchema, body: mediaChoiceSchema },
        },
        async (request, reply) => {
          const { challengeId } = request.params as Pick<MediaDecision, 'challengeId'>;
          const { proceed } = request.body as Pick<MediaDecision, 'proceed'>;
          await confirmations.decide(challengeId, sessionOf(request).user.id, proceed);
          return reply.status(204).send();
        },
      );
    },
    { prefix: '/admin' },
  );
}
