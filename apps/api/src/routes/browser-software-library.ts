import {
  BROWSER_SOFTWARE_MAX_BATCH_BYTES,
  browserSoftwareIdSchema,
  browserSoftwareImportSchema,
  browserSoftwareKindSchema,
  browserSoftwareQuerySchema,
  browserVmIdentitySchema,
  deleteBrowserSoftwareRevisionSchema,
  saveBrowserSoftwareRecordSchema,
  saveBrowserSoftwareSetItemsSchema,
  type BrowserSoftwareImport,
  type BrowserSoftwareKind,
  type BrowserVmIdentity,
  type SaveBrowserSoftwareRecord,
  type SaveBrowserSoftwareSetItems,
} from '@emucat/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  noStore,
  requireAdmin,
  requireSameOrigin,
  requireSession,
  sessionOf,
} from '../auth/guards.js';
import { readSoftwareAsset } from '../browser-library/software/assets.js';
import { importSoftware } from '../browser-library/software/import.js';
import {
  deleteRecord,
  getMountAsset,
  listMounts,
  listSoftware,
  reconcileReference,
  saveRecord,
  saveSetItems,
} from '../browser-library/software/store.js';
import { findOwnedReference } from '../browser-workbench/reference-store.js';
import { findOwnedVmBinding, resolveSelection } from '../browser-workbench/hardware-resolution.js';
import { ApiError } from '../errors.js';
import { UploadGate } from '../media/uploads.js';
import type { BrowserDependencies } from './browser.js';

const vmImageParams = browserVmIdentitySchema.extend({ imageId: browserSoftwareIdSchema });
const recordParams = z.strictObject({
  kind: browserSoftwareKindSchema,
  id: browserSoftwareIdSchema,
});
const setParams = z.strictObject({ setId: browserSoftwareIdSchema });
const query = { querystring: browserSoftwareQuerySchema };
const batchBodyLimit = Math.ceil(BROWSER_SOFTWARE_MAX_BATCH_BYTES / 3) * 4 + 128 * 1024;

