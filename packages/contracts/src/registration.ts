import { z } from 'zod';
import { emulatorTypeSchema, filesystemEmulatorTypeSchema } from './emulator.js';
import { virtualBoxUuidSchema } from './discovery.js';
import { virtualBoxOperationSyncEntrySchema } from './virtualbox-management.js';
import { sha256HexSchema, timestampSchema } from './version.js';
import { serverConnectionTestSchema } from './transfers.js';
import { vmNameSchema } from './vm-name.js';

/**
 * Copy keeps the local VM. Transfer removes it, only after a verified master is committed and every
 * local check has passed again. See decision 0015. Snapshot archives a registered VM again, as a new
 * immutable version whose parent is the version its local files came from. See decision 0037. Import makes
 * an existing OVA file the master of a new VirtualBox catalog VM, from the agent's command line, and never touches
 * VirtualBox. See decision 0049. Clone makes a new, independent VM whose master is the exact content of one version
 * of another VM, written again under the new identity by an agent. See decision 0052.
 */
export const REGISTRATION_MODES = [
  'copy',
  'transfer',
  'snapshot',
  'remaster',
  'import',
  'clone',
] as const;
export const registrationModeSchema = z.enum(REGISTRATION_MODES);
export type RegistrationMode = z.infer<typeof registrationModeSchema>;

/**
 * What an agent is told to do. A remaster (decision 0048) is a copy, as far as the agent is concerned: it exports
 * its local copy as a new master and keeps it. Only the server's commit differs, so no agent needs to know.
 */
export const AGENT_REGISTRATION_MODES = ['copy', 'transfer', 'snapshot'] as const;
export const agentRegistrationModeSchema = z.enum(AGENT_REGISTRATION_MODES);

/** What a registration of an unregistered VM can be. Snapshots have their own request. */
export const MASTER_REGISTRATION_MODES = ['copy', 'transfer'] as const;

export const REGISTRATION_STATES = [
  'queued',
  'validating',
  'archiving',
  'uploading',
  'verifying',
  'committing',
  'cleaning_local',
  'succeeded',
  'failed',
  'cancelled',
  'partial_success',
] as const;
export const registrationStateSchema = z.enum(REGISTRATION_STATES);
export type RegistrationState = z.infer<typeof registrationStateSchema>;

export const REGISTRATION_TERMINAL_STATES: readonly RegistrationState[] = [
  'succeeded',
  'failed',
  'cancelled',
  'partial_success',
];

export function isRegistrationTerminal(state: RegistrationState): boolean {
  return REGISTRATION_TERMINAL_STATES.includes(state);
}

/** Whether the master exists. From here on, the operation cannot be cancelled or undone. */
export function isRegistrationCommitted(state: RegistrationState): boolean {
  return state === 'cleaning_local' || state === 'succeeded' || state === 'partial_success';
}

export const LOCAL_COPY_STATUSES = ['preserved', 'removed', 'cleanup_failed', 'unknown'] as const;
export const localCopyStatusSchema = z.enum(LOCAL_COPY_STATUSES);
export type LocalCopyStatus = z.infer<typeof localCopyStatusSchema>;

/** Every failure that has a code. Unknown codes from a newer agent are still shown, with their text. */
export const REGISTRATION_ERROR_CODES = [
  // From the agent's disk.
  'source_missing',
  'source_invalid',
  'source_unsafe',
  'source_changed',
  'source_media_invalid',
  'media_confirmation_unavailable',
  'media_confirmation_expired',
  'agent_cannot_validate_86box_media',
  'source_in_use',
  'source_unreadable',
  'insufficient_staging_space',
  'staging_failed',
  'transfer_blocked_media',
  'transfer_blocked_running',
  'vm_running',
  // From the repository.
  'repository_not_configured',
  'repository_unreachable',
  'ssh_authentication_failed',
  'host_key_unknown',
  'host_key_changed',
  'repository_permission_denied',
  'insufficient_remote_space',
  'upload_interrupted',
  'remote_object_missing',
  'archive_exists',
  'publication_unsupported',
  'hash_mismatch',
  'repository_error',
  // From the workflow.
  'cancelled',
  'agent_restarted',
  'agent_busy',
  'agent_revoked',
  'agent_lost_operation',
  'invalid_request',
  'invalid_result',
  'duplicate_registration',
  'repository_not_authorized',
  'internal_error',
  // From snapshots.
  'snapshot_parent_mismatch',
  'snapshot_parent_unknown',
  'snapshot_lineage_unverified',
  'workspace_unavailable',
  'workspace_purpose_mismatch',
  // From VirtualBox (decision 0045).
  'virtualbox_unavailable',
  'export_failed',
  'export_timeout',
  // From an OVA import on the agent's command line (decision 0049).
  'ova_invalid',
  'import_abandoned',
  // From a clone (decision 0052).
  'clone_unavailable',
  'source_archive_invalid',
  // From the server's own repository connection and its staging area (decision 0055).
  'server_repository_unavailable',
  'server_restarted',
  'transfer_staging_full',
  'transfer_busy',
  // From local cleanup, after the master exists.
  'cleanup_identity_mismatch',
  'cleanup_content_changed',
  'cleanup_unsafe',
  'cleanup_in_use',
  'cleanup_incomplete',
  'cleanup_unreadable',
] as const;
export type RegistrationErrorCode = (typeof REGISTRATION_ERROR_CODES)[number];

