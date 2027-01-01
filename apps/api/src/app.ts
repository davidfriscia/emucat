import { CaptureCoordinator } from './execution/captures.js';
import { randomUUID } from 'node:crypto';
import websocket from '@fastify/websocket';
import { AGENT_MAX_MESSAGE_BYTES, API_PREFIX } from '@emucat/contracts';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { AgentHub, NO_PRESENCE } from './agents/hub.js';
import { MediaConfirmations } from './box86/media-confirmations.js';
import type { AgentAuthenticator } from './auth/agent-auth.js';
import { registerErrorHandling } from './errors.js';
import { LocalCopyRemovalCoordinator } from './cleanup/local-removals.js';
import { ArchiveCacheCleanup } from './cleanup/archive-cache-cleanup.js';
import { VmDeletionCoordinator } from './cleanup/vm-deletion-coordinator.js';
import { removeVmRepositoryArchive } from './cleanup/vm-deletion-repository.js';
import { VersionDeletionCoordinator } from './cleanup/version-deletions.js';
import { RemasterCoordinator } from './versions/remaster.js';
import { ExecutionCoordinator } from './execution/coordinator.js';
import { RegistrationCoordinator } from './registration/coordinator.js';
import { RestoreCoordinator } from './restore/coordinator.js';
import { VirtualBoxCoordinator } from './virtualbox/coordinator.js';
import { VirtualBoxManagement } from './virtualbox/management.js';
import { WorkspaceCoordinator } from './workspaces/coordinator.js';
import type { ReadinessCheck } from './readiness.js';
import { registerAgentWebSocket } from './routes/agent-ws.js';
import { registerBrowserRoutes, type BrowserDependencies } from './routes/browser.js';
import { ArchiveExplorer } from './archives/explorer.js';
import { ArchiveInspection } from './archives/inspection.js';
import { DiskExplorer } from './disk/explorer.js';
import { DEFAULT_DISK_POLICY } from './disk/policy.js';
import { DEFAULT_ARCHIVE_POLICY } from './archives/policy.js';
import { ServerCloneRunner } from './clones/server-runner.js';
import { NO_REPOSITORY_ACCESS, SshRepositoryAccess } from './repository-access/ssh.js';
import { ArchivedHardware } from './archived-hardware.js';
import { DEFAULT_TRANSFER_POLICY } from './transfers/policy.js';
import { TransferService } from './transfers/service.js';
import { StagingArea } from './transfers/staging.js';
import { RequestLogController } from './request-logging.js';
import { registerSystemRoutes } from './routes/system.js';
import { zodValidatorCompiler } from './validation.js';

export interface AppDependencies {
  readiness: ReadinessCheck;
  authenticateAgent: AgentAuthenticator;
  logger?: FastifyServerOptions['logger'];
  /** Adds routes under the API prefix. Tests use it to exercise shared behavior. */
  extraRoutes?: (app: FastifyInstance) => void;
  /** Authentication and catalog routes for the web application. */
  browser?: BrowserDependencies;
  /** Connected agents. Defaults to a hub with no persistence, for tests of the protocol alone. */
  agentHub?: AgentHub;
  /** Reverse proxies whose `X-Forwarded-For` is believed. Empty means none. */
  trustProxy?: string[];
}

