import {
  mediaVariantSchema,
  catalogVmIdentitySchema,
  publicCatalogViewQuerySchema,
  vmPathParamsSchema,
  type CatalogVmDetail,
  type CatalogVmCard,
  type CatalogVmIdentity,
  type CatalogEmulatorType,
  type EmulatorType,
  type PublicCatalogViewQuery,
  type PublicCatalogResponse,
  type PublicVmDetail,
  type UnifiedCatalogResponse,
} from '@emucat/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { RowDataPacket } from 'mysql2/promise';
import { withTransaction } from '../db/pool.js';
import { vmNotDeleting } from '../cleanup/vm-deletion-reservations.js';
import { getPublicVm, listPublicVms, publicMediaKey } from '../catalog/repository.js';
import { publicBrowserHardware } from '../catalog/public-browser-hardware.js';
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
  { pool, storage, notes, browserEmulationEnabled }: BrowserDependencies,
): void {
  api.get<{ Querystring: PublicCatalogViewQuery }>(
    '/catalog/vms',
    { schema: { querystring: publicCatalogViewQuerySchema } },
    async (request, reply): Promise<PublicCatalogResponse | UnifiedCatalogResponse> => {
      reply.header('cache-control', REVALIDATE);
      const { view, emulatorType, page, pageSize, q } = request.query;
      checkView(view, browserEmulationEnabled);
      if (view !== 'unified')
        return listPublicVms<EmulatorType>(pool, { q, emulatorType, page, pageSize }, false);
      const result = await listPublicVms<CatalogEmulatorType>(
        pool,
        { q, emulatorType, page, pageSize },
        true,
      );
      return {
        ...result,
        items: result.items.map(({ emulatorType, ...vm }): CatalogVmCard =>
          emulatorType === 'pcjs'
            ? { ...vm, emulatorType, executionModel: 'browser' }
            : { ...vm, emulatorType, executionModel: 'native' },
        ),
      };
    },
  );

  api.get(
    '/catalog/vms/:emulatorType/:vmName/notes',
    {
      schema: { params: vmPathParamsSchema },
    },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const vm = vmPathParamsSchema.parse(request.params);
      const result = await withTransaction(pool, async (db) => {
        const [rows] = await db.execute<RowDataPacket[]>(
          `SELECT vm_name FROM virtual_machines vm
         WHERE emulator_type = ? AND vm_name = ? AND execution_model = 'native'
             AND visibility = 'public' AND ${vmNotDeleting('vm')} LOCK IN SHARE MODE`,
          [vm.emulatorType, vm.vmName],
        );
        const row = rows[0];
        if (!row || !notes) return null;
        const [publication] = await db.execute<RowDataPacket[]>(
          'SELECT 1 FROM public_vm_notes WHERE emulator_type = ? AND vm_name = ?',
          [vm.emulatorType, row.vm_name as string],
        );
        if (!publication[0]) return null;
        const note = await notes.read({ ...vm, vmName: row.vm_name as string });
        return note.exists ? { markdown: note.markdown } : null;
      });
      if (!result) throw new ApiError(404, 'notes_not_found', 'Public notes not found');
      return result;
    },
  );

  api.get<{ Params: CatalogVmIdentity; Querystring: z.infer<typeof detailViewQuerySchema> }>(
    '/catalog/vms/:emulatorType/:vmName',
    { schema: { params: catalogVmIdentitySchema, querystring: detailViewQuerySchema } },
    async (request, reply): Promise<PublicVmDetail | CatalogVmDetail> => {
      reply.header('cache-control', REVALIDATE);
      const { view } = request.query;
      checkView(view, browserEmulationEnabled);
      if (view && request.params.emulatorType === 'pcjs') {
        const identity = { ...request.params, emulatorType: request.params.emulatorType };
        const vm = await getPublicVm(pool, identity);
        if (!vm) throw new ApiError(404, 'vm_not_found', 'Virtual machine not found');
        return {
          ...vm,
          executionModel: 'browser',
          hardware: await publicBrowserHardware(pool, identity),
        };
      }
      const vm = await getPublicVm(pool, vmPathParamsSchema.parse(request.params));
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
      reply.header('cache-control', REVALIDATE);
      const key = await publicMediaKey(pool, mediaId, variant, browserEmulationEnabled === true);
      return sendMediaFile(request, reply, storage, key, REVALIDATE);
    },
  );
}