const RECOVERY: Partial<Record<string, string>> = {
  source_missing: 'Run discovery again, and check that the VM is still in its directory.',
  source_invalid: 'Fix what the message describes, and run discovery again.',
  source_unsafe:
    'Links and junctions inside a VM are never followed. Replace them with real files and try again.',
  source_changed: 'Stop the VM, or whatever was changing its files, and try again.',
  source_media_invalid:
    'Correct the hard disk configuration before retrying. Active disks must be included in the archive and referenced relative to the virtual machine directory.',
  media_confirmation_unavailable: 'Check that the Agent and server are connected and up to date.',
  media_confirmation_expired: 'Retry the operation to review the current media.',
  agent_cannot_validate_86box_media:
    'Update this Agent before registering or saving a persistent 86Box version.',
  source_in_use: 'Stop the VM, and try again.',
  source_unreadable: 'Check the permissions of the VM’s files, and try again.',
  insufficient_staging_space:
    'Free up space on the staging disk, or point storage.staging_dir at a larger one.',
  staging_failed: 'Check the agent’s staging directory, and try again.',
  transfer_blocked_running:
    'The VM was running, or may have been, so the local VM was kept. Stop it, then choose Retry removal.',
  vm_running: 'The VM is running. Stop it before registering it.',
  // Only agents from before decision 0051 report this. Screenshots no longer block a transfer.
  transfer_blocked_media:
    'An older agent kept the local VM because of its screenshots. Update the agent, then choose Retry removal: screenshots no longer stop a transfer, and any still waiting are uploaded afterwards.',
  repository_not_configured:
    'Add this repository’s UUID to the agent’s configuration, and restart the agent.',
  repository_unreachable: 'Check that the SSH server is running and reachable, and try again.',
  ssh_authentication_failed: 'Install the agent’s public key on the SSH server.',
  host_key_unknown:
    'Check the server’s fingerprint out of band, then add it to the agent’s configuration.',
  host_key_changed:
    'Find out why the server’s key changed before trusting it. If the server was reinstalled, update the fingerprint in the agent’s configuration.',
  repository_permission_denied: 'Give the SSH account write access to the remote root.',
  insufficient_remote_space: 'Free up space on the repository, and try again.',
  upload_interrupted: 'Nothing was registered. It is safe to try again.',
  remote_object_missing: 'Nothing was registered. It is safe to try again.',
  archive_exists:
    'An archive already has this key, and archives are never overwritten. Start a new registration.',
  publication_unsupported:
    'The repository must support hard links through hardlink@openssh.com. See the repository guide.',
  hash_mismatch: 'Nothing was registered. Check the repository’s disk, and try again.',
  repository_error: 'Nothing was registered. Check the agent’s log, and try again.',
  cancelled: 'Nothing was registered, and the local VM is unchanged.',
  agent_restarted:
    'Nothing was registered, and the local VM is unchanged. It is safe to try again.',
  agent_busy: 'Wait for the agent’s other registration to finish.',
  agent_revoked: 'Pair the agent again to use it. The local VM is unchanged.',
  agent_lost_operation:
    'The agent no longer knows about this operation, for example because its state directory was removed. It is safe to try again.',
  invalid_request: 'Update the agent and the server to the same version.',
  invalid_result: 'Update the agent and the server to the same version.',
  duplicate_registration: 'This VM is already registered, with a different master.',
  repository_not_authorized: 'Associate this agent with the repository, and try again.',
  snapshot_parent_mismatch:
    'The local copy does not come from the version that was chosen as the parent. Reload the page, and choose the version the local copy came from.',
  snapshot_parent_unknown:
    'Nobody knows which version this local copy came from, so a snapshot could not say what it branches from. Restore a version, or verify the copy, first.',
  snapshot_lineage_unverified:
    'Nothing proves which version this directory came from: its record predates Milestone 7, or the directory was replaced. Nothing was published. If it is unchanged, verify the local copy, which records its lineage, and try again. Otherwise restore the version you want to change, or use Remote Snapshot.',
  workspace_unavailable:
    'The temporary copy is not on the agent any more. Start a new remote session from the version you want.',
  workspace_purpose_mismatch:
    'This temporary copy belongs to a Remote Volatile session, whose changes are never published.',
  virtualbox_unavailable:
    'Check that VirtualBox is installed and that the agent’s platforms.virtualbox.vboxmanage points at VBoxManage.exe, and restart the agent.',
  export_failed:
    'VBoxManage could not export the machine. Nothing was registered and the machine is unchanged. Check the agent’s log, and try again.',
  export_timeout:
    'The export took longer than the agent allows. Nothing was registered and the machine is unchanged. Raise the export time limit, or try again.',
  ova_invalid:
    'The file is not an OVA that can be imported. Nothing was registered. Check the message, and the file.',
  import_abandoned:
    'The agent’s command line stopped before the archive was registered. Nothing was registered. Run the same import-ova command again.',
  clone_unavailable:
    'The agent cannot clone VMs: update it to this release, or choose another agent. Nothing was created.',
  source_archive_invalid:
    'The source version’s archive is not what was registered, so nothing was cloned. Check the repository, and verify the source version.',
  server_repository_unavailable:
    'The EmuCat server has no SSH key or known_hosts file for its own repository connection. See the deployment guide, then choose Test Server Connection on the Repositories page.',
  server_restarted:
    'The server restarted while this ran, and could not finish it safely. Nothing was registered. It is safe to try again.',
  transfer_staging_full:
    'The server’s transfer staging area is full. Wait for other transfers to finish, or raise TRANSFER_MAX_STAGING_BYTES, and try again.',
  transfer_busy:
    'The server is running as many transfers as it allows. Wait for one to finish, and try again.',
  cleanup_identity_mismatch:
    'The master is registered and safe. The directory is no longer the one that was archived, so it was kept. Decide what to do with it yourself.',
  cleanup_content_changed:
    'The master is registered and safe. The local files differ from it, so they were kept. If you do not need the changes, delete the directory yourself.',
  cleanup_unsafe:
    'The master is registered and safe. A link appeared in the directory, so it was kept. Check it, and delete it yourself if it is not needed.',
  cleanup_in_use:
    'The master is registered and safe. A file is in use, so the directory was kept. Stop the VM and delete the directory yourself.',
  cleanup_incomplete:
    'The master is registered and safe. Deleting stopped partway. What remains can be deleted by hand.',
  cleanup_unreadable:
    'The master is registered and safe. The directory could not be checked, so it was kept.',
};

