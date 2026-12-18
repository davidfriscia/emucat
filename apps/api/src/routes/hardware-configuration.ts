import {
  createGeneratedBrowserVmSchema,
  browserVmIdentitySchema,
  commitVmHardware,
  firmwareRouteKey,
  hardwareFirmwareApproval,
  hardwareIntent,
  hardwarePresetInput,
  hardwarePresetRevisionInput,
  hardwareRecipeId,
  hardwareRevision,
  type CreateGeneratedBrowserVm,
} from '@emucat/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  noStore,
  requireAdmin,
  requireSameOrigin,
  requireSession,
  sessionOf,
} from '../auth/guards.js';
import { ApiError } from '../errors.js';
import { hardwareCatalog, systemPresets } from '../hardware-configuration/catalog.js';
import {
  approveHardwareFirmware,
  listApprovedHardwareFirmware,
  previewHardware,
} from '../hardware-configuration/generator.js';
import {
  listUserPresets,
  listUserPresetRevisions,
  readUserPreset,
  writeUserPreset,
} from '../hardware-configuration/presets.js';
import { UploadGate } from '../media/uploads.js';
import {
  createGeneratedMachine,
  previewGeneratedMachine,
} from '../browser-workbench/generated-machine.js';
import {
  applyHardwareRevision,
  listHardwareRevisions,
  readHardwareRevision,
} from '../browser-workbench/hardware-revisions.js';
import type { BrowserDependencies } from './browser.js';

const idParams = z.strictObject({ id: z.uuid() });
const userQuery = z.strictObject({ after: z.uuid().optional() });
const readQuery = z.strictObject({ revision: z.coerce.number().pipe(hardwareRevision).optional() });
const revisionsQuery = z.strictObject({
  before: z.coerce.number().pipe(hardwareRevision).optional(),
});
const routesQuery = z.strictObject({
  recipeId: hardwareRecipeId,
  revision: z.coerce.number().pipe(hardwareRevision),
  route: firmwareRouteKey,
});

