import {
  isDiskImageCandidate,
  type ArchiveEntry,
  type ArchiveListingResponse,
  type ArchiveView,
  type DiskAccess,
  type DiskPartition,
  type DiskPreparation,
  type DiskSummary,
  type GuestEntry,
  type GuestListingResponse,
  type VmIdentity,
} from '@emucat/contracts';
import { ChevronDown, ChevronRight, LoaderCircle, Search, X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import {
  ApiRequestError,
  downloadArchiveFile,
  fetchArchiveEntries,
  fetchArchiveEntry,
  cancelDiskPreparation,
  fetchDiskAccess,
  fetchDiskPreparation,
  fetchDiskSummary,
  fetchGuestEntries,
  startDiskPreparation,
} from '../../api';
import type { LocalArchiveClient } from '../../archive-local/client';
import {
  archiveFormatFromName,
  isDiskImageName,
  unsupportedArchiveFromName,
} from '../../archive-local/detect';
import { LocalArchiveError, depthLimitError } from '../../archive-local/errors';
import type { OpenResult } from '../../archive-local/host';
import type { LocalEntry } from '../../archive-local/model';
import { formatBytes } from '../Agents';
import { FileTypeIcon, fileIconKind } from '../ui/FileTypeIcon';
import { IconButton, ICON_SIZE } from '../ui/IconButton';
import { problemText } from './problems';
import {
  guestSource,
  nestedSource,
  partitionLabel,
  remoteSource,
  type Crumb,
  type DiskContext,
  type FileSource,
  type NestedContainer,
  type PartitionTarget,
  type TreeSelection,
} from './source';

/**
 * The left panel of Archive Explorer (decisions 0056 and 0058): an expandable tree of the version's archive, whose
 * directories the server lists one at a time, as they are opened, and in pages. An archive found in it (ZIP, TAR,
 * OVA, GZIP, TAR.GZ) is a node of its own: selecting it shows it as a file; expanding it downloads that one file
 * through the existing single-file API, once, and the browser's archive worker reads what it holds. Archives inside
 * it open the same way, from the bytes the worker already has, up to five levels deep.
 *
 * A disk image file (decision 0062) expands too: the server reads its partition table and lists its partitions, and a
 * partition with a filesystem it can read (FAT, NTFS, ISO 9660) expands into that filesystem's directories, listed by
 * the server one at a time and in pages, as the archive's own are. Nothing of the image is downloaded.
 *
 * Row identities never depend on a name an archive chose: a server row is its path in the version's archive (exact,
 * as the server listed it), a nested row is its archive's id and its entry's position, a nested directory is
 * its archive's id and its path, and a guest row is its disk image's path, its partition's id and its guest path
 * segments (as JSON, which holds no `\0`). `\0`, which no path holds, separates the parts.
 *
 * Keyboard, as the WAI-ARIA tree pattern: Up and Down move, Right opens a directory or an archive or enters it,
 * Left closes it or goes to its parent, Home and End jump, Enter or Space selects a file or opens a directory.
 */

const PAGE_SIZE = 200;

interface DirectoryState {
  entries: ArchiveEntry[];
  total: number;
  nextOffset: number | null;
  loading: boolean;
  error: unknown;
}

interface LocalDirectory {
  dirs: string[];
  files: number[];
}

/** A nested archive in this tree: where it sits, and what was read of it. */
interface NestedNode {
  hostKey: string;
  name: string;
  /** The archive it is in, or `null` for one in the version's archive itself. */
  parentArchiveId: string | null;
  parentEntryIndex: number | null;
  /** Its path in the version's archive, for one opened from there. */
  remotePath: string | null;
  status: 'loading' | 'ready' | 'error';
  progress: { received: number; total: number } | null;
  error: unknown;
  opened: OpenResult | null;
  directories: Map<string, LocalDirectory> | null;
  shown: Map<string, number>;
}

type Expandable = 'directory' | 'archive' | 'disk' | null;

/**
 * A disk image file opened in the tree: its summary, once read. A large deflated image (decision 0063) is prepared
 * first: `prepare` waits for the person to ask (or says a preparation was stopped), `preparing` follows one. The
 * tree and the Disk overview show this one state (M3): neither starts anything of its own.
 */
export interface DiskNode {
  status: 'loading' | 'ready' | 'error' | 'prepare' | 'preparing';
  summary: DiskSummary | null;
  error: unknown;
  access?: DiskAccess | null;
  preparation?: DiskPreparation | null;
  cancelled?: boolean;
  /** The preparation this browser followed to the end, when it did: what the index it built holds. */
  prepared?: DiskPreparation | null;
}

/** A filesystem as its first listing described it, by its partition's row key. */
export type OpenedVolume = GuestListingResponse['volume'];

/** What the tree knows of the disk images in its view, for the right panel (M3). */
export interface DiskStates {
  /** Disk images opened, or being opened, by their path in the version's archive. */
  disks: ReadonlyMap<string, DiskNode>;
  /** Files without a disk image's name that are explored as disks. */
  forced: ReadonlySet<string>;
  /** Files that were asked to be explored as disks, and are not disks: why. */
  refused: ReadonlyMap<string, unknown>;
  /** Filesystems opened, by their partition's row key. */
  volumes: ReadonlyMap<string, OpenedVolume>;
}

export const EMPTY_DISK_STATES: DiskStates = {
  disks: new Map(),
  forced: new Set(),
  refused: new Map(),
  volumes: new Map(),
};

/**
 * Files whose structure the server recognized as a disk image although their names do not say so (M3), for this
 * page's lifetime: by VM, version (whose archive never changes), view and path. Reopening Archive Explorer shows
 * them as disks again, without asking. Only a server's recognition is remembered, never a guess from a name, and
 * nothing is stored in the browser beyond this page.
 */
const recognizedDisks = new Set<string>();
const recognitionKey = (vm: VmIdentity, versionId: string, view: ArchiveView, path: string) =>
  [vm.emulatorType, vm.vmName.toLowerCase(), versionId, view, path].join('\0');
/** For tests: forgets what was recognized. */
export function forgetRecognizedDisks(): void {
  recognizedDisks.clear();
}

/** How often a preparation is asked about; the server forgets one nobody asks about for 30 seconds. */
const PREPARATION_POLL_MS = 1000;
const PREPARATION_FINAL = new Set(['ready', 'failed', 'cancelled']);

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });

/** What a preparation is doing, in words; never 100% before it has been verified. */
export function preparationText(name: string, preparation: DiskPreparation): string {
  switch (preparation.state) {
    case 'queued':
      return `Waiting to prepare ${name}…`;
    case 'detecting':
      return `Checking that ${name} is a disk image…`;
    case 'reading': {
      const total = preparation.compressedTotal;
      const percent =
        total > 0 ? Math.min(99, Math.floor((preparation.compressedDone / total) * 100)) : 0;
      return `Preparing ${name}: ${formatBytes(preparation.compressedDone)} of ${formatBytes(total)} read (${percent}%)`;
    }
    case 'verifying':
      return `Verifying ${name}…`;
    default:
      return `Preparing ${name}…`;
  }
}

interface GuestDirectory {
  entries: GuestEntry[];
  total: number;
  nextOffset: number | null;
  loading: boolean;
  error: unknown;
  volume: GuestListingResponse['volume'] | null;
}

/** Disk failures that trying again cannot change. */
const FINAL_DISK_ERRORS = new Set([
  'disk_not_recognized',
  'disk_format_unsupported',
  'disk_feature_unsupported',
  'disk_malformed',
  'partition_table_malformed',
  'disk_deflated_too_large',
  'disk_deflate_invalid',
  'disk_entry_integrity',
  'disk_index_too_large',
  'disk_index_gap_exceeded',
  'filesystem_unsupported',
  'filesystem_feature_unsupported',
  'filesystem_malformed',
  'guest_directory_too_large',
  'guest_path_too_deep',
]);
export const retryable = (error: unknown) =>
  !(error instanceof ApiRequestError) || !FINAL_DISK_ERRORS.has(error.code);