/** What an administrator can do about a failure. */
export function registrationRecovery(code: string): string | null {
  return RECOVERY[code] ?? null;
}

/** A transfer whose removal was refused for a reason that can pass: the agent kept its journal. */
export const RETRYABLE_CLEANUP_CODES = [
  'transfer_blocked_media',
  'transfer_blocked_running',
] as const;

export function isRetryableCleanup(code: string | null | undefined): boolean {
  return (RETRYABLE_CLEANUP_CODES as readonly string[]).includes(code ?? '');
}

const safeSizeSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const errorCodeSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,63}$/)
  .max(64);
const errorMessageSchema = z.string().max(1024);

// The protocol.

/** A command, holding no path and no address. The agent refuses a request with any other field. */
export const registrationRequestPayloadSchema = z
  .strictObject({
    operationId: z.uuid(),
    emulatorType: filesystemEmulatorTypeSchema,
    vmName: vmNameSchema,
    mode: agentRegistrationModeSchema,
    repositoryId: z.uuid(),
    versionId: z.uuid(),
    archiveKey: z.string().min(1).max(512),
    /** A snapshot's parent. The agent refuses one its own local state contradicts. */
    parentVersionId: z.uuid().optional(),
    /** A snapshot of a Remote Snapshot working copy, rather than of the persistent local VM. */
    workspaceId: z.uuid().optional(),
  })
  .refine((request) => (request.mode === 'snapshot') === (request.parentVersionId !== undefined), {
    message: 'A snapshot names its parent, and nothing else does',
    path: ['parentVersionId'],
  })
  .refine((request) => request.workspaceId === undefined || request.mode === 'snapshot', {
    message: 'Only a snapshot reads a working copy',
    path: ['workspaceId'],
  });
