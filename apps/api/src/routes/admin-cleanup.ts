import {
  createLocalCopyRemovalRequestSchema,
  createVmDeletionRequestSchema,
  deleteSnapshotRequestSchema,
  localCopyRemovalListQuerySchema,
  localCopyRemovalPathParamsSchema,
  retireVmDeletionAgentSchema,
  versionPathParamsSchema,
  vmPathParamsSchema,
  type CreateLocalCopyRemovalRequest,
  type DeleteSnapshotRequest,
  type LocalCopyRemoval,
  type LocalCopyRemovalListResponse,
  type VersionDeletion,
  type VersionDeletionListResponse,
  type VmIdentity,
  type VmDeletionStatus,
} from '@emucat/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  noStore,
  requireAdmin,
  requireSameOrigin,
  requireSession,
  sessionOf,
} from '../auth/guards.js';
import { vmExists } from '../catalog/repository.js';
import type { LocalCopyRemovalCoordinator } from '../cleanup/local-removals.js';
import type { VersionDeletionCoordinator } from '../cleanup/version-deletions.js';
import type { VmDeletionCoordinator } from '../cleanup/vm-deletion-coordinator.js';
import {
  isVmDeleting,
  reserveNativeVmDeletion,
  retireVmDeletionCopy,
} from '../cleanup/vm-deletion-reservations.js';
import { readVmDeletionStatus } from '../cleanup/vm-deletion-status.js';
import { ApiError } from '../errors.js';
import type { BrowserDependencies } from './browser.js';

/**
 * Storage cleanup (decision 0041): removing one agent's persistent copy of a VM, and permanently deleting
 * a leaf snapshot. Administrators only. Nothing here accepts a path, an archive key or a repository: a
 * request names an agent, a VM, a version and a request ID, and the server decides everything else.
 */
