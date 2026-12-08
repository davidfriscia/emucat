import {
  browserCatalogQuerySchema,
  browserVmIdentitySchema,
  type BrowserCatalogQuery,
  type BrowserCatalogResponse,
  type BrowserVmDetail,
  type BrowserVmIdentity,
} from '@emucat/contracts';
import type { FastifyInstance } from 'fastify';
import { noStore, requireSession, sessionOf } from '../auth/guards.js';
import { getOwnedBrowserVm, listOwnedBrowserVms } from '../catalog/repository.js';
import { ApiError } from '../errors.js';
import type { BrowserDependencies } from './browser.js';

export function registerBrowserCatalogRoutes(
  api: FastifyInstance,
  { pool, session, cookie }: BrowserDependencies,
): void {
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
      const vm = await getOwnedBrowserVm(pool, sessionOf(request).user.id, request.params);
      if (!vm) throw new ApiError(404, 'vm_not_found', 'Virtual machine not found');
      return vm;
    },
  );
}