export type RegistrationRequestPayload = z.infer<typeof registrationRequestPayloadSchema>;

export const cloneTestedRequestPayloadSchema = z
  .strictObject({
    registration: registrationRequestPayloadSchema,
    source: z.strictObject({
      workspaceId: z.uuid(),
      vmName: vmNameSchema,
      versionId: z.uuid(),
      applyMigration: z.literal(true).optional(),
    }),
  })
  .refine(
    ({ registration }) => registration.mode === 'copy' && registration.emulatorType === '86box',
    {
      message: 'Tested-state cloning requires a new 86Box master registration',
    },
  );
export type CloneTestedRequestPayload = z.infer<typeof cloneTestedRequestPayloadSchema>;

/**
 * A master of a VirtualBox machine, named by its UUID: the agent exports it to an OVA and publishes that. It is
 * always a copy, since the machine itself stays where it is. Answered with the usual progress, error and cleanup
 * messages, and with `agent.virtualbox_registration_result`. See decision 0045.
 */
export const virtualBoxRegistrationRequestPayloadSchema = z.strictObject({
  operationId: z.uuid(),
  vmName: vmNameSchema,
  machineUuid: virtualBoxUuidSchema,
  repositoryId: z.uuid(),
  versionId: z.uuid(),
  archiveKey: z.string().min(1).max(512),
});
export type VirtualBoxRegistrationRequestPayload = z.infer<
  typeof virtualBoxRegistrationRequestPayloadSchema
>;

export const registrationCancelPayloadSchema = z.strictObject({ operationId: z.uuid() });
export type RegistrationCancelPayload = z.infer<typeof registrationCancelPayloadSchema>;

export const REGISTRATION_ACK_OUTCOMES = ['committed', 'rejected', 'closed'] as const;
export const registrationAckPayloadSchema = z.strictObject({
  operationId: z.uuid(),
  outcome: z.enum(REGISTRATION_ACK_OUTCOMES),
  versionId: z.uuid().nullable().optional(),
  /** May the local copy be removed now? The agent also checks this against the mode it was given. */
  removeLocal: z.boolean().optional(),
  /** The published archive is referenced by nothing, and never will be. */
  deletePublished: z.boolean().optional(),
});
export type RegistrationAckPayload = z.infer<typeof registrationAckPayloadSchema>;

export const repositoryHealthRequestPayloadSchema = z.strictObject({
  operationId: z.uuid(),
  repositoryId: z.uuid(),
});
export type RepositoryHealthRequestPayload = z.infer<typeof repositoryHealthRequestPayloadSchema>;

/**
 * An administrator asks to try removing a local VM again, after its removal was blocked by a screenshot
 * that had not been preserved. The agent checks everything again, as it did the first time.
 */
export const registrationRetryCleanupPayloadSchema = z.strictObject({
  operationId: z.uuid(),
  versionId: z.uuid(),
});
export type RegistrationRetryCleanupPayload = z.infer<typeof registrationRetryCleanupPayloadSchema>;

export const REGISTRATION_SYNC_PHASES = [
  'running',
  'publishing',
  'published',
  'cleaning',
  'reported',
  // A transfer's master exists, its removal was blocked by a screenshot, and the agent is keeping what
  // it needs to try again if an administrator asks.
  'media_blocked',
] as const;

/** What an agent has in its journals. Sent after each welcome, and shows that it can register VMs. */
export const registrationSyncPayloadSchema = z.object({
  operations: z
    .array(z.object({ operationId: z.uuid(), phase: z.enum(REGISTRATION_SYNC_PHASES) }))
    .max(256),
  /** Whether this agent can create snapshots. Older agents do not say, and are not asked to. */
  snapshots: z.boolean().optional(),
  /**
   * Whether this agent can export, start, stop and watch VirtualBox machines: it has VirtualBox configured and
   * knows the messages of decision 0045. Older agents do not say, and are never sent them.
   */
  virtualbox: z.boolean().optional(),
  /**
   * Whether this agent can also import OVAs into VirtualBox, delete machines from it and capture screenshots of
   * them (decision 0046). Older agents do not say, and are never sent those messages.
   */
  virtualboxManagement: z.boolean().optional(),
  virtualboxOwnedDelete: z.boolean().optional(),
  /** The imports and deletions this agent has journals for. */
  virtualboxOperations: z.array(virtualBoxOperationSyncEntrySchema).max(256).optional(),
  /**
   * Whether this agent can clone a version into a new VM (`server.clone_request`, decision 0052). Older agents do
   * not say, and are never sent one.
   */
  clones: z.boolean().optional(),
  box86PersistentMedia: z.boolean().optional(),
  dryRunClone: z.boolean().optional(),
  dryRunMigration: z.boolean().optional(),
});
export type RegistrationSyncPayload = z.infer<typeof registrationSyncPayloadSchema>;

