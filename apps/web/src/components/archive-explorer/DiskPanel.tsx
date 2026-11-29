import {
  DISK_EXPLORER_ERROR_TEXT,
  type ArchiveEntryDetails,
  type DiskPartition,
  type DiskSummary,
} from '@emucat/contracts';
import {
  ArrowLeft,
  Binary,
  CircleStop,
  Download,
  FolderTree,
  HardDrive,
  Info,
  Play,
  RotateCw,
  TriangleAlert,
  X,
} from 'lucide-react';
import { useCallback, useState, type ReactNode } from 'react';
import { useAsync } from '../../useAsync';
import { formatBytes } from '../Agents';
import { LoadingState } from '../States';
import { FileTypeIcon } from '../ui/FileTypeIcon';
import {
  IconButton,
  IconToggleButton,
  Toolbar,
  ToolbarGroup,
  ToolbarSpacer,
} from '../ui/IconButton';
import { InfoPopover } from '../ui/Popover';
import { StatusItem, ViewerChromeContext } from './chrome';
import {
  Breadcrumb,
  FILESYSTEM_TEXT,
  FileFacts,
  SCHEME_TEXT,
  downloadRefusal,
  useDownload,
} from './FilePanel';
import { PreviewProblem, problemText } from './problems';
import { partitionLabel, type Crumb, type FileSource, type PartitionTarget } from './source';
import { preparationText, retryable, type DiskNode, type OpenedVolume } from './Tree';
import { HexViewer } from './viewers';

/**
 * The right panel for a disk image file the tree recognizes, and for one of its partitions (M3). A disk image opens
 * on its Disk overview: what its own structures say (format, capacity, partition table, partitions), how the server
 * reads it, and where its preparation stands. Its bytes are an explicit second mode, Hex, never loaded before it is
 * chosen. A partition opens on its Partition overview. Every value shown is one the server read from the image, or
 * the archive's listing; nothing is estimated, and nothing is read only to fill this panel: the summary is the one
 * the tree reads to expand the image, shared with it.
 */

const fmt = (bytes: number) => `${formatBytes(bytes)} (${bytes.toLocaleString('en')} bytes)`;

/** How the bytes of a disk image reach the server, in a few words and in full. */
const ACCESS: Record<string, { label: string; detail: string }> = {
  'zip-stored': {
    label: 'Direct random access',
    detail: 'Stored uncompressed in the ZIP archive: read where it lies, only the ranges needed.',
  },
  'tar-member': {
    label: 'Direct random access',
    detail: 'A member of the TAR (OVA) archive: read where it lies, only the ranges needed.',
  },
  'zip-deflated-memory': {
    label: 'In-memory decompression',
    detail:
      'Deflated and small: inflated whole into the server’s memory and checked against its CRC-32 when opened.',
  },
  'zip-deflated-index': {
    label: 'Indexed Deflate',
    detail:
      'Deflated: read once in full and checked against its CRC-32 to build an index of checkpoints kept in the server’s memory, then read at random through it.',
  },
  'zip-deflated-seekable': {
    label: 'Seekable Deflate',
    detail:
      'Deflated with restart points the agent wrote, listed in a seek index embedded in the archive: read at random, decoding only the segments needed, with nothing to prepare.',
  },
};

/** Why an image's embedded seek index is not used: it is then read as any other deflated image. */
const SEEK_INDEX_IGNORED: Record<string, string> = {
  unsupported:
    'Its archive entry has a seek index this server does not support, so it is read as any other compressed image.',
  invalid:
    'Its archive entry has a seek index that does not describe it, so it is read as any other compressed image.',
  rejected:
    'Its embedded seek index did not match the compressed data when read, so the server no longer uses it: it is read as any other compressed image.',
};

const INTEGRITY_TEXT: Record<DiskSummary['integrity'], string> = {
  'entry-crc': 'The whole image matched its CRC-32 and sizes.',
  segments:
    'Each segment read decoded completely and to its exact length; the whole image’s CRC-32 is checked only when it is restored or verified.',
  selective: 'Only the ranges read; the archive’s checksums cover the whole file only.',
};

