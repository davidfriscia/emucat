import {
  archivedHardwareResponseSchema,
  type ArchivedHardwareResponse,
  box86BindingSchema,
  box86ModeResponseSchema,
  packageReferencesSchema,
  localPackageResponseSchema,
  packageAgentsSchema,
  packageCatalogItemSchema,
  packageCatalogResponseSchema,
  packageOperationSchema,
  packageOperationsResponseSchema,
  type PackageOperationCreate,
  type PackageRunAction,
} from '@emucat/contracts';
import { mediaConfirmationsSchema } from '@emucat/contracts';
import {
  browserNvramReceiptSchema,
  browserNvramSourceSchema,
  browserRawNvramReceiptSchema,
  browserRawNvramSourceSchema,
  PCX86_RAW_NVRAM_CODEC,
  persistentReceiptSchema,
  persistentSaveReceiptSchema,
  persistentSourceSchema,
  personalServerListSchema,
  type PersistentMedia,
  type PersistentRevision,
  type PersistentSave,
  type WorkbenchNvramSave,
} from '@emucat/contracts';
import {
  BROWSER_SCREENSHOT_MAX_BYTES,
  browserWorkbenchLaunchSchema,
  browserCreatorConfigurationsSchema,
  constructionQualificationReportSchema,
  type ConstructionQualificationBatch,
  type ConstructionQualificationReport,
  type BrowserCreatorConfiguration,
  browserVmIdentitySchema,
  type CreateBrowserVm,
  type DynamicBrowserAsset,
  mediaUploadResponseSchema,
  type BrowserAsset,
  type BrowserLaunch,
  ARCHIVE_PREVIEW_HEADERS,
  archiveEntryDetailsSchema,
  archiveListingResponseSchema,
  archiveSummarySchema,
  serverConnectionTestSchema,
  type ArchiveEntryDetails,
  type DiskAccess,
  type DiskPreparation,
  type ArchivePreviewKind,
  type ArchiveListingResponse,
  type ArchiveSummary,
  type ArchiveView,
  type ServerConnectionTest,
} from '@emucat/contracts';
import {
  browserSoftwareAdminPageSchema,
  browserSoftwareImportResultSchema,
  browserSoftwareOverviewSchema,
  browserSoftwareRecordSchema,
  browserSoftwareScanReportSchema,
  browserSoftwareScanSettingsSchema,
  browserSoftwareWorkbenchPageSchema,
  firmwareDetail,
  firmwareInspection,
  firmwareListResult,
  firmwareScanResult,
  type firmwareCommitSchema,
  type firmwareListQuery,
  type firmwareMetadataUpdate,
  type firmwareScanRequest,
  type firmwareUploadSchema,
  hardwareCatalogResponse,
  hardwareFirmwareApproval,
  hardwareFirmwareChoices,
  hardwareRevisionCommitted,
  vmHardwareHistory,
  vmHardwareRevision,
  type CommitVmHardware,
  hardwarePresetDetail,
  hardwarePresetList,
  hardwarePresetRevisions,
  hardwarePreview,
  generatedVmCreated,
  type CreateGeneratedBrowserVm,
  hardwareSystemPresets,
  type hardwareIntent,
  type hardwarePresetInput,
  type hardwarePresetRevisionInput,
  browserOpticalUploadSchema,
  browserOpticalUploadIdSchema,
  BROWSER_OPTICAL_UPLOAD_CHUNK_BYTES,
  validBrowserOpticalRead,
  type BrowserSoftwareImport,
  type BrowserSoftwareKind,
  type BrowserSoftwareQuery,
  type BrowserSoftwareScanSettings,
  type SaveBrowserSoftwareRecord,
  type SaveBrowserSoftwareSetItems,
} from '@emucat/contracts';
import {
  browserDiskTemplateDetailSchema,
  browserDiskTemplatesSchema,
  browserFirmwareAssetDetailSchema,
  browserFirmwareAssetsSchema,
  browserHardwareDraftAcceptedSchema,
  type BrowserHardwareQualificationReview,
  browserHardwareProfileDetailSchema,
  browserHardwareProfilesSchema,
  type BrowserHardwareConfiguration,
  type BrowserHardwareDraft,
} from '@emucat/contracts';
import {
  diskAccessSchema,
  diskPreparationSchema,
  diskSummarySchema,
  guestEntryDetailsSchema,
  guestListingResponseSchema,
  type DiskSummary,
  type GuestEntryDetails,
  type GuestListingResponse,
} from '@emucat/contracts';
import {
  cloneOptionsResponseSchema,
  vmNotesSchema,
  publicVmNotesSchema,
  type CloneOptionsResponse,
  type CloneVmRequest,
  type VmNotes,
} from '@emucat/contracts';
import {
  createTagResponseSchema,
  entityTagsResponseSchema,
  tagListResponseSchema,
  type CreateTagResponse,
  type Tag,
} from '@emucat/contracts';
import {
  captureOperationSchema,
  captureStatusSchema,
  virtualBoxManagementResponseSchema,
  virtualBoxOperationSchema,
  type VirtualBoxDeleteRequest,
  type VirtualBoxImportRequest,
  type VirtualBoxLinkRequest,
  type VirtualBoxManagementResponse,
  type VirtualBoxOperation,
} from '@emucat/contracts';
import {
  adminCatalogResponseSchema,
  adminMediaListResponseSchema,
  adminMediaSyncResponseSchema,
  adminSummaryResponseSchema,
  adminVmApiPath,
  adminVmDetailSchema,
  agentListResponseSchema,
  applicationUpdatesResponseSchema,
  agentSummarySchema,
  agentArchiveCacheSchema,
  API_PREFIX,
  authenticatedSessionSchema,
  CSRF_HEADER,
  discoveryOperationSchema,
  discoveryStateResponseSchema,
  executionOptionsResponseSchema,
  infoResponseSchema,
  pairingRequestListResponseSchema,
  pairingRequestReviewSchema,
  publicCatalogResponseSchema,
  publicBrowserVmDetailSchema,
  unifiedCatalogResponseSchema,
  publicVmApiPath,
  publicVmDetailSchema,
  readyResponseSchema,
  registrationListResponseSchema,
  registrationOperationSchema,
  repositoryListResponseSchema,
  repositorySummarySchema,
  restoreListResponseSchema,
  restoreOperationSchema,
  restoreOptionsResponseSchema,
  revokedSessionsResponseSchema,
  sessionListResponseSchema,
  sessionStateResponseSchema,
  updateLogResponseSchema,
  updateOperationSchema,
  setupStatusResponseSchema,
  vmSessionListResponseSchema,
  vmSessionSchema,
  vmVerificationSchema,
  versionTreeResponseSchema,
  vmOperationListResponseSchema,
  remoteSessionSchema,
  remoteSessionListResponseSchema,
  type AdminCatalogResponse,
  type AdminMediaListResponse,
  type AdminMediaSyncResponse,
  type AdminSummaryResponse,
  type AdminVmDetail,
  type AgentListResponse,
  type ApplicationUpdatesResponse,
  type AgentSummary,
  type AuthenticatedSession,
  type CreateRegistrationRequest,
  type CreateRestoreRequest,
  type CreateSnapshotRequest,
  type CreateWorkspaceRequest,
  type VersionTreeResponse,
  type VmOperationListResponse,
  type RemoteSession,
  type RemoteSessionListResponse,
  type DiscoveryOperation,
  type DiscoveryStateResponse,
  type EmulatorType,
  type ExecutionOptionsResponse,
  type LaunchRequest,
  type StopSessionRequest,
  type VerifyRequest,
  type VmSession,
  type VmSessionListResponse,
  type VmVerification,
  type InfoResponse,
  type CatalogEmulatorType,
  type PairingRequestListResponse,
  type PairingRequestReview,
  type PublicCatalogResponse,
  type PublicVmDetail,
  type RegistrationListResponse,
  type RegistrationListView,
  type RegistrationMode,
  type RegistrationState,
  type RegistrationOperation,
  type RepositoryListResponse,
  type RepositorySummary,
  type RestoreListResponse,
  type RestoreOperation,
  type RestoreOptionsResponse,
  type SaveRepositoryRequest,
  type RevokedSessionsResponse,
  type SessionListResponse,
  type SessionStateResponse,
  type SetupRequest,
  type SetupStatusResponse,
  type UpdateLogResponse,
  type UpdateOperation,
  type UpdateVmMetadataRequest,
  type VmIdentity,
  type VmVisibility,
  localCopyRemovalListResponseSchema,
  localCopyRemovalSchema,
  vmDeletionStatusSchema,
  type VmDeletionStatus,
  versionDeletionListResponseSchema,
  versionDeletionSchema,
  type CreateLocalCopyRemovalRequest,
  type LocalCopyRemoval,
  type LocalCopyRemovalListResponse,
  type VersionDeletion,
  type VersionDeletionListResponse,
  remasterListResponseSchema,
  remasterOperationSchema,
  remasterPreviewSchema,
  versionDetailsSchema,
  type LocalRemasterRequest,
  type PromoteSnapshotRequest,
  type RemasterListResponse,
  type RemasterOperation,
  type RemasterPreview,
  type UpdateVersionDetailsRequest,
  type VersionDetails,
  browserCatalogResponseSchema,
  browserVmApiPath,
  browserVmDetailSchema,
  type BrowserCatalogResponse,
  type BrowserVmDetail,
  type BrowserVmIdentity,
} from '@emucat/contracts';

/**
 * `online`: the API and database are ready.
 * `degraded`: the API answers but is not ready, for example because the database is down.
 * `offline`: the API cannot be reached.
 */
export type ApiStatus = 'checking' | 'online' | 'degraded' | 'offline';

export async function fetchApiStatus(signal?: AbortSignal): Promise<ApiStatus> {
  try {
    const response = await fetch(`${API_PREFIX}/ready`, { signal: signal ?? null });
    // A failing dev proxy also answers 5xx, so the body has to be a real readiness report.
    const report = readyResponseSchema.safeParse(await response.json());
    if (!report.success) return 'offline';
    return report.data.status === 'ready' ? 'online' : 'degraded';
  } catch {
    return 'offline';
  }
}

export async function fetchApiInfo(signal?: AbortSignal): Promise<InfoResponse | null> {
  try {
    const response = await fetch(`${API_PREFIX}/info`, { signal: signal ?? null });
    const info = infoResponseSchema.safeParse(await response.json());
    return info.success ? info.data : null;
  } catch {
    return null;
  }
}

export interface FieldProblem {
  path: string;
  message: string;
}

export class ApiRequestError extends Error {
  override readonly name = 'ApiRequestError';