export const REGISTRATION_STAGES = [
  'validating',
  'archiving',
  'uploading',
  'verifying',
  'cleaning_local',
] as const;

export const registrationProgressPayloadSchema = z.object({
  operationId: z.uuid(),
  stage: z.enum(REGISTRATION_STAGES),
  doneBytes: safeSizeSchema.nullable(),
  totalBytes: safeSizeSchema.nullable(),
});
export type RegistrationProgressPayload = z.infer<typeof registrationProgressPayloadSchema>;

/** A report of what the agent verified. It authorizes nothing by itself. */
export const registrationResultPayloadSchema = z.object({
  operationId: z.uuid(),
  versionId: z.uuid(),
  archiveKey: z.string().min(1).max(512),
  archiveSizeBytes: safeSizeSchema.positive(),
  archiveSha256: sha256HexSchema,
  manifestVersion: z.number().int().positive(),
  manifestSha256: sha256HexSchema,
  fileCount: safeSizeSchema,
  totalUncompressedBytes: safeSizeSchema,
});
export type RegistrationResultPayload = z.infer<typeof registrationResultPayloadSchema>;

/** What the agent verified about a published OVA. There is no EmuCat manifest to report. */
export const virtualBoxRegistrationResultPayloadSchema = z.object({
  operationId: z.uuid(),
  versionId: z.uuid(),
  archiveKey: z.string().min(1).max(512),
  archiveSizeBytes: safeSizeSchema.positive(),
  archiveSha256: sha256HexSchema,
});
export type VirtualBoxRegistrationResultPayload = z.infer<
  typeof virtualBoxRegistrationResultPayloadSchema
>;

export const registrationErrorPayloadSchema = z.object({
  operationId: z.uuid(),
  code: errorCodeSchema,
  message: errorMessageSchema,
});
export type RegistrationErrorPayload = z.infer<typeof registrationErrorPayloadSchema>;

export const registrationCleanupPayloadSchema = z.object({
  operationId: z.uuid(),
  versionId: z.uuid(),
  localCopy: z.enum(['preserved', 'removed', 'cleanup_failed']),
  code: errorCodeSchema.nullable(),
  message: errorMessageSchema.nullable(),
});
export type RegistrationCleanupPayload = z.infer<typeof registrationCleanupPayloadSchema>;

// Repositories.

const REMOTE_ROOT = /^\/(?:[^/\\\0]+(?:\/[^/\\\0]+)*\/?)?$/;

export const REPOSITORY_PROVIDERS = ['sftp'] as const;

const repositoryHostSchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[A-Za-z0-9.:_-]+$/, 'Use a host name or address');
const repositoryPortSchema = z.number().int().min(1).max(65535);

export const repositoryConfigSchema = z.object({
  /** The address agents use. Each agent's own file says the same, and a health check compares them. */
  host: repositoryHostSchema,
  port: repositoryPortSchema,
  username: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9._-]+$/, 'Use letters, digits, ".", "_" and "-"'),
  remoteRoot: z
    .string()
    .min(1)
    .max(255)
    .regex(REMOTE_ROOT, 'Use an absolute path on the server')
    .refine((value) => !value.split('/').includes('..'), 'A remote root cannot contain ".."'),
});
export type RepositoryConfig = z.infer<typeof repositoryConfigSchema>;

/** Connection details and nothing else. A private key never travels through the server. */
export const saveRepositoryRequestSchema = repositoryConfigSchema
  .extend({
    name: z.string().trim().min(1).max(128),
    /**
     * Where the EmuCat server itself reaches the same SSH server, when that differs from the agents' address
     * (decision 0055): another interface, a VPN address or an internal DNS name. `null` or absent: the server uses
     * `host` and `port` too. The username, remote root and repository identity are always the same.
     */
    serverHost: repositoryHostSchema.nullable().optional(),
    serverPort: repositoryPortSchema.nullable().optional(),
  })
  .strict();
