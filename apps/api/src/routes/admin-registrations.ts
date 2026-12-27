import {
  createRegistrationRequestSchema,
  registrationListQuerySchema,
  registrationPathParamsSchema,
  repositoryAgentPathParamsSchema,
  repositoryPathParamsSchema,
  saveRepositoryRequestSchema,
  type CreateRegistrationRequest,
  type RegistrationListQuery,
  type RegistrationListResponse,
  type RegistrationOperation,
  type RepositoryListResponse,
  type RepositorySummary,
  type SaveRepositoryRequest,
} from '@emucat/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AgentHub } from '../agents/hub.js';
import {
  noStore,
  requireAdmin,
  requireSameOrigin,
  requireSession,
  sessionOf,
} from '../auth/guards.js';
import { ApiError } from '../errors.js';
import type { RegistrationCoordinator } from '../registration/coordinator.js';
import {
  associateAgent,
  createRepository,
  dissociateAgent,
  getRepository,
  isAgentAssociated,
  listRepositories,
  recordServerCheck,
  repositoryRecord,
  updateRepository,
  type RepositoryPresence,
} from '../registration/repositories.js';
import type { BrowserDependencies } from './browser.js';
import { isVmDeleting } from '../cleanup/vm-deletion-reservations.js';
import type { RepositoryAccess } from '../repository-access/ssh.js';
import { testServerConnection } from '../repository-access/test-connection.js';
import type { ServerConnectionTest } from '@emucat/contracts';

/**
 * Registering VMs and administering repositories. None of these routes ever accepts or returns archive
 * bytes, a filesystem path or a private key: archives travel directly between agent and repository.
 */
