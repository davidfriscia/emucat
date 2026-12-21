import {
  sameNvramTarget,
  PCX86_RAW_NVRAM_CODEC,
  verifyWorkbenchNvram,
  type WorkbenchNvram,
  type WorkbenchNvramReceipt,
  type WorkbenchNvramRevision,
  type WorkbenchNvramTarget,
  type BrowserVmIdentity,
} from '@emucat/contracts';
import { discoverBrowserServerNvram } from '../api';
import { LocalNvramInterrupted, type LocalMediaRepository } from './local-media';
import { resolveSources, type SourceName, type SourceSummary } from './server-media';

export type NvramSource =
  | { state: 'verified'; current: WorkbenchNvramRevision | null }
  | { state: 'unavailable'; reason: string; recoveryRevision?: string }
  | { state: 'disabled' };
export type NvramSources = Record<SourceName, NvramSource>;
export type NvramSelection = SourceName | 'legacy-local' | 'legacy-server' | 'initial';
export const nvramDigest = (record: WorkbenchNvram | null | undefined) => record?.sha256 ?? null;
export const nvramChanged = (source: NvramSource, record: WorkbenchNvram | null, reset: boolean) =>
  source.state === 'verified' &&
  (nvramDigest(source.current?.record) !== nvramDigest(record) || (reset && !source.current));
export const nvramError = (error: unknown) =>
  error instanceof Error ? error.message : 'NVRAM could not be verified.';

export function summarizeNvram(source: NvramSource): SourceSummary {
  if (source.state === 'unavailable') return source;
  if (source.state === 'disabled') return { state: 'absent', revision: null };
  const { current } = source;
  return current?.record
    ? { state: 'available', revision: current.revision, sha256: current.record.sha256 }
    : { state: 'absent', revision: current?.revision ?? null };
}

export function resolveNvram(sources: NvramSources, legacy?: NvramSources) {
  const { local, server } = sources;
  const a = summarizeNvram(local);
  const b = summarizeNvram(server);
  const reset = (item: SourceSummary) => item.state === 'absent' && !!item.revision;
  if ((reset(a) && b.state === 'available') || (reset(b) && a.state === 'available'))
    return 'choose';
  if (
    legacy &&
    (['local', 'server'] as const).some((key) => {
      const stored = summarizeNvram(sources[key]);
      const original = summarizeNvram(legacy[key]);
      return !reset(stored) && original.state !== 'absent';
    })
  )
    return 'choose';
  return resolveSources({ local: a, server: b });
}

export async function discoverNvram(
  vm: BrowserVmIdentity,
  target: WorkbenchNvramTarget,
  storage: LocalMediaRepository | undefined,
  enabled: boolean,
  signal: AbortSignal,
  selected: SourceName,
  reconcilePending = true,
): Promise<NvramSource> {
  if (selected === 'server' && !enabled) return { state: 'disabled' };
  try {
    const current =
      selected === 'server'
        ? (
            await discoverBrowserServerNvram(
              vm,
              target.vmId,
              signal,
              target.codec === PCX86_RAW_NVRAM_CODEC,
            )
          ).current
        : await storage?.discoverNvram(target, signal, reconcilePending);
    if (current === undefined) throw new Error('Local NVRAM storage is unavailable.');
    if (current) await verifyNvramRevision(target, current);
    return { state: 'verified', current };
  } catch (error) {
    signal.throwIfAborted();
    return {
      state: 'unavailable',
      reason: nvramError(error),
      ...(selected === 'local' && reconcilePending && error instanceof LocalNvramInterrupted
        ? { recoveryRevision: error.revision }
        : {}),
    };
  }
}

export async function verifyNvramRevision(
  target: WorkbenchNvramTarget,
  revision: WorkbenchNvramRevision | WorkbenchNvramReceipt,
) {
  if (!sameNvramTarget(target, revision.target))
    throw new Error('The NVRAM revision does not match this VM.');
  await verifyWorkbenchNvram(target, revision.record);
}
