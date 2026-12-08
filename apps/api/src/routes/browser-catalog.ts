import {
  browserCatalogQuerySchema,
  browserVmIdentitySchema,
  mediaVariantSchema,
  type BrowserCatalogQuery,
  type BrowserCatalogResponse,
  type BrowserVmDetail,
  type BrowserVmIdentity,
} from '@emucat/contracts';
import type { FastifyInstance } from 'fastify';
import { noStore, requireSession, sessionOf } from '../auth/guards.js';
import { browserMediaKey, getOwnedBrowserVm, listOwnedBrowserVms } from '../catalog/repository.js';
import { ApiError } from '../errors.js';
import type { UploadGate } from '../media/uploads.js';
import { z } from 'zod';
import type { BrowserDependencies } from './browser.js';
import { sendMediaFile } from './media-file.js';
import { registerBrowserWorkbenchRoutes } from './browser-workbench.js';

const mediaParams = z.strictObject({ mediaId: z.uuid(), variant: mediaVariantSchema });

export function registerBrowserCatalogRoutes(
  api: FastifyInstance,
  dependencies: BrowserDependencies,
  uploadGate: UploadGate,
): void {
  const { pool, session, cookie, storage, browserWorkbench } = dependencies;
  const onRequest = [noStore, requireSession({ pool, session, cookie })];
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
        Boolean(browserWorkbench),
      );
      if (!vm) throw new ApiError(404, 'vm_not_found', 'Virtual machine not found');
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
  if (browserWorkbench)
    registerBrowserWorkbenchRoutes(api, dependencies, browserWorkbench, uploadGate);
}