const FILESYSTEM_TEXT: Record<string, string> = {
  fat12: 'FAT12',
  fat16: 'FAT16',
  fat32: 'FAT32',
  ntfs: 'NTFS',
  iso9660: 'ISO 9660',
  'high-sierra': 'High Sierra',
  exfat: 'exFAT',
  udf: 'UDF',
  ext: 'ext2/3/4',
  unknown: 'No known filesystem',
};
export const filesystemText = (type: string) => FILESYSTEM_TEXT[type] ?? type;

type Row =
  | {
      kind: 'remote';
      key: string;
      entry: ArchiveEntry;
      level: number;
      label: string;
      expandable: Expandable;
    }
  | {
      kind: 'local';
      key: string;
      archiveId: string;
      entry: LocalEntry;
      level: number;
      label: string;
      expandable: Expandable;
    }
  | {
      kind: 'local-dir';
      key: string;
      archiveId: string;
      path: string;
      level: number;
      label: string;
    }
  | {
      kind: 'partition';
      key: string;
      imagePath: string;
      partition: DiskPartition;
      level: number;
      label: string;
    }
  | {
      kind: 'guest';
      key: string;
      imagePath: string;
      partition: DiskPartition;
      segments: string[];
      entry: GuestEntry;
      level: number;
      label: string;
    }
  | { kind: 'action'; key: string; level: number; text: string; run: () => void }
  | { kind: 'status'; key: string; level: number; text: string; problem: boolean; busy?: boolean };

const SEP = '\0';
export const remoteKey = (path: string) => `R${SEP}${path}`;
const localFileKey = (archiveId: string, index: number) => `L${SEP}${archiveId}${SEP}#${index}`;
const localDirKey = (archiveId: string, path: string) => `L${SEP}${archiveId}${SEP}/${path}`;
/** A partition (no segments) or a guest entry of a disk image file of the version's archive. */
export const guestKey = (imagePath: string, partition: string, segments: string[]) =>
  `G${SEP}${imagePath}${SEP}${partition}${SEP}${JSON.stringify(segments)}`;
function parseGuestKey(key: string) {
  const [, imagePath = '', partition = '', json = '[]'] = key.split(SEP);
  return { imagePath, partition, segments: JSON.parse(json) as string[] };
}

/** Row keys hold `\0`, which an attribute should not: the DOM sees them encoded. */
const domKey = (key: string) => encodeURIComponent(key);
const rowElement = (tree: HTMLElement | null, key: string) =>
  tree?.querySelector<HTMLElement>(`[data-key="${CSS.escape(domKey(key))}"]`) ?? null;

const parentOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** An archive the browser may open, judging by its name only; the bytes decide once it is opened. */
export function isArchiveCandidate(name: string): boolean {
  return archiveFormatFromName(name) !== null && !isDiskImageName(name);
}

function buildDirectories(entries: readonly LocalEntry[]): Map<string, LocalDirectory> {
  const directories = new Map<string, LocalDirectory>([['', { dirs: [], files: [] }]]);
  const ensure = (path: string): LocalDirectory => {
    let directory = directories.get(path);
    if (directory) return directory;
    directory = { dirs: [], files: [] };
    directories.set(path, directory);
    const parent = ensure(parentOf(path));
    parent.dirs.push(path);
    return directory;
  };
  for (const entry of entries) {
    if (entry.unsafePath) {
      (directories.get('') as LocalDirectory).files.push(entry.index);
    } else if (entry.type === 'directory') {
      ensure(entry.path);
    } else {
      ensure(parentOf(entry.path)).files.push(entry.index);
    }
  }
  const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
  for (const directory of directories.values()) {
    directory.dirs.sort((a, b) => collator.compare(nameOf(a), nameOf(b)));
    directory.files.sort((a, b) => {
      const left = entries[a] as LocalEntry;
      const right = entries[b] as LocalEntry;
      return collator.compare(left.name, right.name) || a - b;
    });
  }
  return directories;
}

const FORMAT_LABEL: Record<string, string> = {
  zip: 'ZIP',
  tar: 'TAR',
  ova: 'OVA',
  gzip: 'GZIP',
  'tar.gz': 'TAR.GZ',
};

export interface TreeRequest {
  /** A row to show: its parents are opened and it is focused. */
  key: string;
  /** Also open it, when it is an archive, a disk image or a partition. */
  open: boolean;
  /** Open it as a disk image, whatever its name. */
  asDisk?: boolean;
  /**
   * For a disk image's row, from its Disk overview (M3), without moving the tree: `prepare` its index (or try
   * reading it again), or `cancel` the preparation this browser follows.
   */
  action?: 'prepare' | 'cancel';
  nonce: number;
}