export function registerBrowserSoftwareLibraryRoutes(
  parent: FastifyInstance,
  dependencies: Pick<
    BrowserDependencies,
    'pool' | 'session' | 'cookie' | 'publicOrigin' | 'browserConstructionRuntime'
  >,
  { mediaRoot, workbenchEnabled }: { mediaRoot: string; workbenchEnabled: boolean },
): void {
  const { pool, publicOrigin } = dependencies;
  const importGate = new UploadGate(2);
  const privateRead = requireSameOrigin(publicOrigin, true);
  const readGate = new UploadGate(8);
  const reading = new WeakSet<FastifyRequest>();
  const releaseRead = async (request: FastifyRequest) => {
    if (reading.delete(request)) readGate.leave();
  };

  async function requireBinding(request: FastifyRequest<{ Params: BrowserVmIdentity }>) {
    const owner = sessionOf(request).user.id;
    const owned = await findOwnedVmBinding(pool, owner, request.params);
    if (owned?.constructionDigest) {
      await privateRead(request);
      const { construction } = await resolveSelection(
        pool,
        owned,
        {
          mediaRoot,
          dynamicRuntime: false,
          constructionRuntime: dependencies.browserConstructionRuntime,
          verifyFirmware: false,
          onFirmwareError: (err, firmwareId) =>
            request.log.error(
              { err, firmwareId },
              'Browser hardware firmware is missing or corrupt',
            ),
        },
        false,
        false,
        owned.constructionDigest,
      );
      if (!construction)
        throw new ApiError(
          503,
          'browser_configuration_unavailable',
          'The bound construction is unavailable',
        );
      return {
        reference: false,
        drives: construction.media.floppy.slots.map((slot) => slot.supportedGeometries),
      };
    }
    if (owned) return { reference: false };
    const binding = await findOwnedReference(pool, owner, request.params);
    if (!binding) throw new ApiError(404, 'vm_not_found', 'Virtual machine not found');
    await reconcileReference(pool, binding.install_sha256);
    return { reference: true };
  }

  void parent.register(
    async (api) => {
      api.addHook('onRequest', noStore);
      api.addHook('onRequest', requireSameOrigin(publicOrigin));
      api.addHook('onRequest', requireSession(dependencies));

      if (workbenchEnabled) {
        api.get<{
          Params: BrowserVmIdentity;
          Querystring: z.output<typeof browserSoftwareQuerySchema>;
        }>(
          '/vms/:emulatorType/:vmName/library',
          { schema: { params: browserVmIdentitySchema, ...query } },
          async (request) => {
            const { reference, drives } = await requireBinding(request);
            return listMounts(pool, mediaRoot, request.query, reference, drives);
          },
        );
        api.get<{ Params: BrowserVmIdentity & { imageId: string } }>(
          '/vms/:emulatorType/:vmName/library/:imageId',
          {
            schema: { params: vmImageParams },
            onResponse: releaseRead,
            onRequestAbort: releaseRead,
          },
          async (request, reply) => {
            const { drives } = await requireBinding(request);
            const asset = await getMountAsset(pool, request.params.imageId, drives);
            if (!readGate.tryEnter())
              throw new ApiError(
                503,
                'software_media_busy',
                'Too many software image reads; try again',
              );
            reading.add(request);
            let bytes: Buffer;
            try {
              bytes = await readSoftwareAsset(mediaRoot, asset);
            } catch (error) {
              const safeCode =
                error && typeof error === 'object' && 'code' in error
                  ? error.code
                  : 'verification_failed';
              request.log.error(
                { code: safeCode, imageId: request.params.imageId },
                'Browser software image failed integrity verification',
              );
              throw new ApiError(
                503,
                'browser_media_unavailable',
                'The software image is unavailable or failed integrity verification',
              );
            }
            return reply
              .type('application/octet-stream')
              .header('content-length', asset.size)
              .header('x-content-type-options', 'nosniff')
              .send(bytes);
          },
        );
      }

      void api.register(
        async (admin) => {
          admin.addHook('onRequest', requireAdmin);
          admin.get<{ Querystring: z.output<typeof browserSoftwareQuerySchema> }>(
            '/',
            { schema: query },
            async (request) => listSoftware(pool, mediaRoot, request.query),
          );
          admin.post<{ Body: SaveBrowserSoftwareRecord }>(
            '/records',
            { schema: { body: saveBrowserSoftwareRecordSchema } },
            async (request, reply) => {
              const result = await saveRecord(pool, request.body);
              return reply.status(request.body.id ? 200 : 201).send(result);
            },
          );
          admin.delete<{
            Params: { kind: BrowserSoftwareKind; id: string };
            Querystring: { revision: number };
          }>(
            '/records/:kind/:id',
            { schema: { params: recordParams, querystring: deleteBrowserSoftwareRevisionSchema } },
            async (request, reply) => {
              await deleteRecord(
                pool,
                request.params.kind,
                request.params.id,
                request.query.revision,
              );
              return reply.status(204).send();
            },
          );
          admin.put<{ Params: { setId: string }; Body: SaveBrowserSoftwareSetItems }>(
            '/sets/:setId/items',
            { schema: { params: setParams, body: saveBrowserSoftwareSetItemsSchema } },
            async (request) => saveSetItems(pool, request.params.setId, request.body),
          );
          const admitted = new WeakSet<FastifyRequest>();
          admin.post<{ Body: BrowserSoftwareImport }>(
            '/import',
            {
              bodyLimit: batchBodyLimit,
              schema: { body: browserSoftwareImportSchema },
              onRequest: async (request) => {
                if (!importGate.tryEnter())
                  throw new ApiError(
                    503,
                    'software_media_busy',
                    'Too many software uploads; try again',
                  );
                admitted.add(request);
              },
              onResponse: async (request) => {
                if (admitted.delete(request)) importGate.leave();
              },
              onRequestAbort: async (request) => {
                if (admitted.delete(request)) importGate.leave();
              },
            },
            async (request, reply) => {
              const result = await importSoftware(pool, mediaRoot, request.body);
              return reply.status(result.committed ? 201 : 200).send(result);
            },
          );
        },
        { prefix: '/software' },
      );
    },
    { prefix: '/browser' },
  );
}