const intervalText = (bytes: number) =>
  bytes % (1024 * 1024) === 0 ? `${bytes / (1024 * 1024)} MiB` : formatBytes(bytes);

const PARTITION_KIND: Record<DiskPartition['kind'], string> = {
  whole: 'The whole disk',
  primary: 'Primary',
  logical: 'Logical (in an extended partition)',
  gpt: 'GPT entry',
};

const fsText = (type: string) => FILESYSTEM_TEXT[type] ?? type;

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd className="text-break">{children}</dd>
    </>
  );
}

function browseState(partition: DiskPartition): { text: string; tone: 'ok' | 'muted' } {
  switch (partition.filesystem.status) {
    case 'supported':
      return { text: 'Browsable, read-only', tone: 'ok' };
    case 'unsupported':
      return { text: 'Recognized, not browsable', tone: 'muted' };
    case 'malformed':
      return { text: 'Damaged, not browsable', tone: 'muted' };
    default:
      return { text: 'No known filesystem', tone: 'muted' };
  }
}

/**
 * The disk's layout, to scale: partitions where their table puts them, and the space no partition covers. Logical
 * partitions are drawn where they lie; their extended container is not, so nothing is counted twice. A partition too
 * small to see keeps a sliver. The list below says the same in words, for every reader.
 */
export function DiskLayout({ summary }: { summary: DiskSummary }) {
  const total = summary.disk.virtualSizeBytes;
  if (total <= 0 || summary.partitions.length === 0) return null;
  const parts = [...summary.partitions].sort((a, b) => a.startBytes - b.startBytes);
  type Segment = { kind: 'partition'; partition: DiskPartition } | { kind: 'free'; bytes: number };
  const segments: Array<Segment & { start: number; bytes: number }> = [];
  let cursor = 0;
  // A gap smaller than this (an MBR's first track, alignment) is not drawn: it would be a hairline.
  const minGap = Math.max(1024 * 1024, total * 0.005);
  for (const partition of parts) {
    const start = Math.min(Math.max(partition.startBytes, 0), total);
    if (start - cursor >= minGap)
      segments.push({ kind: 'free', start: cursor, bytes: start - cursor });
    const end = Math.min(total, start + partition.sizeBytes);
    segments.push({ kind: 'partition', partition, start, bytes: Math.max(0, end - start) });
    cursor = Math.max(cursor, end);
  }
  if (total - cursor >= minGap)
    segments.push({ kind: 'free', start: cursor, bytes: total - cursor });
  const free = segments.reduce((sum, s) => sum + (s.kind === 'free' ? s.bytes : 0), 0);
  const description = [
    ...segments.map((s) =>
      s.kind === 'free'
        ? `unallocated ${formatBytes(s.bytes)}`
        : `${partitionLabel(s.partition)} ${fsText(s.partition.filesystem.type)} ${formatBytes(s.bytes)}`,
    ),
  ].join(', ');
  return (
    <figure className="disk-layout">
      <div className="disk-layout-bar" role="img" aria-label={`Disk layout: ${description}`}>
        {segments.map((segment) => (
          <div
            key={`${segment.kind}:${segment.start}`}
            className={`disk-layout-segment ${
              segment.kind === 'free'
                ? 'disk-layout-free'
                : `disk-layout-fs-${segment.partition.filesystem.status === 'supported' ? 'ok' : 'other'}`
            }`}
            style={{ flexGrow: segment.bytes, flexBasis: 0 }}
            title={
              segment.kind === 'free'
                ? `Unallocated: ${formatBytes(segment.bytes)}`
                : `${partitionLabel(segment.partition)}: ${fsText(segment.partition.filesystem.type)}, ${formatBytes(segment.bytes)}`
            }
          >
            <span className="disk-layout-label" aria-hidden="true">
              {segment.kind === 'free'
                ? 'Unallocated'
                : `${partitionLabel(segment.partition)} · ${fsText(segment.partition.filesystem.type)}`}
            </span>
          </div>
        ))}
      </div>
      <figcaption className="disk-layout-caption">
        {formatBytes(total)} as the guest sees it
        {free > 0 ? `; ${formatBytes(free)} not in any partition` : ''}. Partition geometry only:
        how full a filesystem is is not shown.
      </figcaption>
    </figure>
  );
}