export function ArchiveTree({
  vm,
  versionId,
  view,
  rootLabel,
  client,
  pinned,
  selectedKey,
  onSelect,
  onDiskStates,
  request,
}: {
  vm: VmIdentity;
  versionId: string;
  view: ArchiveView;
  rootLabel: string;
  client: LocalArchiveClient;
  /** Archive ids in use (the ancestors of the file shown), which the cache must keep. */
  pinned: { current: string[] };
  selectedKey: string | null;
  onSelect: (selection: TreeSelection) => void;
  /** Told what the tree knows of its disk images whenever that changes. */
  onDiskStates?: (states: DiskStates) => void;
  request: TreeRequest | null;
}) {
  const ids = useId();
  const { emulatorType, vmName } = vm;
  const [directories, setDirectories] = useState<Map<string, DirectoryState>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [nested, setNested] = useState<Map<string, NestedNode>>(new Map());
  // Disk images opened in the tree, by their path in the version's archive, and their guest directories, by row key.
  const [disks, setDisks] = useState<Map<string, DiskNode>>(new Map());
  const [guestDirs, setGuestDirs] = useState<Map<string, GuestDirectory>>(new Map());
  // Files without a disk image's name that were asked to open as one, or that the server recognized as one before.
  const [forcedDisks, setForcedDisks] = useState<Set<string>>(() => {
    const prefix = recognitionKey(vm, versionId, view, '');
    return new Set(
      [...recognizedDisks]
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(prefix.length)),
    );
  });
  const forcedRef = useRef(forcedDisks);
  useEffect(() => {
    forcedRef.current = forcedDisks;
  }, [forcedDisks]);
  // Of those, the files the server said are not disks.
  const [refusedDisks, setRefusedDisks] = useState<Map<string, unknown>>(new Map());
  const [search, setSearch] = useState('');
  const [scope, setScope] = useState<'outer' | 'loaded'>('outer');
  const [query, setQuery] = useState<{ text: string; scope: 'outer' | 'loaded' } | null>(null);
  const [results, setResults] = useState<DirectoryState | null>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const controllers = useRef(new Set<AbortController>());
  const opening = useRef(new Map<string, AbortController>());
  const tree = useRef<HTMLDivElement>(null);
  const nestedRef = useRef(nested);
  useEffect(() => {
    nestedRef.current = nested;
  }, [nested]);

  useEffect(() => {
    const active = controllers.current;
    const opens = opening.current;
    return () => {
      for (const controller of active) controller.abort();
      for (const controller of opens.values()) controller.abort();
    };
  }, []);

  /** Archives the worker no longer holds: their branches close, and say why. */
  useEffect(
    () =>
      client.onReleased((released) => {
        const gone = new Set(released);
        const lost = [...nestedRef.current.values()].filter(
          (node) => node.opened && gone.has(node.opened.id),
        );
        if (lost.length === 0) return;
        const lostKeys = new Set(lost.map((node) => node.hostKey));
        const prefixes = lost.map((node) => `L${SEP}${node.opened?.id}${SEP}`);
        setNested((current) => {
          const next = new Map(current);
          for (const key of lostKeys) next.delete(key);
          for (const key of [...next.keys()]) {
            if (prefixes.some((prefix) => key.startsWith(prefix))) next.delete(key);
          }
          return next;
        });
        setExpanded((current) => {
          const next = new Set(current);
          for (const key of current) {
            if (lostKeys.has(key) || prefixes.some((prefix) => key.startsWith(prefix)))
              next.delete(key);
          }
          return next;
        });
        setAnnouncement(
          `${lost.map((node) => node.name).join(', ')} ${lost.length === 1 ? 'was' : 'were'} released to free memory. Expand again to reload.`,
        );
      }),
    [client],
  );

  const fetchPage = useCallback(
    async (options: {
      path?: string;
      q?: string;
      offset: number;
    }): Promise<ArchiveListingResponse> => {
      const controller = new AbortController();
      controllers.current.add(controller);
      try {
        return await fetchArchiveEntries(
          { emulatorType, vmName },
          versionId,
          { view, path: options.path, q: options.q, offset: options.offset, limit: PAGE_SIZE },
          controller.signal,
        );
      } finally {
        controllers.current.delete(controller);
      }
    },
    [emulatorType, vmName, versionId, view],
  );

  const loadDirectory = useCallback(
    async (path: string, offset = 0) => {
      setDirectories((current) => {
        const next = new Map(current);
        const previous = current.get(path);
        next.set(path, {
          entries: previous?.entries ?? [],
          total: previous?.total ?? 0,
          nextOffset: previous?.nextOffset ?? null,
          loading: true,
          error: null,
        });
        return next;
      });
      try {
        const page = await fetchPage({ path, offset });
        setDirectories((current) => {
          const next = new Map(current);
          const previous = offset > 0 ? (current.get(path)?.entries ?? []) : [];
          next.set(path, {
            entries: [...previous, ...page.entries],
            total: page.total,
            nextOffset: page.nextOffset,
            loading: false,
            error: null,
          });
          return next;
        });
      } catch (error) {
        if ((error as Error).name === 'AbortError') return;
        setDirectories((current) => {
          const next = new Map(current);
          const previous = current.get(path);
          next.set(path, {
            entries: previous?.entries ?? [],
            total: previous?.total ?? 0,
            nextOffset: previous?.nextOffset ?? null,
            loading: false,
            error,
          });
          return next;
        });
      }
    },
    [fetchPage],
  );

  useEffect(() => {
    void loadDirectory('');
  }, [loadDirectory]);

  const loadResults = useCallback(
    async (q: string, offset = 0) => {
      setResults((current) => ({
        entries: offset > 0 ? (current?.entries ?? []) : [],
        total: current?.total ?? 0,
        nextOffset: current?.nextOffset ?? null,
        loading: true,
        error: null,
      }));
      try {
        const page = await fetchPage({ q, offset });
        setResults((current) => ({
          entries: [...(offset > 0 ? (current?.entries ?? []) : []), ...page.entries],
          total: page.total,
          nextOffset: page.nextOffset,
          loading: false,
          error: null,
        }));
      } catch (error) {
        if ((error as Error).name === 'AbortError') return;
        setResults((current) => ({
          entries: current?.entries ?? [],
          total: current?.total ?? 0,
          nextOffset: null,
          loading: false,
          error,
        }));
      }
    },
    [fetchPage],
  );

  // --- Disk images ------------------------------------------------------------------------------------------

  const tracked = useCallback(async <T,>(run: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    const controller = new AbortController();
    controllers.current.add(controller);
    try {
      return await run(controller.signal);
    } finally {
      controllers.current.delete(controller);
    }
  }, []);

  // One run per disk image at a time (opening, preparing, following), and the preparation it follows.
  const diskRuns = useRef(new Map<string, AbortController>());
  const preparationIds = useRef(new Map<string, string>());

  /**
   * Opens a disk image. A large deflated one is prepared first (decision 0063): at once when it is small enough
   * (`autoPrepare`), or when `prepare` says the person asked; otherwise the tree offers Prepare. Asking again for a
   * preparation already running (after a refresh, from another tab) joins it.
   */
  const loadDisk = useCallback(
    async (path: string, prepare = false) => {
      diskRuns.current.get(path)?.abort();
      const run = new AbortController();
      diskRuns.current.set(path, run);
      controllers.current.add(run);
      const { signal } = run;
      const vmRef = { emulatorType, vmName };
      const file = { view, path };
      const set = (node: DiskNode) => {
        if (!signal.aborted) setDisks((current) => new Map(current).set(path, node));
      };
      set({ status: 'loading', summary: null, error: null });
      let prepared: DiskPreparation | null = null;
      let access: DiskAccess | null = null;
      try {
        for (let attempt = 0; ; attempt += 1) {
          try {
            const summary = await fetchDiskSummary(vmRef, versionId, file, signal);
            set({ status: 'ready', summary, error: null, prepared, access });
            if (!signal.aborted && !isDiskImageCandidate(nameOf(path))) {
              recognizedDisks.add(recognitionKey(vmRef, versionId, view, path));
            }
            setAnnouncement(
              `${nameOf(path)}: ${summary.partitions.length} ${summary.partitions.length === 1 ? 'partition' : 'partitions'}.`,
            );
            return;
          } catch (error) {
            const needsIndex =
              error instanceof ApiRequestError && error.code === 'disk_preparation_required';
            if (!needsIndex || attempt > 0) throw error;
          }
          access = await fetchDiskAccess(vmRef, versionId, file, signal);
          if (!prepare && !access.autoPrepare && !access.preparing) {
            set({ status: 'prepare', summary: null, error: null, access });
            return;
          }
          let preparation = await startDiskPreparation(vmRef, versionId, file, signal);
          preparationIds.current.set(path, preparation.id);
          setAnnouncement(`Preparing ${nameOf(path)}.`);
          while (!PREPARATION_FINAL.has(preparation.state)) {
            set({ status: 'preparing', summary: null, error: null, access, preparation });
            await pause(PREPARATION_POLL_MS, signal);
            preparation = await fetchDiskPreparation(vmRef, versionId, preparation.id, signal);
          }
          preparationIds.current.delete(path);
          if (preparation.state === 'cancelled') {
            set({ status: 'prepare', summary: null, error: null, access, cancelled: true });
            return;
          }
          if (preparation.state === 'failed') {
            const code = preparation.error ?? 'disk_worker_failed';
            throw new ApiRequestError(422, code, problemText(new ApiRequestError(422, code, code)));
          }
          // Ready: the summary is read again, now through the index.
          prepared = preparation;
        }
      } catch (error) {
        if ((error as Error).name === 'AbortError' || signal.aborted) return;
        set({ status: 'error', summary: null, error });
        // A file explored as a disk only because it was asked to, and which is not one, is a file again (M3): its
        // File Viewer says why. A file named as a disk image stays one, with its refusal in the tree.
        const notADisk = error instanceof ApiRequestError && error.code === 'disk_not_recognized';
        if (notADisk && forcedRef.current.has(path) && !isDiskImageCandidate(nameOf(path))) {
          recognizedDisks.delete(recognitionKey(vmRef, versionId, view, path));
          setForcedDisks((current) => {
            const next = new Set(current);
            next.delete(path);
            return next;
          });
          setRefusedDisks((current) => new Map(current).set(path, error));
          setExpanded((current) => {
            const next = new Set(current);
            next.delete(remoteKey(path));
            return next;
          });
        }
      } finally {
        controllers.current.delete(run);
        if (diskRuns.current.get(path) === run) diskRuns.current.delete(path);
      }
    },
    [emulatorType, vmName, versionId, view],
  );

  /** Stops preparing a disk image for this person; the server stops the build once nobody waits for it. */
  const cancelPreparation = useCallback(
    async (path: string) => {
      const id = preparationIds.current.get(path);
      const access = disks.get(path)?.access ?? null;
      diskRuns.current.get(path)?.abort();
      preparationIds.current.delete(path);
      setDisks((current) =>
        new Map(current).set(path, {
          status: 'prepare',
          summary: null,
          error: null,
          access,
          cancelled: true,
        }),
      );
      setAnnouncement(`Stopped preparing ${nameOf(path)}.`);
      if (id) {
        await cancelDiskPreparation({ emulatorType, vmName }, versionId, id).catch(() => undefined);
      }
    },
    [disks, emulatorType, vmName, versionId],
  );

  const loadGuest = useCallback(
    async (imagePath: string, partition: string, segments: string[], offset = 0) => {
      const key = guestKey(imagePath, partition, segments);
      setGuestDirs((current) => {
        const previous = current.get(key);
        return new Map(current).set(key, {
          entries: previous?.entries ?? [],
          total: previous?.total ?? 0,
          nextOffset: previous?.nextOffset ?? null,
          volume: previous?.volume ?? null,
          loading: true,
          error: null,
        });
      });
      try {
        const page = await tracked((signal) =>
          fetchGuestEntries(
            { emulatorType, vmName },
            versionId,
            { view, path: imagePath, partition, guestPath: segments },
            { offset, limit: PAGE_SIZE },
            signal,
          ),
        );
        setGuestDirs((current) => {
          const previous = offset > 0 ? (current.get(key)?.entries ?? []) : [];
          return new Map(current).set(key, {
            entries: [...previous, ...page.entries],
            total: page.total,
            nextOffset: page.nextOffset,
            volume: page.volume,
            loading: false,
            error: null,
          });
        });
      } catch (error) {
        if ((error as Error).name === 'AbortError') return;
        // The image's seek index was found not to match its data (decision 0065): the image is now read as any other
        // compressed image, which may need preparing, so it is opened again; the listing can be retried once it is.
        if (error instanceof ApiRequestError && error.code === 'disk_seek_index_rejected') {
          void loadDisk(imagePath);
        }
        setGuestDirs((current) => {
          const previous = current.get(key);
          return new Map(current).set(key, {
            entries: previous?.entries ?? [],
            total: previous?.total ?? 0,
            nextOffset: previous?.nextOffset ?? null,
            volume: previous?.volume ?? null,
            loading: false,
            error,
          });
        });
      }
    },
    [tracked, emulatorType, vmName, versionId, view, loadDisk],
  );

  // What the right panel shows of a disk image or a partition is this tree's own state, never a copy of its own.
  useEffect(() => {
    if (!onDiskStates) return;
    const volumes = new Map<string, OpenedVolume>();
    for (const [key, state] of guestDirs) {
      if (state.volume && parseGuestKey(key).segments.length === 0) volumes.set(key, state.volume);
    }
    onDiskStates({ disks, forced: forcedDisks, refused: refusedDisks, volumes });
  }, [onDiskStates, disks, forcedDisks, refusedDisks, guestDirs]);

  // --- Nested archives --------------------------------------------------------------------------------------

  const byArchiveId = useMemo(() => {
    const map = new Map<string, NestedNode>();
    for (const node of nested.values()) if (node.opened) map.set(node.opened.id, node);
    return map;
  }, [nested]);

  const updateNode = (hostKey: string, change: Partial<NestedNode>) =>
    setNested((current) => {
      const node = current.get(hostKey);
      if (!node) return current;
      const next = new Map(current);
      next.set(hostKey, { ...node, ...change });
      return next;
    });

  /** The archive ids from the outermost nested archive to `archiveId`. */
  const archiveChain = useCallback(
    (archiveId: string | null): NestedNode[] => {
      const chain: NestedNode[] = [];
      for (let at = archiveId; at !== null;) {
        const node = byArchiveId.get(at);
        if (!node) break;
        chain.unshift(node);
        at = node.parentArchiveId;
      }
      return chain;
    },
    [byArchiveId],
  );

  const openArchive = (
    hostKey: string,
    host: {
      name: string;
      size: number;
      remotePath: string | null;
      parent: { id: string; index: number } | null;
    },
  ) => {
    opening.current.get(hostKey)?.abort();
    const controller = new AbortController();
    opening.current.set(hostKey, controller);
    const { signal } = controller;
    setNested((current) =>
      new Map(current).set(hostKey, {
        hostKey,
        name: host.name,
        parentArchiveId: host.parent?.id ?? null,
        parentEntryIndex: host.parent?.index ?? null,
        remotePath: host.remotePath,
        status: 'loading',
        progress: null,
        error: null,
        opened: null,
        directories: null,
        shown: new Map(),
      }),
    );
    const parentDepth = host.parent ? (byArchiveId.get(host.parent.id)?.opened?.depth ?? 0) : 0;
    const chainIds = archiveChain(host.parent?.id ?? null).map((node) => node.opened?.id as string);
    void (async () => {
      let release: (() => void) | null = null;
      try {
        if (parentDepth + 1 > client.limits.maxDepth) throw depthLimitError(client.limits.maxDepth);
        if (host.size > client.limits.maxArchiveBytes) {
          throw new LocalArchiveError(
            'archive_too_large',
            `This archive is ${formatBytes(host.size)}; the browser opens archives inside an archive up to ${formatBytes(client.limits.maxArchiveBytes)}.`,
          );
        }
        release = await client.acquireOpenSlot(signal);
        let opened: OpenResult;
        const id = client.newId();
        if (host.remotePath !== null) {
          const file = { view, path: host.remotePath };
          const details = await fetchArchiveEntry(
            { emulatorType, vmName },
            versionId,
            file,
            signal,
          );
          if (!details.download.allowed) {
            throw new LocalArchiveError(
              'archive_too_large',
              details.download.maxBytes === 0
                ? 'Single-file downloads are turned off on this server, so this archive cannot be opened here.'
                : `This archive is larger than the server sends one file at a time (${formatBytes(details.download.maxBytes)}), so it cannot be opened here.`,
            );
          }
          // The one transfer: this file, whole, through the existing single-file download, verified by the server.
          const blob = await downloadArchiveFile({ emulatorType, vmName }, versionId, file, {
            signal,
            onProgress: (received, total) => updateNode(hostKey, { progress: { received, total } }),
          });
          const bytes = await blob.arrayBuffer();
          if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
          opened = await client.open(
            { id, name: host.name, bytes, pinned: [...pinned.current] },
            signal,
          );
        } else {
          const parent = host.parent as { id: string; index: number };
          opened = await client.open(
            {
              id,
              name: host.name,
              parent: { id: parent.id, entryIndex: parent.index },
              pinned: [...new Set([...pinned.current, ...chainIds])],
            },
            signal,
          );
        }
        if (signal.aborted) return;
        updateNode(hostKey, {
          status: 'ready',
          opened,
          progress: null,
          directories: buildDirectories(opened.index.entries),
        });
        setAnnouncement(
          `${host.name} opened: ${opened.index.entries.length} ${opened.index.entries.length === 1 ? 'entry' : 'entries'}.`,
        );
      } catch (error) {
        if (signal.aborted) return;
        updateNode(hostKey, { status: 'error', error, progress: null });
      } finally {
        release?.();
        if (opening.current.get(hostKey) === controller) opening.current.delete(hostKey);
      }
    })();
  };

  /** What the browser needs to open the archive a row stands for, or `null` if it is not one. */
  const archiveHost = (row: Row) => {
    if (row.kind === 'remote' && row.expandable === 'archive') {
      return {
        name: row.entry.name,
        size: row.entry.sizeBytes ?? 0,
        remotePath: row.entry.path,
        parent: null,
      };
    }
    if (row.kind === 'local' && row.expandable === 'archive') {
      return {
        name: row.entry.name,
        size: row.entry.sizeBytes,
        remotePath: null,
        parent: { id: row.archiveId, index: row.entry.index },
      };
    }
    return null;
  };

  const setOpen = (key: string, open: boolean) =>
    setExpanded((current) => {
      if (current.has(key) === open) return current;
      const next = new Set(current);
      if (open) next.add(key);
      else next.delete(key);
      return next;
    });

  const toggleRow = (row: Row, open?: boolean) => {
    const opening_ = open ?? !expanded.has(row.key);
    if (row.kind === 'remote' && row.expandable === 'directory') {
      setOpen(row.key, opening_);
      if (opening_ && !directories.has(row.entry.path)) void loadDirectory(row.entry.path);
      return;
    }
    if (row.kind === 'local-dir') {
      setOpen(row.key, opening_);
      return;
    }
    if (row.kind === 'remote' && row.expandable === 'disk') {
      setOpen(row.key, opening_);
      const node = disks.get(row.entry.path);
      if (opening_ && (!node || node.status === 'error')) void loadDisk(row.entry.path);
      return;
    }
    if (row.kind === 'partition' || row.kind === 'guest') {
      setOpen(row.key, opening_);
      const segments = row.kind === 'guest' ? row.segments : [];
      const state = guestDirs.get(row.key);
      if (opening_ && (!state || (state.error && !state.loading)))
        void loadGuest(row.imagePath, row.partition.id, segments);
      return;
    }
    const host = archiveHost(row);
    if (!host) return;
    setOpen(row.key, opening_);
    const node = nested.get(row.key);
    if (!opening_) {
      // Collapsing an archive that is still opening stops it; one that is open stays in memory for later.
      if (node?.status === 'loading') {
        opening.current.get(row.key)?.abort();
        setNested((current) => {
          const next = new Map(current);
          next.delete(row.key);
          return next;
        });
      }
      return;
    }
    if (!node || node.status === 'error') openArchive(row.key, host);
  };

  // --- Rows -------------------------------------------------------------------------------------------------

  const remoteExpandable = (entry: ArchiveEntry): Expandable =>
    entry.type === 'directory'
      ? 'directory'
      : isArchiveCandidate(entry.name)
        ? 'archive'
        : isDiskImageCandidate(entry.name) || forcedDisks.has(entry.path)
          ? 'disk'
          : null;
  const partitionBrowsable = (partition: DiskPartition) =>
    partition.filesystem.status === 'supported';
  const guestOpenable = (entry: GuestEntry) => entry.type === 'directory' && entry.readable;
  const localExpandable = (entry: LocalEntry): Expandable =>
    entry.type === 'file' && entry.archive && !entry.problem ? 'archive' : null;

  const rows: Row[] = [];
  const pushNested = (hostKey: string, level: number) => {
    const node = nested.get(hostKey);
    if (!node) return;
    if (node.status === 'loading') {
      rows.push({
        kind: 'status',
        key: `${hostKey}${SEP}loading`,
        level,
        busy: true,
        problem: false,
        text: node.progress
          ? `Downloading ${node.name}: ${formatBytes(node.progress.received)} of ${formatBytes(node.progress.total || 0)}`
          : `Opening ${node.name}…`,
      });
      return;
    }
    if (node.status === 'error') {
      rows.push({
        kind: 'status',
        key: `${hostKey}${SEP}error`,
        level,
        problem: true,
        text: problemText(node.error, 'The archive could not be opened.'),
      });
      const retryable =
        !(node.error instanceof LocalArchiveError) ||
        ![
          'depth_limit',
          'unsupported_format',
          'malformed',
          'truncated',
          'multi_volume',
          'archive_too_large',
          'too_many_entries',
        ].includes(node.error.code);
      if (retryable) {
        rows.push({
          kind: 'action',
          key: `${hostKey}${SEP}retry`,
          level,
          text: `Try opening ${node.name} again`,
          run: () => {
            const host = {
              name: node.name,
              size: 0,
              remotePath: node.remotePath,
              parent: node.parentArchiveId
                ? { id: node.parentArchiveId, index: node.parentEntryIndex as number }
                : null,
            };
            openArchive(hostKey, host);
          },
        });
      }
      return;
    }
    if (!node.opened || !node.directories) return;
    walkLocal(node, '', level);
  };

  const walkLocal = (node: NestedNode, path: string, level: number) => {
    const opened = node.opened as OpenResult;
    const directory = node.directories?.get(path);
    if (!directory) return;
    const archiveId = opened.id;
    const children: ({ dir: string } | { index: number })[] = [
      ...directory.dirs.map((dir) => ({ dir })),
      ...directory.files.map((index) => ({ index })),
    ];
    const shown = node.shown.get(path) ?? PAGE_SIZE;
    for (const child of children.slice(0, shown)) {
      if ('dir' in child) {
        const key = localDirKey(archiveId, child.dir);
        rows.push({
          kind: 'local-dir',
          key,
          archiveId,
          path: child.dir,
          level,
          label: nameOf(child.dir),
        });
        if (expanded.has(key)) walkLocal(node, child.dir, level + 1);
      } else {
        const entry = opened.index.entries[child.index] as LocalEntry;
        const key = localFileKey(archiveId, entry.index);
        const expandable = localExpandable(entry);
        rows.push({ kind: 'local', key, archiveId, entry, level, label: entry.name, expandable });
        if (expandable && expanded.has(key)) pushNested(key, level + 1);
      }
    }
    if (children.length > shown) {
      rows.push({
        kind: 'action',
        key: `${localDirKey(archiveId, path)}${SEP}more`,
        level,
        text: `Show more (${shown} of ${children.length})`,
        run: () =>
          setNested((current) => {
            const latest = current.get(node.hostKey);
            if (!latest) return current;
            const next = new Map(current);
            next.set(node.hostKey, {
              ...latest,
              shown: new Map(latest.shown).set(path, shown + PAGE_SIZE),
            });
            return next;
          }),
      });
    } else if (children.length === 0 && path === '') {
      rows.push({
        kind: 'status',
        key: `${node.hostKey}${SEP}empty`,
        level,
        text: 'Empty archive',
        problem: false,
      });
    }
  };

  const walkGuest = (
    imagePath: string,
    partition: DiskPartition,
    segments: string[],
    level: number,
  ) => {
    const directoryKey = guestKey(imagePath, partition.id, segments);
    const state = guestDirs.get(directoryKey);
    if (!state) return;
    for (const entry of state.entries) {
      const childSegments = [...segments, entry.name];
      const key = guestKey(imagePath, partition.id, childSegments);
      rows.push({
        kind: 'guest',
        key,
        imagePath,
        partition,
        segments: childSegments,
        entry,
        level,
        label: entry.name,
      });
      if (guestOpenable(entry) && expanded.has(key))
        walkGuest(imagePath, partition, childSegments, level + 1);
    }
    if (state.loading) {
      rows.push({
        kind: 'status',
        key: `${directoryKey}${SEP}loading`,
        level,
        text: 'Loading…',
        problem: false,
      });
    } else if (state.error) {
      rows.push({
        kind: 'status',
        key: `${directoryKey}${SEP}error`,
        level,
        text: problemText(state.error, 'The directory could not be read.'),
        problem: true,
      });
      if (retryable(state.error)) {
        rows.push({
          kind: 'action',
          key: `${directoryKey}${SEP}retry`,
          level,
          text: 'Try again',
          run: () => void loadGuest(imagePath, partition.id, segments, state.entries.length),
        });
      }
    } else if (state.nextOffset !== null) {
      rows.push({
        kind: 'action',
        key: `${directoryKey}${SEP}more`,
        level,
        text: `Show more (${state.entries.length} of ${state.total})`,
        run: () => void loadGuest(imagePath, partition.id, segments, state.entries.length),
      });
    } else if (state.entries.length === 0) {
      rows.push({
        kind: 'status',
        key: `${directoryKey}${SEP}empty`,
        level,
        text: 'Empty',
        problem: false,
      });
    }
  };

  const pushDisk = (entry: ArchiveEntry, level: number) => {
    const hostKey = remoteKey(entry.path);
    const node = disks.get(entry.path);
    if (!node) return;
    if (node.status === 'loading') {
      rows.push({
        kind: 'status',
        key: `${hostKey}${SEP}loading`,
        level,
        busy: true,
        problem: false,
        text: `Reading the disk in ${entry.name}…`,
      });
      return;
    }
    if (node.status === 'preparing' && node.preparation) {
      rows.push({
        kind: 'status',
        key: `${hostKey}${SEP}preparing`,
        level,
        busy: true,
        problem: false,
        text: preparationText(entry.name, node.preparation),
      });
      rows.push({
        kind: 'action',
        key: `${hostKey}${SEP}cancel`,
        level,
        text: `Stop preparing ${entry.name}`,
        run: () => void cancelPreparation(entry.path),
      });
      return;
    }
    if (node.status === 'prepare') {
      const access = node.access;
      rows.push({
        kind: 'status',
        key: `${hostKey}${SEP}prepare`,
        level,
        problem: false,
        text: node.cancelled
          ? `Preparing ${entry.name} was stopped.`
          : access
            ? `${entry.name} is compressed (${formatBytes(access.entry.compressedSizeBytes)} for ${formatBytes(access.entry.sizeBytes)}). It is read once, in full, before it can be explored.`
            : `${entry.name} must be prepared before it can be explored.`,
      });
      rows.push({
        kind: 'action',
        key: `${hostKey}${SEP}prepare-run`,
        level,
        text: `Prepare ${entry.name}`,
        run: () => void loadDisk(entry.path, true),
      });
      return;
    }
    if (node.status === 'error') {
      rows.push({
        kind: 'status',
        key: `${hostKey}${SEP}error`,
        level,
        problem: true,
        text: problemText(node.error, 'The disk image could not be read.'),
      });
      if (retryable(node.error)) {
        rows.push({
          kind: 'action',
          key: `${hostKey}${SEP}retry`,
          level,
          text: `Try reading ${entry.name} again`,
          run: () => void loadDisk(entry.path, true),
        });
      }
      return;
    }
    const summary = node.summary as DiskSummary;
    for (const partition of summary.partitions) {
      const key = guestKey(entry.path, partition.id, []);
      const fs = partition.filesystem;
      const label = [
        partitionLabel(partition),
        filesystemText(fs.type),
        fs.label ? `“${fs.label}”` : partition.name ? `“${partition.name}”` : null,
      ]
        .filter(Boolean)
        .join(' · ');
      rows.push({ kind: 'partition', key, imagePath: entry.path, partition, level, label });
      if (partitionBrowsable(partition) && expanded.has(key))
        walkGuest(entry.path, partition, [], level + 1);
    }
    if (summary.partitions.length === 0) {
      rows.push({
        kind: 'status',
        key: `${hostKey}${SEP}empty`,
        level,
        text: 'No partitions',
        problem: false,
      });
    }
  };

  if (query === null) {
    const walk = (path: string, level: number) => {
      const state = directories.get(path);
      if (!state) return;
      for (const entry of state.entries) {
        const key = remoteKey(entry.path);
        const expandable = remoteExpandable(entry);
        rows.push({ kind: 'remote', key, entry, level, label: entry.name, expandable });
        if (expandable === 'directory' && expanded.has(key)) walk(entry.path, level + 1);
        if (expandable === 'archive' && expanded.has(key)) pushNested(key, level + 1);
        if (expandable === 'disk' && expanded.has(key)) pushDisk(entry, level + 1);
      }
      if (state.loading) {
        rows.push({
          kind: 'status',
          key: `${path}${SEP}loading`,
          level,
          text: 'Loading…',
          problem: false,
        });
      } else if (state.error) {
        rows.push({
          kind: 'status',
          key: `${path}${SEP}error`,
          level,
          text: problemText(state.error),
          problem: true,
        });
      } else if (state.nextOffset !== null) {
        rows.push({
          kind: 'action',
          key: `${path}${SEP}more`,
          level,
          text: `Show more (${state.entries.length} of ${state.total})`,
          run: () => void loadDirectory(path, state.entries.length),
        });
      } else if (state.entries.length === 0) {
        rows.push({
          kind: 'status',
          key: `${path}${SEP}empty`,
          level,
          text: 'Empty',
          problem: false,
        });
      }
    };
    walk('', 1);
  } else if (query.scope === 'outer' && results) {
    for (const entry of results.entries) {
      rows.push({
        kind: 'remote',
        key: remoteKey(entry.path),
        entry,
        level: 1,
        label: entry.path,
        expandable: null,
      });
    }
    if (results.loading)
      rows.push({
        kind: 'status',
        key: `${SEP}loading`,
        level: 1,
        text: 'Searching…',
        problem: false,
      });
    else if (results.error)
      rows.push({
        kind: 'status',
        key: `${SEP}error`,
        level: 1,
        text: problemText(results.error),
        problem: true,
      });
    else if (results.nextOffset !== null)
      rows.push({
        kind: 'action',
        key: `${SEP}more`,
        level: 1,
        text: `Show more (${results.entries.length} of ${results.total})`,
        run: () => void loadResults(query.text, results.entries.length),
      });
  }

  // Search of the archives opened in the browser: only what is already loaded is searched, never anything else.
  const localResults = useMemo(() => {
    if (query?.scope !== 'loaded') return null;
    const needle = query.text.toLowerCase();
    const found: { node: NestedNode; entry: LocalEntry }[] = [];
    let total = 0;
    for (const node of nested.values()) {
      if (node.status !== 'ready' || !node.opened) continue;
      for (const entry of node.opened.index.entries) {
        if (entry.type === 'directory' || !entry.path.toLowerCase().includes(needle)) continue;
        total += 1;
        if (found.length < 500) found.push({ node, entry });
      }
    }
    return { found, total };
  }, [query, nested]);
  if (localResults) {
    for (const { node, entry } of localResults.found) {
      const chain = archiveChain(node.opened?.id ?? null).map((item) => item.name);
      rows.push({
        kind: 'local',
        key: localFileKey(node.opened?.id as string, entry.index),
        archiveId: node.opened?.id as string,
        entry,
        level: 1,
        label: [...chain, entry.path].join(' › '),
        expandable: null,
      });
    }
  }
  const loadedArchives = [...nested.values()].filter((node) => node.status === 'ready').length;

  // --- Locations ---------------------------------------------------------------------------------------------

  /** The row keys of everything above a row, outermost first. */
  const ancestorsOf = useCallback(
    (key: string): string[] => {
      if (key.startsWith(`G${SEP}`)) {
        const { imagePath, partition, segments } = parseGuestKey(key);
        const image = remoteKey(imagePath);
        const above = segments.length === 0 ? [] : [guestKey(imagePath, partition, [])];
        for (let at = 1; at < segments.length; at += 1)
          above.push(guestKey(imagePath, partition, segments.slice(0, at)));
        return [...ancestorsOf(image), image, ...above];
      }
      if (key.startsWith(`R${SEP}`)) {
        const chain: string[] = [];
        for (let at = parentOf(key.slice(2)); at !== ''; at = parentOf(at))
          chain.unshift(remoteKey(at));
        return chain;
      }
      const [, archiveId = '', rest = ''] = key.split(SEP);
      const node = byArchiveId.get(archiveId);
      if (!node) return [];
      const path = rest.startsWith('#')
        ? (node.opened?.index.entries[Number(rest.slice(1))] as LocalEntry | undefined)
        : null;
      const localPath = rest.startsWith('/')
        ? rest.slice(1)
        : path && !path.unsafePath
          ? path.path
          : '';
      const dirs: string[] = [];
      for (let at = parentOf(localPath); at !== ''; at = parentOf(at))
        dirs.unshift(localDirKey(archiveId, at));
      return [...ancestorsOf(node.hostKey), node.hostKey, ...dirs];
    },
    [byArchiveId],
  );

  const crumbsFor = useCallback(
    (key: string, label: string): Crumb[] => {
      const crumbs: Crumb[] = [{ label: rootLabel, kind: 'root', rowKey: null }];
      for (const ancestor of ancestorsOf(key)) {
        const node = nested.get(ancestor);
        if (node) crumbs.push({ label: node.name, kind: 'archive', rowKey: ancestor });
        else if (ancestor.startsWith(`G${SEP}`)) {
          const { imagePath, partition, segments } = parseGuestKey(ancestor);
          const found = disks.get(imagePath)?.summary?.partitions.find((p) => p.id === partition);
          crumbs.push(
            segments.length === 0
              ? {
                  label: found ? partitionLabel(found) : partition,
                  kind: 'partition',
                  rowKey: ancestor,
                }
              : { label: segments.at(-1) as string, kind: 'directory', rowKey: ancestor },
          );
        } else if (ancestor.startsWith(`R${SEP}`)) {
          crumbs.push({
            label: nameOf(ancestor.slice(2)),
            kind: disks.has(ancestor.slice(2)) ? 'disk' : 'directory',
            rowKey: ancestor,
          });
        } else {
          crumbs.push({
            label: nameOf(ancestor.split(SEP)[2]?.slice(1) ?? ''),
            kind: 'directory',
            rowKey: ancestor,
          });
        }
      }
      crumbs.push({ label, kind: 'file', rowKey: key });
      return crumbs;
    },
    [ancestorsOf, nested, rootLabel, disks],
  );

  const reveal = (key: string, open = false) => {
    setQuery(null);
    setSearch('');
    const chain = ancestorsOf(key);
    setExpanded((current) => new Set([...current, ...chain, ...(open ? [key] : [])]));
    for (const ancestor of chain) {
      if (ancestor.startsWith(`R${SEP}`)) {
        const path = ancestor.slice(2);
        if (key.startsWith(`G${SEP}`) && parseGuestKey(key).imagePath === path) {
          if (!disks.has(path)) void loadDisk(path);
        } else if (!directories.has(path)) void loadDirectory(path);
      } else if (ancestor.startsWith(`G${SEP}`) && !guestDirs.has(ancestor)) {
        const { imagePath, partition, segments } = parseGuestKey(ancestor);
        void loadGuest(imagePath, partition, segments);
      }
    }
    setFocusKey(key);
    requestAnimationFrame(() => {
      rowElement(tree.current, key)?.focus();
    });
  };

  // A breadcrumb or the file panel asked to show (and perhaps open) a row.
  const lastRequest = useRef<number | null>(null);
  useEffect(() => {
    if (!request || request.nonce === lastRequest.current) return;
    lastRequest.current = request.nonce;
    // From a Disk overview: the same runs the tree's own rows start, so the tree shows what the overview does.
    if (request.action && request.key.startsWith(`R${SEP}`)) {
      const path = request.key.slice(2);
      if (request.action === 'prepare') void loadDisk(path, true);
      else void cancelPreparation(path);
      return;
    }
    reveal(request.key, false);
    // A partition's filesystem, from its overview or its disk's: opened in the tree, which lists its root.
    if (request.open && request.key.startsWith(`G${SEP}`)) {
      const { imagePath, partition, segments } = parseGuestKey(request.key);
      setOpen(request.key, true);
      const state = guestDirs.get(request.key);
      if (!state || (state.error && !state.loading)) void loadGuest(imagePath, partition, segments);
      return;
    }
    if (request.asDisk && request.key.startsWith(`R${SEP}`)) {
      const path = request.key.slice(2);
      setForcedDisks((current) => new Set([...current, path]));
      forcedRef.current = new Set([...forcedRef.current, path]);
      setRefusedDisks((current) => {
        if (!current.has(path)) return current;
        const next = new Map(current);
        next.delete(path);
        return next;
      });
      setOpen(request.key, true);
      const node = disks.get(path);
      if (!node || node.status === 'error') void loadDisk(path);
      return;
    }
    if (request.open) {
      const row = rows.find((candidate) => candidate.key === request.key);
      if (row && !expanded.has(row.key)) toggleRow(row, true);
      else if (!row) setExpanded((current) => new Set([...current, request.key]));
    }
    // Only a new request is acted on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  // --- Selection ---------------------------------------------------------------------------------------------

  const partitionTarget = (row: Extract<Row, { kind: 'partition' }>): PartitionTarget => ({
    key: row.key,
    imagePath: row.imagePath,
    imageName: nameOf(row.imagePath),
    partition: row.partition,
    location: crumbsFor(row.key, partitionLabel(row.partition)),
  });

  const sourceFor = (row: Extract<Row, { kind: 'remote' | 'local' | 'guest' }>): FileSource => {
    if (row.kind === 'guest') {
      return guestSource({
        vm,
        versionId,
        view,
        image: directoryEntry(row.imagePath),
        disk: disks.get(row.imagePath)?.summary as DiskSummary,
        partition: row.partition,
        volume: guestDirs.get(guestKey(row.imagePath, row.partition.id, []))?.volume ?? null,
        guestPath: row.segments,
        entry: row.entry,
        rowKey: row.key,
        location: crumbsFor(row.key, row.entry.name),
      });
    }
    // In search results the row does not expand, but the file is still an archive the tree can open.
    const expandable =
      row.kind === 'remote' ? remoteExpandable(row.entry) : localExpandable(row.entry);
    const archiveRowKey = expandable === 'archive' || expandable === 'disk' ? row.key : null;
    if (row.kind === 'remote') {
      const summary = disks.get(row.entry.path)?.summary ?? null;
      const disk: DiskContext | null = summary
        ? { summary, partition: null, guestPath: null, volume: null }
        : null;
      return remoteSource({
        vm,
        versionId,
        view,
        entry: row.entry,
        rowKey: row.key,
        location: crumbsFor(row.key, row.entry.name),
        archiveRowKey,
        browseAs: expandable === 'disk' ? 'disk' : 'archive',
        disk,
      });
    }
    const chainNodes = archiveChain(row.archiveId);
    const node = chainNodes.at(-1) as NestedNode;
    const opened = node.opened as OpenResult;
    const container: NestedContainer = {
      archiveId: opened.id,
      name: node.name,
      format: opened.index.format,
      depth: opened.depth,
      payloadBytes: opened.payloadBytes,
      checksummed: opened.index.checksummed,
      chain: [
        ...(chainNodes[0]?.remotePath ? [chainNodes[0].remotePath] : []),
        ...chainNodes.slice(chainNodes[0]?.remotePath ? 1 : 0).map((item) => item.name),
      ],
      archiveIds: chainNodes.map((item) => item.opened?.id as string),
    };
    return nestedSource({
      client,
      view,
      container,
      entry: row.entry,
      rowKey: row.key,
      location: crumbsFor(row.key, row.entry.name),
      archiveRowKey,
    });
  };

  /** The listing entry of a file of the version's archive, as its directory listed it. */
  const directoryEntry = (path: string): ArchiveEntry => {
    const found = directories.get(parentOf(path))?.entries.find((entry) => entry.path === path);
    return (
      found ?? {
        name: nameOf(path),
        path,
        type: 'file',
        sizeBytes: null,
        compressedSizeBytes: null,
        method: null,
        sha256: null,
        modifiedAt: null,
        childCount: null,
      }
    );
  };

  const focusable = rows.filter((row) => row.kind !== 'status');
  const activeKey =
    focusKey && focusable.some((row) => row.key === focusKey)
      ? focusKey
      : selectedKey && focusable.some((row) => row.key === selectedKey)
        ? selectedKey
        : (focusable[0]?.key ?? null);

  const focusRow = (key: string) => {
    setFocusKey(key);
    requestAnimationFrame(() => {
      rowElement(tree.current, key)?.focus();
    });
  };

  const activate = (row: Row) => {
    if (row.kind === 'action') {
      row.run();
      return;
    }
    if (row.kind === 'status') return;
    if (row.kind === 'local-dir') {
      toggleRow(row);
      return;
    }
    if (row.kind === 'partition') {
      // Selected for its overview, and opened (never closed: its twisty and Left close it).
      onSelect({ kind: 'partition', target: partitionTarget(row) });
      if (partitionBrowsable(row.partition) && !expanded.has(row.key)) toggleRow(row, true);
      return;
    }
    if (row.kind === 'guest' && row.entry.type === 'directory') {
      toggleRow(row);
      return;
    }
    if (row.kind === 'remote' && row.expandable === 'directory') {
      if (query !== null) reveal(row.key, true);
      else toggleRow(row);
      if (query !== null && !directories.has(row.entry.path)) void loadDirectory(row.entry.path);
      return;
    }
    // A disk image's overview needs its summary: read once, as expanding it reads it, and shared with the tree.
    if (row.kind === 'remote' && remoteExpandable(row.entry) === 'disk') {
      const node = disks.get(row.entry.path);
      if (!node) void loadDisk(row.entry.path);
    }
    onSelect({ kind: 'file', source: sourceFor(row) });
  };

  const onTwisty = (event: MouseEvent, row: Row) => {
    event.stopPropagation();
    setFocusKey(row.key);
    toggleRow(row);
  };

  const isOpenable = (row: Row) =>
    query === null &&
    ((row.kind === 'remote' && row.expandable !== null) ||
      row.kind === 'local-dir' ||
      (row.kind === 'local' && row.expandable !== null) ||
      (row.kind === 'partition' && partitionBrowsable(row.partition)) ||
      (row.kind === 'guest' && guestOpenable(row.entry)));

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = focusable.findIndex((row) => row.key === activeKey);
    const row = focusable[index];
    const move = (to: number) => {
      const target = focusable[Math.max(0, Math.min(focusable.length - 1, to))];
      if (target) focusRow(target.key);
    };
    switch (event.key) {
      case 'ArrowDown':
        move(index + 1);
        break;
      case 'ArrowUp':
        move(index - 1);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(focusable.length - 1);
        break;
      case 'ArrowRight':
        if (row && isOpenable(row)) {
          if (!expanded.has(row.key)) toggleRow(row, true);
          else move(index + 1);
        }
        break;
      case 'ArrowLeft':
        if (row && query === null && row.kind !== 'action') {
          if (isOpenable(row) && expanded.has(row.key)) toggleRow(row, false);
          else {
            const parent = ancestorsOf(row.key).at(-1);
            if (parent) focusRow(parent);
          }
        }
        break;
      case 'Enter':
      case ' ':
        if (row) activate(row);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    const text = search.trim();
    if (text === '') {
      setQuery(null);
      return;
    }
    setQuery({ text, scope });
    if (scope === 'outer') void loadResults(text);
  };
  const clearSearch = () => {
    setQuery(null);
    setSearch('');
  };

  const resultCount =
    query === null
      ? null
      : query.scope === 'outer'
        ? results && !results.loading
          ? results.total
          : null
        : (localResults?.total ?? 0);

  return (
    <div className="archive-tree-panel">
      <form className="archive-search" role="search" onSubmit={submitSearch}>
        <label htmlFor={`${ids}-search`} className="visually-hidden">
          Search paths
        </label>
        <div className="archive-search-field">
          <Search size={ICON_SIZE - 2} aria-hidden="true" className="archive-search-icon" />
          <input
            id={`${ids}-search`}
            className="form-control form-control-sm"
            type="search"
            placeholder={scope === 'outer' ? 'Search files…' : 'Search opened archives…'}
            maxLength={200}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <IconButton icon={Search} label="Search" type="submit" />
        {query !== null ? (
          <IconButton icon={X} label="Clear the search" onClick={clearSearch} />
        ) : null}
      </form>
      {loadedArchives > 0 ? (
        <div className="archive-search-scope small">
          <label htmlFor={`${ids}-scope`}>Search in</label>
          <select
            id={`${ids}-scope`}
            className="form-select form-select-sm w-auto"
            value={scope}
            onChange={(event) => setScope(event.target.value as 'outer' | 'loaded')}
          >
            <option value="outer">The version’s archive</option>
            <option value="loaded">Opened archives ({loadedArchives})</option>
          </select>
        </div>
      ) : null}
      {query !== null && resultCount !== null ? (
        <p className="small mb-1" role="status">
          {resultCount} {resultCount === 1 ? 'path matches' : 'paths match'} “{query.text}”
          {query.scope === 'loaded'
            ? ` in the ${loadedArchives === 1 ? 'archive' : `${loadedArchives} archives`} opened here. Archives not opened were not searched.`
            : '. Archives inside it are searched only once opened.'}
        </p>
      ) : null}
      <p className="visually-hidden" role="status" aria-live="polite">
        {announcement}
      </p>
      <div
        ref={tree}
        className="archive-tree"
        role="tree"
        aria-label={query === null ? 'Archive files' : 'Search results'}
        onKeyDown={onKeyDown}
      >
        {rows.map((row) => {
          const indent = { paddingInlineStart: `${(row.level - 1) * 1.1 + 0.25}rem` };
          if (row.kind === 'status') {
            return (
              <div
                key={row.key}
                className={`archive-tree-status small ${row.problem ? 'text-danger' : 'text-body-secondary'}`}
                style={indent}
                role={row.problem ? 'alert' : undefined}
              >
                {row.busy ? (
                  <LoaderCircle size={12} aria-hidden="true" className="icon-spin me-1" />
                ) : null}
                {row.text}
              </div>
            );
          }
          if (row.kind === 'action') {
            return (
              <div
                key={row.key}
                data-key={domKey(row.key)}
                role="treeitem"
                aria-level={row.level}
                aria-selected={false}
                tabIndex={row.key === activeKey ? 0 : -1}
                className="archive-tree-row archive-tree-more small"
                style={indent}
                onClick={() => activate(row)}
                onFocus={() => setFocusKey(row.key)}
              >
                {row.text}
              </div>
            );
          }
          const openable = isOpenable(row);
          const open = openable && expanded.has(row.key);
          const guest = row.kind === 'guest' ? row.entry : null;
          const partition = row.kind === 'partition' ? row.partition : null;
          const selected =
            row.key === selectedKey &&
            row.kind !== 'local-dir' &&
            !(row.kind === 'remote' && row.entry.type === 'directory') &&
            guest?.type !== 'directory';
          const isDirectory =
            row.kind === 'local-dir' ||
            (row.kind === 'remote' && row.entry.type === 'directory') ||
            guest?.type === 'directory';
          const local = row.kind === 'local' ? row.entry : null;
          const remote = row.kind === 'remote' ? row.entry : null;
          const expandable = row.kind === 'remote' || row.kind === 'local' ? row.expandable : null;
          const isArchive =
            row.kind !== 'local-dir' &&
            (expandable === 'archive' ||
              (remote
                ? unsupportedArchiveFromName(remote.name) !== null
                : local?.unsupportedArchive != null));
          const nestedNode = nested.get(row.key);
          const diskNode = remote ? disks.get(remote.path) : undefined;
          const description = partition
            ? `${row.label}, ${formatBytes(partition.sizeBytes)}${partitionBrowsable(partition) ? '' : ', cannot be browsed'}`
            : guest && !guest.readable
              ? `${row.label}, cannot be read`
              : isDirectory
                ? `${row.label}, directory`
                : expandable === 'disk'
                  ? `${row.label}, disk image${diskNode?.status === 'ready' ? ', opened' : ''}`
                  : expandable === 'archive'
                    ? `${row.label}, ${FORMAT_LABEL[local?.archive?.format ?? archiveFormatFromName(row.label) ?? ''] ?? ''} archive${nestedNode?.status === 'ready' ? ', opened' : ''}`
                    : local?.problem
                      ? `${row.label}, cannot be read`
                      : row.label;
          const iconKind = partition
            ? partition.filesystem.type === 'iso9660' || partition.filesystem.type === 'high-sierra'
              ? 'optical'
              : 'disk'
            : // A file recognized as a disk image by its structure, whatever its name says (M3).
              expandable === 'disk' && diskNode?.status === 'ready'
              ? diskNode.summary?.scheme === 'optical'
                ? 'optical'
                : 'disk'
              : fileIconKind(row.label, {
                  directory: isDirectory,
                  open,
                  archive: isArchive,
                  link: local?.type === 'link' || guest?.type === 'link',
                });
          const size = remote
            ? remote.sizeBytes
            : local
              ? local.sizeBytes
              : partition
                ? partition.sizeBytes
                : guest
                  ? guest.sizeBytes
                  : null;
          return (
            <div
              key={row.key}
              data-key={domKey(row.key)}
              role="treeitem"
              aria-level={row.level}
              aria-selected={selected}
              aria-expanded={openable ? open : undefined}
              aria-busy={
                nestedNode?.status === 'loading' || diskNode?.status === 'loading' || undefined
              }
              aria-label={description}
              tabIndex={row.key === activeKey ? 0 : -1}
              className={`archive-tree-row ${selected ? 'archive-tree-selected' : ''} ${local?.problem || (guest && !guest.readable) ? 'archive-tree-unreadable' : ''}`}
              style={indent}
              title={
                remote
                  ? remote.path
                  : local
                    ? local.path
                    : row.kind === 'local-dir'
                      ? row.path
                      : row.kind === 'guest'
                        ? row.segments.join('/')
                        : partition
                          ? [
                              partition.typeLabel,
                              ...partition.filesystem.facts.map((f) => `${f.label}: ${f.value}`),
                            ].join('\n')
                          : undefined
              }
              onClick={() => {
                setFocusKey(row.key);
                activate(row);
              }}
              onFocus={() => setFocusKey(row.key)}
            >
              {openable ? (
                <span
                  className="archive-twisty"
                  aria-hidden="true"
                  onClick={(event) => onTwisty(event, row)}
                >
                  {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </span>
              ) : (
                <span className="archive-twisty" aria-hidden="true" />
              )}
              <FileTypeIcon kind={iconKind} size={15} className="archive-icon" />
              <span className="archive-tree-name text-truncate">{row.label}</span>
              {remote?.type === 'directory' && remote.childCount !== null ? (
                <span className="archive-tree-size small text-body-secondary">
                  {remote.childCount} {remote.childCount === 1 ? 'item' : 'items'}
                </span>
              ) : size !== null && !isDirectory && guest?.sizeExact !== false ? (
                <span className="archive-tree-size small text-body-secondary">
                  {formatBytes(size)}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