  constructor(
    /** 0 means no HTTP response came back at all. */
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: readonly FieldProblem[] = [],
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

const UNREACHABLE_MESSAGE = 'The server could not be reached. Check your connection and try again.';

/** Set while signed in. Held in memory only, and re-read from the server on each page load. */
let csrfToken: string | null = null;
let onSessionLost: (() => void) | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

/** Called when the server says the session is gone, so that the app can show the signed-out view. */
export function setSessionLostHandler(handler: (() => void) | null): void {
  onSessionLost = handler;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  bytes?: Blob;
  signal?: AbortSignal | undefined;
  /** Only the few a route documents, such as `if-match`. */
  headers?: Record<string, string>;
}

async function send(path: string, options: RequestOptions): Promise<Response> {
  const { method = 'GET', body, bytes, signal } = options;
  const headers: Record<string, string> = { ...options.headers };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (bytes !== undefined) headers['content-type'] = 'application/octet-stream';
  if (method !== 'GET' && csrfToken) headers[CSRF_HEADER] = csrfToken;

  let response: Response;
  try {
    response = await fetch(`${API_PREFIX}${path}`, {
      method,
      headers,
      credentials: 'same-origin',
      signal: signal ?? null,
      ...(bytes !== undefined
        ? { body: bytes }
        : body !== undefined
          ? { body: JSON.stringify(body) }
          : {}),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiRequestError(0, 'unreachable', UNREACHABLE_MESSAGE);
  }
  if (response.ok) return response;

  let payload: { error?: { code?: string; message?: string; details?: FieldProblem[] } } = {};
  try {
    payload = await response.json();
  } catch {
    // A failing proxy answers with something other than the API's JSON.
  }
  const code = payload.error?.code;
  if (!code) throw new ApiRequestError(response.status, 'unreachable', UNREACHABLE_MESSAGE);
  if (code === 'unauthenticated') onSessionLost?.();
  const retryAfter = Number(response.headers.get('retry-after'));
  throw new ApiRequestError(
    response.status,
    code,
    payload.error?.message ?? 'The request failed',
    payload.error?.details ?? [],
    Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
  );
}

/** What this file needs from a schema in the contracts package. */
interface ResponseSchema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

async function requestJson<T>(
  path: string,
  schema: ResponseSchema<T>,
  options: RequestOptions = {},
): Promise<T> {
  const response = await send(path, options);
  const parsed = schema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) {
    throw new ApiRequestError(response.status, 'unexpected_response', UNREACHABLE_MESSAGE);
  }
  return parsed.data;
}

function queryString(query: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

/** Drops the API prefix, since the helpers in contracts return complete paths. */
function relative(path: string): string {
  return path.slice(API_PREFIX.length);
}

const packagesPath = '/admin/emulator-packages';
const packageOperationsPath = '/admin/emulator-package-operations';

export function fetchBox86AgentMode(id: string, signal: AbortSignal) {
  return requestJson(
    `/admin/managed-86box/agents/${encodeURIComponent(id)}`,
    box86ModeResponseSchema,
    { signal },
  );
}

export function fetchBox86Binding(name: string, signal: AbortSignal) {
  return requestJson(`/admin/managed-86box/vms/${encodeURIComponent(name)}`, box86BindingSchema, {
    signal,
  });
}

export function associateBox86Package(name: string, packageId: string) {
  return requestJson(`/admin/managed-86box/vms/${encodeURIComponent(name)}`, box86BindingSchema, {
    method: 'POST',
    body: { packageId, confirmed: true },
  });
}

export function fetchPackageReferences(id: string, signal: AbortSignal) {
  return requestJson(`${packagesPath}/${encodeURIComponent(id)}/vms`, packageReferencesSchema, {
    signal,
  });
}

export function fetchLocalPackageStatus(id: string, agentId: string, signal: AbortSignal) {
  return requestJson(
    `${packagesPath}/${encodeURIComponent(id)}/local/${encodeURIComponent(agentId)}`,
    localPackageResponseSchema,
    { signal },
  );
}

export function fetchEmulatorPackages(
  after: string | undefined,
  signal: AbortSignal,
  excludeBinding?: string,
) {
  return requestJson(
    `${packagesPath}${queryString({ after, excludeBinding })}`,
    packageCatalogResponseSchema,
    { signal },
  );
}

export function fetchEmulatorPackage(id: string, signal: AbortSignal) {
  return requestJson(`${packagesPath}/${encodeURIComponent(id)}`, packageCatalogItemSchema, {
    signal,
  });
}

export function fetchEmulatorPackageOperations(signal: AbortSignal) {
  return requestJson(packageOperationsPath, packageOperationsResponseSchema, { signal });
}

export function createEmulatorPackageOperation(body: PackageOperationCreate) {
  return requestJson(packageOperationsPath, packageOperationSchema, { method: 'POST', body });
}

export function cancelEmulatorPackageOperation(id: string) {
  return requestJson(
    `${packageOperationsPath}/${encodeURIComponent(id)}/cancel`,
    packageOperationSchema,
    {
      method: 'POST',
      body: {},
    },
  );
}

export function fetchEmulatorPackageAgents(signal: AbortSignal) {
  return requestJson('/admin/emulator-package-agents', packageAgentsSchema, { signal });
}

export function runEmulatorPackageOperation(id: string, body: PackageRunAction) {
  return requestJson(
    `${packageOperationsPath}/${encodeURIComponent(id)}/run`,
    packageOperationSchema,
    { method: 'POST', body },
  );
}

// Setup and authentication

export function fetchSetupStatus(signal?: AbortSignal): Promise<SetupStatusResponse> {
  return requestJson('/setup/status', setupStatusResponseSchema, { signal });
}

export function completeSetup(request: SetupRequest): Promise<AuthenticatedSession> {
  return requestJson('/setup', authenticatedSessionSchema, { method: 'POST', body: request });
}

export function fetchSessionState(signal?: AbortSignal): Promise<SessionStateResponse> {
  return requestJson('/auth/session', sessionStateResponseSchema, { signal });
}

export function login(username: string, password: string): Promise<AuthenticatedSession> {
  return requestJson('/auth/login', authenticatedSessionSchema, {
    method: 'POST',
    body: { username, password },
  });
}

export async function logout(): Promise<void> {
  await send('/auth/logout', { method: 'POST' });
}

export function fetchSessions(signal?: AbortSignal): Promise<SessionListResponse> {
  return requestJson('/account/sessions', sessionListResponseSchema, { signal });
}

export async function revokeSession(sessionId: string): Promise<void> {
  await send(`/account/sessions/${sessionId}`, { method: 'DELETE' });
}

export function revokeOtherSessions(): Promise<RevokedSessionsResponse> {
  return requestJson('/account/sessions/revoke-others', revokedSessionsResponseSchema, {
    method: 'POST',
  });
}

export function changePassword(
  currentPassword: string,
  newPassword: string,
): Promise<RevokedSessionsResponse> {
  return requestJson('/account/password', revokedSessionsResponseSchema, {
    method: 'POST',
    body: { currentPassword, newPassword },
  });
}

// Public catalog

export interface CatalogFilters {
  q?: string | undefined;
  emulatorType?: EmulatorType | undefined;
  page: number;
}

export function fetchPublicCatalog(
  filters: CatalogFilters,
  signal?: AbortSignal,
): Promise<PublicCatalogResponse> {
  return requestJson(`/catalog/vms${queryString({ ...filters })}`, publicCatalogResponseSchema, {
    signal,
  });
}

export function fetchPublicVm(vm: VmIdentity, signal?: AbortSignal): Promise<PublicVmDetail> {
  return requestJson(relative(publicVmApiPath(vm)), publicVmDetailSchema, { signal });
}

export function fetchUnifiedCatalog(
  filters: Omit<CatalogFilters, 'emulatorType'> & {
    emulatorType?: CatalogEmulatorType | undefined;
  },
  signal?: AbortSignal,
) {
  return requestJson(
    `/catalog/vms${queryString({ ...filters, view: 'unified' })}`,
    unifiedCatalogResponseSchema,
    { signal },
  );
}

export function fetchPublicBrowserVm(vm: BrowserVmIdentity, signal?: AbortSignal) {
  return requestJson(`${relative(publicVmApiPath(vm))}?view=unified`, publicBrowserVmDetailSchema, {
    signal,
  });
}

export function fetchBrowserCatalog(
  filters: Pick<CatalogFilters, 'q' | 'page'> & { visibility?: VmVisibility },
  signal?: AbortSignal,
): Promise<BrowserCatalogResponse> {
  return requestJson(`/browser/vms${queryString({ ...filters })}`, browserCatalogResponseSchema, {
    signal,
  });
}

export function fetchBrowserVm(
  vm: BrowserVmIdentity,
  signal?: AbortSignal,
): Promise<BrowserVmDetail> {
  return requestJson(relative(browserVmApiPath(vm)), browserVmDetailSchema, { signal });
}

export function fetchBrowserLaunch(vm: BrowserVmIdentity, signal?: AbortSignal) {
  return requestJson(`${relative(browserVmApiPath(vm))}/launch`, browserWorkbenchLaunchSchema, {
    signal,
  });
}

function serverNvramPath(vm: BrowserVmIdentity, id: string) {
  return `${relative(browserVmApiPath(vm))}/nvram/${encodeURIComponent(id)}`;
}

export function discoverBrowserServerNvram(
  vm: BrowserVmIdentity,
  id: string,
  signal: AbortSignal,
  raw = false,
) {
  if (raw)
    return requestJson(`${serverNvramPath(vm, id)}/raw`, browserRawNvramSourceSchema, { signal });
  return requestJson(serverNvramPath(vm, id), browserNvramSourceSchema, { signal });
}

export function saveBrowserServerNvram(
  vm: BrowserVmIdentity,
  save: WorkbenchNvramSave,
  signal: AbortSignal,
) {
  if (save.target.codec === PCX86_RAW_NVRAM_CODEC)
    return requestJson(
      `${serverNvramPath(vm, save.target.vmId)}/raw`,
      browserRawNvramReceiptSchema,
      {
        method: 'PUT',
        body: save,
        signal,
      },
    );
  return requestJson(serverNvramPath(vm, save.target.vmId), browserNvramReceiptSchema, {
    method: 'PUT',
    body: save,
    signal,
  });
}

function serverMediaPath(vm: BrowserVmIdentity, media: PersistentMedia) {
  return media.kind === 'hard-disk'
    ? `${relative(browserVmApiPath(vm))}/server-media/${encodeURIComponent(media.vmId)}`
    : `/browser/personal-media/${encodeURIComponent(media.id)}`;
}

export function discoverBrowserServerMedia(
  vm: BrowserVmIdentity,
  media: PersistentMedia,
  signal: AbortSignal,
) {
  return requestJson(serverMediaPath(vm, media), persistentSourceSchema, { signal });
}

export function readBrowserServerMedia(
  vm: BrowserVmIdentity,
  source: PersistentRevision,
  signal: AbortSignal,
) {
  return fetchVerifiedBrowserBytes(
    `${serverMediaPath(vm, source.media)}/revision/${encodeURIComponent(source.revision)}`,
    source,
    signal,
    `"${source.revision}"`,
  );
}

export function saveBrowserServerMedia(
  vm: BrowserVmIdentity,
  save: PersistentSave,
  capture: ArrayBuffer,
  signal: AbortSignal,
) {
  const metadata = new TextEncoder().encode(JSON.stringify(save));
  const header = btoa(String.fromCharCode(...metadata))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return requestJson(serverMediaPath(vm, save.media), persistentSaveReceiptSchema, {
    method: 'PUT',
    bytes: new Blob([capture]),
    headers: { 'x-emucat-media-save': header },
    signal,
  });
}

export function reconcileBrowserServerMedia(
  vm: BrowserVmIdentity,
  save: PersistentSave,
  signal: AbortSignal,
) {
  return requestJson(`${serverMediaPath(vm, save.media)}/receipt`, persistentReceiptSchema, {
    method: 'POST',
    body: save,
    signal,
  });
}

export function listServerPersonalFloppies(signal: AbortSignal, after?: string) {
  return requestJson(`/browser/personal-media${queryString({ after })}`, personalServerListSchema, {
    signal,
  });
}

export async function changeServerPersonalFloppy(
  id: string,
  expected: string,
  signal: AbortSignal,
  label?: string,
) {
  const path = `/browser/personal-media/${encodeURIComponent(id)}`;
  await (label === undefined
    ? send(path, { method: 'DELETE', headers: { 'if-match': `"${expected}"` }, signal })
    : send(path, { method: 'PATCH', body: { expected, label }, signal }));
}

export async function fetchCreatorConfigurations(signal: AbortSignal) {
  const items: BrowserCreatorConfiguration[] = [];
  let offset = 0;
  for (;;) {
    const page = await requestJson(
      `/browser/configurations${offset ? queryString({ offset }) : ''}`,
      browserCreatorConfigurationsSchema,
      { signal },
    );
    items.push(...page.items);
    if (page.nextOffset === null) return items;
    if (page.nextOffset <= offset)
      throw new Error('Hardware inventory pagination did not advance.');
    offset = page.nextOffset;
  }
}

export function createBrowserVm(input: CreateBrowserVm) {
  return requestJson('/browser/vms', browserVmIdentitySchema, { method: 'POST', body: input });
}

export async function changeBrowserVmMetadata(
  vm: BrowserVmIdentity,
  body: { displayName: string | null; description: string | null },
) {
  await send(relative(browserVmApiPath(vm)), { method: 'PATCH', body });
}

export async function changeBrowserVmVisibility(vm: BrowserVmIdentity, visibility: VmVisibility) {
  await send(`${relative(browserVmApiPath(vm))}/visibility`, {
    method: 'PUT',
    body: { visibility },
  });
}

export async function removeBrowserVm(vm: BrowserVmIdentity, requestId: string) {
  return requestJson(`${relative(browserVmApiPath(vm))}/deletion`, vmDeletionStatusSchema, {
    method: 'POST',
    body: { requestId },
  });
}

async function browserDigest(bytes: ArrayBuffer): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

async function fetchVerifiedBrowserBytes(
  path: string,
  expected: { size: number; sha256: string },
  signal: AbortSignal,
  etag?: string,
): Promise<ArrayBuffer> {
  const response = await send(path, { signal });
  if (
    !response.body ||
    Number(response.headers.get('content-length')) !== expected.size ||
    (etag !== undefined && response.headers.get('etag') !== etag)
  ) {
    await response.body?.cancel();
    throw new ApiRequestError(
      502,
      'browser_asset_invalid',
      'Browser media length or revision could not be verified',
    );
  }
  const bytes = await readExactBrowserBytes(response.body, expected.size);
  if ((await browserDigest(bytes)) !== expected.sha256) {
    throw new ApiRequestError(502, 'browser_asset_invalid', 'Browser media could not be verified');
  }
  return bytes;
}

async function readExactBrowserBytes(body: ReadableStream<Uint8Array>, size: number) {
  const reader = body.getReader();
  const bytes = new Uint8Array(size);
  let length = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      if (length + next.value.length > bytes.length) {
        throw new ApiRequestError(
          502,
          'browser_asset_invalid',
          'Browser media exceeds its expected length',
        );
      }
      bytes.set(next.value, length);
      length += next.value.length;
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  if (length !== size)
    throw new ApiRequestError(
      502,
      'browser_asset_invalid',
      'Browser media ended before its expected length',
    );
  return bytes.buffer;
}

export function fetchBrowserAsset(
  vm: BrowserVmIdentity,
  role: BrowserAsset,
  expected: BrowserLaunch['assets'][BrowserAsset],
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  return fetchVerifiedBrowserBytes(
    `${relative(browserVmApiPath(vm))}/assets/${role}`,
    expected,
    signal,
  );
}

export function fetchDynamicBrowserAsset(
  vm: BrowserVmIdentity,
  role: DynamicBrowserAsset,
  expected: { size: number; sha256: string },
  signal: AbortSignal,
) {
  return fetchVerifiedBrowserBytes(
    `${relative(browserVmApiPath(vm))}/runtime-assets/${role}`,
    expected,
    signal,
  );
}

export function fetchConstructionBrowserAsset(
  vm: BrowserVmIdentity,
  asset: { firmwareUse: string } | 'disk',
  expected: { size: number; sha256: string },
  signal: AbortSignal,
) {
  const path = asset === 'disk' ? asset : `firmware/${encodeURIComponent(asset.firmwareUse)}`;
  return fetchVerifiedBrowserBytes(
    `${relative(browserVmApiPath(vm))}/construction-assets/${path}`,
    expected,
    signal,
  );
}

export function browserSoftwareWorkbenchList(
  vm: BrowserVmIdentity,
  filters: Pick<BrowserSoftwareQuery, 'q' | 'parentId' | 'sort' | 'format' | 'offset' | 'limit'>,
  signal?: AbortSignal,
) {
  return requestJson(
    `${relative(browserVmApiPath(vm))}/library${queryString({ ...filters })}`,
    browserSoftwareWorkbenchPageSchema,
    { signal },
  );
}

export function fetchWorkbenchLibraryDisk(
  vm: BrowserVmIdentity,
  imageId: string,
  expected: { size: number; sha256: string },
  signal: AbortSignal,
) {
  return fetchVerifiedBrowserBytes(
    `${relative(browserVmApiPath(vm))}/library/${encodeURIComponent(imageId)}`,
    expected,
    signal,
  );
}

export async function fetchWorkbenchOpticalBlock(
  vm: BrowserVmIdentity,
  image: { id: string; size: number; sha256: string },
  offset: number,
  length: number,
  signal: AbortSignal,
) {
  if (!validBrowserOpticalRead(image.size, offset, length))
    throw new Error('Invalid optical block range');
  const last = offset + length - 1;
  const etag = `"${image.sha256}"`;
  const response = await send(
    `${relative(browserVmApiPath(vm))}/library/${encodeURIComponent(image.id)}/optical`,
    { signal, headers: { range: `bytes=${offset}-${last}`, 'if-match': etag } },
  );
  if (
    response.status !== 206 ||
    !response.body ||
    response.headers.get('content-range') !== `bytes ${offset}-${last}/${image.size}` ||
    response.headers.get('etag') !== etag ||
    response.headers.get('content-length') !== String(length)
  ) {
    await response.body?.cancel();
    throw new ApiRequestError(
      502,
      'browser_asset_invalid',
      'The optical block identity did not match',
    );
  }
  return readExactBrowserBytes(response.body, length);
}
export function browserSoftwareAdminList(filters: BrowserSoftwareQuery, signal?: AbortSignal) {
  return requestJson(
    `/browser/software${queryString({ ...filters })}`,
    browserSoftwareAdminPageSchema,
    { signal },
  );
}

const firmwareLibraryPath = '/admin/firmware-library';

export function listLibraryFirmware(
  filters: import('zod').input<typeof firmwareListQuery>,
  signal?: AbortSignal,
) {
  return requestJson(`${firmwareLibraryPath}${queryString({ ...filters })}`, firmwareListResult, {
    signal,
  });
}

export function getLibraryFirmware(id: string, signal?: AbortSignal) {
  return requestJson(`${firmwareLibraryPath}/${encodeURIComponent(id)}`, firmwareDetail, {
    signal,
  });
}

export function inspectLibraryFirmware(
  body: import('zod').input<typeof firmwareUploadSchema>,
  signal?: AbortSignal,
) {
  return requestJson(`${firmwareLibraryPath}/inspect`, firmwareInspection, {
    method: 'POST',
    body,
    signal,
  });
}

export function importLibraryFirmware(
  body: import('zod').input<typeof firmwareCommitSchema>,
  signal?: AbortSignal,
) {
  return requestJson(`${firmwareLibraryPath}/import`, firmwareDetail, {
    method: 'POST',
    body,
    signal,
  });
}

export function editLibraryFirmware(
  id: string,
  body: import('zod').input<typeof firmwareMetadataUpdate>,
) {
  return requestJson(`${firmwareLibraryPath}/${encodeURIComponent(id)}`, firmwareDetail, {
    method: 'PATCH',
    body,
  });
}

export function scanLibraryFirmware(
  body: import('zod').input<typeof firmwareScanRequest>,
  signal?: AbortSignal,
) {
  return requestJson(`${firmwareLibraryPath}/scan`, firmwareScanResult, {
    method: 'POST',
    body,
    signal,
  });
}

const hardwareConfigurationPath = '/admin/hardware-configuration';

export function hardwareComponentCatalog(signal?: AbortSignal) {
  return requestJson(`${hardwareConfigurationPath}/catalog`, hardwareCatalogResponse, { signal });
}

export function hardwareSystemPresetList(signal?: AbortSignal) {
  return requestJson(`${hardwareConfigurationPath}/system-presets`, hardwareSystemPresets, {
    signal,
  });
}

export function createGeneratedBrowserVm(body: CreateGeneratedBrowserVm) {
  return requestJson(`${hardwareConfigurationPath}/create`, generatedVmCreated, {
    method: 'POST',
    body,
  });
}

function hardwareOf(vm: BrowserVmIdentity) {
  return `${hardwareConfigurationPath}/vms/${encodeURIComponent(vm.emulatorType)}/${encodeURIComponent(vm.vmName)}`;
}

export function getVmHardwareRevision(
  vm: BrowserVmIdentity,
  revision?: number,
  signal?: AbortSignal,
) {
  return requestJson(`${hardwareOf(vm)}/revision${queryString({ revision })}`, vmHardwareRevision, {
    signal,
  });
}

export function listVmHardwareRevisions(
  vm: BrowserVmIdentity,
  before?: number,
  signal?: AbortSignal,
) {
  return requestJson(`${hardwareOf(vm)}/revisions${queryString({ before })}`, vmHardwareHistory, {
    signal,
  });
}

export function applyVmHardwareRevision(vm: BrowserVmIdentity, body: CommitVmHardware) {
  return requestJson(`${hardwareOf(vm)}/revision`, hardwareRevisionCommitted, {
    body,
    method: 'POST',
  });
}

export async function maintainVmHardwareLease(
  vm: BrowserVmIdentity,
  revision: number | null,
  token: string,
  epoch: number,
  method: 'PUT' | 'DELETE',
  signal?: AbortSignal,
) {
  await send(`${relative(browserVmApiPath(vm))}/hardware-lease`, {
    method,
    signal,
    body: { revision, token, epoch },
  });
}

export function listHardwareUserPresetRevisions(id: string, before?: number, signal?: AbortSignal) {
  return requestJson(
    `${hardwareConfigurationPath}/user-presets/${encodeURIComponent(id)}/revisions${queryString({ before })}`,
    hardwarePresetRevisions,
    { signal },
  );
}

export function previewHardwareConfiguration(
  body: import('zod').input<typeof hardwareIntent>,
  signal?: AbortSignal,
) {
  return requestJson(`${hardwareConfigurationPath}/preview`, hardwarePreview, {
    method: 'POST',
    body,
    signal,
  });
}

export function hardwareFirmwareChoicesForRoute(
  recipeId: string,
  revision: number,
  route: string,
  signal?: AbortSignal,
) {
  return requestJson(
    `${hardwareConfigurationPath}/firmware-associations${queryString({ recipeId, revision, route })}`,
    hardwareFirmwareChoices,
    { signal },
  );
}

export function associateHardwareFirmware(
  body: import('zod').input<typeof hardwareFirmwareApproval>,
) {
  return requestJson(
    `${hardwareConfigurationPath}/firmware-associations`,
    hardwareFirmwareApproval,
    { method: 'POST', body },
  );
}

export function listHardwareUserPresets(after?: string, signal?: AbortSignal) {
  return requestJson(
    `${hardwareConfigurationPath}/user-presets${queryString({ after })}`,
    hardwarePresetList,
    { signal },
  );
}

export function getHardwareUserPreset(id: string, revision?: number, signal?: AbortSignal) {
  return requestJson(
    `${hardwareConfigurationPath}/user-presets/${encodeURIComponent(id)}${queryString({ revision })}`,
    hardwarePresetDetail,
    { signal },
  );
}

export function saveHardwareUserPreset(body: import('zod').input<typeof hardwarePresetInput>) {
  return requestJson(`${hardwareConfigurationPath}/user-presets`, hardwarePresetDetail, {
    method: 'POST',
    body,
  });
}

export function reviseHardwareUserPreset(
  id: string,
  body: import('zod').input<typeof hardwarePresetRevisionInput>,
) {
  return requestJson(
    `${hardwareConfigurationPath}/user-presets/${encodeURIComponent(id)}/revisions`,
    hardwarePresetDetail,
    { method: 'POST', body },
  );
}

export async function uploadBrowserOpticalImage(
  set: { id: string; revision: number },
  file: File,
  provenance: string,
  signal: AbortSignal,
  progress: (bytes: number) => void,
) {
  const { id } = await requestJson(
    `/browser/software/sets/${encodeURIComponent(set.id)}/optical-uploads`,
    browserOpticalUploadIdSchema,
    {
      method: 'POST',
      signal,
      body: browserOpticalUploadSchema.parse({
        filename: file.name,
        size: file.size,
        revision: set.revision,
        ...(provenance.trim() && { provenance: provenance.trim() }),
      }),
    },
  );
  const url = `/browser/software/optical-uploads/${encodeURIComponent(id)}`;
  let committed = false;
  try {
    for (let offset = 0; offset < file.size;) {
      const end = Math.min(file.size, offset + BROWSER_OPTICAL_UPLOAD_CHUNK_BYTES);
      const response = await send(`${url}?offset=${offset}`, {
        method: 'PUT',
        bytes: file.slice(offset, end),
        signal,
      });
      if (response.status !== (end === file.size ? 201 : 204))
        throw new ApiRequestError(
          502,
          'optical_upload_invalid',
          'Unexpected optical upload response',
        );
      offset = end;
      committed = offset === file.size;
      progress(offset);
    }
  } finally {
    if (!committed) {
      try {
        await send(url, { method: 'DELETE', signal: AbortSignal.timeout(3000) });
      } catch {
        // The server expires abandoned staging files; preserve the primary upload error.
      }
    }
  }
}
export function saveBrowserSoftwareRecord(body: SaveBrowserSoftwareRecord) {
  return requestJson('/browser/software/records', browserSoftwareRecordSchema, {
    method: 'POST',
    body,
  });
}

export async function deleteBrowserSoftwareRecord(
  kind: BrowserSoftwareKind,
  id: string,
  revision: number,
  physical = false,
) {
  await send(
    `/browser/software/records/${kind}/${encodeURIComponent(id)}${queryString({ revision, ...(physical ? { physical: 'true' } : {}) })}`,
    {
      method: 'DELETE',
    },
  );
}

export function browserSoftwareOverview(signal?: AbortSignal) {
  return requestJson('/browser/software/overview', browserSoftwareOverviewSchema, { signal });
}

export function startBrowserSoftwareScan(verify: boolean) {
  return requestJson('/browser/software/scans', browserSoftwareScanReportSchema, {
    method: 'POST',
    body: { verify },
  });
}

export function saveBrowserSoftwareScanSettings(body: BrowserSoftwareScanSettings) {
  return requestJson('/browser/software/settings', browserSoftwareScanSettingsSchema, {
    method: 'PUT',
    body,
  });
}

export function createBrowserSoftwareCollection(
  body: NonNullable<BrowserSoftwareImport['collection']>,
) {
  return requestJson('/browser/software/collections', browserSoftwareRecordSchema, {
    method: 'POST',
    body,
  });
}

export function reconcileBrowserSoftwareImage(
  id: string,
  revision: number,
  replacementId?: string,
) {
  return requestJson(
    `/browser/software/images/${encodeURIComponent(id)}/reconcile`,
    browserSoftwareRecordSchema,
    {
      method: 'POST',
      body: { revision, ...(replacementId ? { replacementId } : {}) },
    },
  );
}

export function importBrowserSoftware(body: BrowserSoftwareImport) {
  return requestJson('/browser/software/import', browserSoftwareImportResultSchema, {
    method: 'POST',
    body,
  });
}

export function saveBrowserSoftwareSetItems(setId: string, body: SaveBrowserSoftwareSetItems) {
  return requestJson(
    `/browser/software/sets/${encodeURIComponent(setId)}/items`,
    browserSoftwareRecordSchema,
    { method: 'PUT', body },
  );
}

const hardwarePath = '/admin/browser-library/hardware';
const qualificationPath = `${hardwarePath}/construction-qualification/batch`;

export function dryRunConstructionQualification(evidence: ConstructionQualificationBatch) {
  return requestJson(`${qualificationPath}/dry-run`, constructionQualificationReportSchema, {
    method: 'POST',
    body: evidence,
  });
}

export function publishConstructionQualification(
  evidence: ConstructionQualificationBatch,
  report: ConstructionQualificationReport,
) {
  return requestJson(`${qualificationPath}/publish`, constructionQualificationReportSchema, {
    method: 'POST',
    body: {
      evidence,
      approveSha256: report.packageSha256,
      revisionImpactSha256: report.revisionImpactSha256,
    },
  });
}
type HardwareQuery = { q?: string; offset?: number; limit?: number; retired?: 'true' | 'false' };
type HardwareProfileQuery = Omit<HardwareQuery, 'retired'> & {
  family?: string;
  state?: string;
  qualification?: string;
  sort?: 'family' | 'title' | 'recent';
};
export function browserHardwareProfiles(filters: HardwareProfileQuery, signal?: AbortSignal) {
  return requestJson(
    `${hardwarePath}/profiles${queryString(filters)}`,
    browserHardwareProfilesSchema,
    { signal },
  );
}
export function browserHardwareProfile(id: string, signal?: AbortSignal) {
  return requestJson(
    `${hardwarePath}/profiles/${encodeURIComponent(id)}`,
    browserHardwareProfileDetailSchema,
    { signal },
  );
}

export async function reviewBrowserHardwareQualification(
  profileId: string,
  tupleId: string,
  body: BrowserHardwareQualificationReview,
) {
  await send(
    `/admin/browser-library/hardware/profiles/${encodeURIComponent(profileId)}/tuples/${encodeURIComponent(tupleId)}/qualification`,
    { method: 'POST', body },
  );
}
export async function reviewBrowserConstructionQualification(
  profileId: string,
  revision: number,
  tupleId: string,
  body: BrowserHardwareQualificationReview & {
    definitionDigest: string;
    archiveSha256: string;
    profileSha256: string;
  },
) {
  await send(
    `${hardwarePath}/profiles/${encodeURIComponent(profileId)}/revisions/${revision}/tuples/${encodeURIComponent(tupleId)}/construction-qualification`,
    { method: 'POST', body },
  );
}
export function browserFirmwareAssets(filters: HardwareQuery, signal?: AbortSignal) {
  return requestJson(
    `${hardwarePath}/firmware${queryString(filters)}`,
    browserFirmwareAssetsSchema,
    { signal },
  );
}
export function browserFirmwareAsset(id: string, signal?: AbortSignal) {
  return requestJson(
    `${hardwarePath}/firmware/${encodeURIComponent(id)}`,
    browserFirmwareAssetDetailSchema,
    { signal },
  );
}
export function browserDiskTemplates(filters: HardwareQuery, signal?: AbortSignal) {
  return requestJson(
    `${hardwarePath}/disk-templates${queryString(filters)}`,
    browserDiskTemplatesSchema,
    { signal },
  );
}
export function browserDiskTemplate(id: string, signal?: AbortSignal) {
  return requestJson(
    `${hardwarePath}/disk-templates/${encodeURIComponent(id)}`,
    browserDiskTemplateDetailSchema,
    { signal },
  );
}
export function createBrowserHardwareDraft(id: string, body: BrowserHardwareDraft) {
  return requestJson(
    `${hardwarePath}/profiles/${encodeURIComponent(id)}/revisions`,
    browserHardwareDraftAcceptedSchema,
    {
      method: 'POST',
      body,
    },
  );
}
export async function createBrowserHardwareConfiguration(
  id: string,
  body: BrowserHardwareConfiguration,
) {
  await send(`${hardwarePath}/profiles/${encodeURIComponent(id)}/configuration-drafts`, {
    method: 'POST',
    body,
  });
}
export async function updateBrowserHardwareDraft(
  id: string,
  revision: number,
  body: BrowserHardwareDraft,
) {
  await send(`${hardwarePath}/profiles/${encodeURIComponent(id)}/revisions/${revision}`, {
    method: 'PATCH',
    body,
  });
}
export async function changeBrowserHardwareRevision(
  id: string,
  revision: number,
  action: 'publish' | 'retire',
) {
  await send(`${hardwarePath}/profiles/${encodeURIComponent(id)}/revisions/${revision}/${action}`, {
    method: 'POST',
  });
}
export async function changeBrowserHardwareAvailability(
  kind: 'firmware' | 'disk-templates',
  id: string,
  retired: boolean,
) {
  await send(`${hardwarePath}/${kind}/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: { retired },
  });
}

export async function uploadBrowserScreenshot(
  vm: BrowserVmIdentity,
  png: Blob,
  signal: AbortSignal,
) {
  if (png.type !== 'image/png' || png.size < 1 || png.size > BROWSER_SCREENSHOT_MAX_BYTES) {
    throw new ApiRequestError(422, 'invalid_image', 'The Workbench capture is not a supported PNG');
  }
  const sha256 = await browserDigest(await png.arrayBuffer());
  return requestJson(
    `${relative(browserVmApiPath(vm))}/screenshots?sha256=${sha256}`,
    mediaUploadResponseSchema,
    { method: 'POST', bytes: png, signal },
  );
}

// Administration

export function fetchAdminSummary(signal?: AbortSignal): Promise<AdminSummaryResponse> {
  return requestJson('/admin/summary', adminSummaryResponseSchema, { signal });
}

export function fetchAdminCatalog(
  filters: CatalogFilters & { visibility?: VmVisibility | undefined },
  signal?: AbortSignal,
): Promise<AdminCatalogResponse> {
  return requestJson(`/admin/vms${queryString({ ...filters })}`, adminCatalogResponseSchema, {
    signal,
  });
}

export function fetchAdminVm(vm: VmIdentity, signal?: AbortSignal): Promise<AdminVmDetail> {
  return requestJson(relative(adminVmApiPath(vm)), adminVmDetailSchema, { signal });
}

export function updateVmMetadata(
  vm: VmIdentity,
  changes: UpdateVmMetadataRequest,
): Promise<AdminVmDetail> {
  return requestJson(relative(adminVmApiPath(vm)), adminVmDetailSchema, {
    method: 'PATCH',
    body: changes,
  });
}

export function updateVmVisibility(
  vm: VmIdentity,
  visibility: VmVisibility,
): Promise<AdminVmDetail> {
  return requestJson(`${relative(adminVmApiPath(vm))}/visibility`, adminVmDetailSchema, {
    method: 'PUT',
    body: { visibility },
  });
}

export function fetchVmMedia(
  vm: VmIdentity,
  signal?: AbortSignal,
): Promise<AdminMediaListResponse> {
  return requestJson(`${relative(adminVmApiPath(vm))}/media`, adminMediaListResponseSchema, {
    signal,
  });
}

export function fetchVmMediaSync(
  vm: VmIdentity,
  signal: AbortSignal,
): Promise<AdminMediaSyncResponse> {
  return requestJson(`${relative(adminVmApiPath(vm))}/media-sync`, adminMediaSyncResponseSchema, {
    signal,
  });
}

export function selectMainMedia(vm: VmIdentity, mediaId: string): Promise<AdminMediaListResponse> {
  return requestJson(`${relative(adminVmApiPath(vm))}/main-media`, adminMediaListResponseSchema, {
    method: 'PUT',
    body: { mediaId },
  });
}

export function clearMainMedia(vm: VmIdentity): Promise<AdminMediaListResponse> {
  return requestJson(`${relative(adminVmApiPath(vm))}/main-media`, adminMediaListResponseSchema, {
    method: 'DELETE',
  });
}

/** Saves a VM's screenshot order, first to last. Refused with 409 when the screenshots changed meanwhile. */
export function reorderMedia(
  vm: VmIdentity,
  mediaIds: readonly string[],
): Promise<AdminMediaListResponse> {
  return requestJson(`${relative(adminVmApiPath(vm))}/media-order`, adminMediaListResponseSchema, {
    method: 'PUT',
    body: { mediaIds },
  });
}

/** Something tags are assigned to. Each kind's tags are its own: nothing is inherited. */
export type TagTarget =
  | { kind: 'vm'; vm: VmIdentity }
  | { kind: 'media'; vm: VmIdentity; mediaId: string }
  | { kind: 'version'; vm: VmIdentity; versionId: string };

function tagTargetPath(target: TagTarget): string {
  const base = relative(adminVmApiPath(target.vm));
  switch (target.kind) {
    case 'vm':
      return `${base}/tags`;
    case 'media':
      return `${base}/media/${target.mediaId}/tags`;
    case 'version':
      return `${base}/versions/${target.versionId}/tags`;
  }
}

export async function searchTags(q: string, signal?: AbortSignal): Promise<Tag[]> {
  const query = new URLSearchParams({ limit: '20' });
  if (q.trim() !== '') query.set('q', q);
  const response = await requestJson(`/admin/tags?${query.toString()}`, tagListResponseSchema, {
    signal,
  });
  return response.tags;
}

/** Creates a tag, or returns the existing one with the same normalized name. */
export function createTag(name: string): Promise<CreateTagResponse> {
  return requestJson('/admin/tags', createTagResponseSchema, { method: 'POST', body: { name } });
}

/** Replaces the target's tags with exactly these, and returns what the server then holds. */
export async function setTags(target: TagTarget, tagIds: readonly string[]): Promise<Tag[]> {
  const response = await requestJson(tagTargetPath(target), entityTagsResponseSchema, {
    method: 'PUT',
    body: { tagIds },
  });
  return response.tags;
}

export function deleteMedia(vm: VmIdentity, mediaId: string): Promise<AdminMediaListResponse> {
  return requestJson(
    `${relative(adminVmApiPath(vm))}/media/${mediaId}`,
    adminMediaListResponseSchema,
    {
      method: 'DELETE',
    },
  );
}

// Agents

export function fetchAgents(signal?: AbortSignal): Promise<AgentListResponse> {
  return requestJson('/admin/agents', agentListResponseSchema, { signal });
}

export function fetchAgent(agentId: string, signal?: AbortSignal): Promise<AgentSummary> {
  return requestJson(`/admin/agents/${encodeURIComponent(agentId)}`, agentSummarySchema, {
    signal,
  });
}

export function fetchArchiveCache(agentId: string, signal?: AbortSignal) {
  return requestJson(
    `/admin/agents/${encodeURIComponent(agentId)}/archive-cache`,
    agentArchiveCacheSchema,
    { signal },
  );
}

export function refreshArchiveCache(agentId: string) {
  return requestJson(
    `/admin/agents/${encodeURIComponent(agentId)}/archive-cache`,
    agentArchiveCacheSchema,
    { method: 'POST' },
  );
}

export function revokeAgent(agentId: string): Promise<AgentSummary> {
  return requestJson(`/admin/agents/${encodeURIComponent(agentId)}/revoke`, agentSummarySchema, {
    method: 'POST',
  });
}

export function fetchPendingPairingRequests(
  signal?: AbortSignal,
): Promise<PairingRequestListResponse> {
  return requestJson('/admin/agent-pairing/requests', pairingRequestListResponseSchema, { signal });
}

export function fetchPairingRequest(
  requestId: string,
  signal?: AbortSignal,
): Promise<PairingRequestReview> {
  return requestJson(`/admin/agent-pairing/requests/${requestId}`, pairingRequestReviewSchema, {
    signal,
  });
}

export function lookUpPairing(code: string): Promise<PairingRequestReview> {
  return requestJson('/admin/agent-pairing/lookup', pairingRequestReviewSchema, {
    method: 'POST',
    body: { code },
  });
}

export function approvePairing(requestId: string, code: string): Promise<PairingRequestReview> {
  return requestJson(
    `/admin/agent-pairing/requests/${requestId}/approve`,
    pairingRequestReviewSchema,
    { method: 'POST', body: { code } },
  );
}

export function rejectPairing(requestId: string): Promise<PairingRequestReview> {
  return requestJson(
    `/admin/agent-pairing/requests/${requestId}/reject`,
    pairingRequestReviewSchema,
    { method: 'POST' },
  );
}

export function fetchDiscovery(
  agentId: string,
  signal?: AbortSignal,
): Promise<DiscoveryStateResponse> {
  return requestJson(
    `/admin/agents/${encodeURIComponent(agentId)}/discovery`,
    discoveryStateResponseSchema,
    { signal },
  );
}

export function startDiscovery(agentId: string): Promise<DiscoveryOperation> {
  return requestJson(
    `/admin/agents/${encodeURIComponent(agentId)}/discovery`,
    discoveryOperationSchema,
    { method: 'POST' },
  );
}

// Registration and repositories. Nothing here ever carries archive bytes, a path or a key.

/** What a page can ask the registration listing for. Values travel as the query string carries them. */
export interface RegistrationListFilters {
  view?: RegistrationListView | undefined;
  agentId?: string | undefined;
  emulatorType?: EmulatorType | undefined;
  vmName?: string | undefined;
  q?: string | undefined;
  mode?: RegistrationMode | undefined;
  states?: readonly RegistrationState[] | undefined;
  createdFrom?: string | undefined;
  createdBefore?: string | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
}

export function fetchRegistrations(
  filters: RegistrationListFilters,
  signal?: AbortSignal,
): Promise<RegistrationListResponse> {
  const { states, ...rest } = filters;
  return requestJson(
    `/admin/registrations${queryString({ ...rest, state: states?.join(',') })}`,
    registrationListResponseSchema,
    { signal },
  );
}

export function acknowledgeRegistration(operationId: string): Promise<RegistrationOperation> {
  return requestJson(
    `/admin/registrations/${encodeURIComponent(operationId)}/acknowledge`,
    registrationOperationSchema,
    { method: 'POST' },
  );
}

export function startRegistration(
  request: CreateRegistrationRequest,
): Promise<RegistrationOperation> {
  return requestJson('/admin/registrations', registrationOperationSchema, {
    method: 'POST',
    body: request,
  });
}

export function cancelRegistration(operationId: string): Promise<RegistrationOperation> {
  return requestJson(
    `/admin/registrations/${encodeURIComponent(operationId)}/cancel`,
    registrationOperationSchema,
    { method: 'POST' },
  );
}

export function retryRegistrationCleanup(operationId: string): Promise<RegistrationOperation> {
  return requestJson(
    `/admin/registrations/${encodeURIComponent(operationId)}/retry-cleanup`,
    registrationOperationSchema,
    { method: 'POST' },
  );
}

export function reconcileRegistration(operationId: string): Promise<RegistrationOperation> {
  return requestJson(
    `/admin/registrations/${encodeURIComponent(operationId)}/reconcile`,
    registrationOperationSchema,
    { method: 'POST' },
  );
}

export function fetchRepositories(signal?: AbortSignal): Promise<RepositoryListResponse> {
  return requestJson('/admin/repositories', repositoryListResponseSchema, { signal });
}

export function createRepository(request: SaveRepositoryRequest): Promise<RepositorySummary> {
  return requestJson('/admin/repositories', repositorySummarySchema, {
    method: 'POST',
    body: request,
  });
}

export function updateRepository(
  repositoryId: string,
  request: SaveRepositoryRequest,
): Promise<RepositorySummary> {
  return requestJson(
    `/admin/repositories/${encodeURIComponent(repositoryId)}`,
    repositorySummarySchema,
    { method: 'PUT', body: request },
  );
}

const repositoryAgentPath = (repositoryId: string, agentId: string) =>
  `/admin/repositories/${encodeURIComponent(repositoryId)}/agents/${encodeURIComponent(agentId)}`;

export function associateRepositoryAgent(
  repositoryId: string,
  agentId: string,
): Promise<RepositorySummary> {
  return requestJson(repositoryAgentPath(repositoryId, agentId), repositorySummarySchema, {
    method: 'PUT',
  });
}

export function dissociateRepositoryAgent(
  repositoryId: string,
  agentId: string,
): Promise<RepositorySummary> {
  return requestJson(repositoryAgentPath(repositoryId, agentId), repositorySummarySchema, {
    method: 'DELETE',
  });
}

export function checkRepository(repositoryId: string, agentId: string): Promise<RepositorySummary> {
  return requestJson(
    `${repositoryAgentPath(repositoryId, agentId)}/health-check`,
    repositorySummarySchema,
    { method: 'POST' },
  );
}

/**
 * The server's own connection to a repository, checked step by step (decision 0055). The result names no key and no
 * server path.
 */
export function testServerConnection(repositoryId: string): Promise<ServerConnectionTest> {
  return requestJson(
    `/admin/repositories/${encodeURIComponent(repositoryId)}/server-test`,
    serverConnectionTestSchema,
    { method: 'POST' },
  );
}

// View Archive Contents (decision 0055). Read-only, over the server's own repository connection.

const archivePath = (vm: VmIdentity, versionId: string) =>
  `${relative(adminVmApiPath(vm))}/versions/${encodeURIComponent(versionId)}/archive`;

export function fetchArchiveSummary(
  vm: VmIdentity,
  versionId: string,
  signal?: AbortSignal,
): Promise<ArchiveSummary> {
  return requestJson(archivePath(vm, versionId), archiveSummarySchema, { signal });
}

export function fetchArchiveEntries(
  vm: VmIdentity,
  versionId: string,
  query: { view: ArchiveView; path?: string; q?: string; offset?: number; limit?: number },
  signal?: AbortSignal,
): Promise<ArchiveListingResponse> {
  const params = new URLSearchParams({ view: query.view });
  if (query.q) params.set('q', query.q);
  else if (query.path) params.set('path', query.path);
  if (query.offset) params.set('offset', String(query.offset));
  if (query.limit) params.set('limit', String(query.limit));
  return requestJson(
    `${archivePath(vm, versionId)}/entries?${params.toString()}`,
    archiveListingResponseSchema,
    { signal },
  );
}

// Archive Explorer (decision 0056): one file, through the server. Bytes come back as bytes, never as a page.

export interface ArchiveFileRef {
  view: ArchiveView;
  path: string;
}

const fileQuery = (file: ArchiveFileRef, extra: Record<string, string> = {}) =>
  new URLSearchParams({ view: file.view, path: file.path, ...extra }).toString();

export function fetchArchiveEntry(
  vm: VmIdentity,
  versionId: string,
  file: ArchiveFileRef,
  signal?: AbortSignal,
): Promise<ArchiveEntryDetails> {
  return requestJson(
    `${archivePath(vm, versionId)}/entry?${fileQuery(file)}`,
    archiveEntryDetailsSchema,
    { signal },
  );
}

export interface ArchivePreviewBytes {
  bytes: Uint8Array;
  contentType: string;
  offset: number;
  totalBytes: number;
  truncated: boolean;
  integrity: 'verified' | 'complete' | 'partial';
  image: { format: string; width: number; height: number; converted: boolean } | null;
}

export async function fetchArchivePreview(
  vm: VmIdentity,
  versionId: string,
  file: ArchiveFileRef,
  kind: ArchivePreviewKind,
  options: { offset?: number; signal?: AbortSignal } = {},
): Promise<ArchivePreviewBytes> {
  const extra: Record<string, string> = { kind };
  if (options.offset) extra.offset = String(options.offset);
  return readPreview(
    `${archivePath(vm, versionId)}/entry/preview?${fileQuery(file, extra)}`,
    options.signal,
  );
}

/** A preview response: its bytes, and what its headers say about them. */
async function readPreview(path: string, signal?: AbortSignal): Promise<ArchivePreviewBytes> {
  const response = await send(path, { signal });
  const header = (name: string) => response.headers.get(name);
  const number = (name: string) => Number(header(name) ?? 0);
  const integrity = header(ARCHIVE_PREVIEW_HEADERS.integrity);
  const format = header(ARCHIVE_PREVIEW_HEADERS.format);
  return {
    bytes: new Uint8Array(await response.arrayBuffer()),
    contentType: header('content-type') ?? 'application/octet-stream',
    offset: number(ARCHIVE_PREVIEW_HEADERS.offset),
    totalBytes: number(ARCHIVE_PREVIEW_HEADERS.total),
    truncated: header(ARCHIVE_PREVIEW_HEADERS.truncated) === 'true',
    integrity: integrity === 'verified' || integrity === 'complete' ? integrity : 'partial',
    image: format
      ? {
          format,
          width: number(ARCHIVE_PREVIEW_HEADERS.width),
          height: number(ARCHIVE_PREVIEW_HEADERS.height),
          converted: header(ARCHIVE_PREVIEW_HEADERS.converted) === 'true',
        }
      : null,
  };
}

/**
 * One file, as a Blob, read to its end. The server holds back the file's last bytes until it has verified the whole
 * file, so a download that fails its check ends early, and this rejects instead of returning a partial file.
 */
export async function downloadArchiveFile(
  vm: VmIdentity,
  versionId: string,
  file: ArchiveFileRef,
  options: { signal?: AbortSignal; onProgress?: (received: number, total: number) => void } = {},
): Promise<Blob> {
  return readDownload(`${archivePath(vm, versionId)}/entry/download?${fileQuery(file)}`, options);
}

async function readDownload(
  path: string,
  options: { signal?: AbortSignal; onProgress?: (received: number, total: number) => void },
): Promise<Blob> {
  const response = await send(path, { signal: options.signal });
  const total = Number(response.headers.get('content-length') ?? 0);
  const reader = response.body?.getReader();
  if (!reader) return response.blob();
  const parts: Uint8Array[] = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      received += value.length;
      options.onProgress?.(received, total);
    }
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new ApiRequestError(
      0,
      'download_incomplete',
      'The download stopped before the whole file arrived.',
    );
  }
  if (total > 0 && received !== total) {
    throw new ApiRequestError(
      0,
      'download_incomplete',
      'The download stopped before the whole file arrived.',
    );
  }
  return new Blob(parts as BlobPart[], { type: 'application/octet-stream' });
}

// Disk Image Explorer (decision 0062): inside a disk image file of the archive, by partition id and guest path
// segments the server returned. Never an offset, a sector or a cluster.

export interface GuestFileRef extends ArchiveFileRef {
  partition: string;
  guestPath: string[];
}

const guestQuery = (file: GuestFileRef, extra: Record<string, string> = {}) =>
  fileQuery(file, {
    partition: file.partition,
    guestPath: JSON.stringify(file.guestPath),
    ...extra,
  });

export function fetchDiskSummary(
  vm: VmIdentity,
  versionId: string,
  file: ArchiveFileRef,
  signal?: AbortSignal,
): Promise<DiskSummary> {
  return requestJson(`${archivePath(vm, versionId)}/disk?${fileQuery(file)}`, diskSummarySchema, {
    signal,
  });
}

// Large deflated disk images (decision 0063): how a file would be read as a disk, and preparing its index.

export function fetchDiskAccess(
  vm: VmIdentity,
  versionId: string,
  file: ArchiveFileRef,
  signal?: AbortSignal,
): Promise<DiskAccess> {
  return requestJson(
    `${archivePath(vm, versionId)}/disk/access?${fileQuery(file)}`,
    diskAccessSchema,
    {
      signal,
    },
  );
}

export function startDiskPreparation(
  vm: VmIdentity,
  versionId: string,
  file: ArchiveFileRef,
  signal?: AbortSignal,
): Promise<DiskPreparation> {
  return requestJson(`${archivePath(vm, versionId)}/disk/preparations`, diskPreparationSchema, {
    method: 'POST',
    body: { view: file.view, path: file.path },
    signal,
  });
}

export function fetchDiskPreparation(
  vm: VmIdentity,
  versionId: string,
  preparationId: string,
  signal?: AbortSignal,
): Promise<DiskPreparation> {
  return requestJson(
    `${archivePath(vm, versionId)}/disk/preparations/${encodeURIComponent(preparationId)}`,
    diskPreparationSchema,
    { signal },
  );
}

export function cancelDiskPreparation(
  vm: VmIdentity,
  versionId: string,
  preparationId: string,
): Promise<DiskPreparation> {
  return requestJson(
    `${archivePath(vm, versionId)}/disk/preparations/${encodeURIComponent(preparationId)}`,
    diskPreparationSchema,
    { method: 'DELETE' },
  );
}

export function fetchGuestEntries(
  vm: VmIdentity,
  versionId: string,
  directory: GuestFileRef,
  page: { offset?: number; limit?: number } = {},
  signal?: AbortSignal,
): Promise<GuestListingResponse> {
  const extra: Record<string, string> = {};
  if (page.offset) extra.offset = String(page.offset);
  if (page.limit) extra.limit = String(page.limit);
  return requestJson(
    `${archivePath(vm, versionId)}/disk/entries?${guestQuery(directory, extra)}`,
    guestListingResponseSchema,
    { signal },
  );
}

export function fetchGuestEntry(
  vm: VmIdentity,
  versionId: string,
  file: GuestFileRef,
  signal?: AbortSignal,
): Promise<GuestEntryDetails> {
  return requestJson(
    `${archivePath(vm, versionId)}/disk/entry?${guestQuery(file)}`,
    guestEntryDetailsSchema,
    { signal },
  );
}

export function fetchGuestPreview(
  vm: VmIdentity,
  versionId: string,
  file: GuestFileRef,
  kind: ArchivePreviewKind,
  options: { offset?: number; signal?: AbortSignal } = {},
): Promise<ArchivePreviewBytes> {
  const extra: Record<string, string> = { kind };
  if (options.offset) extra.offset = String(options.offset);
  return readPreview(
    `${archivePath(vm, versionId)}/disk/entry/preview?${guestQuery(file, extra)}`,
    options.signal,
  );
}

/** One guest file, as a Blob, read to its end; a guest filesystem records no checksum to verify it against. */
export function downloadGuestFile(
  vm: VmIdentity,
  versionId: string,
  file: GuestFileRef,
  options: { signal?: AbortSignal; onProgress?: (received: number, total: number) => void } = {},
): Promise<Blob> {
  return readDownload(
    `${archivePath(vm, versionId)}/disk/entry/download?${guestQuery(file)}`,
    options,
  );
}

// Restores

export function fetchRestoreOptions(
  vm: VmIdentity,
  signal?: AbortSignal,
): Promise<RestoreOptionsResponse> {
  return requestJson(
    `${relative(adminVmApiPath(vm))}/restore-options`,
    restoreOptionsResponseSchema,
    { signal },
  );
}

export function fetchRestores(
  filter: { agentId?: string; emulatorType?: EmulatorType; vmName?: string },
  signal?: AbortSignal,
): Promise<RestoreListResponse> {
  return requestJson(`/admin/restores${queryString(filter)}`, restoreListResponseSchema, {
    signal,
  });
}

export function startRestore(request: CreateRestoreRequest): Promise<RestoreOperation> {
  return requestJson('/admin/restores', restoreOperationSchema, {
    method: 'POST',
    body: request,
  });
}

export function cancelRestore(operationId: string): Promise<RestoreOperation> {
  return requestJson(`/admin/restores/${operationId}/cancel`, restoreOperationSchema, {
    method: 'POST',
  });
}

// Running VMs, and verifying local copies

export function fetchExecutionOptions(
  vm: VmIdentity,
  signal?: AbortSignal,
): Promise<ExecutionOptionsResponse> {
  return requestJson(
    `${relative(adminVmApiPath(vm))}/execution-options`,
    executionOptionsResponseSchema,
    { signal },
  );
}

export function fetchVmSessions(
  filter: { agentId?: string; emulatorType?: EmulatorType; vmName?: string; limit?: number },
  signal?: AbortSignal,
): Promise<VmSessionListResponse> {
  return requestJson(`/admin/sessions${queryString(filter)}`, vmSessionListResponseSchema, {
    signal,
  });
}

/** Names an agent, a VM and a mode, and nothing else: the agent builds the command itself. */
export function launchVm(request: LaunchRequest): Promise<VmSession> {
  return requestJson('/admin/sessions', vmSessionSchema, { method: 'POST', body: request });
}

export function stopSession(sessionId: string, request: StopSessionRequest): Promise<VmSession> {
  return requestJson(`/admin/sessions/${sessionId}/stop`, vmSessionSchema, {
    method: 'POST',
    body: request,
  });
}

export function listBox86MediaConfirmations(signal?: AbortSignal) {
  return requestJson('/admin/86box-media-confirmations', mediaConfirmationsSchema, { signal });
}

export async function confirmBox86Media(challengeId: string, proceed: boolean): Promise<void> {
  await send(`/admin/86box-media-confirmations/${encodeURIComponent(challengeId)}`, {
    method: 'POST',
    body: { proceed },
  });
}

export function dismissSession(sessionId: string, confirmVmName: string): Promise<VmSession> {
  return requestJson(`/admin/sessions/${sessionId}/dismiss`, vmSessionSchema, {
    method: 'POST',
    body: { confirmVmName },
  });
}

export function recoverSession(sessionId: string): Promise<VmSession> {
  return requestJson(`/admin/sessions/${sessionId}/recover`, vmSessionSchema, {
    method: 'POST',
    body: {},
  });
}

export function abandonUnverifiedSession(sessionId: string): Promise<VmSession> {
  return requestJson(`/admin/sessions/${sessionId}/abandon-recovery`, vmSessionSchema, {
    method: 'POST',
    body: {},
  });
}

export function abandonUnverifiedDryRun(workspaceId: string): Promise<RemoteSession> {
  return requestJson(
    `/admin/workspaces/${workspaceId}/abandon-unverified-test`,
    remoteSessionSchema,
    {
      method: 'POST',
      body: {},
    },
  );
}

export function migrateDryRunVersion(
  workspaceId: string,
  request: { requestId: string; action: 'change' | 'apply' },
): Promise<RemoteSession> {
  return requestJson(
    `/admin/workspaces/${workspaceId}/migrate-emulator-version`,
    remoteSessionSchema,
    {
      method: 'POST',
      body: request,
    },
  );
}

export function verifyLocalCopy(request: VerifyRequest): Promise<VmVerification> {
  return requestJson('/admin/verifications', vmVerificationSchema, {
    method: 'POST',
    body: request,
  });
}

// Application updates. Administrators only. Nothing here sends a ref, command or repository: the server's
// deployment service decides all of that from its own configuration.

export function fetchApplicationUpdates(signal?: AbortSignal): Promise<ApplicationUpdatesResponse> {
  return requestJson('/admin/system/updates', applicationUpdatesResponseSchema, { signal });
}

export function checkForUpdates(): Promise<ApplicationUpdatesResponse> {
  return requestJson('/admin/system/updates/check', applicationUpdatesResponseSchema, {
    method: 'POST',
  });
}

/** `expectedCommit` is the commit the administrator was shown; the server refuses if the branch moved. */
export function startApplicationUpdate(expectedCommit: string): Promise<UpdateOperation> {
  return requestJson('/admin/system/updates', updateOperationSchema, {
    method: 'POST',
    body: { expectedCommit },
  });
}

export function fetchUpdateOperation(
  operationId: string,
  signal?: AbortSignal,
): Promise<UpdateOperation> {
  return requestJson(`/admin/system/updates/${operationId}`, updateOperationSchema, { signal });
}

export function fetchUpdateLog(operationId: string): Promise<UpdateLogResponse> {
  return requestJson(`/admin/system/updates/${operationId}/log`, updateLogResponseSchema);
}

// Versions, snapshots and Remote Snapshot working copies. Administrators only.

export function fetchVersionTree(
  vm: VmIdentity,
  signal?: AbortSignal,
): Promise<VersionTreeResponse> {
  return requestJson(`${relative(adminVmApiPath(vm))}/versions`, versionTreeResponseSchema, {
    signal,
  });
}

export function fetchArchivedHardware(
  vm: VmIdentity,
  versionId: string,
  release: string,
  signal: AbortSignal,
  refresh = false,
): Promise<ArchivedHardwareResponse> {
  const base = `${relative(adminVmApiPath(vm))}/versions/${encodeURIComponent(versionId)}/hardware`;
  const query = release ? `?${new URLSearchParams({ release })}` : '';
  return requestJson(
    `${base}${refresh ? '/refresh' : ''}${query}`,
    archivedHardwareResponseSchema,
    {
      method: refresh ? 'POST' : 'GET',
      signal,
    },
  );
}

/** The operations that concern a VM's versions (decision 0060). Polled once per VM, by `VmOperationsProvider`. */
export function fetchVmOperations(
  vm: VmIdentity,
  signal?: AbortSignal,
): Promise<VmOperationListResponse> {
  return requestJson(`${relative(adminVmApiPath(vm))}/operations`, vmOperationListResponseSchema, {
    signal,
  });
}

export function createSnapshot(
  vm: VmIdentity,
  request: CreateSnapshotRequest,
): Promise<RegistrationOperation> {
  return requestJson(`${relative(adminVmApiPath(vm))}/snapshots`, registrationOperationSchema, {
    method: 'POST',
    body: request,
  });
}

export function fetchRegistration(
  operationId: string,
  signal?: AbortSignal,
): Promise<RegistrationOperation> {
  return requestJson(`/admin/registrations/${operationId}`, registrationOperationSchema, {
    signal,
  });
}

export function fetchWorkspaces(
  vm: VmIdentity,
  signal?: AbortSignal,
): Promise<RemoteSessionListResponse> {
  return requestJson(
    `${relative(adminVmApiPath(vm))}/workspaces`,
    remoteSessionListResponseSchema,
    { signal },
  );
}

/** Starts a remote session: a temporary copy of one version, run, then removed or published. */
export function createWorkspace(
  vm: VmIdentity,
  request: CreateWorkspaceRequest,
): Promise<RemoteSession> {
  return requestJson(`${relative(adminVmApiPath(vm))}/workspaces`, remoteSessionSchema, {
    method: 'POST',
    body: request,
  });
}

export function startDryRun(
  vm: VmIdentity,
  request: import('@emucat/contracts').CreateDryRunRequest,
): Promise<RemoteSession> {
  return requestJson(`${relative(adminVmApiPath(vm))}/dry-runs`, remoteSessionSchema, {
    method: 'POST',
    body: request,
  });
}

export function cloneDryRunWorkspace(
  workspaceId: string,
  request: import('@emucat/contracts').CloneDryRunOriginalRequest,
  tested: boolean,
): Promise<RemoteSession> {
  return requestJson(
    `/admin/workspaces/${workspaceId}/${tested ? 'clone-tested' : 'clone-original'}`,
    remoteSessionSchema,
    {
      method: 'POST',
      body: request,
    },
  );
}

export function launchWorkspace(workspaceId: string, requestId: string): Promise<VmSession> {
  return requestJson(`/admin/workspaces/${workspaceId}/launch`, vmSessionSchema, {
    method: 'POST',
    body: { requestId },
  });
}

export function preserveWorkspace(
  workspaceId: string,
  requestId: string,
): Promise<RegistrationOperation> {
  return requestJson(`/admin/workspaces/${workspaceId}/snapshot`, registrationOperationSchema, {
    method: 'POST',
    body: { requestId },
  });
}

/** Discards a working copy, or abandons a Remote Snapshot that was not published. */
export function discardWorkspace(
  workspaceId: string,
  confirmVmName: string | undefined,
): Promise<RemoteSession> {
  return requestJson(`/admin/workspaces/${workspaceId}/discard`, remoteSessionSchema, {
    method: 'POST',
    body: confirmVmName === undefined ? {} : { confirmVmName },
  });
}

/** Retries a failed Remote Snapshot publication. Nothing is published twice. */
export function retryPublication(workspaceId: string): Promise<RemoteSession> {
  return requestJson(`/admin/workspaces/${workspaceId}/retry-publication`, remoteSessionSchema, {
    method: 'POST',
    body: {},
  });
}

/** Asks one agent to remove its persistent copy of a VM (decision 0041). Nothing else is touched. */
export function removeLocalCopy(request: CreateLocalCopyRemovalRequest): Promise<LocalCopyRemoval> {
  return requestJson('/admin/local-copy-removals', localCopyRemovalSchema, {
    method: 'POST',
    body: request,
  });
}

export function fetchLocalCopyRemovals(
  filter: { agentId?: string; emulatorType?: EmulatorType; vmName?: string },
  signal?: AbortSignal,
): Promise<LocalCopyRemovalListResponse> {
  return requestJson(
    `/admin/local-copy-removals${queryString(filter)}`,
    localCopyRemovalListResponseSchema,
    { signal },
  );
}

export function deleteNativeVm(vm: VmIdentity, requestId: string): Promise<VmDeletionStatus> {
  return requestJson(`${relative(adminVmApiPath(vm))}/deletion`, vmDeletionStatusSchema, {
    method: 'POST',
    body: { requestId },
  });
}

export function fetchVmDeletion(
  id: string,
  signal?: AbortSignal,
  browser = false,
): Promise<VmDeletionStatus> {
  return requestJson(
    `/${browser ? 'browser' : 'admin'}/vm-deletions/${encodeURIComponent(id)}`,
    vmDeletionStatusSchema,
    {
      signal,
    },
  );
}

export function retryVmDeletion(
  id: string,
  agentId?: string,
  browser = false,
): Promise<VmDeletionStatus> {
  return requestJson(
    `/${browser ? 'browser' : 'admin'}/vm-deletions/${encodeURIComponent(id)}/retry`,
    vmDeletionStatusSchema,
    {
      method: 'POST',
      body: agentId ? { agentId } : {},
    },
  );
}

export function retireVmDeletionAgent(
  id: string,
  agentId: string,
  reason: string,
): Promise<VmDeletionStatus> {
  return requestJson(
    `/admin/vm-deletions/${encodeURIComponent(id)}/agents/${encodeURIComponent(agentId)}/retire`,
    vmDeletionStatusSchema,
    { method: 'POST', body: { reason } },
  );
}

/** Permanently deletes a leaf snapshot. The confirmation names its immutable ID. */
export function deleteSnapshot(
  vm: VmIdentity,
  versionId: string,
  requestId: string,
): Promise<VersionDeletion> {
  return requestJson(
    `${relative(adminVmApiPath(vm))}/versions/${versionId}/deletion`,
    versionDeletionSchema,
    { method: 'POST', body: { versionId, requestId } },
  );
}

export function retrySnapshotDeletion(vm: VmIdentity, versionId: string): Promise<VersionDeletion> {
  return requestJson(
    `${relative(adminVmApiPath(vm))}/versions/${versionId}/deletion/retry`,
    versionDeletionSchema,
    { method: 'POST' },
  );
}

export function fetchVersionDeletions(
  vm: VmIdentity,
  signal?: AbortSignal,
): Promise<VersionDeletionListResponse> {
  return requestJson(
    `${relative(adminVmApiPath(vm))}/version-deletions`,
    versionDeletionListResponseSchema,
    { signal },
  );
}

/** Edits a version's title and description. Nothing else about the version changes (decision 0048). */
export function updateVersionDetails(
  vm: VmIdentity,
  versionId: string,
  request: UpdateVersionDetailsRequest,
): Promise<VersionDetails> {
  return requestJson(
    `${relative(adminVmApiPath(vm))}/versions/${versionId}`,
    versionDetailsSchema,
    {
      method: 'PATCH',
      body: request,
    },
  );
}

/** What promoting a snapshot to master would keep and remove, and the history it was worked out from. */
export function fetchPromotionPreview(
  vm: VmIdentity,
  versionId: string,
  signal?: AbortSignal,
): Promise<RemasterPreview> {
  return requestJson(
    `${relative(adminVmApiPath(vm))}/versions/${versionId}/promotion`,
    remasterPreviewSchema,
    { signal },
  );
}

export function promoteSnapshot(
  vm: VmIdentity,
  versionId: string,
  request: PromoteSnapshotRequest,
): Promise<RemasterOperation> {
  return requestJson(
    `${relative(adminVmApiPath(vm))}/versions/${versionId}/promotion`,
    remasterOperationSchema,
    { method: 'POST', body: request },
  );
}

/** What replacing the whole history with one agent's local copy would remove. */
export function fetchLocalRemasterPreview(
  vm: VmIdentity,
  agentId: string,
  signal?: AbortSignal,
): Promise<RemasterPreview> {
  return requestJson(
    `${relative(adminVmApiPath(vm))}/remaster/local${queryString({ agentId })}`,
    remasterPreviewSchema,
    { signal },
  );
}

export function remasterFromLocalCopy(
  vm: VmIdentity,
  request: LocalRemasterRequest,
): Promise<RemasterOperation> {
  return requestJson(`${relative(adminVmApiPath(vm))}/remaster/local`, remasterOperationSchema, {
    method: 'POST',
    body: request,
  });
}

export function fetchRemasters(
  vm: VmIdentity,
  signal?: AbortSignal,
): Promise<RemasterListResponse> {
  return requestJson(`${relative(adminVmApiPath(vm))}/remasters`, remasterListResponseSchema, {
    signal,
  });
}

export function fetchRemaster(
  remasterId: string,
  signal?: AbortSignal,
): Promise<RemasterOperation> {
  return requestJson(`/admin/remasters/${remasterId}`, remasterOperationSchema, { signal });
}

export function retryRemasterCleanup(remasterId: string): Promise<RemasterOperation> {
  return requestJson(`/admin/remasters/${remasterId}/cleanup/retry`, remasterOperationSchema, {
    method: 'POST',
  });
}

/** Lets a held remote session go on, once its emulator is known not to run. */
export function resumeWorkspace(
  workspaceId: string,
  confirmVmName: string,
): Promise<RemoteSession> {
  return requestJson(`/admin/workspaces/${workspaceId}/resume`, remoteSessionSchema, {
    method: 'POST',
    body: { confirmVmName },
  });
}

export function fetchCaptureStatus(sessionId: string, signal?: AbortSignal) {
  return requestJson('/admin/sessions/' + sessionId + '/screenshots', captureStatusSchema, {
    signal,
  });
}
export function captureScreenshot(sessionId: string, requestId: string) {
  return requestJson('/admin/sessions/' + sessionId + '/screenshots', captureOperationSchema, {
    method: 'POST',
    body: { requestId },
  });
}
export function retryCapture(sessionId: string, operationId: string) {
  return requestJson(
    '/admin/sessions/' + sessionId + '/screenshots/' + operationId + '/retry',
    captureOperationSchema,
    { method: 'POST', body: {} },
  );
}

// A VirtualBox VM's machine (decision 0046): its link, imports into VirtualBox and deletions from it. A request
// names a machine by its UUID only; its name is only ever typed again, to confirm a deletion.

function virtualBoxPath(vm: VmIdentity): string {
  return `${relative(adminVmApiPath(vm))}/virtualbox`;
}

export function fetchVirtualBoxManagement(
  vm: VmIdentity,
  signal?: AbortSignal,
): Promise<VirtualBoxManagementResponse> {
  return requestJson(virtualBoxPath(vm), virtualBoxManagementResponseSchema, { signal });
}

export function linkVirtualBoxMachine(
  vm: VmIdentity,
  request: VirtualBoxLinkRequest,
): Promise<VirtualBoxOperation> {
  return requestJson(`${virtualBoxPath(vm)}/link`, virtualBoxOperationSchema, {
    method: 'POST',
    body: request,
  });
}

export function unlinkVirtualBoxMachine(
  vm: VmIdentity,
  machineUuid: string,
): Promise<VirtualBoxOperation> {
  return requestJson(`${virtualBoxPath(vm)}/unlink`, virtualBoxOperationSchema, {
    method: 'POST',
    body: { machineUuid },
  });
}

export function importIntoVirtualBox(
  vm: VmIdentity,
  versionId: string,
  request: VirtualBoxImportRequest,
): Promise<VirtualBoxOperation> {
  return requestJson(
    `${relative(adminVmApiPath(vm))}/versions/${encodeURIComponent(versionId)}/virtualbox-import`,
    virtualBoxOperationSchema,
    { method: 'POST', body: request },
  );
}

/** Links the machine an import created, once more. Never repeats the import. */
export function retryVirtualBoxImportLink(
  vm: VmIdentity,
  operationId: string,
): Promise<VirtualBoxOperation> {
  return requestJson(
    `${virtualBoxPath(vm)}/operations/${encodeURIComponent(operationId)}/link`,
    virtualBoxOperationSchema,
    { method: 'POST', body: {} },
  );
}

export function deleteFromVirtualBox(
  vm: VmIdentity,
  request: VirtualBoxDeleteRequest,
): Promise<VirtualBoxOperation> {
  return requestJson(`${virtualBoxPath(vm)}/delete`, virtualBoxOperationSchema, {
    method: 'POST',
    body: request,
  });
}

// Cloning a version into a new VM (decision 0052)

export function fetchCloneOptions(
  vm: VmIdentity,
  versionId: string,
  signal?: AbortSignal,
): Promise<CloneOptionsResponse> {
  return requestJson(
    `${relative(adminVmApiPath(vm))}/versions/${versionId}/clone-options`,
    cloneOptionsResponseSchema,
    { signal },
  );
}

export function cloneVm(
  vm: VmIdentity,
  versionId: string,
  request: CloneVmRequest,
): Promise<RegistrationOperation> {
  return requestJson(
    `${relative(adminVmApiPath(vm))}/versions/${versionId}/clone`,
    registrationOperationSchema,
    { method: 'POST', body: request },
  );
}

// Per-VM Markdown notes (decision 0053)

export function fetchVmNotes(vm: VmIdentity, signal?: AbortSignal): Promise<VmNotes> {
  return requestJson(`${relative(adminVmApiPath(vm))}/notes`, vmNotesSchema, { signal });
}

export function fetchPublicVmNotes(vm: VmIdentity, signal: AbortSignal) {
  return requestJson(
    `/catalog/vms/${vm.emulatorType}/${encodeURIComponent(vm.vmName)}/notes`,
    publicVmNotesSchema,
    { signal },
  );
}

export function updateVmNotesVisibility(
  vm: VmIdentity,
  visibility: 'private' | 'public',
  etag: string,
): Promise<VmNotes> {
  return requestJson(`${relative(adminVmApiPath(vm))}/notes/visibility`, vmNotesSchema, {
    method: 'PUT',
    headers: { 'If-Match': etag },
    body: { visibility },
  });
}

/** Saves the whole document, if the notes are still the ones `etag` names. An empty document removes them. */
export function saveVmNotes(vm: VmIdentity, markdown: string, etag: string): Promise<VmNotes> {
  return requestJson(`${relative(adminVmApiPath(vm))}/notes`, vmNotesSchema, {
    method: 'PUT',
    body: { markdown },
    headers: { 'if-match': etag },
  });
}

export function clearVmNotes(vm: VmIdentity, etag: string): Promise<VmNotes> {
  return requestJson(`${relative(adminVmApiPath(vm))}/notes`, vmNotesSchema, {
    method: 'DELETE',
    headers: { 'if-match': etag },
  });
}
