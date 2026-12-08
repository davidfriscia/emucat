import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  BROWSER_SCREENSHOT_MAX_BYTES,
  PCJS_REFERENCE_BYTES,
  PCJS_REFERENCE_PROFILE,
  browserAssetSchema,
  browserVmIdentitySchema,
  sha256HexSchema,
  type BrowserLaunch,
  type BrowserVmIdentity,
  type MediaUploadResponse,
} from '@emucat/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { noStore, requireSameOrigin, requireSession, sessionOf } from '../auth/guards.js';
import { verifyB2LibraryReconciliation } from '../browser-library/hardware/store.js';
import { referenceRoles } from '../browser-workbench/reference-package.js';
import { findOwnedReference, readReferenceAsset } from '../browser-workbench/reference-store.js';
import { ApiError } from '../errors.js';
import { storeUpload, type UploadGate } from '../media/uploads.js';
import type { BrowserDependencies } from './browser.js';

const assetParams = browserVmIdentitySchema.extend({ asset: browserAssetSchema });
const captureQuery = z.strictObject({ sha256: sha256HexSchema });
const zeroBlock = Buffer.alloc(64 * 1024);
function* blankDisk() {
  for (let left = PCJS_REFERENCE_BYTES.disk; left > 0; left -= zeroBlock.length) {
    yield zeroBlock.subarray(0, Math.min(left, zeroBlock.length));
  }
}
const diskDigest = (() => {
  const hash = createHash('sha256');
  for (const chunk of blankDisk()) hash.update(chunk);
  return hash.digest('hex');
})();

export function registerBrowserWorkbenchRoutes(
  parent: FastifyInstance,
  dependencies: BrowserDependencies,
  { mediaRoot, runtimeUrl }: NonNullable<BrowserDependencies['browserWorkbench']>,
  gate: UploadGate,
): void {
  const { pool, storage, media, session, cookie, publicOrigin } = dependencies;
  const uploadPolicy = {
    ...media,
    maxUploadBytes: Math.min(media.maxUploadBytes, BROWSER_SCREENSHOT_MAX_BYTES),
  };

  async function requireBinding(request: FastifyRequest<{ Params: BrowserVmIdentity }>) {
    const binding = await findOwnedReference(pool, sessionOf(request).user.id, request.params);
    if (!binding) throw new ApiError(404, 'vm_not_found', 'Virtual machine not found');
    return binding;
  }
  async function assetBytes(
    request: FastifyRequest,
    role: (typeof referenceRoles)[number],
    digest: string,
  ) {
    try {
      return await readReferenceAsset(mediaRoot, role, digest);
    } catch (error) {
      request.log.error({ err: error, role }, 'Reference machine media is missing or corrupt');
      throw new ApiError(
        503,
        'browser_media_unavailable',
        'Reference machine media is unavailable',
      );
    }
  }

  void parent.register(
    async (api) => {
      api.addHook('onRequest', noStore);
      api.addHook('onRequest', requireSameOrigin(publicOrigin));
      api.addHook('onRequest', requireSession({ pool, session, cookie }));
      api.addContentTypeParser('application/octet-stream', (_request, stream, done) =>
        done(null, stream),
      );

      api.get<{ Params: BrowserVmIdentity }>(
        '/vms/:emulatorType/:vmName/launch',
        { schema: { params: browserVmIdentitySchema } },
        async (request): Promise<BrowserLaunch> => {
          const binding = await requireBinding(request);
          const reconciliation = await verifyB2LibraryReconciliation(pool, mediaRoot, binding);
          if (reconciliation.status === 'unavailable') {
            request.log.error(
              { reason: reconciliation.reason },
              'Reference library reconciliation failed',
            );
            throw new ApiError(
              503,
              'browser_media_unavailable',
              'Reference library firmware is unavailable',
            );
          }
          await Promise.all(
            referenceRoles.map((role) => assetBytes(request, role, binding[`${role}_sha256`])),
          );
          return {
            profile: PCJS_REFERENCE_PROFILE,
            runtime: { url: runtimeUrl, protocol: 1, adapter: 1 },
            assets: {
              bios: { size: PCJS_REFERENCE_BYTES.bios, sha256: binding.bios_sha256 },
              cga: { size: PCJS_REFERENCE_BYTES.cga, sha256: binding.cga_sha256 },
              install: { size: PCJS_REFERENCE_BYTES.install, sha256: binding.install_sha256 },
              disk: { size: PCJS_REFERENCE_BYTES.disk, sha256: diskDigest },
            },
          };
        },
      );
      api.get<{ Params: z.infer<typeof assetParams> }>(
        '/vms/:emulatorType/:vmName/assets/:asset',
        { schema: { params: assetParams } },
        async (request, reply) => {
          const binding = await requireBinding(request);
          const { asset } = request.params;
          const bytes =
            asset === 'disk'
              ? Readable.from(blankDisk())
              : await assetBytes(request, asset, binding[`${asset}_sha256`]);
          return reply
            .type('application/octet-stream')
            .header('content-length', PCJS_REFERENCE_BYTES[asset])
            .send(bytes);
        },
      );
      api.post<{ Params: BrowserVmIdentity; Querystring: z.infer<typeof captureQuery> }>(
        '/vms/:emulatorType/:vmName/screenshots',
        { schema: { params: browserVmIdentitySchema, querystring: captureQuery } },
        async (request, reply): Promise<MediaUploadResponse> => {
          await requireBinding(request);
          if (!(request.body instanceof Readable)) {
            throw new ApiError(415, 'unsupported_media_type', 'Send application/octet-stream');
          }
          if (Number(request.headers['content-length']) > uploadPolicy.maxUploadBytes) {
            throw new ApiError(413, 'upload_too_large', 'The capture is over the size limit');
          }
          if (!gate.tryEnter()) {
            reply.header('retry-after', '5');
            throw new ApiError(503, 'media_busy', 'Too many uploads are running');
          }
          try {
            const { mediaId, sha256, created, suppressed } = await storeUpload(
              pool,
              storage,
              uploadPolicy,
              {
                userId: sessionOf(request).user.id,
                vm: request.params,
                declaredSha256: request.query.sha256,
                sourcePath: 'browser-workbench.png',
                capturedAt: null,
                body: request.body,
              },
            );
            reply.status(created ? 201 : 200);
            return { mediaId, sha256, created, ...(suppressed ? { suppressed } : {}) };
          } finally {
            gate.leave();
          }
        },
      );
    },
    { prefix: '/browser' },
  );
}