export async function buildApp(dependencies: AppDependencies): Promise<FastifyInstance> {
  const app = Fastify({
    logger: dependencies.logger ?? false,
    // Keeps routine reads out of an `info` log.
    logController: new RequestLogController(),
    genReqId: () => randomUUID(),
    bodyLimit: 1024 * 1024,
    routerOptions: { ignoreTrailingSlash: true },
    ...(dependencies.trustProxy?.length ? { trustProxy: dependencies.trustProxy } : {}),
  });
  app.setValidatorCompiler(zodValidatorCompiler);
  registerErrorHandling(app);

  const hub = dependencies.agentHub ?? new AgentHub({ presence: NO_PRESENCE });
  app.addHook('preClose', () => hub.shutdown());

  await app.register(websocket, {
    options: { maxPayload: AGENT_MAX_MESSAGE_BYTES },
  });

  await app.register(
    async (api) => {
      registerSystemRoutes(api, dependencies.readiness);
      registerAgentWebSocket(api, dependencies.authenticateAgent, hub);
      dependencies.extraRoutes?.(api);
      if (dependencies.browser) {
        const { browser } = dependencies;
        const mediaConfirmations = new MediaConfirmations(browser.pool);
        hub.setMediaConfirmations(mediaConfirmations);
        const registrations = new RegistrationCoordinator(
          browser.pool,
          {
            isOnline: (agentId) => hub.isOnline(agentId),
            isRegistrationCapable: (agentId) => hub.isRegistrationCapable(agentId),
            box86Mode: (agentId) => hub.box86Mode(agentId),
            isSnapshotCapable: (agentId) => hub.isSnapshotCapable(agentId),
            isVirtualBoxCapable: (agentId) => hub.isVirtualBoxCapable(agentId),
            isCloneCapable: (agentId) => hub.isCloneCapable(agentId),
            isDryRunMigrationCapable: (agentId) => hub.isDryRunMigrationCapable(agentId),
            validatesBox86PersistentMedia: (agentId) => hub.validatesBox86PersistentMedia(agentId),
            activeConnectionId: (agentId) => hub.activeConnectionId(agentId),
            latestDiscovery: (agentId) => hub.discovery.get(agentId),
            send: (agentId, message) => hub.sendToAgent(agentId, message),
          },
          app.log,
          browser.registrationPolicy,
        );
        registrations.mediaConfirmations = mediaConfirmations;
        hub.setOperations(registrations);
        const virtualbox = new VirtualBoxCoordinator(
          browser.pool,
          {
            isOnline: (agentId) => hub.isOnline(agentId),
            isVirtualBoxCapable: (agentId) => hub.isVirtualBoxCapable(agentId),
            send: (agentId, message) => hub.sendToAgent(agentId, message),
          },
          app.log,
        );
        const virtualboxManagement = new VirtualBoxManagement(
          browser.pool,
          {
            isOnline: (agentId) => hub.isOnline(agentId),
            isVirtualBoxCapable: (agentId) => hub.isVirtualBoxCapable(agentId),
            isVirtualBoxManagementCapable: (agentId) => hub.isVirtualBoxManagementCapable(agentId),
            isVirtualBoxOwnedDeleteCapable: (agentId) =>
              hub.isVirtualBoxOwnedDeleteCapable(agentId),
            activeConnectionId: (agentId) => hub.activeConnectionId(agentId),
            latestDiscovery: (agentId) => hub.discovery.get(agentId),
            send: (agentId, message) => hub.sendToAgent(agentId, message),
          },
          virtualbox,
          app.log,
          browser.registrationPolicy,
        );
        hub.setVirtualBox({
          watch: (agentId) => virtualbox.watch(agentId),
          states: (agentId, payload) => virtualbox.states(agentId, payload),
          controlResult: (agentId, payload) => virtualbox.controlResult(agentId, payload),
          operationsSynced: (agentId, entries) => virtualboxManagement.synced(agentId, entries),
          operationProgress: (agentId, payload) => virtualboxManagement.progress(agentId, payload),
          operationResult: (agentId, payload) => virtualboxManagement.result(agentId, payload),
        });
        // A new master is a machine to watch: the agent's list is replaced at once.
        registrations.onVirtualBoxRegistered = (agentId) => {
          virtualbox.watch(agentId).catch((error: unknown) => {
            app.log.error({ agentId, err: error }, 'Cannot send the VirtualBox watch list');
          });
        };
        const restores = new RestoreCoordinator(
          browser.pool,
          {
            isOnline: (agentId) => hub.isOnline(agentId),
            restoreCapabilities: (agentId) => hub.restoreCapabilities(agentId),
            isDryRunMigrationCapable: (agentId) => hub.isDryRunMigrationCapable(agentId),
            send: (agentId, message) => hub.sendToAgent(agentId, message),
          },
          app.log,
        );
        hub.setRestores(restores);
        const execution = new ExecutionCoordinator(
          browser.pool,
          {
            isOnline: (agentId) => hub.isOnline(agentId),
            executionCapabilities: (agentId) => hub.executionCapabilities(agentId),
            box86Mode: (agentId) => hub.box86Mode(agentId),
            workspacesSupported: (agentId) => hub.workspacesSupported(agentId),
            restoreCapabilities: (agentId) => hub.restoreCapabilities(agentId),
            isVirtualBoxCapable: (agentId) => hub.isVirtualBoxCapable(agentId),
            send: (agentId, message) => hub.sendToAgent(agentId, message),
          },
          app.log,
          {},
          virtualbox,
        );
        hub.setExecution(execution);
        const captures = new CaptureCoordinator(browser.pool, hub);
        hub.setCaptures(captures);
        captures.start();
        app.addHook('onClose', () => captures.close());
        const workspaces = new WorkspaceCoordinator(
          browser.pool,
          {
            isOnline: (agentId) => hub.isOnline(agentId),
            supportsProvenWorkspace: (agentId) =>
              hub.restoreCapabilities(agentId)?.removeProvenWorkspace === true,
            send: (agentId, message) => hub.sendToAgent(agentId, message),
          },
          app.log,
          restores,
          execution,
          registrations,
          browser.remoteSessions,
        );
        hub.setWorkspaces(workspaces);
        // Remote sessions move on by themselves, and the sweep is what retries what is due.
        workspaces.start();
        app.addHook('onClose', () => workspaces.close());
        const cleanupLink = {
          isOnline: (agentId: string) => hub.isOnline(agentId),
          restoreCapabilities: (agentId: string) => hub.restoreCapabilities(agentId),
          send: (agentId: string, message: Parameters<AgentHub['sendToAgent']>[1]) =>
            hub.sendToAgent(agentId, message),
        };
        const removals = new LocalCopyRemovalCoordinator(browser.pool, cleanupLink, app.log);
        const cacheCleanup = new ArchiveCacheCleanup(
          browser.pool,
          {
            capableAgentIds: () => hub.cacheCapableAgentIds(),
            send: cleanupLink.send,
          },
          app.log,
        );
        cacheCleanup.start();
        app.addHook('onClose', () => cacheCleanup.close());
        removals.start();
        app.addHook('onClose', () => removals.close());
        const access = browser.repositoryAccess ?? NO_REPOSITORY_ACCESS;
        const archivePolicy = browser.archives ?? DEFAULT_ARCHIVE_POLICY;
        const hardware = new ArchivedHardware(
          browser.pool,
          access,
          archivePolicy.inspection,
          app.log,
        );
        registrations.on86BoxPublished = (id, cfgSha256) => hardware.published(id, cfgSha256);
        app.addHook('onClose', () => hardware.close());
        const deletions = new VersionDeletionCoordinator(
          browser.pool,
          cleanupLink,
          app.log,
          browser.versionDeletions,
        );
        const vmDeletions =
          browser.notes || browser.browserEmulationEnabled
            ? new VmDeletionCoordinator(browser.pool, browser.storage, browser.notes, app.log, {
                intervalMs: browser.vmDeletionSweepMs,
                browserEnabled: browser.browserEmulationEnabled,
                browserMediaRoot:
                  browser.browserWorkbench?.mediaRoot ?? browser.browserLibraryMediaRoot,
                virtualbox: virtualboxManagement,
                zip: {
                  access,
                  dispatchArchives: (id) =>
                    deletions.dispatchVmArchives(
                      id,
                      access.configured
                        ? (archive) => removeVmRepositoryArchive(browser.pool, access, archive)
                        : undefined,
                    ),
                  removeDirectory: (archive) => deletions.removeVmArchiveDirectory(archive),
                  dispatchLocal: async (id) => {
                    await removals.dispatchVmDeletion(id);
                    await workspaces.dispatchVmDeletion(id);
                    await cacheCleanup.dispatchVmDeletion(id);
                  },
                  waitForAgent: (id, resource) => {
                    const capability = hub.restoreCapabilities(id);
                    return (
                      hub.isOnline(id) &&
                      (resource === 'workspace'
                        ? capability?.removeProvenWorkspace === true
                        : capability?.removeLocal === true && capability.removeProvenLocal === true)
                    );
                  },
                  onlineCacheAgents: () => hub.cacheCapableAgentIds(),
                },
              })
            : undefined;
        if (vmDeletions) {
          workspaces.onDeletionDiscard = (id) => vmDeletions.wake(id);
          vmDeletions.start();
          app.addHook('onClose', () => vmDeletions.close());
        }
        hub.setCleanup({
          synced: async (agentId, payload) => {
            await removals.synced(agentId, payload);
            await deletions.synced(agentId, payload);
            if (payload.capabilities.archiveCacheCount !== undefined)
              await cacheCleanup.reconnected(agentId);
          },
          cachePurgeResult: async (agentId, payload) => {
            const id = await cacheCleanup.result(agentId, payload);
            if (id) vmDeletions?.wake(id);
          },
          removalResult: async (agentId, payload) => {
            await removals.result(agentId, payload);
            const [tasks] = await browser.pool.execute<
              (import('mysql2/promise').RowDataPacket & { reservation_id: string })[]
            >(
              'SELECT reservation_id FROM vm_deletion_local_tasks WHERE removal_id = ? AND agent_id = ?',
              [payload.operationId, agentId],
            );
            if (tasks[0]) vmDeletions?.wake(tasks[0].reservation_id);
          },
          archiveDeleteResult: async (agentId, payload) => {
            const id = await deletions.result(agentId, payload);
            if (id) vmDeletions?.wake(id);
          },
          agentRevoked: (agentId) => removals.agentRevoked(agentId),
        });
        // Deleting archives is retried by itself until the repository confirms.
        deletions.start();
        app.addHook('onClose', () => deletions.close());
        // Remastering a VM (decision 0048): its commits happen inside registrations' and its cleanups are
        // version deletions. The sweep settles exports that ended, and cleanups that finished.
        const remasters = new RemasterCoordinator(
          browser.pool,
          {
            isOnline: (agentId) => hub.isOnline(agentId),
            isRegistrationCapable: (agentId) => hub.isRegistrationCapable(agentId),
            isVirtualBoxCapable: (agentId) => hub.isVirtualBoxCapable(agentId),
          },
          app.log,
          deletions,
          registrations,
        );
        registrations.remasters = remasters;
        remasters.start();
        app.addHook('onClose', () => remasters.close());
        // The server's own repository work (decision 0055): relayed transfers, clones and archive listings.
        // Failed connection attempts, with how far they got (M5-05); successful ones at debug only.
        if (access instanceof SshRepositoryAccess) {
          access.log = app.log.child({ component: 'repository-ssh' });
        }
        const transferPolicy = browser.transfers ?? DEFAULT_TRANSFER_POLICY;
        const staging = new StagingArea(transferPolicy);
        const transfers = new TransferService(
          browser.pool,
          access,
          staging,
          transferPolicy,
          app.log,
          Date.now,
          browser.emulatorLibraryEnabled,
        );
        const serverClones = new ServerCloneRunner(
          browser.pool,
          access,
          registrations,
          staging,
          app.log,
        );
        serverClones.setMediaConfirmations(mediaConfirmations);
        const inspection = new ArchiveInspection(browser.pool, access, app.log, archivePolicy);
        const explorer = new ArchiveExplorer(inspection, app.log, archivePolicy);
        const disks = new DiskExplorer(
          inspection,
          explorer,
          app.log,
          browser.disks ?? DEFAULT_DISK_POLICY,
          archivePolicy,
        );
        app.addHook('onClose', async () => {
          await disks.close();
        });
        app.addHook('onReady', async () => {
          // Recovery only: the API starts even when the database or the staging disk is not there yet.
          await transfers.start().catch((error: unknown) => {
            app.log.warn({ err: error }, 'Cannot recover relayed transfers');
          });
          await serverClones.start().catch((error: unknown) => {
            app.log.warn({ err: error }, 'Cannot recover server-side clones');
          });
        });
        app.addHook('onClose', async () => {
          mediaConfirmations.close();
          await serverClones.close();
          await transfers.close();
        });
        await api.register(async (scope) => {
          await registerBrowserRoutes(
            scope,
            browser,
            hub,
            registrations,
            restores,
            execution,
            captures,
            workspaces,
            virtualboxManagement,
            { removals, deletions, remasters, vmDeletions },
            dependencies.authenticateAgent,
            {
              access,
              transfers,
              inspection,
              explorer,
              disks,
              hardware,
              clones: serverClones,
              mediaConfirmations,
              chunkBytes: transferPolicy.chunkBytes,
            },
          );
        });
      }
    },
    { prefix: API_PREFIX },
  );

  return app;
}