/** Where a preparation stands, with its one control. The tree's rows show the same state, from the same run. */
function PreparationState({
  name,
  node,
  onAction,
}: {
  name: string;
  node: DiskNode | undefined;
  onAction: (action: 'prepare' | 'cancel') => void;
}) {
  if (!node || node.status === 'loading') {
    return (
      <div className="disk-state" role="status">
        <span className="spinner-border spinner-border-sm text-primary" aria-hidden="true" />
        <span>Reading the disk image’s structure…</span>
      </div>
    );
  }
  if (node.status === 'preparing' && node.preparation) {
    const p = node.preparation;
    const percent =
      p.state === 'reading' && p.compressedTotal > 0
        ? Math.min(99, Math.floor((p.compressedDone / p.compressedTotal) * 100))
        : null;
    return (
      <div className="disk-state" role="status" aria-live="polite">
        <div className="flex-grow-1 min-w-0">
          <div>{preparationText(name, p)}</div>
          {percent !== null ? (
            <div
              className="progress disk-progress"
              role="progressbar"
              aria-label={`Preparing ${name}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
            >
              <div className="progress-bar" style={{ width: `${percent}%` }} />
            </div>
          ) : null}
        </div>
        <IconButton
          icon={CircleStop}
          label="Stop preparing"
          showLabel
          onClick={() => onAction('cancel')}
        />
      </div>
    );
  }
  if (node.status === 'prepare') {
    const access = node.access;
    return (
      <div className="disk-state disk-state-attention" role="status">
        <div className="flex-grow-1 min-w-0">
          {node.cancelled ? (
            <div>Preparing {name} was stopped.</div>
          ) : (
            <div>
              {access
                ? `Compressed in the archive: ${formatBytes(access.entry.compressedSizeBytes)} for ${formatBytes(access.entry.sizeBytes)}. `
                : ''}
              Before it can be explored it is read once, in full, and checked against its CRC-32, to
              build an index kept in the server’s memory.
            </div>
          )}
        </div>
        <IconButton
          icon={Play}
          label={node.cancelled ? 'Prepare again' : 'Prepare'}
          tooltip={`Prepare ${name} for exploring`}
          showLabel
          variant="primary"
          onClick={() => onAction('prepare')}
        />
      </div>
    );
  }
  if (node.status === 'error') {
    return (
      <div className="disk-state disk-state-problem" role="alert">
        <TriangleAlert size={16} aria-hidden="true" className="flex-shrink-0" />
        <div className="flex-grow-1 min-w-0">
          {problemText(node.error, 'The disk image could not be read.')}
        </div>
        {retryable(node.error) ? (
          <IconButton
            icon={RotateCw}
            label="Try again"
            showLabel
            onClick={() => onAction('prepare')}
          />
        ) : null}
      </div>
    );
  }
  return null;
}

function PartitionTable({
  summary,
  onBrowse,
}: {
  summary: DiskSummary;
  onBrowse: (partitionId: string) => void;
}) {
  if (summary.partitions.length === 0) {
    return <p className="small text-body-secondary mb-0">No partitions were found.</p>;
  }
  return (
    <div className="table-responsive">
      <table className="table table-sm disk-partitions mb-0">
        <thead>
          <tr>
            <th scope="col">Partition</th>
            <th scope="col">Filesystem</th>
            <th scope="col" className="text-end">
              Size
            </th>
            <th scope="col" className="text-end">
              Start
            </th>
            <th scope="col">Type</th>
            <th scope="col">
              <span className="visually-hidden">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {summary.partitions.map((partition) => {
            const state = browseState(partition);
            const label = partition.filesystem.label ?? partition.name;
            return (
              <tr key={partition.id}>
                <th scope="row" className="fw-normal text-nowrap">
                  {partitionLabel(partition)}
                </th>
                <td className="text-break">
                  {fsText(partition.filesystem.type)}
                  {label ? <span className="text-body-secondary"> “{label}”</span> : null}
                  <div className={`disk-browse disk-browse-${state.tone}`}>{state.text}</div>
                </td>
                <td className="text-end text-nowrap">{formatBytes(partition.sizeBytes)}</td>
                <td
                  className="text-end text-nowrap"
                  title={`Sector ${partition.startSector.toLocaleString('en')}`}
                >
                  {formatBytes(partition.startBytes)}
                </td>
                <td className="text-break">{partition.typeLabel}</td>
                <td className="text-end">
                  {partition.filesystem.status === 'supported' ? (
                    <IconButton
                      icon={FolderTree}
                      label={`Browse ${partitionLabel(partition)}`}
                      tooltip="Open its filesystem in the tree"
                      tooltipPlacement="above-start"
                      onClick={() => onBrowse(partition.id)}
                    />
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** What the archive says of the image file, before (and beside) what the image says of itself. */
function compressionOf(
  source: FileSource,
  details: ArchiveEntryDetails | null,
  node: DiskNode | undefined,
) {
  const compressed =
    source.listing.compressedSizeBytes ??
    node?.access?.entry.compressedSizeBytes ??
    details?.entry.compressedSizeBytes ??
    null;
  const method =
    details?.compression ??
    (source.listing.method === 'stored' ? 'stored' : source.listing.method ? 'deflated' : null);
  if (method === 'stored') return 'Stored, uncompressed';
  if (method === 'deflated')
    return compressed !== null ? `Deflated, ${formatBytes(compressed)} in the archive` : 'Deflated';
  return null;
}

function DiskOverview({
  source,
  node,
  details,
  onAction,
  onBrowse,
}: {
  source: FileSource;
  node: DiskNode | undefined;
  details: ArchiveEntryDetails | null;
  onAction: (action: 'prepare' | 'cancel') => void;
  onBrowse: (partitionId: string) => void;
}) {
  const summary = node?.status === 'ready' ? node.summary : null;
  const imageBytes = summary?.entry.sizeBytes ?? source.listing.sizeBytes;
  const stored = compressionOf(source, details, node);
  const access = summary ? ACCESS[summary.entry.source] : null;
  const prepared = node?.prepared?.index ?? null;
  const seekIndex = summary?.entry.seekIndex ?? null;
  const seekIgnored = node?.access?.seekIndexIgnored ?? null;
  // The image's own facts, less those this overview already states in its own words.
  const shown = new Set([
    'format',
    'size',
    'virtual size',
    'capacity',
    'partition table',
    'sector size',
  ]);
  const extra = (facts: Array<{ label: string; value: string }>) =>
    facts.filter((fact) => !shown.has(fact.label.toLowerCase()));
  return (
    <div className="disk-overview">
      <PreparationState name={source.name} node={node} onAction={onAction} />
      <dl className="info-facts disk-facts" aria-label="Disk image">
        {summary ? (
          <>
            <Fact label="Format">
              {summary.disk.facts.find((fact) => fact.label === 'Format')?.value ??
                summary.disk.label}
            </Fact>
            <Fact label="Capacity">
              {fmt(summary.disk.virtualSizeBytes)}
              <div className="info-note">The disk’s size as the guest sees it.</div>
            </Fact>
          </>
        ) : null}
        {imageBytes !== null ? <Fact label="Image file">{fmt(imageBytes)}</Fact> : null}
        {stored ? <Fact label="In the archive">{stored}</Fact> : null}
        {access ? (
          <Fact label="Read by">
            {access.label}
            <div className="info-note">{access.detail}</div>
          </Fact>
        ) : null}
        {seekIndex ? (
          <Fact label="Seek index">
            ESI v{seekIndex.version}, {seekIndex.restartPoints.toLocaleString('en')}{' '}
            {seekIndex.restartPoints === 1 ? 'restart point' : 'restart points'} every{' '}
            {intervalText(seekIndex.intervalBytes)}, {formatBytes(seekIndex.bytes)}
            <div className="info-note">Embedded in the archive by the agent that wrote it.</div>
          </Fact>
        ) : seekIgnored ? (
          <Fact label="Seek index">
            Not used
            <div className="info-note">{SEEK_INDEX_IGNORED[seekIgnored]}</div>
          </Fact>
        ) : null}
        {prepared ? (
          <Fact label="Index">
            {prepared.checkpoints.toLocaleString('en')} checkpoints, {formatBytes(prepared.bytes)}
            {node?.prepared ? `, built in ${(node.prepared.elapsedMs / 1000).toFixed(1)} s` : ''}
          </Fact>
        ) : null}
        {summary ? (
          <>
            <Fact label="Checked">{INTEGRITY_TEXT[summary.integrity]}</Fact>
            <Fact label="Sector size">{summary.disk.sectorSize} bytes</Fact>
            {extra(summary.disk.facts).map((fact) => (
              <Fact key={`d:${fact.label}`} label={fact.label}>
                {fact.value}
              </Fact>
            ))}
            <Fact label="Partition table">
              {SCHEME_TEXT[summary.scheme] ?? summary.scheme}
              {summary.scheme !== 'none'
                ? `, ${summary.partitions.length} ${summary.partitions.length === 1 ? 'partition' : 'partitions'}`
                : ''}
            </Fact>
            {extra(summary.schemeFacts).map((fact) => (
              <Fact key={`s:${fact.label}`} label={fact.label}>
                {fact.value}
              </Fact>
            ))}
          </>
        ) : null}
      </dl>
      {summary ? (
        <>
          <DiskLayout summary={summary} />
          <PartitionTable summary={summary} onBrowse={onBrowse} />
          {summary.warnings.length > 0 ? (
            <ul className="info-list small disk-warnings">
              {summary.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function PanelHeader({
  name,
  displayPath,
  kind,
  location,
  onBack,
  onReveal,
  children,
}: {
  name: string;
  displayPath: string;
  kind: 'disk' | 'optical';
  location: Crumb[];
  onBack: () => void;
  onReveal: (rowKey: string) => void;
  children?: ReactNode;
}) {
  return (
    <header className="archive-file-header">
      <IconButton icon={ArrowLeft} label="Back to files" className="d-md-none" onClick={onBack} />
      <FileTypeIcon kind={kind} size={20} className="flex-shrink-0" />
      <div className="min-w-0 flex-grow-1">
        <h3 className="archive-file-name" title={displayPath}>
          {name}
        </h3>
        <Breadcrumb crumbs={location} onReveal={onReveal} />
      </div>
      {children}
    </header>
  );
}

/**
 * A disk image file: its Disk overview by default, its bytes in Hex on request. Mounted once per file, so choosing
 * another disk starts again on its overview.
 */
export function DiskPanel({
  source,
  node,
  onBack,
  onReveal,
  onBrowseTree,
  onAction,
  onBrowsePartition,
}: {
  source: FileSource;
  node: DiskNode | undefined;
  onBack: () => void;
  onReveal: (rowKey: string) => void;
  /** Opens the image in the tree. */
  onBrowseTree: () => void;
  onAction: (action: 'prepare' | 'cancel') => void;
  onBrowsePartition: (partitionId: string) => void;
}) {
  const [mode, setMode] = useState<'overview' | 'hex'>('overview');
  const load = useCallback((signal: AbortSignal) => source.details(signal), [source]);
  const { state, reload } = useAsync(load);
  const details = state.status === 'success' ? state.data : null;
  const download = useDownload(source);
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<HTMLDivElement | null>(null);
  const readHex = useCallback(
    (offset: number, signal: AbortSignal) => source.hex(offset, signal),
    [source],
  );
  const summary = node?.status === 'ready' ? node.summary : null;
  const optical = summary?.scheme === 'optical';
  const factsSource: FileSource = summary
    ? { ...source, disk: { summary, partition: null, guestPath: null, volume: null } }
    : source;
  const entryName = details?.entry.name ?? source.name;
  return (
    <section className="archive-file-panel" aria-label={`Disk image ${source.name}`}>
      <PanelHeader
        name={source.name}
        displayPath={source.displayPath}
        kind={optical ? 'optical' : 'disk'}
        location={source.location}
        onBack={onBack}
        onReveal={onReveal}
      />
      <Toolbar label="Disk image actions" className="archive-file-toolbar">
        <ToolbarGroup label="View">
          <IconToggleButton
            icon={HardDrive}
            label="Disk overview"
            tooltip="What the disk image holds: its format, capacity and partitions"
            pressed={mode === 'overview'}
            onPressedChange={() => setMode('overview')}
          />
          <IconToggleButton
            icon={Binary}
            label="Hex view"
            tooltip="The image file’s bytes, in hexadecimal"
            pressed={mode === 'hex'}
            onPressedChange={() => setMode('hex')}
          />
        </ToolbarGroup>
        <div ref={setToolbar} className="icon-toolbar-slot" />
        <ToolbarSpacer />
        <IconButton
          icon={FolderTree}
          label="Browse this disk image"
          tooltip="Open its partitions in the tree"
          onClick={onBrowseTree}
        />
        {download.state.status === 'running' ? (
          <IconButton icon={X} label="Cancel the download" onClick={download.cancel} />
        ) : (
          <IconButton
            icon={Download}
            label="Download image"
            tooltip={
              details && !details.download.allowed
                ? `Larger than ${formatBytes(details.download.maxBytes)}: too large to download on its own`
                : 'Download the image file'
            }
            disabled={!details?.download.allowed}
            onClick={() => void download.start(entryName)}
          />
        )}
        <InfoPopover icon={Info} label="File information" title={entryName} wide>
          {() => <FileFacts source={factsSource} details={details} verified={null} />}
        </InfoPopover>
      </Toolbar>
      {download.state.status === 'error' ? (
        <div
          className="alert alert-warning small py-1 px-2 mb-0 d-flex align-items-center gap-2"
          role="alert"
        >
          <TriangleAlert size={14} aria-hidden="true" />
          <span className="flex-grow-1">
            {problemText(download.state.error, 'The download failed.')}
          </span>
          <IconButton icon={X} label="Dismiss" onClick={download.dismiss} />
        </div>
      ) : null}
      <ViewerChromeContext.Provider
        value={{ toolbar, status, integrityScope: source.integrityScope }}
      >
        <div className="archive-preview" data-mode={mode}>
          {mode === 'overview' ? (
            <DiskOverview
              source={source}
              node={node}
              details={details}
              onAction={onAction}
              onBrowse={onBrowsePartition}
            />
          ) : state.status === 'loading' ? (
            <LoadingState label="Reading the file’s details" />
          ) : state.status === 'error' ? (
            <PreviewProblem error={state.error} onRetry={reload} />
          ) : details ? (
            <HexViewer
              read={readHex}
              details={details}
              limitNote={
                summary?.entry.source === 'zip-deflated-index'
                  ? 'This limit is the hex view’s alone: the disk itself is read at random through its index.'
                  : summary?.entry.source === 'zip-deflated-seekable'
                    ? 'This limit is the hex view’s alone: the disk itself is read at random through its seek index.'
                    : undefined
              }
            />
          ) : null}
        </div>
        <footer className="archive-status-bar" aria-label="Disk image status">
          {details && !details.download.allowed ? (
            <StatusItem tone="warning">{downloadRefusal(details)}</StatusItem>
          ) : null}
          {download.state.status === 'running' ? (
            <StatusItem tone="info" icon={Download} live>
              Downloading: {formatBytes(download.state.received)} of{' '}
              {formatBytes(details?.entry.sizeBytes ?? 0)}
            </StatusItem>
          ) : null}
          {download.state.status === 'done' ? (
            <StatusItem tone="success" live>
              Downloaded and verified.
            </StatusItem>
          ) : null}
          <div ref={setStatus} className="archive-status-slot" />
        </footer>
      </ViewerChromeContext.Provider>
    </section>
  );
}

/** A partition: where it lies, what its table and its filesystem say, and the way into its files. */
export function PartitionPanel({
  target,
  node,
  volume,
  onBack,
  onReveal,
  onBrowse,
}: {
  target: PartitionTarget;
  node: DiskNode | undefined;
  volume: OpenedVolume | null;
  onBack: () => void;
  onReveal: (rowKey: string) => void;
  onBrowse: () => void;
}) {
  // The partition as the image's latest summary has it, which the selection may predate.
  const partition =
    node?.summary?.partitions.find((p) => p.id === target.partition.id) ?? target.partition;
  const fs = partition.filesystem;
  const state = browseState(partition);
  const name = `${partitionLabel(partition)} · ${fsText(fs.type)}`;
  const optical = fs.type === 'iso9660' || fs.type === 'high-sierra';
  const facts = volume?.facts ?? fs.facts;
  const label = volume?.label ?? fs.label;
  return (
    <section
      className="archive-file-panel"
      aria-label={`${partitionLabel(partition)} of ${target.imageName}`}
    >
      <PanelHeader
        name={name}
        displayPath={`${target.imageName} › ${partitionLabel(partition)}`}
        kind={optical ? 'optical' : 'disk'}
        location={target.location}
        onBack={onBack}
        onReveal={onReveal}
      />
      <Toolbar label="Partition actions" className="archive-file-toolbar">
        <ToolbarSpacer />
        <IconButton
          icon={FolderTree}
          label="Browse filesystem"
          tooltip={
            fs.status === 'supported'
              ? 'Open its root directory in the tree'
              : 'This filesystem cannot be browsed'
          }
          showLabel
          disabled={fs.status !== 'supported'}
          onClick={onBrowse}
        />
      </Toolbar>
      <div className="archive-preview">
        <div className="disk-overview">
          <dl className="info-facts disk-facts" aria-label="Partition">
            <Fact label="Partition">
              {partitionLabel(partition)} ({PARTITION_KIND[partition.kind]})
            </Fact>
            <Fact label="On">{target.imageName}</Fact>
            <Fact label="Type">{partition.typeLabel}</Fact>
            {partition.name ? <Fact label="Name">{partition.name}</Fact> : null}
            <Fact label="Size">{fmt(partition.sizeBytes)}</Fact>
            <Fact label="Location">
              From byte {partition.startBytes.toLocaleString('en')} (sector{' '}
              {partition.startSector.toLocaleString('en')}),{' '}
              {partition.sectorCount.toLocaleString('en')} sectors
            </Fact>
            {partition.bootable !== null ? (
              <Fact label="Bootable">{partition.bootable ? 'Yes' : 'No'}</Fact>
            ) : null}
            <Fact label="Filesystem">{fsText(fs.type)}</Fact>
            {label ? <Fact label="Volume label">{label}</Fact> : null}
            {facts.map((fact) => (
              <Fact key={`f:${fact.label}`} label={fact.label}>
                {fact.value}
              </Fact>
            ))}
            <Fact label="Browsing">
              <span className={`disk-browse disk-browse-${state.tone}`}>{state.text}</span>
              {fs.status !== 'supported' && fs.reason && DISK_EXPLORER_ERROR_TEXT[fs.reason] ? (
                <div className="info-note">{DISK_EXPLORER_ERROR_TEXT[fs.reason]}</div>
              ) : null}
            </Fact>
          </dl>
          {!volume && fs.status === 'supported' ? (
            <p className="small text-body-secondary mb-0">
              More of the filesystem’s own details are shown once it is browsed.
            </p>
          ) : null}
          {partition.warnings.length > 0 ? (
            <ul className="info-list small disk-warnings">
              {partition.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>
    </section>
  );
}
