import {
  BROWSER_SOFTWARE_MAX_BATCH_BYTES,
  BROWSER_OPTICAL_UPLOAD_CHUNK_BYTES,
  browserOpticalUploadSchema,
  browserSoftwareIdSchema,
  browserSoftwareImportSchema,
  browserSoftwareKindSchema,
  browserSoftwareQuerySchema,
  browserSoftwareReconcileSchema,
  browserSoftwareScanRequestSchema,
  browserSoftwareScanSettingsSchema,
  browserVmIdentitySchema,
  browserFloppyShapes,
  deleteBrowserSoftwareRevisionSchema,
  saveBrowserSoftwareRecordSchema,
  saveBrowserSoftwareSetItemsSchema,
  validBrowserOpticalRead,
  type BrowserSoftwareImport,
  type BrowserSoftwareKind,
  type BrowserSoftwareScanSettings,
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
import { SoftwareFilesystem, softwareFsCode } from '../browser-library/software/filesystem.js';
import {
  deleteFilesystemRecord,
  mapFilesystemError,
  reconcileMedia,
  saveFilesystemRecord,
} from '../browser-library/software/mutations.js';
import { SoftwareScans } from '../browser-library/software/scans.js';
import { OpticalUploads } from '../browser-library/software/optical-upload.js';
import { createCollection, importSoftware } from '../browser-library/software/uploads.js';
import {
  REFERENCE_IMAGE_ID,
  getMountAsset,
  getOpticalAsset,
  listMounts,
  listSoftware,
  referenceMount,
  getRecord,
  saveSetItems,
} from '../browser-library/software/store.js';
import { findOwnedReference, readReferenceAsset } from '../browser-workbench/reference-store.js';
import { B2_TUPLE } from '../browser-library/hardware/package.js';
import { curatedMachine } from '../browser-workbench/curated-hardware.js';
import { findOwnedVmBinding, resolveSelection } from '../browser-workbench/hardware-resolution.js';
import { ApiError } from '../errors.js';
import { withTransaction } from '../db/pool.js';
import { UploadGate } from '../media/uploads.js';
import type { BrowserDependencies } from './browser.js';
import {
  findGeneratedBinding,
  resolveGeneratedLaunch,
} from '../browser-workbench/generated-machine.js';

const vmImageParams = browserVmIdentitySchema.extend({ imageId: browserSoftwareIdSchema });
const recordParams = z.strictObject({
  kind: browserSoftwareKindSchema,
  id: browserSoftwareIdSchema,
});
const setParams = z.strictObject({ setId: browserSoftwareIdSchema });
const imageParams = z.strictObject({ imageId: browserSoftwareIdSchema });
const collectionInput = browserSoftwareImportSchema.shape.collection.unwrap();
const query = { querystring: browserSoftwareQuerySchema };
const batchBodyLimit = Math.ceil(BROWSER_SOFTWARE_MAX_BATCH_BYTES / 3) * 4 + 128 * 1024;

export function registerBrowserSoftwareLibraryRoutes(
  parent: FastifyInstance,
  dependencies: Pick<
    BrowserDependencies,
    | 'pool'
    | 'session'
    | 'cookie'
    | 'publicOrigin'
    | 'browserConstructionRuntime'
    | 'generatedBrowserExecutionEnabled'
  >,
  {
    mediaRoot,
    softwareRoot,
    workbenchEnabled,
    schedule,
  }: {
    mediaRoot: string;
    softwareRoot: string;
    workbenchEnabled: boolean;
    schedule: boolean;
  },
): void {
  const { pool, publicOrigin } = dependencies;
  const importGate = new UploadGate(2);
  const privateRead = requireSameOrigin(publicOrigin, true);
  const readGate = new UploadGate(8);
  const opticalGate = new UploadGate(8);
  const fs = new SoftwareFilesystem(softwareRoot);
  const scans = new SoftwareScans(pool, fs, parent.log);
  if (schedule)
    parent.addHook('onReady', async () => {
      scans.schedule();
    });
  parent.addHook('onClose', () => scans.close());
  const write = <T>(run: () => Promise<T>) => scans.serialized(run).catch(mapFilesystemError);
  const opticalUploads = new OpticalUploads(pool, fs, write);
  parent.addHook('onClose', () => opticalUploads.close());
  const reading = new WeakSet<FastifyRequest>();
  const releaseRead = async (request: FastifyRequest) => {
    if (reading.delete(request)) readGate.leave();
  };

  async function requireBinding(request: FastifyRequest<{ Params: BrowserVmIdentity }>) {
    const owner = sessionOf(request).user.id;
    const owned = await findOwnedVmBinding(pool, owner, request.params);
    const generated = !owned && (await findGeneratedBinding(pool, owner, request.params));
    if (generated) {
      await privateRead(request);
      const { definition, media } = await resolveGeneratedLaunch(
        pool,
        {
          root: mediaRoot,
          runtime: dependencies.browserConstructionRuntime,
          enabled: dependencies.generatedBrowserExecutionEnabled,
        },
        generated,
        false,
      );
      return {
        reference: null,
        drives: media.floppy.slots.map(({ supportedGeometries }) => supportedGeometries),
        optical: definition.components.some(({ type }) => type === 'atapi'),
      };
    }
    if (owned?.constructionDigest) {
      await privateRead(request);
      const { construction, configuration } = await resolveSelection(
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
          `Hardware configuration is unavailable: ${configuration.reasons.join(', ')}`,
        );
      return {
        reference: null,
        drives: construction.media.floppy.slots.map((slot) => slot.supportedGeometries),
        optical: construction.definition.components.some(({ type }) => type === 'atapi'),
      };
    }
    const binding = await findOwnedReference(pool, owner, request.params);
    if (!owned && !binding) throw new ApiError(404, 'vm_not_found', 'Virtual machine not found');
    const machine = curatedMachine(owned?.tupleId ?? B2_TUPLE);
    if (!machine)
      throw new ApiError(
        503,
        'browser_configuration_unavailable',
        'The bound legacy hardware configuration is unavailable',
      );
    return {
      reference: binding?.install_sha256 ?? null,
      optical: false,
      drives: machine.floppyBays.map(({ mediaKiB }) =>
        mediaKiB.flatMap((size) =>
          size === 360 || size === 1200 ? [browserFloppyShapes[size]] : [],
        ),
      ),
    };
  }

  void parent.register(
    async (api) => {
      api.addHook('onRequest', noStore);
      api.addHook('onRequest', requireSameOrigin(publicOrigin));
      api.addHook('onRequest', requireSession(dependencies));

      if (workbenchEnabled) {
        api.get<{ Params: z.output<typeof vmImageParams> }>(
          '/vms/:emulatorType/:vmName/library/:imageId/optical',
          { schema: { params: vmImageParams }, onRequest: privateRead },
          async (request, reply) => {
            if (!opticalGate.tryEnter())
              throw new ApiError(503, 'software_media_busy', 'Too many optical reads; try again');
            try {
              const { optical } = await requireBinding(request);
              if (!optical)
                throw new ApiError(
                  404,
                  'optical_drive_unavailable',
                  'This VM does not have an available optical drive.',
                );
              const asset = await getOpticalAsset(pool, request.params.imageId);
              const etag = `"${asset.sha256}"`;
              if (request.headers['if-match'] !== etag)
                throw new ApiError(
                  412,
                  'optical_identity_changed',
                  'Optical identity does not match',
                );
              const size = asset.fingerprint.size;
              const range = /^bytes=(0|[1-9]\d{0,9})-(0|[1-9]\d{0,9})$/.exec(
                request.headers.range ?? '',
              );
              const offset = Number(range?.[1]);
              const last = Number(range?.[2]);
              if (!validBrowserOpticalRead(size, offset, last - offset + 1)) {
                reply.header('content-range', `bytes */${size}`);
                throw new ApiError(
                  416,
                  'invalid_optical_read',
                  'Expected one bounded sector range',
                );
              }
              let bytes: Buffer;
              try {
                bytes = await fs.readOptical(asset, offset, last - offset + 1);
              } catch (error) {
                request.log.warn(
                  { code: softwareFsCode(error), imageId: request.params.imageId },
                  'Optical software image could not be read',
                );
                throw new ApiError(
                  409,
                  'software_media_unavailable',
                  'Optical media is unavailable',
                );
              }
              return reply
                .code(206)
                .type('application/octet-stream')
                .header('accept-ranges', 'bytes')
                .header('content-range', `bytes ${offset}-${last}/${size}`)
                .header('etag', etag)
                .header('x-content-type-options', 'nosniff')
                .send(bytes);
            } finally {
              opticalGate.leave();
            }
          },
        );
        api.get<{
          Params: BrowserVmIdentity;
          Querystring: z.output<typeof browserSoftwareQuerySchema>;
        }>(
          '/vms/:emulatorType/:vmName/library',
          { schema: { params: browserVmIdentitySchema, ...query } },
          async (request) => {
            const { reference, drives, optical } = await requireBinding(request);
            const bound = reference
              ? referenceMount(
                  reference,
                  await readReferenceAsset(mediaRoot, 'install', reference).then(
                    () => true,
                    (err: unknown) => {
                      request.log.warn({ err }, 'Bound reference floppy is unavailable');
                      return false;
                    },
                  ),
                )
              : null;
            return listMounts(pool, fs, request.query, bound, drives, optical);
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
            const { drives, reference } = await requireBinding(request);
            const isReference = request.params.imageId === REFERENCE_IMAGE_ID && reference;
            const asset = isReference
              ? null
              : await getMountAsset(pool, request.params.imageId, drives);
            if (!readGate.tryEnter())
              throw new ApiError(
                503,
                'software_media_busy',
                'Too many software image reads; try again',
              );
            reading.add(request);
            let bytes: Buffer;
            try {
              if (isReference) bytes = await readReferenceAsset(mediaRoot, 'install', isReference);
              else if (asset)
                bytes = await fs.readMountable(asset.relativePath, asset.size, asset.sha256);
              else throw new Error('Software media identity is missing');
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
              .header('content-length', bytes.length)
              .header('x-content-type-options', 'nosniff')
              .send(bytes);
          },
        );
      }

      void api.register(
        async (admin) => {
          admin.addHook('onRequest', requireAdmin);
          void admin.register(async (optical) => {
            const params = z.strictObject({ uploadId: z.uuid() });
            const chunkQuery = z.strictObject({
              offset: z.coerce
                .number()
                .int()
                .min(0)
                .max(1024 ** 3),
            });
            optical.addContentTypeParser(
              'application/octet-stream',
              { parseAs: 'buffer', bodyLimit: BROWSER_OPTICAL_UPLOAD_CHUNK_BYTES },
              (_request, bytes, done) => done(null, bytes),
            );
            optical.post<{
              Params: z.output<typeof setParams>;
              Body: z.output<typeof browserOpticalUploadSchema>;
            }>(
              '/sets/:setId/optical-uploads',
              { schema: { params: setParams, body: browserOpticalUploadSchema } },
              async (request, reply) =>
                reply
                  .code(201)
                  .send(
                    await opticalUploads.start(
                      sessionOf(request).user.id,
                      request.params.setId,
                      request.body,
                    ),
                  ),
            );
            optical.put<{
              Params: z.output<typeof params>;
              Querystring: z.output<typeof chunkQuery>;
              Body: Buffer;
            }>(
              '/optical-uploads/:uploadId',
              {
                bodyLimit: BROWSER_OPTICAL_UPLOAD_CHUNK_BYTES,
                schema: { params, querystring: chunkQuery },
              },
              async (request, reply) => {
                if (!Buffer.isBuffer(request.body))
                  throw new ApiError(
                    415,
                    'invalid_optical_upload',
                    'An optical chunk must contain raw bytes',
                  );
                const committed = await opticalUploads.append(
                  sessionOf(request).user.id,
                  request.params.uploadId,
                  request.query.offset,
                  request.body,
                );
                return reply.code(committed ? 201 : 204).send();
              },
            );
            optical.delete<{ Params: z.output<typeof params> }>(
              '/optical-uploads/:uploadId',
              { schema: { params } },
              async (request, reply) => {
                await opticalUploads.cancel(sessionOf(request).user.id, request.params.uploadId);
                return reply.code(204).send();
              },
            );
          });
          admin.get('/overview', async () => scans.overview());
          admin.post<{ Body: z.output<typeof browserSoftwareScanRequestSchema> }>(
            '/scans',
            { schema: { body: browserSoftwareScanRequestSchema } },
            async (request, reply) => reply.code(202).send(await scans.start(request.body.verify)),
          );
          admin.put<{ Body: BrowserSoftwareScanSettings }>(
            '/settings',
            { schema: { body: browserSoftwareScanSettingsSchema } },
            async (request) => scans.updateSettings(request.body),
          );
          admin.post<{ Body: NonNullable<BrowserSoftwareImport['collection']> }>(
            '/collections',
            { schema: { body: collectionInput } },
            async (request, reply) => {
              const set = await write(() =>
                withTransaction(pool, async (db) =>
                  getRecord(db, 'set', (await createCollection(db, request.body)).setId),
                ),
              );
              return reply.code(201).send(set);
            },
          );
          admin.post<{
            Params: { imageId: string };
            Body: z.output<typeof browserSoftwareReconcileSchema>;
          }>(
            '/images/:imageId/reconcile',
            { schema: { params: imageParams, body: browserSoftwareReconcileSchema } },
            async (request) =>
              write(() =>
                reconcileMedia(
                  pool,
                  fs,
                  request.params.imageId,
                  request.body.revision,
                  request.body.replacementId,
                ),
              ),
          );
          admin.get<{ Querystring: z.output<typeof browserSoftwareQuerySchema> }>(
            '/',
            { schema: query },
            async (request) => listSoftware(pool, request.query),
          );
          admin.post<{ Body: SaveBrowserSoftwareRecord }>(
            '/records',
            { schema: { body: saveBrowserSoftwareRecordSchema } },
            async (request, reply) => {
              const result = await write(() =>
                saveFilesystemRecord(pool, fs, request.body, request.log),
              );
              return reply.status(request.body.id ? 200 : 201).send(result);
            },
          );
          admin.delete<{
            Params: { kind: BrowserSoftwareKind; id: string };
            Querystring: z.output<typeof deleteBrowserSoftwareRevisionSchema>;
          }>(
            '/records/:kind/:id',
            { schema: { params: recordParams, querystring: deleteBrowserSoftwareRevisionSchema } },
            async (request, reply) => {
              await write(() =>
                deleteFilesystemRecord(
                  pool,
                  fs,
                  request.params.kind,
                  request.params.id,
                  request.query.revision,
                  request.query.physical === 'true',
                  request.log,
                ),
              );
              return reply.status(204).send();
            },
          );
          admin.put<{ Params: { setId: string }; Body: SaveBrowserSoftwareSetItems }>(
            '/sets/:setId/items',
            { schema: { params: setParams, body: saveBrowserSoftwareSetItemsSchema } },
            async (request) => write(() => saveSetItems(pool, request.params.setId, request.body)),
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
              const result = await write(() => importSoftware(pool, fs, request.body));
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