export type SaveRepositoryRequest = z.infer<typeof saveRepositoryRequestSchema>;

export const repositoryHealthResultPayloadSchema = z.object({
  operationId: z.uuid(),
  repositoryId: z.uuid(),
  ok: z.boolean(),
  code: errorCodeSchema.nullable(),
  message: errorMessageSchema.nullable(),
  configuration: repositoryConfigSchema.nullable(),
  hostKeyFingerprint: z.string().max(128).nullable(),
  freeBytes: safeSizeSchema.nullable(),
  /**
   * How the agent reached the repository for this check (decision 0055): directly over SFTP, or through the server's
   * HTTPS relay. An agent configured for the relay only has no SFTP settings to compare, so `configuration` is then
   * `null` and is not compared. Older agents do not say, and always connect directly.
   */
  transport: z.enum(['sftp', 'relay']).nullable().default(null),
});
export type RepositoryHealthResultPayload = z.infer<typeof repositoryHealthResultPayloadSchema>;

export const REPOSITORY_STATUSES = ['unchecked', 'healthy', 'failing'] as const;

export const repositoryAgentSchema = z.object({
  agentId: z.uuid(),
  agentName: z.string(),
  online: z.boolean(),
  revoked: z.boolean(),
  checkInProgress: z.boolean(),
  lastCheckedAt: timestampSchema.nullable(),
  lastSuccessAt: timestampSchema.nullable(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  hostKeyFingerprint: z.string().nullable(),
  freeBytes: safeSizeSchema.nullable(),
  /** How the agent reached the repository in its most recent check (decision 0055). Unknown for older agents. */
  transport: z.enum(['sftp', 'relay']).nullable().default(null),
});
export type RepositoryAgent = z.infer<typeof repositoryAgentSchema>;

export const repositorySummarySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  provider: z.enum(REPOSITORY_PROVIDERS),
  host: z.string(),
  port: z.number().int(),
  username: z.string(),
  remoteRoot: z.string(),
  /** The server's own address for this repository, when it differs from `host` (decision 0055). */
  serverHost: z.string().nullable().default(null),
  serverPort: z.number().int().nullable().default(null),
  enabled: z.boolean(),
  status: z.enum(REPOSITORY_STATUSES),
  lastSuccessfulCheckAt: timestampSchema.nullable(),
  agents: z.array(repositoryAgentSchema),
  /** Problems found by the most recent checks, as text for an administrator. */
  configurationErrors: z.array(z.string()),
  /**
   * The server's own connection to this repository (decision 0055): whether this server has a key for it at all,
   * and the most recent Test Server Connection. Absent from older servers.
   */
  serverAccess: z
    .object({
      configured: z.boolean(),
      lastTest: serverConnectionTestSchema.nullable(),
    })
    .default({ configured: false, lastTest: null }),
});
export type RepositorySummary = z.infer<typeof repositorySummarySchema>;

export const repositoryListResponseSchema = z.object({
  repositories: z.array(repositorySummarySchema),
});
export type RepositoryListResponse = z.infer<typeof repositoryListResponseSchema>;

export const repositoryPathParamsSchema = z.object({ repositoryId: z.uuid() });
export const repositoryAgentPathParamsSchema = z.object({
  repositoryId: z.uuid(),
  agentId: z.uuid(),
});

// What an administrator asks for, and sees.

/**
 * Names a VM by its identity and a discovery that found it. It can never say where the VM is, or
 * where the repository is. A transfer needs its own explicit confirmation.
 */
export const createRegistrationRequestSchema = z
  .strictObject({
    agentId: z.uuid(),
    repositoryId: z.uuid(),
    emulatorType: emulatorTypeSchema,
    vmName: vmNameSchema,
    mode: z.enum(MASTER_REGISTRATION_MODES),
    discoveryOperationId: z.uuid(),
    emulatorPackageId: z
      .string()
      .regex(/^[0-9a-f]{64}$/u)
      .optional(),
    confirmDestructive: z.boolean().optional(),
    /**
     * The VirtualBox machine to export, for a `virtualbox` registration and only for one. `vmName` is then the
     * catalog name chosen for it, which need not resemble its VirtualBox name.
     */
    virtualboxUuid: virtualBoxUuidSchema.optional(),
  })
  .refine((request) => !request.emulatorPackageId || request.emulatorType === '86box', {
    message: 'A managed emulator package is valid only for 86Box',
    path: ['emulatorPackageId'],
  })
  .refine((request) => request.mode !== 'transfer' || request.confirmDestructive === true, {
    message: 'A transfer deletes the local VM, and has to be confirmed',
    path: ['confirmDestructive'],
  })
  .refine(
    (request) => (request.emulatorType === 'virtualbox') === (request.virtualboxUuid !== undefined),
    {
      message: 'A VirtualBox registration names its machine, and only it does',
      path: ['virtualboxUuid'],
    },
  )
  .refine((request) => request.emulatorType !== 'virtualbox' || request.mode === 'copy', {
    message: 'A VirtualBox machine is always copied: the original stays in VirtualBox',
    path: ['mode'],
  });
