import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  BROWSER_SCREENSHOT_MAX_BYTES,
  PCJS_REFERENCE_BYTES,
  PCJS_REFERENCE_PROFILE,
  browserAssetSchema,
  browserNvramSaveSchema,
  browserNvramTarget,
  browserRawNvramSaveSchema,
  browserRawNvramTarget,
  constructionBrowserLaunchSchema,
  dynamicBrowserAssetSchema,
  dynamicBrowserLaunchSchema,
  pcx86GeometrySchema,
  canonicalPcx86Json,
  persistentHardDiskBinding,
  workbenchLeaseInput,
  browserVmIdentitySchema,
  sha256HexSchema,
  type BrowserVmIdentity,
  type WorkbenchNvramSave,
  type BrowserWorkbenchLaunch,
  type ConstructionBrowserLaunch,
  type MediaUploadResponse,
} from '@emucat/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { RowDataPacket } from 'mysql2/promise';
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
import {
  ConstructionFirmwareBusy,
  readConstructionFirmware,
} from '../browser-workbench/construction-resolution.js';
import { ApiError } from '../errors.js';
import { vmNotDeleting } from '../cleanup/vm-deletion-reservations.js';
import { storeUpload, type UploadGate } from '../media/uploads.js';
import { PersistentMediaStore } from '../browser-workbench/persistent-media.js';
import { BrowserNvramStore } from '../browser-workbench/browser-nvram.js';
import { maintainHardwareLease } from '../browser-workbench/hardware-revisions.js';
import { registerBrowserPersistenceRoutes } from './browser-persistence.js';
import {
  blankGeneratedDisk,
  findGeneratedBinding,
  resolveGeneratedLaunch,
} from '../browser-workbench/generated-machine.js';
import type { BrowserDependencies } from './browser.js';

