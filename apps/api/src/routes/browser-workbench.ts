import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  BROWSER_SCREENSHOT_MAX_BYTES,
  PCJS_REFERENCE_BYTES,
  PCJS_REFERENCE_PROFILE,
  browserAssetSchema,
  dynamicBrowserAssetSchema,
  dynamicBrowserLaunchSchema,
  browserVmIdentitySchema,
  sha256HexSchema,
  type BrowserVmIdentity,
  type BrowserWorkbenchLaunch,
  type MediaUploadResponse,
} from '@emucat/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { noStore, requireSameOrigin, requireSession, sessionOf } from '../auth/guards.js';
import { verifyB2LibraryReconciliation } from '../browser-library/hardware/store.js';
import { referenceRoles } from '../browser-workbench/reference-package.js';
import { findOwnedReference, readReferenceAsset } from '../browser-workbench/reference-store.js';
import { B2_PROFILE, B2_TUPLE } from '../browser-library/hardware/package.js';
import {
  findOwnedVmBinding,
  resolveSelection,
  selectedDisk,
} from '../browser-workbench/hardware-resolution.js';
import { ApiError } from '../errors.js';
import { storeUpload, type UploadGate } from '../media/uploads.js';
import type { BrowserDependencies } from './browser.js';

const assetParams = browserVmIdentitySchema.extend({ asset: browserAssetSchema });
const dynamicParams = browserVmIdentitySchema.extend({ asset: dynamicBrowserAssetSchema });
const captureQuery = z.strictObject({ sha256: sha256HexSchema });
const zeroBlock = Buffer.alloc(64 * 1024);
function* blankDisk(size = PCJS_REFERENCE_BYTES.disk) {
  for (let left = size; left > 0; left -= zeroBlock.length) {
    yield zeroBlock.subarray(0, Math.min(left, zeroBlock.length));
  }
}
function zeroDigest(size: number) {
  const hash = createHash('sha256');
  for (const chunk of blankDisk(size)) hash.update(chunk);
  return hash.digest('hex');
}
const diskDigest = zeroDigest(PCJS_REFERENCE_BYTES.disk);

export function registerBrowserWorkbenchRoutes(
  parent: FastifyInstance,
  dependencies: BrowserDependencies,
  { mediaRoot, runtimeUrl, protocol = 1 }: NonNullable<BrowserDependencies['browserWorkbench']>,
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
  const constructionUnavailable = () =>
    new ApiError(
      503,
      'construction_runtime_unavailable',
      'No verified ABI 3 runtime is enabled for this machine',
    );

  async function requireLegacyLaunch(request: FastifyRequest<{ Params: BrowserVmIdentity }>) {
    const binding = await findOwnedVmBinding(pool, sessionOf(request).user.id, request.params);
    if (binding?.constructionDigest) throw constructionUnavailable();
    return requireBinding(request);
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

  async function dynamicMachine(request: FastifyRequest<{ Params: BrowserVmIdentity }>) {
    const owner = sessionOf(request).user.id;
    const binding = await findOwnedVmBinding(pool, owner, request.params);
    if (binding?.constructionDigest) throw constructionUnavailable();
    const reference = binding ? undefined : await requireBinding(request);
    const selection = binding ?? { profileId: B2_PROFILE, revision: 1, tupleId: B2_TUPLE };
    const { machine, firmware, configuration } = await resolveSelection(
      pool,
      selection,
      {
        mediaRoot,
        dynamicRuntime: protocol === 2,
        onFirmwareError: (err, firmwareId) =>
          request.log.error({ err, firmwareId }, 'Browser hardware firmware is missing or corrupt'),
      },
      false,
    );
    const template = binding ? binding.diskTemplateId : 'at-type-2';
    const disk = selectedDisk(configuration, template);
    if (template && !disk) configuration.reasons.push('disk_template_unavailable');
    if (
      !machine ||
      configuration.reasons.length > 0 ||
      (configuration.qualification !== 'experimental' &&
        configuration.qualification !== 'validated')
    ) {
      throw new ApiError(
        503,
        'browser_configuration_unavailable',
        `Hardware configuration is unavailable: ${configuration.reasons.join(', ')}`,
      );
    }
    if (reference) {
      const [bios, cga] = [
        machine.firmware.find(({ role }) => role === 'bios'),
        machine.firmware.find(({ role }) => role === 'font'),
      ];
      if (reference.bios_sha256 !== bios?.sha256 || reference.cga_sha256 !== cga?.sha256)
        throw new ApiError(
          503,
          'browser_media_unavailable',
          'Reference firmware binding does not match the library',
        );
    }
    return { machine, firmware, configuration, disk, reference };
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
        async (request): Promise<BrowserWorkbenchLaunch> => {
          if (protocol === 2) {
            const { machine, configuration, disk, reference } = await dynamicMachine(request);
            if (reference) await assetBytes(request, 'install', reference.install_sha256);
            return dynamicBrowserLaunchSchema.parse({
              machine: machine.machine,
              engineVersion: '2.30',
              runtime: { url: runtimeUrl, protocol: 2, adapter: 2 },
              assets: {
                ...Object.fromEntries(
                  machine.firmware.map(({ role, size, sha256 }) => [role, { size, sha256 }]),
                ),
                ...(disk
                  ? { disk: { size: disk.logicalBytes, sha256: zeroDigest(disk.logicalBytes) } }
                  : {}),
              },
              ...(reference
                ? {
                    referenceInstall: {
                      size: PCJS_REFERENCE_BYTES.install,
                      sha256: reference.install_sha256,
                    },
                  }
                : {}),
              title: configuration.title,
              qualification: configuration.qualification,
              cpu: machine.cpu,
              cpuHz: machine.cpuHz,
              conventionalBytes: machine.conventionalBytes,
              extendedBytes: machine.extendedBytes,
              video: machine.video,
              floppyBays: machine.floppyBays.map(({ mediaKiB }) => mediaKiB),
              disk,
            });
          }
          const binding = await requireLegacyLaunch(request);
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
      if (protocol === 2)
        api.get<{ Params: z.infer<typeof dynamicParams> }>(
          '/vms/:emulatorType/:vmName/runtime-assets/:asset',
          { schema: { params: dynamicParams } },
          async (request, reply) => {
            const { disk, firmware } = await dynamicMachine(request);
            const role = request.params.asset;
            if (role === 'disk' && disk)
              return reply
                .type('application/octet-stream')
                .header('content-length', disk.logicalBytes)
                .send(Readable.from(blankDisk(disk.logicalBytes)));
            const bytes = role === 'disk' ? undefined : firmware[role];
            if (!bytes)
              throw new ApiError(404, 'browser_asset_not_found', 'Machine asset not found');
            return reply
              .type('application/octet-stream')
              .header('content-length', bytes.length)
              .send(bytes);
          },
        );
      api.get<{ Params: z.infer<typeof assetParams> }>(
        '/vms/:emulatorType/:vmName/assets/:asset',
        { schema: { params: assetParams } },
        async (request, reply) => {
          const binding = await requireLegacyLaunch(request);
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
          if (protocol === 2) await dynamicMachine(request);
          else await requireLegacyLaunch(request);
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