export type CreateRegistrationRequest = z.infer<typeof createRegistrationRequestSchema>;

export const registrationOperationSchema = z.object({
  id: z.uuid(),
  /**
   * The agent doing the work. `null` for work the server does itself with its own repository connection: a clone
   * since decision 0055. `performedBy` says which.
   */
  agentId: z.uuid().nullable(),
  agentName: z.string().nullable(),
  agentOnline: z.boolean(),
  performedBy: z.enum(['agent', 'server']).default('agent'),
  repositoryId: z.uuid(),
  repositoryName: z.string(),
  emulatorType: emulatorTypeSchema,
  vmName: z.string(),
  mode: registrationModeSchema,
  state: registrationStateSchema,
  versionId: z.uuid(),
  /** A snapshot's parent and name. Both `null` for a master. */
  parentVersionId: z.uuid().nullable(),
  snapshotName: z.string().nullable(),
  /** Set when a snapshot preserves a Remote Snapshot working copy. */
  workspaceId: z.uuid().nullable(),
  archiveKey: z.string(),
  progress: z.object({
    doneBytes: safeSizeSchema.nullable(),
    totalBytes: safeSizeSchema.nullable(),
  }),
  /** Filled in once the archive was verified in the repository, by `archive.verifiedBy`. */
  archive: z
    .object({
      /** An EmuCat ZIP with its manifest, or a VirtualBox OVA, which has none. */
      format: z.enum(['zip', 'ova']).default('zip'),
      sizeBytes: safeSizeSchema,
      sha256: sha256HexSchema,
      manifestVersion: z.number().int().nullable(),
      manifestSha256: sha256HexSchema.nullable(),
      fileCount: safeSizeSchema.nullable(),
      totalUncompressedBytes: safeSizeSchema.nullable(),
      /** Who read the stored archive back and checked it: the agent, or the server for its own work. */
      verifiedBy: z.enum(['agent', 'server']),
    })
    .nullable(),
  /** The VirtualBox machine a `virtualbox` registration exports, by its UUID. */
  virtualboxUuid: virtualBoxUuidSchema.nullable().default(null),
  localCopy: localCopyStatusSchema.nullable(),
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
  recovery: z.string().nullable(),
  cancelRequested: z.boolean(),
  requestedByDisplayName: z.string().nullable(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
  committedAt: timestampSchema.nullable(),
  finishedAt: timestampSchema.nullable(),
  /**
   * When an administrator confirmed that a partial success needs nothing more from EmuCat, for example
   * after dealing with a kept local copy by hand. Only ever set on a `partial_success`.
   */
  acknowledgedAt: timestampSchema.nullable().default(null),
  acknowledgedByDisplayName: z.string().nullable().default(null),
  /**
   * The display name of a snapshot's parent, or `null` when the parent is the master (or there is no
   * parent, for a master registration).
   */
  parentSnapshotName: z.string().nullable().default(null),
  /**
   * Set when the version this operation created has since been deleted by storage cleanup (decision
   * 0041). The operation stays as history; only the version is gone, or going.
   */
  versionDeletion: z.enum(['deleting', 'deleted']).nullable().default(null),
  /** For a clone (decision 0052): the VM and version it copies. `null` for every other mode. */
  cloneSource: z
    .object({
      vmName: z.string(),
      versionId: z.uuid(),
    })
    .nullable()
    .default(null),
});
export type RegistrationOperation = z.infer<typeof registrationOperationSchema>;

/** What a registration produces: a master for Copy and Transfer, a snapshot otherwise. */
export function registrationVersionKind(mode: RegistrationMode): 'master' | 'snapshot' {
  // A remaster makes a master too: the new one, which replaces every earlier version.
  return mode === 'snapshot' ? 'snapshot' : 'master';
}

/**
 * Whether an operation still needs an administrator to see it: it is running, or it ended with the
 * version committed but the local copy left in a state that someone has to deal with (a partial
 * success), and nobody has acknowledged that yet. A failure or cancellation never needs attention: it
 * committed nothing, and the agent kept the local VM unchanged. The server's `attention_marker` column
 * (migration 0013) is the same rule.
 */
export function registrationNeedsAttention(
  operation: Pick<RegistrationOperation, 'state' | 'acknowledgedAt'>,
): boolean {
  if (!isRegistrationTerminal(operation.state)) return true;
  return operation.state === 'partial_success' && operation.acknowledgedAt === null;
}

// Listing.

/**
 * `attention`: every operation for which `registrationNeedsAttention` holds. `history`: every
 * operation that has ended, including acknowledged and unacknowledged partial successes. `all`: both.
 */
export const REGISTRATION_LIST_VIEWS = ['all', 'attention', 'history'] as const;
export const registrationListViewSchema = z.enum(REGISTRATION_LIST_VIEWS);
export type RegistrationListView = z.infer<typeof registrationListViewSchema>;

export const REGISTRATION_LIST_LIMIT_MAX = 100;
export const REGISTRATION_LIST_SEARCH_MAX_LENGTH = 64;

/** Where a page of a listing ends: the last operation's creation time and ID, newest first. */
export interface RegistrationCursor {
  createdAt: string;
  id: string;
}

const cursorContentSchema = z.tuple([timestampSchema, z.uuid()]);

function toBase64Url(text: string): string {
  return btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): string {
  const base64 = text.replaceAll('-', '+').replaceAll('_', '/');
  return atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
}

/** Opaque to clients, which only ever pass back what a response gave them. */
export function encodeRegistrationCursor(cursor: RegistrationCursor): string {
  return toBase64Url(JSON.stringify([cursor.createdAt, cursor.id]));
}

/** `null` for anything that is not a cursor this API issued. */
export function decodeRegistrationCursor(text: string): RegistrationCursor | null {
  try {
    const parsed = cursorContentSchema.safeParse(JSON.parse(fromBase64Url(text)));
    return parsed.success ? { createdAt: parsed.data[0], id: parsed.data[1] } : null;
  } catch {
    return null;
  }
}

export const registrationCursorSchema = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9_-]+$/)
  .transform((text, context) => {
    const cursor = decodeRegistrationCursor(text);
    if (!cursor) {
      context.addIssue({ code: 'custom', message: 'Not a valid cursor' });
      return z.NEVER;
    }
    return cursor;
  });

