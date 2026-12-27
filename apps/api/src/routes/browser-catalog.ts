import {
  browserNvramCapability,
  browserCatalogQuerySchema,
  browserVmIdentitySchema,
  createBrowserVmSchema,
  createVmDeletionRequestSchema,
  mediaVariantSchema,
  updateVmMetadataRequestSchema,
  updateVmVisibilityRequestSchema,
  type BrowserCatalogQuery,
  type BrowserCatalogResponse,
  type BrowserVmDetail,
  type BrowserVmIdentity,
  type CreateBrowserVm,
  type UpdateVmMetadataRequest,
  type UpdateVmVisibilityRequest,
} from '@emucat/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { noStore, requireSameOrigin, requireSession, sessionOf } from '../auth/guards.js';
import {
  findOwnedVmBinding,
  listCreatorConfigurations,
  resolveSelection,
  selectedDisk,
} from '../browser-workbench/hardware-resolution.js';
import {
  createBrowserVm,
  deleteCreatedBrowserVm,
  updateBrowserVm,
  updateBrowserVmVisibility,
} from '../browser-workbench/vm-creator.js';
import { browserMediaKey, getOwnedBrowserVm, listOwnedBrowserVms } from '../catalog/repository.js';
import { ApiError } from '../errors.js';
import { reserveBrowserVmDeletion } from '../cleanup/browser-vm-deletion.js';
import { readVmDeletionStatus } from '../cleanup/vm-deletion-status.js';
import type { UploadGate } from '../media/uploads.js';
import { z } from 'zod';
import type { BrowserDependencies } from './browser.js';
import { sendMediaFile } from './media-file.js';
import { registerBrowserWorkbenchRoutes } from './browser-workbench.js';
import {
  findGeneratedBinding,
  resolveGeneratedLaunch,
} from '../browser-workbench/generated-machine.js';

