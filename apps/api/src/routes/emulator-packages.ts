import {
  PACKAGE_API_PATH,
  PACKAGE_PROTOCOL_HEADER,
  packageClaimSchema,
  packageCompleteSchema,
  packageDigestSchema,
  packageOperationCreateSchema,
  packageRunActionSchema,
  packageRunReportSchema,
  type PackageClaim,
  type PackageComplete,
  type PackageOperationCreate,
  type PackageRunAction,
  type PackageRunReport,
} from '@emucat/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AgentAuthenticator } from '../auth/agent-auth.js';
import type { AgentHub } from '../agents/hub.js';
import { agentHttpGuard, agentIdOf } from '../auth/agent-http.js';
import {
  noStore,
  requireAdmin,
  requireSameOrigin,
  requireSession,
  sessionOf,
} from '../auth/guards.js';
import { EmulatorPackages } from '../emulator-packages.js';
import { ApiError } from '../errors.js';
import type { BrowserDependencies } from './browser.js';

const operation = z.object({ id: z.uuid() });

export function registerEmulatorPackageRoutes(
  parent: FastifyInstance,
  dependencies: BrowserDependencies,
  authenticate: AgentAuthenticator,
  hub: AgentHub,
) {
  const catalog = new EmulatorPackages(dependencies.pool);
  const capable = (agentId: string) => hub.isPackageCapable(agentId);
  const dispatch = (agentId: string, operationId: string) => {
    if (capable(agentId))
      hub.sendToAgent(agentId, {
        type: 'server.emulator_package_work',
        payload: { operationId },
      });
  };
  let sweeping = false;
  const timer = setInterval(() => {
    if (sweeping) return;
    sweeping = true;
    void catalog
      .dispatchable(hub.packageAgents())
      .then((rows) => {
        for (const row of rows) dispatch(row.agent_id, row.id);
      })
      .catch((error: unknown) =>
        parent.log.warn({ err: error }, 'Cannot dispatch emulator package work'),
      )
      .finally(() => {
        sweeping = false;
      });
  }, 5_000);
  timer.unref();
  parent.addHook('onClose', async () => clearInterval(timer));
  void parent.register(
    async (api) => {
      api.addHook('onRequest', noStore);
      api.addHook('onRequest', requireSameOrigin(dependencies.publicOrigin));
      api.addHook('onRequest', requireSession(dependencies));
      api.addHook('onRequest', requireAdmin);

      api.get(
        '/emulator-packages',
        { schema: { querystring: z.strictObject({ after: packageDigestSchema.optional() }) } },
        async (request) => catalog.list((request.query as { after?: string }).after),
      );
      api.get(
        '/emulator-packages/:id',
        { schema: { params: z.object({ id: packageDigestSchema }) } },
        async (request) => catalog.detail((request.params as { id: string }).id),
      );
      api.get('/emulator-package-operations', async () => catalog.operations());
      api.post(
        '/emulator-package-operations',
        { bodyLimit: 4096, schema: { body: packageOperationCreateSchema } },
        async (request, reply) => {
          const input = request.body as PackageOperationCreate;
          if (
            (input.kind === 'import' ? input.source : input.frontend) &&
            !capable(input.agentId)
          ) {
            throw new ApiError(
              409,
              'emulator_package_agent_unavailable',
              'Connect an updated Windows x64 Agent to continue.',
            );
          }
          const result = await catalog.create(sessionOf(request).user.id, input);
          if (result.workflow) dispatch(result.agentId, result.id);
          return reply.code(202).send(result);
        },
      );
      api.get('/emulator-package-agents', async () => ({ agentIds: hub.packageAgents() }));
      api.post(
        '/emulator-package-operations/:id/run',
        {
          bodyLimit: 4096,
          schema: { params: operation, body: packageRunActionSchema },
        },
        async (request) => {
          const result = await catalog.run(
            (request.params as { id: string }).id,
            request.body as PackageRunAction,
            capable,
          );
          dispatch(result.agentId, result.id);
          return result;
        },
      );
      api.get(
        '/emulator-package-operations/:id',
        { schema: { params: operation } },
        async (request) => catalog.get((request.params as { id: string }).id),
      );
      api.post(
        '/emulator-package-operations/:id/cancel',
        { bodyLimit: 1024, schema: { params: operation, body: z.strictObject({}) } },
        async (request) => catalog.cancel((request.params as { id: string }).id),
      );
    },
    { prefix: '/admin' },
  );

  void parent.register(
    async (api) => {
      api.addHook('onRequest', noStore);
      api.addHook('onRequest', agentHttpGuard(authenticate));
      api.addHook('onRequest', async (request) => {
        if (request.headers[PACKAGE_PROTOCOL_HEADER] !== '1') {
          throw new ApiError(
            400,
            'unsupported_package_protocol',
            'This operation requires emulator package protocol 1',
          );
        }
      });
      api.get('/:id', { schema: { params: operation } }, async (request) =>
        catalog.get((request.params as { id: string }).id, agentIdOf(request)),
      );
      api.post(
        '/:id/report',
        { bodyLimit: 12_288, schema: { params: operation, body: packageRunReportSchema } },
        async (request) =>
          catalog.report(
            agentIdOf(request),
            (request.params as { id: string }).id,
            request.body as PackageRunReport,
          ),
      );
      api.post(
        '/:id/claim',
        { bodyLimit: 4096, schema: { params: operation, body: packageClaimSchema } },
        async (request) =>
          catalog.claim(
            agentIdOf(request),
            (request.params as { id: string }).id,
            request.body as PackageClaim,
          ),
      );
      api.post(
        '/:id/complete',
        { bodyLimit: 1024, schema: { params: operation, body: packageCompleteSchema } },
        async (request) =>
          catalog.complete(
            agentIdOf(request),
            (request.params as { id: string }).id,
            request.body as PackageComplete,
          ),
      );
    },
    { prefix: PACKAGE_API_PATH },
  );
}
