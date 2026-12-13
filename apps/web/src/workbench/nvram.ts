import {
  sameNvramTarget,
  verifyBrowserNvram,
  type BrowserNvram,
  type BrowserNvramReceipt,
  type BrowserNvramRevision,
  type BrowserNvramTarget,
  type BrowserVmIdentity,
} from '@emucat/contracts';
import { discoverBrowserServerNvram } from '../api';
import { LocalNvramInterrupted, type LocalMediaRepository } from './local-media';
import { resolveSources, type SourceName, type SourceSummary } from './server-media';

type Source =
  | { state: 'verified'; current: BrowserNvramRevision | null }
  | { state: 'unavailable'; reason: string; recoveryRevision?: string }
  | { state: 'disabled' };
export type NvramSources = Record<SourceName, Source>;
export type NvramSelection = SourceName | 'initial';
export const nvramDigest = (record: BrowserNvram | null | undefined) => record?.sha256 ?? null;
export const nvramError = (error: unknown) =>
  error instanceof Error ? error.message : 'NVRAM could not be verified.';

export function summarizeNvram(source: Source): SourceSummary {
  if (source.state === 'unavailable') return source;
  if (source.state === 'disabled') return { state: 'absent', revision: null };
  const { current } = source;
  return current?.record
    ? { state: 'available', revision: current.revision, sha256: current.record.sha256 }
    : { state: 'absent', revision: current?.revision ?? null };
}

export function resolveNvram({ local, server }: NvramSources) {
  const a = summarizeNvram(local);
  const b = summarizeNvram(server);
  const reset = (item: SourceSummary) => item.state === 'absent' && !!item.revision;
  if ((reset(a) && b.state === 'available') || (reset(b) && a.state === 'available'))
    return 'choose';
  return resolveSources({ local: a, server: b });
}

export async function discoverNvram(
  vm: BrowserVmIdentity,
  target: BrowserNvramTarget,
  storage: LocalMediaRepository | undefined,
  enabled: boolean,
  signal: AbortSignal,
  selected: SourceName,
): Promise<Source> {
  if (selected === 'server' && !enabled) return { state: 'disabled' };
  try {
    const current =
      selected === 'server'
        ? (await discoverBrowserServerNvram(vm, target.vmId, signal)).current
        : await storage?.discoverNvram(target, signal);
    if (current === undefined) throw new Error('Local NVRAM storage is unavailable.');
    if (current) await verifyNvramRevision(target, current);
    return { state: 'verified', current };
  } catch (error) {
    signal.throwIfAborted();
    return {
      state: 'unavailable',
      reason: nvramError(error),
      ...(selected === 'local' && error instanceof LocalNvramInterrupted
        ? { recoveryRevision: error.revision }
        : {}),
    };
  }
}

export async function verifyNvramRevision(
  target: BrowserNvramTarget,
  revision: BrowserNvramRevision | BrowserNvramReceipt,
) {
  if (!sameNvramTarget(target, revision.target))
    throw new Error('The NVRAM revision does not match this VM.');
  await verifyBrowserNvram(target, revision.record);
}