const mediaParams = z.strictObject({ mediaId: z.uuid(), variant: mediaVariantSchema });
const configurationQuery = z.strictObject({
  q: z.string().trim().max(100).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export function registerBrowserCatalogRoutes(
  api: FastifyInstance,
  dependencies: BrowserDependencies,
  uploadGate: UploadGate,
): void {
  const { pool, session, cookie, storage, browserWorkbench, browserConstructionRuntime } =
    dependencies;
  const workbenchEnabled = Boolean(browserWorkbench || browserConstructionRuntime);
  const onRequest = [noStore, requireSession({ pool, session, cookie })];
  const mutation = [...onRequest, requireSameOrigin(dependencies.publicOrigin)];
  const resolution = (request: FastifyRequest) => ({
    mediaRoot: browserWorkbench?.mediaRoot ?? dependencies.browserLibraryMediaRoot ?? '',
    dynamicRuntime: browserWorkbench?.protocol === 2,
    constructionRuntime: browserConstructionRuntime,
    onFirmwareError: (err: unknown, firmwareId: string) =>
      request.log.error({ err, firmwareId }, 'Browser hardware firmware is missing or corrupt'),
  });
  api.get<{ Querystring: BrowserCatalogQuery }>(
    '/browser/vms',
    { onRequest, schema: { querystring: browserCatalogQuerySchema } },
    (request): Promise<BrowserCatalogResponse> =>
      listOwnedBrowserVms(pool, sessionOf(request).user.id, request.query),
  );
  api.get<{ Params: BrowserVmIdentity }>(
    '/browser/vms/:emulatorType/:vmName',
    { onRequest, schema: { params: browserVmIdentitySchema } },
    async (request): Promise<BrowserVmDetail> => {
      const vm = await getOwnedBrowserVm(
        pool,
        sessionOf(request).user.id,
        request.params,
        workbenchEnabled,
      );
      if (!vm) throw new ApiError(404, 'vm_not_found', 'Virtual machine not found');
      vm.nvramCapability = 'not-applicable';
      const binding = await findOwnedVmBinding(pool, sessionOf(request).user.id, request.params);
      if (binding) {
        const { configuration, machine, construction } = await resolveSelection(
          pool,
          binding,
          resolution(request),
          false,
          false,
          binding.constructionDigest ?? undefined,
        );
        const disk = selectedDisk(configuration, binding.diskTemplateId);
        if (binding.diskTemplateId && !disk)
          configuration.reasons.push('disk_template_unavailable');
        vm.hardware = {
          configuration,
          disk: disk ?? (binding.diskTemplateId ? (machine?.disk ?? null) : null),
        };
        vm.actions.execution = configuration.reasons.length === 0 ? 'workbench' : 'unavailable';
        if (binding.constructionDigest)
          vm.nvramCapability = browserNvramCapability(
            construction && configuration.reasons.length === 0
              ? { ...construction, runtime: construction.runtime.identity }
              : null,
          );
      } else {
        const generated = await findGeneratedBinding(
          pool,
          sessionOf(request).user.id,
          request.params,
        );
        if (generated) {
          vm.nvramCapability = 'unresolved';
          let reason: string | null = null;
          try {
            const launch = await resolveGeneratedLaunch(
              pool,
              {
                root: resolution(request).mediaRoot,
                runtime: browserConstructionRuntime,
                enabled: dependencies.generatedBrowserExecutionEnabled,
              },
              generated,
              false,
            );
            vm.nvramCapability = browserNvramCapability(
              browserConstructionRuntime
                ? { ...launch, runtime: browserConstructionRuntime.identity }
                : null,
            );
          } catch (error) {
            if (!(error instanceof ApiError)) throw error;
            reason = error.message;
          }
          vm.generatedHardware = {
            title: generated.title,
            digest: generated.definition_digest,
            revision: generated.hardware_revision,
            hasBlankDisk: Boolean(generated.blank_disk),
            unavailableReason: reason,
          };
          vm.actions.execution = reason ? 'unavailable' : 'workbench';
        }
      }
      return vm;
    },
  );
  api.get<{ Params: z.infer<typeof mediaParams> }>(
    '/browser/media/:mediaId/:variant',
    { onRequest, schema: { params: mediaParams } },
    async (request, reply) => {
      const { mediaId, variant } = request.params;
      const key = await browserMediaKey(pool, sessionOf(request).user.id, mediaId, variant);
      return sendMediaFile(request, reply, storage, key, 'no-store');
    },
  );
  api.put<{ Params: BrowserVmIdentity; Body: UpdateVmVisibilityRequest }>(
    '/browser/vms/:emulatorType/:vmName/visibility',
    {
      onRequest: mutation,
      schema: { params: browserVmIdentitySchema, body: updateVmVisibilityRequestSchema },
    },
    async (request, reply) => {
      await updateBrowserVmVisibility(
        pool,
        sessionOf(request).user.id,
        request.params,
        request.body.visibility,
      );
      return reply.status(204).send();
    },
  );
  if (workbenchEnabled) {
    api.get<{ Querystring: z.infer<typeof configurationQuery> }>(
      '/browser/configurations',
      { onRequest, schema: { querystring: configurationQuery } },
      (request) => listCreatorConfigurations(pool, request.query, resolution(request)),
    );
    api.post<{ Body: CreateBrowserVm }>(
      '/browser/vms',
      { onRequest: mutation, schema: { body: createBrowserVmSchema } },
      async (request, reply) => {
        const result = await createBrowserVm(
          pool,
          sessionOf(request).user.id,
          request.body,
          resolution(request),
        );
        reply.status(result.created ? 201 : 200);
        return result.vm;
      },
    );
    api.patch<{ Params: BrowserVmIdentity; Body: UpdateVmMetadataRequest }>(
      '/browser/vms/:emulatorType/:vmName',
      {
        onRequest: mutation,
        schema: { params: browserVmIdentitySchema, body: updateVmMetadataRequestSchema },
      },
      async (request, reply) => {
        await updateBrowserVm(pool, sessionOf(request).user.id, request.params, request.body);
        return reply.status(204).send();
      },
    );
    api.delete<{ Params: BrowserVmIdentity }>(
      '/browser/vms/:emulatorType/:vmName',
      { onRequest: mutation, schema: { params: browserVmIdentitySchema } },
      async (request, reply) => {
        await deleteCreatedBrowserVm(pool, sessionOf(request).user.id, request.params, storage);
        return reply.status(204).send();
      },
    );
    registerBrowserWorkbenchRoutes(api, dependencies, uploadGate);
  }
  api.post<{ Params: BrowserVmIdentity; Body: z.infer<typeof createVmDeletionRequestSchema> }>(
    '/browser/vms/:emulatorType/:vmName/deletion',
    {
      onRequest: mutation,
      schema: { params: browserVmIdentitySchema, body: createVmDeletionRequestSchema },
    },
    async (request, reply) => {
      const owner = sessionOf(request).user.id;
      const id = await reserveBrowserVmDeletion(
        pool,
        request.params,
        request.body.requestId,
        owner,
        browserWorkbench?.mediaRoot ?? dependencies.browserLibraryMediaRoot,
      );
      request.log.info({ deletionId: id }, 'Whole Browser VM deletion requested');
      reply.status(202);
      return readVmDeletionStatus(pool, id, owner);
    },
  );
  const deletionPath = z.strictObject({ deletionId: z.uuid() });
  api.get<{ Params: z.infer<typeof deletionPath> }>(
    '/browser/vm-deletions/:deletionId',
    { onRequest, schema: { params: deletionPath } },
    (request) => readVmDeletionStatus(pool, request.params.deletionId, sessionOf(request).user.id),
  );
  api.post<{ Params: z.infer<typeof deletionPath> }>(
    '/browser/vm-deletions/:deletionId/retry',
    { onRequest: mutation, schema: { params: deletionPath, body: z.strictObject({}) } },
    async (request, reply) => {
      const owner = sessionOf(request).user.id;
      const { deletionId } = request.params;
      await readVmDeletionStatus(pool, deletionId, owner);
      await pool.execute(
        'UPDATE vm_deletion_reservations SET next_retry_at = NULL WHERE id = ? AND completed_at IS NULL',
        [deletionId],
      );
      reply.status(202);
      return readVmDeletionStatus(pool, deletionId, owner);
    },
  );
}