export function registerAdminCleanupRoutes(
  parent: FastifyInstance,
  dependencies: BrowserDependencies,
  removals: LocalCopyRemovalCoordinator,
  deletions: VersionDeletionCoordinator,
  vmDeletions?: VmDeletionCoordinator,
): void {
  const { pool, session, cookie, publicOrigin } = dependencies;

  const requireVm = async (vm: VmIdentity) => {
    if (!(await vmExists(pool, vm))) {
      throw new ApiError(404, 'vm_not_found', 'Virtual machine not found');
    }
  };

  void parent.register(
    async (api) => {
      api.addHook('onRequest', requireSameOrigin(publicOrigin));
      api.addHook('onRequest', noStore);
      api.addHook('onRequest', requireSession({ pool, session, cookie }));
      api.addHook('onRequest', requireAdmin);

      const deletionPath = z.strictObject({ deletionId: z.uuid() });
      const deletionAgentPath = deletionPath.extend({ agentId: z.uuid() });
      api.post(
        '/vms/:emulatorType/:vmName/deletion',
        { schema: { params: vmPathParamsSchema, body: createVmDeletionRequestSchema } },
        async (request, reply): Promise<VmDeletionStatus> => {
          if (!dependencies.notes)
            throw new ApiError(
              503,
              'vm_deletion_storage_unavailable',
              'VM cleanup storage is not configured.',
            );
          const vm = request.params as VmIdentity;
          const { requestId } = request.body as z.infer<typeof createVmDeletionRequestSchema>;
          const result = await reserveNativeVmDeletion(
            pool,
            vm,
            requestId,
            sessionOf(request).user.id,
          );
          request.log.info({ deletionId: result.id, ...vm }, 'Whole-VM deletion requested');
          if (vm.emulatorType !== 'virtualbox') vmDeletions?.wake(result.id);
          reply.status(202);
          return readVmDeletionStatus(pool, result.id);
        },
      );
      api.get(
        '/vm-deletions/:deletionId',
        { schema: { params: deletionPath } },
        async (request): Promise<VmDeletionStatus> =>
          readVmDeletionStatus(pool, (request.params as z.infer<typeof deletionPath>).deletionId),
      );
      api.post(
        '/vm-deletions/:deletionId/retry',
        {
          schema: { params: deletionPath, body: z.strictObject({ agentId: z.uuid().optional() }) },
        },
        async (request, reply): Promise<VmDeletionStatus> => {
          const { deletionId } = request.params as z.infer<typeof deletionPath>;
          const { agentId } = request.body as { agentId?: string };
          const status = await readVmDeletionStatus(pool, deletionId);
          if (agentId) await removals.retryDeletionCopy(deletionId, agentId);
          if (status.emulatorType !== 'virtualbox' && !agentId)
            await removals.retryVmDeletionCopies(deletionId);
          await pool.execute(
            'UPDATE vm_deletion_reservations SET next_retry_at = NULL, last_error_code = NULL WHERE id = ? AND completed_at IS NULL',
            [deletionId],
          );
          await pool.execute(
            "UPDATE vm_version_deletions SET next_retry_at = NULL, error_code = NULL, error_message = NULL WHERE vm_deletion_id = ? AND state = 'deleting'",
            [deletionId],
          );
          if (status.emulatorType !== 'virtualbox') vmDeletions?.wake(deletionId);
          await pool.execute(
            `UPDATE agent_archive_cache_cleanup SET next_attempt_at = UTC_TIMESTAMP(3)
             WHERE reservation_id = ? AND confirmed_at IS NULL AND retired_at IS NULL`,
            [deletionId],
          );
          reply.status(202);
          return readVmDeletionStatus(pool, deletionId);
        },
      );
      api.post(
        '/vm-deletions/:deletionId/agents/:agentId/retire',
        { schema: { params: deletionAgentPath, body: retireVmDeletionAgentSchema } },
        async (request): Promise<VmDeletionStatus> => {
          const { deletionId, agentId } = request.params as z.infer<typeof deletionAgentPath>;
          const { reason } = request.body as z.infer<typeof retireVmDeletionAgentSchema>;
          if ((await readVmDeletionStatus(pool, deletionId)).emulatorType !== 'virtualbox')
            throw new ApiError(
              409,
              'vm_deletion_retirement_unavailable',
              'ZIP VM deletion does not require Agent retirement.',
            );
          await retireVmDeletionCopy(pool, deletionId, agentId, sessionOf(request).user.id, reason);
          request.log.info(
            { deletionId, agentId },
            'Revoked Agent retired without physical cleanup confirmation',
          );
          return readVmDeletionStatus(pool, deletionId);
        },
      );

      api.post(
        '/local-copy-removals',
        { schema: { body: createLocalCopyRemovalRequestSchema } },
        async (request, reply): Promise<LocalCopyRemoval> => {
          const body = request.body as CreateLocalCopyRemovalRequest;
          const removal = await removals.create(body, sessionOf(request).user.id);
          request.log.info(
            {
              operationId: removal.id,
              agentId: body.agentId,
              vmName: removal.vmName,
              discardLocalChanges: body.discardLocalChanges,
            },
            'Local copy removal requested',
          );
          reply.status(202);
          return removal;
        },
      );

      api.get(
        '/local-copy-removals',
        { schema: { querystring: localCopyRemovalListQuerySchema } },
        async (request): Promise<LocalCopyRemovalListResponse> => ({
          removals: await removals.list(
            request.query as z.infer<typeof localCopyRemovalListQuerySchema>,
          ),
        }),
      );

      api.get(
        '/local-copy-removals/:operationId',
        { schema: { params: localCopyRemovalPathParamsSchema } },
        async (request): Promise<LocalCopyRemoval> => {
          const { operationId } = request.params as z.infer<
            typeof localCopyRemovalPathParamsSchema
          >;
          const removal = await removals.get(operationId);
          if (!removal || (await isVmDeleting(pool, removal)))
            throw new ApiError(404, 'removal_not_found', 'Removal not found');
          return removal;
        },
      );

      api.get(
        '/vms/:emulatorType/:vmName/version-deletions',
        { schema: { params: vmPathParamsSchema } },
        async (request): Promise<VersionDeletionListResponse> => {
          const vm = request.params as VmIdentity;
          await requireVm(vm);
          return { deletions: await deletions.list(vm) };
        },
      );

      api.post(
        '/vms/:emulatorType/:vmName/versions/:versionId/deletion',
        { schema: { params: versionPathParamsSchema, body: deleteSnapshotRequestSchema } },
        async (request, reply): Promise<VersionDeletion> => {
          const { versionId, ...vm } = request.params as z.infer<typeof versionPathParamsSchema>;
          const body = request.body as DeleteSnapshotRequest;
          // The confirmation names the exact version; a mismatch is a stale or forged page.
          if (body.versionId !== versionId) {
            throw new ApiError(
              400,
              'version_mismatch',
              'The confirmation names another version than the address.',
            );
          }
          await requireVm(vm);
          const deletion = await deletions.create(vm, body, sessionOf(request).user.id);
          request.log.info(
            { versionId, vmName: vm.vmName, state: deletion.state },
            'Snapshot deletion requested',
          );
          reply.status(202);
          return deletion;
        },
      );

      api.post(
        '/vms/:emulatorType/:vmName/versions/:versionId/deletion/retry',
        { schema: { params: versionPathParamsSchema } },
        async (request, reply): Promise<VersionDeletion> => {
          const { versionId, ...vm } = request.params as z.infer<typeof versionPathParamsSchema>;
          await requireVm(vm);
          const deletion = await deletions.retry(vm, versionId);
          request.log.info({ versionId, vmName: vm.vmName }, 'Snapshot deletion retried');
          reply.status(202);
          return deletion;
        },
      );
    },
    { prefix: '/admin' },
  );
}