export function registerHardwareConfiguration(
  parent: FastifyInstance,
  dependencies: Pick<
    BrowserDependencies,
    | 'pool'
    | 'cookie'
    | 'session'
    | 'publicOrigin'
    | 'browserConstructionRuntime'
    | 'generatedBrowserExecutionEnabled'
  >,
  root: string,
) {
  const { pool, publicOrigin, browserConstructionRuntime: runtime } = dependencies;
  const generatedOptions = {
    root,
    runtime,
    enabled: dependencies.generatedBrowserExecutionEnabled,
  };
  const gate = new UploadGate(4);
  const bounded = async <T>(run: () => Promise<T>) => {
    if (!gate.tryEnter())
      throw new ApiError(
        429,
        'hardware_preview_busy',
        'Hardware verification is busy; retry later',
      );
    try {
      return await run();
    } finally {
      gate.leave();
    }
  };
  const generate = (intent: z.infer<typeof hardwareIntent>) =>
    previewHardware(pool, root, runtime, intent);
  const save = async (
    owner: string,
    { name, intent }: z.infer<typeof hardwarePresetInput>,
    previous?: { id: string; expectedRevision: number },
  ) => {
    const checked = await generate(intent);
    if (!checked.definition || checked.issues.length)
      throw new ApiError(
        422,
        'hardware_preset_invalid',
        'Resolve the blocking issues in the hardware preview before saving',
      );
    return writeUserPreset(
      pool,
      owner,
      name,
      { ...intent, firmware: checked.firmware },
      checked.definition,
      previous,
    );
  };
  parent.register(
    async (api) => {
      api.addHook('onRequest', noStore);
      api.addHook('onRequest', requireSameOrigin(publicOrigin, true));
      api.addHook('onRequest', requireSession(dependencies));
      api.addHook('onRequest', requireAdmin);
      api.get('/catalog', async () => hardwareCatalog(runtime));
      api.get('/system-presets', async () => systemPresets);
      const vmPath = '/vms/:emulatorType/:vmName';
      type Vm = z.infer<typeof browserVmIdentitySchema>;
      api.get<{ Params: Vm; Querystring: z.infer<typeof revisionsQuery> }>(
        `${vmPath}/revisions`,
        { schema: { params: browserVmIdentitySchema, querystring: revisionsQuery } },
        (request) =>
          listHardwareRevisions(
            pool,
            sessionOf(request).user.id,
            request.params,
            request.query.before,
          ),
      );
      api.get<{ Params: Vm; Querystring: z.infer<typeof readQuery> }>(
        `${vmPath}/revision`,
        { schema: { params: browserVmIdentitySchema, querystring: readQuery } },
        (request, reply) =>
          bounded(() => {
            const { user, token } = sessionOf(request);
            const lifetime = new AbortController();
            reply.raw.once('close', () => lifetime.abort());
            return readHardwareRevision(
              pool,
              user.id,
              request.params,
              generatedOptions,
              token,
              request.log,
              AbortSignal.any([lifetime.signal, AbortSignal.timeout(45_000)]),
              request.query.revision,
            );
          }),
      );
      api.post<{ Params: Vm; Body: z.infer<typeof commitVmHardware> }>(
        `${vmPath}/revision`,
        { bodyLimit: 32768, schema: { params: browserVmIdentitySchema, body: commitVmHardware } },
        (request, reply) =>
          bounded(() => {
            const { user, token } = sessionOf(request);
            const lifetime = new AbortController();
            reply.raw.once('close', () => lifetime.abort());
            return applyHardwareRevision(
              pool,
              user.id,
              request.params,
              generatedOptions,
              token,
              request.log,
              AbortSignal.any([lifetime.signal, AbortSignal.timeout(45_000)]),
              request.body,
            );
          }),
      );
      api.post<{ Body: z.infer<typeof hardwareIntent> }>(
        '/preview',
        { schema: { body: hardwareIntent }, bodyLimit: 16_384 },
        (request) =>
          bounded(() =>
            previewGeneratedMachine(
              pool,
              {
                root,
                runtime,
                enabled: dependencies.generatedBrowserExecutionEnabled,
              },
              request.body,
              sessionOf(request).token,
            ),
          ),
      );
      api.post<{ Body: CreateGeneratedBrowserVm }>(
        '/create',
        { schema: { body: createGeneratedBrowserVmSchema }, bodyLimit: 32768 },
        (request, reply) =>
          bounded(async () => {
            const { user, token } = sessionOf(request);
            const result = await createGeneratedMachine(
              pool,
              {
                root,
                runtime,
                enabled: dependencies.generatedBrowserExecutionEnabled,
                onFirmwareError: (error, assetId) =>
                  request.log.error({ err: error, assetId }, 'Generated firmware is unavailable'),
              },
              user.id,
              token,
              request.body,
            );
            reply.status(result.created ? 201 : 200);
            return { vm: result.vm };
          }),
      );
      api.get<{ Querystring: z.infer<typeof routesQuery> }>(
        '/firmware-associations',
        { schema: { querystring: routesQuery } },
        ({ query }) =>
          listApprovedHardwareFirmware(
            pool,
            { id: query.recipeId, revision: query.revision },
            query.route,
          ),
      );
      api.post<{ Body: z.infer<typeof hardwareFirmwareApproval> }>(
        '/firmware-associations',
        { schema: { body: hardwareFirmwareApproval } },
        (request) =>
          bounded(() =>
            approveHardwareFirmware(pool, root, sessionOf(request).user.id, request.body),
          ),
      );
      api.get<{ Querystring: z.infer<typeof userQuery> }>(
        '/user-presets',
        { schema: { querystring: userQuery } },
        (request) => listUserPresets(pool, sessionOf(request).user.id, request.query.after),
      );
      api.get<{ Params: z.infer<typeof idParams>; Querystring: z.infer<typeof readQuery> }>(
        '/user-presets/:id',
        { schema: { params: idParams, querystring: readQuery } },
        (request) =>
          readUserPreset(
            pool,
            sessionOf(request).user.id,
            request.params.id,
            request.query.revision,
          ),
      );
      api.post<{ Body: z.infer<typeof hardwarePresetInput> }>(
        '/user-presets',
        { schema: { body: hardwarePresetInput }, bodyLimit: 16_384 },
        (request) => bounded(() => save(sessionOf(request).user.id, request.body)),
      );
      api.get<{ Params: z.infer<typeof idParams>; Querystring: z.infer<typeof revisionsQuery> }>(
        '/user-presets/:id/revisions',
        { schema: { params: idParams, querystring: revisionsQuery } },
        (request) =>
          listUserPresetRevisions(
            pool,
            sessionOf(request).user.id,
            request.params.id,
            request.query.before,
          ),
      );
      api.post<{
        Params: z.infer<typeof idParams>;
        Body: z.infer<typeof hardwarePresetRevisionInput>;
      }>(
        '/user-presets/:id/revisions',
        { schema: { params: idParams, body: hardwarePresetRevisionInput }, bodyLimit: 16_384 },
        (request) =>
          bounded(() =>
            save(sessionOf(request).user.id, request.body, {
              id: request.params.id,
              expectedRevision: request.body.expectedRevision,
            }),
          ),
      );
    },
    { prefix: '/admin/hardware-configuration' },
  );
}