const assetParams = browserVmIdentitySchema.extend({ asset: browserAssetSchema });
const dynamicParams = browserVmIdentitySchema.extend({ asset: dynamicBrowserAssetSchema });
const constructionParams = browserVmIdentitySchema.extend({
  asset: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/),
});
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
  gate: UploadGate,
): void {
  const { pool, storage, media, session, cookie, publicOrigin } = dependencies;
  const legacy = dependencies.browserWorkbench;
  const runtime = dependencies.browserConstructionRuntime;
  const mediaRoot = legacy?.mediaRoot ?? dependencies.browserLibraryMediaRoot ?? '';
  const serverPersistence =
    dependencies.browserServerPersistenceEnabled && mediaRoot
      ? { serverPersistence: true as const }
      : {};
  const protocol = legacy?.protocol ?? 1;
  const privateRead = requireSameOrigin(publicOrigin, true);
  const generatedOptions = (request: FastifyRequest) => ({
    root: mediaRoot,
    runtime,
    enabled: dependencies.generatedBrowserExecutionEnabled,
    onFirmwareError: (err: unknown, assetId: string) =>
      request.log.error({ err, assetId }, 'Generated firmware is unavailable'),
  });
  const findGenerated = (request: FastifyRequest, vm: BrowserVmIdentity) =>
    findGeneratedBinding(pool, sessionOf(request).user.id, vm);
  const uploadPolicy = {
    ...media,
    maxUploadBytes: Math.min(media.maxUploadBytes, BROWSER_SCREENSHOT_MAX_BYTES),
  };

  async function requireBinding(request: FastifyRequest, vm: BrowserVmIdentity) {
    const binding = await findOwnedReference(pool, sessionOf(request).user.id, vm);
    if (!binding) throw new ApiError(404, 'vm_not_found', 'Virtual machine not found');
    return binding;
  }
  const constructionUnavailable = () =>
    new ApiError(
      503,
      'construction_runtime_unavailable',
      'No verified ABI 3 runtime is enabled for this machine',
    );

  async function requireLegacyLaunch(request: FastifyRequest, vm: BrowserVmIdentity) {
    const binding = await findOwnedVmBinding(pool, sessionOf(request).user.id, vm);
    if (binding?.constructionDigest) throw constructionUnavailable();
    return requireBinding(request, vm);
  }
  async function constructionMachine(
    request: FastifyRequest,
    binding: NonNullable<Awaited<ReturnType<typeof findOwnedVmBinding>>>,
    verifyFirmware: boolean,
  ) {
    if (!runtime) throw constructionUnavailable();
    if (!binding.constructionDigest)
      throw new ApiError(404, 'vm_not_found', 'Virtual machine not found');
    const { construction, configuration } = await resolveSelection(
      pool,
      binding,
      {
        mediaRoot,
        dynamicRuntime: protocol === 2,
        constructionRuntime: runtime,
        verifyFirmware,
        onFirmwareError: (err, firmwareId) =>
          request.log.error({ err, firmwareId }, 'Browser hardware firmware is missing or corrupt'),
      },
      false,
      false,
      binding.constructionDigest,
    );
    const disk = selectedDisk(configuration, binding.diskTemplateId);
    if (binding.diskTemplateId && !disk) configuration.reasons.push('disk_template_unavailable');
    if (!construction || configuration.reasons.length)
      throw new ApiError(
        503,
        'browser_configuration_unavailable',
        `Hardware configuration is unavailable: ${configuration.reasons.join(', ')}`,
      );
    return { construction, configuration, disk };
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

  async function dynamicMachine(request: FastifyRequest, vm: BrowserVmIdentity) {
    const owner = sessionOf(request).user.id;
    const binding = await findOwnedVmBinding(pool, owner, vm);
    if (binding?.constructionDigest) throw constructionUnavailable();
    const reference = binding ? undefined : await requireBinding(request, vm);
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
    return { machine, firmware, configuration, disk, reference, binding };
  }

  async function buildLaunch(
    request: FastifyRequest,
    vm: BrowserVmIdentity,
    verifyFirmware: boolean,
  ): Promise<BrowserWorkbenchLaunch> {
    const owner = sessionOf(request).user.id;
    const owned = await findOwnedVmBinding(pool, owner, vm);
    const [storageRows] = await pool.execute<
      (RowDataPacket & { deploymentId: string; vmId: string })[]
    >(
      `SELECT ns.id AS deploymentId, vm.storage_id AS vmId
             FROM browser_vms vm CROSS JOIN browser_storage_namespace ns
             WHERE ns.singleton = 1 AND vm.emulator_type = ? AND vm.vm_name = ? AND vm.owner_user_id = ?
               AND ${vmNotDeleting('vm')}`,
      [vm.emulatorType, vm.vmName, owner],
    );
    const row = storageRows[0];
    if (!row || (owned && owned.storageId !== row.vmId))
      throw new ApiError(404, 'vm_not_found', 'Virtual machine not found');
    const storageIdentity = { deploymentId: row.deploymentId, vmId: row.vmId };
    const generated = !owned && (await findGenerated(request, vm));
    if (generated) {
      await privateRead(request);
      const machine = await resolveGeneratedLaunch(
        pool,
        generatedOptions(request),
        generated,
        verifyFirmware,
      );
      return machine.launch(storageIdentity, Boolean(serverPersistence.serverPersistence));
    }
    if (owned?.constructionDigest) {
      await privateRead(request);
      const { construction, configuration, disk } = await constructionMachine(
        request,
        owned,
        verifyFirmware,
      );
      const { definition, firmware, media } = construction;
      const selected: NonNullable<
        ConstructionBrowserLaunch['media']['hardDisk']
      >['slots'][number]['selected'] = disk && {
        id: disk.id,
        driveType: disk.driveType,
        chs: pcx86GeometrySchema.parse(disk.chs),
        readOnly: false,
        sha256: zeroDigest(disk.logicalBytes),
      };
      const hardware = media.hardDisk;
      const {
        ramBytes,
        firmwareBytes,
        floppyBytes,
        hardDiskBytes,
        selectedMediaBytes,
        transferBytes,
        captureBytes,
        screenshotBytes,
      } = construction.runtime.profile.budgets;
      return constructionBrowserLaunchSchema.parse({
        kind: 'pcx86-construction',
        storageIdentity,
        ...serverPersistence,
        vm: { emulatorType: vm.emulatorType, vmName: owned.vmName },
        binding: {
          profileId: owned.profileId,
          revision: owned.revision,
          tupleId: owned.tupleId,
          definitionDigest: definition.digest,
        },
        engineVersion: '2.30',
        title: configuration.title,
        qualification: construction.qualification,
        runtime: construction.runtime.identity,
        definition,
        firmware,
        media: {
          floppy: media.floppy,
          hardDisk: hardware && {
            ...hardware,
            slots: hardware.slots.map((slot) => ({
              ...slot,
              selected: slot.index === 0 ? selected : null,
            })),
          },
        },
        budgets: {
          ramBytes,
          firmwareBytes,
          floppyBytes,
          hardDiskBytes,
          selectedMediaBytes,
          transferBytes,
          captureBytes,
          screenshotBytes,
        },
      });
    }
    if (!legacy) throw new ApiError(404, 'vm_not_found', 'Virtual machine not found');
    const { runtimeUrl } = legacy;
    if (protocol === 2) {
      const { machine, configuration, disk, reference, binding } = await dynamicMachine(
        request,
        vm,
      );
      if (binding && binding.storageId !== storageIdentity.vmId)
        throw new ApiError(404, 'vm_not_found', 'Virtual machine not found');
      if (reference && verifyFirmware)
        await assetBytes(request, 'install', reference.install_sha256);
      return dynamicBrowserLaunchSchema.parse({
        storageIdentity,
        ...serverPersistence,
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
    const binding = await requireLegacyLaunch(request, vm);
    if (verifyFirmware) {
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
    }
    return {
      profile: PCJS_REFERENCE_PROFILE,
      storageIdentity,
      ...serverPersistence,
      runtime: { url: runtimeUrl, protocol: 1, adapter: 1 },
      assets: {
        bios: { size: PCJS_REFERENCE_BYTES.bios, sha256: binding.bios_sha256 },
        cga: { size: PCJS_REFERENCE_BYTES.cga, sha256: binding.cga_sha256 },
        install: { size: PCJS_REFERENCE_BYTES.install, sha256: binding.install_sha256 },
        disk: { size: PCJS_REFERENCE_BYTES.disk, sha256: diskDigest },
      },
    };
  }

  void parent.register(
    async (api) => {
      api.addHook('onRequest', noStore);
      api.addHook('onRequest', requireSameOrigin(publicOrigin));
      api.addHook('onRequest', requireSession({ pool, session, cookie }));
      api.addContentTypeParser('application/octet-stream', (_request, stream, done) =>
        done(null, stream),
      );
      for (const method of ['PUT', 'DELETE'] as const) {
        api.route<{ Params: BrowserVmIdentity; Body: z.infer<typeof workbenchLeaseInput> }>({
          method,
          url: '/vms/:emulatorType/:vmName/hardware-lease',
          onRequest: privateRead,
          schema: { params: browserVmIdentitySchema, body: workbenchLeaseInput },
          handler: async (request, reply) => {
            const { user } = sessionOf(request);
            await maintainHardwareLease(
              pool,
              user.id,
              request.params,
              request.body.revision,
              request.body.token,
              request.body.epoch,
              method === 'DELETE',
            );
            reply.code(204).send();
          },
        });
      }
      if (serverPersistence.serverPersistence) {
        const store = new PersistentMediaStore(pool, mediaRoot, api.log);
        registerBrowserPersistenceRoutes(api, store, publicOrigin, async (request, vm) => {
          const { id } = vm;
          const selected = persistentHardDiskBinding(await buildLaunch(request, vm, false));
          if (!selected || selected.vmId !== id)
            throw new ApiError(404, 'persistent_media_not_found', 'Server media was not found');
          return {
            kind: 'hard-disk',
            vmId: id,
            slot: 0,
            chs: selected.chs,
            binding: createHash('sha256')
              .update(canonicalPcx86Json(selected.binding))
              .digest('hex'),
          };
        });
        const nvram = new BrowserNvramStore(pool);
        const params = browserVmIdentitySchema.extend({ id: z.uuid() });
        type Params = z.infer<typeof params>;
        const path = '/vms/:emulatorType/:vmName/nvram/:id';
        const authorizeNvram = async (
          request: FastifyRequest<{ Params: Params }>,
          raw: boolean,
        ) => {
          const launch = await buildLaunch(request, request.params, false);
          if ('kind' in launch) {
            const authorized = raw
              ? browserRawNvramTarget(launch)
              : {
                  target: browserNvramTarget(launch),
                  diskAttached:
                    launch.definition.version === 2
                      ? Boolean(
                          launch.media.hardDisk?.slots.find((slot) => slot.index === 0)?.selected,
                        )
                      : undefined,
                };
            if (authorized?.target?.vmId === request.params.id)
              return { target: authorized.target, diskAttached: authorized.diskAttached };
          }
          throw new ApiError(404, 'persistent_media_not_found', 'Server NVRAM was not found');
        };
        for (const raw of [false, true]) {
          const url = raw ? `${path}/raw` : path;
          api.get<{ Params: Params }>(
            url,
            { onRequest: privateRead, schema: { params } },
            (request) => {
              const owner = sessionOf(request).user.id;
              return store.bounded(owner, async () => ({
                current: await nvram.current(owner, (await authorizeNvram(request, raw)).target),
              }));
            },
          );
          api.put<{ Params: Params; Body: WorkbenchNvramSave }>(
            url,
            {
              bodyLimit: 1024,
              onRequest: privateRead,
              schema: { params, body: raw ? browserRawNvramSaveSchema : browserNvramSaveSchema },
            },
            (request) => {
              const owner = sessionOf(request).user.id;
              return store.bounded(owner, async () => {
                const { target, diskAttached } = await authorizeNvram(request, raw);
                return nvram.save(owner, request.params, target, request.body, diskAttached);
              });
            },
          );
        }
      }
      api.get<{ Params: BrowserVmIdentity }>(
        '/vms/:emulatorType/:vmName/launch',
        { schema: { params: browserVmIdentitySchema } },
        async (request) => ({
          ...(await buildLaunch(request, request.params, true)),
          workbenchLease: true,
        }),
      );
      if (runtime) {
        api.get<{ Params: BrowserVmIdentity }>(
          '/vms/:emulatorType/:vmName/construction-assets/disk',
          { schema: { params: browserVmIdentitySchema }, onRequest: privateRead },
          async (request, reply) => {
            const owned = await findOwnedVmBinding(
              pool,
              sessionOf(request).user.id,
              request.params,
            );
            const generated = !owned && (await findGenerated(request, request.params));
            if (generated) {
              const { diskBytes } = await resolveGeneratedLaunch(
                pool,
                generatedOptions(request),
                generated,
                false,
              );
              if (!diskBytes)
                throw new ApiError(404, 'browser_asset_not_found', 'Machine asset not found');
              return reply
                .type('application/octet-stream')
                .header('content-length', diskBytes)
                .send(Readable.from(blankGeneratedDisk(diskBytes)));
            }
            if (!owned?.constructionDigest)
              throw new ApiError(404, 'vm_not_found', 'Virtual machine not found');
            const { disk } = await constructionMachine(request, owned, false);
            if (!disk)
              throw new ApiError(404, 'browser_asset_not_found', 'Machine asset not found');
            return reply
              .type('application/octet-stream')
              .header('content-length', disk.logicalBytes)
              .send(Readable.from(blankDisk(disk.logicalBytes)));
          },
        );
        api.get<{ Params: z.infer<typeof constructionParams> }>(
          '/vms/:emulatorType/:vmName/construction-assets/firmware/:asset',
          { schema: { params: constructionParams }, onRequest: privateRead },
          async (request, reply) => {
            const owned = await findOwnedVmBinding(
              pool,
              sessionOf(request).user.id,
              request.params,
            );
            const generated = !owned && (await findGenerated(request, request.params));
            if (generated) {
              const machine = await resolveGeneratedLaunch(
                pool,
                generatedOptions(request),
                generated,
                false,
              );
              const bytes = await machine.getFirmware(request.params.asset);
              return reply
                .type('application/octet-stream')
                .header('content-length', bytes.length)
                .send(bytes);
            }
            if (!owned?.constructionDigest)
              throw new ApiError(404, 'vm_not_found', 'Virtual machine not found');
            const { construction } = await constructionMachine(request, owned, false);
            const { asset } = request.params;
            const use = construction.firmware.find(({ use }) => use === asset);
            if (!use) throw new ApiError(404, 'browser_asset_not_found', 'Machine asset not found');
            try {
              const bytes = await readConstructionFirmware(mediaRoot, use);
              return reply
                .type('application/octet-stream')
                .header('content-length', bytes.length)
                .send(bytes);
            } catch (error) {
              if (error instanceof ConstructionFirmwareBusy)
                throw new ApiError(503, 'browser_media_busy', error.message);
              request.log.error(
                { err: error, firmwareId: use.assetId },
                'Construction firmware failed verification',
              );
              throw new ApiError(
                503,
                'browser_media_unavailable',
                'Construction firmware is unavailable',
              );
            }
          },
        );
      }
      if (legacy && protocol === 2)
        api.get<{ Params: z.infer<typeof dynamicParams> }>(
          '/vms/:emulatorType/:vmName/runtime-assets/:asset',
          { schema: { params: dynamicParams } },
          async (request, reply) => {
            const { disk, firmware } = await dynamicMachine(request, request.params);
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
      if (legacy)
        api.get<{ Params: z.infer<typeof assetParams> }>(
          '/vms/:emulatorType/:vmName/assets/:asset',
          { schema: { params: assetParams } },
          async (request, reply) => {
            const binding = await requireLegacyLaunch(request, request.params);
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
          const owned = await findOwnedVmBinding(pool, sessionOf(request).user.id, request.params);
          const generated = !owned && (await findGenerated(request, request.params));
          if (generated) {
            await privateRead(request);
            await resolveGeneratedLaunch(pool, generatedOptions(request), generated, false);
          } else if (owned?.constructionDigest) await constructionMachine(request, owned, false);
          else if (!legacy) throw new ApiError(404, 'vm_not_found', 'Virtual machine not found');
          else if (protocol === 2) await dynamicMachine(request, request.params);
          else await requireLegacyLaunch(request, request.params);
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