export function registerAdminRegistrationRoutes(
  parent: FastifyInstance,
  dependencies: BrowserDependencies,
  hub: AgentHub,
  registrations: RegistrationCoordinator,
  access: RepositoryAccess,
): void {
  const { pool, session, cookie, publicOrigin } = dependencies;
  const presence: RepositoryPresence = {
    isOnline: (agentId) => hub.isOnline(agentId),
    isHealthCheckRunning: (repositoryId, agentId) =>
      registrations.isHealthCheckRunning(repositoryId, agentId),
    serverAccessConfigured: access.configured,
  };
  /** One test per repository at a time: a second request waits for the same result. */
  const serverTests = new Map<string, Promise<ServerConnectionTest>>();

  void parent.register(
    async (api) => {
      api.addHook('onRequest', requireSameOrigin(publicOrigin));
      api.addHook('onRequest', noStore);
      api.addHook('onRequest', requireSession({ pool, session, cookie }));
      api.addHook('onRequest', requireAdmin);

      api.get(
        '/registrations',
        { schema: { querystring: registrationListQuerySchema } },
        async (request): Promise<RegistrationListResponse> =>
          registrations.list(request.query as RegistrationListQuery),
      );

      api.post(
        '/registrations',
        { schema: { body: createRegistrationRequestSchema } },
        async (request, reply): Promise<RegistrationOperation> => {
          const body = request.body as CreateRegistrationRequest;
          const operation = await registrations.create(body, sessionOf(request).user.id);
          request.log.info(
            { operationId: operation.id, vmName: body.vmName, mode: body.mode },
            'Registration requested',
          );
          reply.status(202);
          return operation;
        },
      );

      api.get(
        '/registrations/:operationId',
        { schema: { params: registrationPathParamsSchema } },
        async (request): Promise<RegistrationOperation> => {
          const { operationId } = request.params as z.infer<typeof registrationPathParamsSchema>;
          const operation = await registrations.get(operationId);
          if (!operation || (await isVmDeleting(pool, operation))) {
            throw new ApiError(404, 'registration_not_found', 'Registration not found');
          }
          return operation;
        },
      );

      api.post(
        '/registrations/:operationId/cancel',
        { schema: { params: registrationPathParamsSchema } },
        async (request): Promise<RegistrationOperation> => {
          const { operationId } = request.params as z.infer<typeof registrationPathParamsSchema>;
          return registrations.cancel(operationId);
        },
      );

      api.post(
        '/registrations/:operationId/reconcile',
        { schema: { params: registrationPathParamsSchema } },
        async (request): Promise<RegistrationOperation> => {
          const { operationId } = request.params as z.infer<typeof registrationPathParamsSchema>;
          return registrations.reconcile(operationId);
        },
      );

      api.post(
        '/registrations/:operationId/acknowledge',
        { schema: { params: registrationPathParamsSchema } },
        async (request): Promise<RegistrationOperation> => {
          const { operationId } = request.params as z.infer<typeof registrationPathParamsSchema>;
          const operation = await registrations.acknowledge(
            operationId,
            sessionOf(request).user.id,
          );
          request.log.info({ operationId }, 'A partial registration was acknowledged');
          return operation;
        },
      );

      api.post(
        '/registrations/:operationId/retry-cleanup',
        { schema: { params: registrationPathParamsSchema } },
        async (request, reply): Promise<RegistrationOperation> => {
          const { operationId } = request.params as z.infer<typeof registrationPathParamsSchema>;
          const operation = await registrations.retryCleanup(operationId);
          request.log.info({ operationId }, 'Retrying the removal of a local VM');
          reply.status(202);
          return operation;
        },
      );

      api.get('/repositories', async (): Promise<RepositoryListResponse> => {
        return { repositories: await listRepositories(pool, presence) };
      });

      api.post(
        '/repositories',
        { schema: { body: saveRepositoryRequestSchema } },
        async (request, reply): Promise<RepositorySummary> => {
          const id = await createRepository(pool, request.body as SaveRepositoryRequest);
          reply.status(201);
          return getRepository(pool, id, presence);
        },
      );

      api.put(
        '/repositories/:repositoryId',
        { schema: { params: repositoryPathParamsSchema, body: saveRepositoryRequestSchema } },
        async (request): Promise<RepositorySummary> => {
          const { repositoryId } = request.params as z.infer<typeof repositoryPathParamsSchema>;
          await updateRepository(pool, repositoryId, request.body as SaveRepositoryRequest);
          return getRepository(pool, repositoryId, presence);
        },
      );

      api.put(
        '/repositories/:repositoryId/agents/:agentId',
        { schema: { params: repositoryAgentPathParamsSchema } },
        async (request): Promise<RepositorySummary> => {
          const { repositoryId, agentId } = request.params as z.infer<
            typeof repositoryAgentPathParamsSchema
          >;
          await associateAgent(pool, repositoryId, agentId);
          return getRepository(pool, repositoryId, presence);
        },
      );

      api.delete(
        '/repositories/:repositoryId/agents/:agentId',
        { schema: { params: repositoryAgentPathParamsSchema } },
        async (request): Promise<RepositorySummary> => {
          const { repositoryId, agentId } = request.params as z.infer<
            typeof repositoryAgentPathParamsSchema
          >;
          await dissociateAgent(pool, repositoryId, agentId);
          return getRepository(pool, repositoryId, presence);
        },
      );

      api.post(
        '/repositories/:repositoryId/server-test',
        { schema: { params: repositoryPathParamsSchema } },
        async (request): Promise<ServerConnectionTest> => {
          const { repositoryId } = request.params as z.infer<typeof repositoryPathParamsSchema>;
          const running = serverTests.get(repositoryId);
          if (running) return running;
          const record = await repositoryRecord(pool, repositoryId);
          if (!record) throw new ApiError(404, 'repository_not_found', 'Repository not found');
          const test = testServerConnection(access, record.endpoint)
            .then(async (result) => {
              await recordServerCheck(pool, repositoryId, result);
              request.log.info(
                { repositoryId, ok: result.ok, code: result.error?.code ?? null },
                'Server repository connection tested',
              );
              return result;
            })
            .finally(() => serverTests.delete(repositoryId));
          serverTests.set(repositoryId, test);
          return test;
        },
      );

      api.post(
        '/repositories/:repositoryId/agents/:agentId/health-check',
        { schema: { params: repositoryAgentPathParamsSchema } },
        async (request, reply): Promise<RepositorySummary> => {
          const { repositoryId, agentId } = request.params as z.infer<
            typeof repositoryAgentPathParamsSchema
          >;
          if (!(await isAgentAssociated(pool, repositoryId, agentId))) {
            throw new ApiError(
              409,
              'repository_not_authorized',
              'This agent is not associated with this repository.',
            );
          }
          registrations.startHealthCheck(repositoryId, agentId);
          reply.status(202);
          return getRepository(pool, repositoryId, presence);
        },
      );
    },
    { prefix: '/admin' },
  );
}
