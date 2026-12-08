import {
  mediaVariantSchema,
  catalogVmIdentitySchema,
  publicCatalogViewQuerySchema,
  vmPathParamsSchema,
  type CatalogVmDetail,
  type CatalogVmIdentity,
  type PublicCatalogViewQuery,
  type PublicCatalogResponse,
  type PublicVmDetail,
  type UnifiedCatalogResponse,
} from '@emucat/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getPublicVm, listPublicVms, publicMediaKey } from '../catalog/repository.js';
import { ApiError } from '../errors.js';
import type { BrowserDependencies } from './browser.js';
import { sendMediaFile } from './media-file.js';

const mediaFileParams = z.strictObject({ mediaId: z.uuid(), variant: mediaVariantSchema });

/**
 * Responses may be stored but must be revalidated, so that making something private takes effect
 * immediately rather than whenever a cache decides. A private VM and one that does not exist answer
 * identically.
 */
const REVALIDATE = 'no-cache';
const detailViewQuerySchema = z.object({ view: z.literal('unified').optional() });

function checkView(view: string | undefined, enabled: boolean | undefined): void {
  if (view === 'unified' && !enabled) {
    throw new ApiError(404, 'not_found', 'Route not found');
  }
}

export function registerPublicCatalogRoutes(
  api: FastifyInstance,
  { pool, storage, browserEmulationEnabled }: BrowserDependencies,
): void {
  api.get<{ Querystring: PublicCatalogViewQuery }>(
    '/catalog/vms',
    { schema: { querystring: publicCatalogViewQuerySchema } },
    async (request, reply): Promise<PublicCatalogResponse | UnifiedCatalogResponse> => {
      reply.header('cache-control', REVALIDATE);
      const { view, emulatorType, page, pageSize, q } = request.query;
      checkView(view, browserEmulationEnabled);
      if (emulatorType === 'pcjs') {
        return { items: [], pagination: { page, pageSize, total: 0, totalPages: 0 } };
      }
      const result = await listPublicVms(pool, { q, emulatorType, page, pageSize });
      if (!view) return result;
      return {
        ...result,
        items: result.items.map((vm) => ({ ...vm, executionModel: 'native' })),
      };
    },
  );

  api.get<{ Params: CatalogVmIdentity; Querystring: z.infer<typeof detailViewQuerySchema> }>(
    '/catalog/vms/:emulatorType/:vmName',
    { schema: { params: catalogVmIdentitySchema, querystring: detailViewQuerySchema } },
    async (request, reply): Promise<PublicVmDetail | CatalogVmDetail> => {
      reply.header('cache-control', REVALIDATE);
      const { view } = request.query;
      checkView(view, browserEmulationEnabled);
      const identity =
        view && request.params.emulatorType === 'pcjs'
          ? null
          : vmPathParamsSchema.parse(request.params);
      const vm = identity && (await getPublicVm(pool, identity));
      if (!vm) throw new ApiError(404, 'vm_not_found', 'Virtual machine not found');
      return view
        ? { ...vm, executionModel: 'native', actions: { execution: 'administrator' } }
        : vm;
    },
  );

  api.get(
    '/catalog/media/:mediaId/:variant',
    { schema: { params: mediaFileParams } },
    async (request, reply) => {
      const { mediaId, variant } = request.params as z.infer<typeof mediaFileParams>;
      const key = await publicMediaKey(pool, mediaId, variant);
      return sendMediaFile(request, reply, storage, key, REVALIDATE);
    },
  );
}
