import {
  canonicalPcx86Json,
  type BrowserVmIdentity,
  type PersistentMedia,
  type PersistentRevision,
  type PersistentSave,
  type PersistentSaveReceipt,
} from '@emucat/contracts';
import {
  ApiRequestError,
  discoverBrowserServerMedia,
  readBrowserServerMedia,
  reconcileBrowserServerMedia,
  saveBrowserServerMedia,
} from '../api';
import { geometryBytes } from './adapter';
import type { LocalDiscovery, LocalMediaRepository } from './local-media';
import { validateRawGeometry } from './personal-media';

export type ServerSource =
  | { state: 'available'; value: PersistentRevision }
  | { state: 'absent'; revision: string | null }
  | { state: 'unavailable'; reason: string };
export type SourceName = 'local' | 'server';
export type SourceSummary =
  | { state: 'available'; revision: string; sha256: string }
  | { state: 'absent'; revision: string | null }
  | { state: 'unavailable'; reason: string };
export type SourcePair = Record<SourceName, SourceSummary>;
export function summarizeSources(local: LocalDiscovery, server: ServerSource): SourcePair {
  return {
    local:
      local.state === 'available'
        ? { state: 'available', revision: local.revision, sha256: local.sha256 }
        : local,
    server:
      server.state === 'available'
        ? { state: 'available', revision: server.value.revision, sha256: server.value.sha256 }
        : server,
  };
}

export function resolveSources({ local, server }: SourcePair) {
  if (local.state === 'absent' && server.state === 'absent') return 'initial';
  if (local.state === 'available' && server.state === 'available')
    return local.sha256 === server.sha256 ? 'local' : 'choose';
  if (local.state === 'available') return server.state === 'absent' ? 'local' : 'choose';
  if (server.state === 'available') return local.state === 'absent' ? 'server' : 'choose';
  return 'blocked';
}

function matchesMedia(actual: PersistentMedia, expected: PersistentMedia) {
  if (actual.kind === 'hard-disk' || expected.kind === 'hard-disk')
    return canonicalPcx86Json(actual) === canonicalPcx86Json(expected);
  return canonicalPcx86Json({ ...actual, label: expected.label }) === canonicalPcx86Json(expected);
}
const reason = (error: unknown) =>
  error instanceof Error ? error.message : 'Server media could not be verified.';

export async function discoverServer(
  vm: BrowserVmIdentity,
  media: PersistentMedia,
  signal: AbortSignal,
): Promise<ServerSource> {
  try {
    const source = await discoverBrowserServerMedia(vm, media, signal);
    if (
      source.state === 'available' &&
      (!matchesMedia(source.value.media, media) || source.value.size !== geometryBytes(media.chs))
    )
      throw new Error('Server media geometry or identity could not be verified.');
    return source;
  } catch (error) {
    return { state: 'unavailable', reason: reason(error) };
  }
}

export async function discoverLocal(
  storage: LocalMediaRepository | undefined,
  media: PersistentMedia,
  signal: AbortSignal,
): Promise<LocalDiscovery> {
  if (!storage) return { state: 'unavailable', reason: 'Local media storage is unavailable.' };
  try {
    const source = await storage.discover(media, signal);
    if (source.state === 'available')
      validateRawGeometry(source.bytes, media.chs, media.kind === 'personal-floppy');
    return source;
  } catch (error) {
    return { state: 'unavailable', reason: reason(error) };
  }
}

export async function acquireServer(
  vm: BrowserVmIdentity,
  source: PersistentRevision,
  signal: AbortSignal,
) {
  const bytes = await readBrowserServerMedia(vm, source, signal);
  validateRawGeometry(bytes, source.media.chs, source.media.kind === 'personal-floppy');
  return bytes;
}

export class ServerSaveError extends Error {
  constructor(
    readonly outcome: 'unknown' | 'conflict' | 'failed',
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

function verifyReceipt(value: PersistentSaveReceipt, save: PersistentSave, size: number) {
  if (
    value.attempt !== save.attempt ||
    value.sha256 !== save.sha256 ||
    value.size !== size ||
    !matchesMedia(value.media, save.media)
  )
    throw new ServerSaveError('unknown', 'The server save receipt could not be verified.');
  return value;
}

export async function publishServer(
  vm: BrowserVmIdentity,
  save: PersistentSave,
  capture: ArrayBuffer,
  signal: AbortSignal,
  retry: boolean,
) {
  const size = capture.byteLength;
  if (retry) {
    try {
      const receipt = await reconcileBrowserServerMedia(vm, save, signal);
      if (receipt.state === 'committed') return verifyReceipt(receipt.value, save, size);
      const current = await discoverServer(vm, save.media, signal);
      if (
        current.state === 'unavailable' ||
        (current.state === 'available' ? current.value.revision : current.revision) !==
          save.expected
      )
        throw new ServerSaveError(
          'unknown',
          'The earlier server save cannot be confirmed. No new write was attempted.',
        );
    } catch (error) {
      if (error instanceof ServerSaveError) throw error;
      throw new ServerSaveError('unknown', 'The earlier server save could not be reconciled.', {
        cause: error,
      });
    }
  }
  try {
    return verifyReceipt(await saveBrowserServerMedia(vm, save, capture, signal), save, size);
  } catch (error) {
    if (error instanceof ServerSaveError) throw error;
    if (retry)
      throw new ServerSaveError('unknown', 'The earlier server save could not be reconciled.', {
        cause: error,
      });
    if (error instanceof ApiRequestError && error.code === 'persistent_revision_conflict') {
      throw new ServerSaveError('conflict', error.message, { cause: error });
    }
    if (
      error instanceof ApiRequestError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.code !== 'unreachable' &&
      error.code !== 'unexpected_response'
    )
      throw new ServerSaveError('failed', error.message, { cause: error });
    if (error instanceof ApiRequestError && error.code === 'persistent_media_no_space')
      throw new ServerSaveError('failed', error.message, { cause: error });
    throw new ServerSaveError(
      'unknown',
      'The server save outcome is unknown. Reconcile this attempt before retrying.',
      { cause: error },
    );
  }
}