/** A comma-separated list, as `state=failed,cancelled`. */
const stateListSchema = z
  .string()
  .max(200)
  .transform((text) => text.split(','))
  .pipe(z.array(registrationStateSchema).min(1).max(REGISTRATION_STATES.length));

export const registrationListQuerySchema = z
  .strictObject({
    view: registrationListViewSchema.default('all'),
    agentId: z.uuid().optional(),
    emulatorType: emulatorTypeSchema.optional(),
    /** One VM exactly, as its identity: names are case-insensitive. */
    vmName: vmNameSchema.optional(),
    /** Part of a VM name, case-insensitive. */
    q: z.string().trim().min(1).max(REGISTRATION_LIST_SEARCH_MAX_LENGTH).optional(),
    mode: registrationModeSchema.optional(),
    state: stateListSchema.optional(),
    /** Created at or after this instant. */
    createdFrom: timestampSchema.optional(),
    /** Created strictly before this instant. */
    createdBefore: timestampSchema.optional(),
    cursor: registrationCursorSchema.optional(),
    limit: z.coerce.number().int().min(1).max(REGISTRATION_LIST_LIMIT_MAX).default(100),
  })
  .refine(
    (query) =>
      !query.createdFrom ||
      !query.createdBefore ||
      Date.parse(query.createdFrom) < Date.parse(query.createdBefore),
    { message: 'The date range is empty', path: ['createdBefore'] },
  );
export type RegistrationListQuery = z.output<typeof registrationListQuerySchema>;

export const registrationListResponseSchema = z.object({
  /** Newest first, by creation time and then by ID. */
  operations: z.array(registrationOperationSchema),
  /** Pass as `cursor` for the next, older page. `null` on the last page. */
  nextCursor: z.string().nullable().default(null),
  /** For the `attention` view only: how many operations match in all, so none is silently hidden. */
  total: z.number().int().nonnegative().optional(),
});
export type RegistrationListResponse = z.infer<typeof registrationListResponseSchema>;

export const registrationPathParamsSchema = z.object({ operationId: z.uuid() });
