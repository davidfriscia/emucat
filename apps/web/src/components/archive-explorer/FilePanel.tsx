import type {
  ArchiveEntryDetails,
  ArchivePreviewKind,
  ArchivePreviewMode,
  DiskFact,
  GuestEntryDetails,
} from '@emucat/contracts';
import { DISK_EXPLORE_MIN_BYTES } from '@emucat/contracts';
import {
  ArrowLeft,
  Binary,
  BookOpen,
  ChevronRight,
  Copy,
  Download,
  FileText,
  FileType,
  FolderOpen,
  HardDrive,
  Image,
  Info,
  TriangleAlert,
  X,
  type LucideIcon,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { ArchivePreviewBytes } from '../../api';
import { useAsync } from '../../useAsync';
import { formatBytes } from '../Agents';
import { LoadingState } from '../States';
import {
  IconButton,
  IconToggleButton,
  Toolbar,
  ToolbarGroup,
  ToolbarSpacer,
} from '../ui/IconButton';
import { FileTypeIcon, fileIconKind } from '../ui/FileTypeIcon';
import { InfoPopover } from '../ui/Popover';
import { StatusItem, ViewerChromeContext } from './chrome';
import { PreviewProblem, problemText } from './problems';
import { partitionLabel, type Crumb, type DiskContext, type FileSource } from './source';
import { HexViewer, ImageViewer, MarkdownViewer, TextViewer } from './viewers';

/** PDF.js is large, so it is only loaded when a PDF is opened. */
const PdfViewer = lazy(() => import('./PdfViewer'));

export const MODES: Record<
  ArchivePreviewMode,
  { text: string; icon: LucideIcon; tooltip: string }
> = {
  text: { text: 'Text', icon: FileText, tooltip: 'Text' },
  rendered: { text: 'Rendered', icon: BookOpen, tooltip: 'Rendered Markdown' },
  image: { text: 'Image', icon: Image, tooltip: 'Image' },
  pdf: { text: 'PDF', icon: FileType, tooltip: 'PDF document' },
  hex: { text: 'Hex', icon: Binary, tooltip: 'Hexadecimal bytes' },
};

const KIND_TEXT: Record<ArchiveEntryDetails['detected']['kind'], string> = {
  text: 'Text',
  markdown: 'Markdown',
  image: 'Image',
  pdf: 'PDF document',
  binary: 'Binary data',
};

const FORMAT_TEXT: Record<string, string> = {
  zip: 'ZIP',
  tar: 'TAR',
  ova: 'OVA (TAR)',
  gzip: 'GZIP',
  'tar.gz': 'TAR.GZ',
};

const previewKind = (mode: ArchivePreviewMode): Exclude<ArchivePreviewKind, 'hex'> | null =>
  mode === 'rendered' || mode === 'text'
    ? 'text'
    : mode === 'image'
      ? 'image'
      : mode === 'pdf'
        ? 'pdf'
        : null;

const timestamp = (value: string) => value.replace('T', ' ').replace(/\.\d+Z$|Z$/, '');

/** Files at least this large, with no disk image's name, may still be offered for browsing as one. */
const DISK_PROBE_MIN_BYTES = DISK_EXPLORE_MIN_BYTES;

export const FILESYSTEM_TEXT: Record<string, string> = {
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

export const SCHEME_TEXT: Record<string, string> = {
  mbr: 'MBR',
  gpt: 'GPT',
  superfloppy: 'None (a filesystem across the whole disk)',
  optical: 'Optical volume',
  none: 'None found',
};

export const SOURCE_TEXT: Record<string, string> = {
  'zip-stored': 'Stored in the ZIP archive: read where it lies, only the ranges needed',
  'tar-member': 'A member of the TAR (OVA) archive: read where it lies, only the ranges needed',
  'zip-deflated-memory':
    'Deflated in the ZIP archive: small enough to be inflated whole into the server’s memory and checked against its CRC-32',
  'zip-deflated-index':
    'Deflated in the ZIP archive: read once in full and checked against its CRC-32, then read at random through an index of checkpoints kept in the server’s memory',
  'zip-deflated-seekable':
    'Deflated in the ZIP archive with restart points: read at random through the seek index embedded in the archive, decoding only the segments needed',
};

function Facts({ facts }: { facts: DiskFact[] }) {
  return (
    <>
      {facts.map((fact) => (
        <FactRow key={`${fact.label}:${fact.value}`} label={fact.label} value={fact.value} />
      ))}
    </>
  );
}

function FactRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd className="text-break">{value}</dd>
    </>
  );
}

/**
 * What the server read of a disk image (decision 0062): the image, its partition table, and for a guest file its
 * partition, filesystem and own entry. Every value is what the disk's own structures say.
 */
function DiskFacts({ disk, details }: { disk: DiskContext; details: GuestEntryDetails | null }) {
  const { summary, partition } = disk;
  const guest = details?.guest ?? null;
  const volume = disk.volume ?? (partition ? { ...partition.filesystem } : null);
  return (
    <>
      {partition ? (
        <>
          <h4 className="info-section">Guest file</h4>
          <dl className="info-facts">
            {guest?.entry.shortName ? (
              <FactRow label="Short name" value={guest.entry.shortName} />
            ) : null}
            {guest?.entry.createdAt ? (
              <FactRow label="Created" value={timestamp(guest.entry.createdAt)} />
            ) : null}
            {guest?.entry.accessedAt ? (
              <FactRow label="Accessed" value={timestamp(guest.entry.accessedAt)} />
            ) : null}
            {guest && guest.entry.attributes.length > 0 ? (
              <FactRow label="Attributes" value={guest.entry.attributes.join(', ')} />
            ) : null}
            {guest ? <Facts facts={guest.facts} /> : null}
          </dl>
          <h4 className="info-section">Filesystem</h4>
          <dl className="info-facts">
            <FactRow
              label="Type"
              value={FILESYSTEM_TEXT[volume?.type ?? 'unknown'] ?? volume?.type ?? ''}
            />
            {volume?.label ? <FactRow label="Label" value={volume.label} /> : null}
            <Facts facts={volume?.facts ?? []} />
          </dl>
          <h4 className="info-section">Partition</h4>
          <dl className="info-facts">
            <FactRow label="Partition" value={partitionLabel(partition)} />
            <FactRow label="Type" value={partition.typeLabel} />
            {partition.name ? <FactRow label="Name" value={partition.name} /> : null}
            <FactRow
              label="Location"
              value={`From byte ${partition.startBytes.toLocaleString('en')} (sector ${partition.startSector.toLocaleString('en')}), ${formatBytes(partition.sizeBytes)}`}
            />
            {partition.bootable !== null ? (
              <FactRow label="Bootable" value={partition.bootable ? 'Yes' : 'No'} />
            ) : null}
          </dl>
        </>
      ) : null}
      <h4 className="info-section">Disk image</h4>
      <dl className="info-facts">
        <FactRow label="Format" value={summary.disk.label} />
        <FactRow
          label="Disk size"
          value={`${formatBytes(summary.disk.virtualSizeBytes)} (${summary.disk.virtualSizeBytes.toLocaleString('en')} bytes) as the guest sees it`}
        />
        <FactRow label="Sector size" value={`${summary.disk.sectorSize} bytes`} />
        <Facts facts={summary.disk.facts} />
        <FactRow label="Partition table" value={SCHEME_TEXT[summary.scheme] ?? summary.scheme} />
        <Facts facts={summary.schemeFacts} />
        {partition === null
          ? summary.partitions.map((item) => (
              <FactRow
                key={item.id}
                label={partitionLabel(item)}
                value={[
                  FILESYSTEM_TEXT[item.filesystem.type] ?? item.filesystem.type,
                  item.filesystem.label ? `“${item.filesystem.label}”` : null,
                  formatBytes(item.sizeBytes),
                  item.typeLabel,
                ]
                  .filter(Boolean)
                  .join(', ')}
              />
            ))
          : null}
        <FactRow label="Read" value={SOURCE_TEXT[summary.entry.source] ?? summary.entry.source} />
      </dl>
      {[...summary.warnings, ...(partition?.warnings ?? [])].length > 0 ? (
        <ul className="info-list">
          {[...summary.warnings, ...(partition?.warnings ?? [])].map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

function CopyValue({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="info-hash">
      <code>{value}</code>
      <IconButton
        icon={Copy}
        label={copied ? `${label} copied` : `Copy ${label}`}
        onClick={() => {
          void navigator.clipboard?.writeText(value).then(
            () => setCopied(true),
            () => setCopied(false),
          );
        }}
      />
    </span>
  );
}

/**
 * Everything known about the file, on demand. What each value rests on is said: declared by the archive that holds
 * it, verified by reading the file, or recorded in the EmuCat manifest (a trusted record of the outer archive only).
 */
export function FileFacts({
  source,
  details,
  verified,
}: {
  source: FileSource;
  details: ArchiveEntryDetails | null;
  verified: ArchivePreviewBytes['integrity'] | null;
}) {
  const entry = details?.entry ?? source.listing;
  const sha = details ? (details.manifestSha256 ?? entry.sha256) : entry.sha256;
  const nested = source.origin === 'nested';
  const guest = source.origin === 'guest';
  return (
    <>
      <dl className="info-facts">
        <dt>Name</dt>
        <dd className="text-break">{entry.name}</dd>
        <dt>Location</dt>
        <dd className="text-break">
          <code>{source.displayPath}</code>
        </dd>
        <dt>Size</dt>
        <dd>
          {formatBytes(entry.sizeBytes ?? 0)} ({(entry.sizeBytes ?? 0).toLocaleString('en')} bytes)
        </dd>
        {details && !guest ? (
          <>
            <dt>Stored as</dt>
            <dd>
              {details.compression === 'deflated'
                ? `Deflated${entry.compressedSizeBytes !== null ? `, ${formatBytes(entry.compressedSizeBytes)} stored` : ''}`
                : 'Stored, uncompressed'}
            </dd>
            <dt>Type</dt>
            <dd>
              {KIND_TEXT[details.detected.kind]}
              {details.detected.format !== details.detected.kind
                ? ` (${details.detected.format.toUpperCase()})`
                : ''}
              , from its contents
              {details.detected.encoding ? `; ${details.detected.encoding.name}` : ''}
            </dd>
          </>
        ) : null}
        {entry.modifiedAt ? (
          <>
            <dt>Modified</dt>
            <dd>{timestamp(entry.modifiedAt)}</dd>
          </>
        ) : null}
      </dl>
      <h4 className="info-section">Integrity</h4>
      <dl className="info-facts">
        {details?.crc32 ? (
          <>
            <dt>CRC-32</dt>
            <dd>
              <CopyValue value={details.crc32} label="CRC-32" />
              <div className="info-note">
                Declared by {nested ? 'the nested archive' : 'the archive'}.
              </div>
            </dd>
          </>
        ) : null}
        {sha ? (
          <>
            <dt>SHA-256</dt>
            <dd>
              <CopyValue value={sha} label="SHA-256" />
              <div className="info-note">From the EmuCat manifest of this version.</div>
            </dd>
          </>
        ) : nested ? (
          <>
            <dt>SHA-256</dt>
            <dd className="info-note">
              Not recorded. The EmuCat manifest covers the files of the outer archive, not the files
              inside a nested one.
            </dd>
          </>
        ) : null}
        <dt>Checked</dt>
        <dd>
          {guest
            ? verified === 'complete' || verified === 'verified'
              ? 'Read whole from the disk image. A guest filesystem records no checksum of its files, and the image’s own checksums cover the whole image only, so nothing could verify it.'
              : 'Not read whole yet. A guest filesystem records no checksum of its files, so a file read from a disk is never verified.'
            : verified === 'verified'
              ? nested
                ? 'Read whole in this browser: it matched the CRC-32 its archive records. That detects damage; it is not proof of origin.'
                : 'Read whole by the server: it matched its recorded checksum.'
              : verified === 'complete'
                ? 'Read whole. Its archive format records no checksum.'
                : 'Not read whole yet. A partial preview is never checked.'}
        </dd>
      </dl>
      {source.disk ? (
        <DiskFacts
          disk={source.disk}
          details={guest && details ? (details as GuestEntryDetails) : null}
        />
      ) : null}
      {source.container ? (
        <>
          <h4 className="info-section">Nested archive</h4>
          <dl className="info-facts">
            <dt>Inside</dt>
            <dd className="text-break">{source.container.chain.join(' › ')}</dd>
            <dt>Format</dt>
            <dd>
              {FORMAT_TEXT[source.container.format] ?? source.container.format}, level{' '}
              {source.container.depth}
            </dd>
            <dt>Read</dt>
            <dd>
              In this browser, from {formatBytes(source.container.payloadBytes)} held in memory. Its
              outermost archive was downloaded once, whole, through the server’s single-file
              download, which verified it.
            </dd>
          </dl>
        </>
      ) : null}
      {details ? (
        <>
          <h4 className="info-section">Previews and download</h4>
          <ul className="info-list">
            <li>
              {details.download.allowed
                ? `Can be downloaded (up to ${formatBytes(details.download.maxBytes)} a file).`
                : downloadRefusal(details)}
            </li>
            {Object.values(details.unavailable).map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
            <li>
              Text is previewed up to {formatBytes(details.limits.textBytes)}, images up to{' '}
              {formatBytes(details.limits.imageBytes)}, PDF up to{' '}
              {formatBytes(details.limits.pdfBytes)}.
            </li>
          </ul>
        </>
      ) : null}
    </>
  );
}

export const downloadRefusal = (details: ArchiveEntryDetails) =>
  details.download.maxBytes === 0
    ? 'Single-file downloads are turned off on this server. Restore the version to get it.'
    : `Files larger than ${formatBytes(details.download.maxBytes)} cannot be downloaded one at a time. Restore the version to get it.`;

type DownloadState =
  | { status: 'idle' }
  | { status: 'running'; received: number }
  | { status: 'error'; error: unknown }
  | { status: 'done'; integrity: FileSource['integrityScope'] };

export function useDownload(source: FileSource) {
  const [state, setState] = useState<DownloadState>({ status: 'idle' });
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const start = async (name: string) => {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setState({ status: 'running', received: 0 });
    try {
      const blob = await source.download({
        signal: current.signal,
        onProgress: (received) => setState({ status: 'running', received }),
      });
      if (current.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = safeDownloadName(name);
      link.rel = 'noopener';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setState({ status: 'done', integrity: source.integrityScope });
    } catch (error) {
      if (!current.signal.aborted) setState({ status: 'error', error });
    }
  };
  const cancel = () => {
    controller.current?.abort();
    setState({ status: 'idle' });
  };
  return { state, start, cancel, dismiss: () => setState({ status: 'idle' }) };
}

/** A name the browser can save under: no separators, control or reserved characters, never empty. */
export function safeDownloadName(name: string): string {
  const cleaned = [...name]
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code < 0x20 || code === 0x7f || '<>:"/\\|?*'.includes(character) ? '_' : character;
    })
    .join('')
    .replace(/^[\s.]+|[\s.]+$/gu, '');
  return (cleaned || 'download').slice(0, 200);
}

function PreviewBody({
  details,
  mode,
  cached,
  converter,
  onIntegrity,
}: {
  details: ArchiveEntryDetails;
  mode: Exclude<ArchivePreviewMode, 'hex'>;
  cached: (kind: Exclude<ArchivePreviewKind, 'hex'>) => Promise<ArchivePreviewBytes>;
  converter: string;
  onIntegrity: (integrity: ArchivePreviewBytes['integrity']) => void;
}) {
  const kind = previewKind(mode) as Exclude<ArchivePreviewKind, 'hex'>;
  const load = useCallback(() => cached(kind), [cached, kind]);
  const { state, reload } = useAsync(load);
  const integrity = state.status === 'success' ? state.data.integrity : null;
  useEffect(() => {
    if (integrity) onIntegrity(integrity);
  }, [integrity, onIntegrity]);
  if (state.status === 'loading') return <LoadingState label="Reading the file" />;
  if (state.status === 'error') return <PreviewProblem error={state.error} onRetry={reload} />;
  const preview: ArchivePreviewBytes = state.data;
  const { path } = details.entry;
  if (mode === 'image') return <ImageViewer preview={preview} path={path} converter={converter} />;
  if (mode === 'pdf') {
    return (
      <Suspense fallback={<LoadingState label="Loading the PDF viewer" />}>
        <PdfViewer preview={preview} path={path} />
      </Suspense>
    );
  }
  if (mode === 'rendered') return <MarkdownViewer preview={preview} path={path} />;
  return (
    <TextViewer
      preview={preview}
      path={path}
      language={details.detected.language}
      detected={details.detected.encoding}
    />
  );
}

export function Breadcrumb({
  crumbs,
  onReveal,
}: {
  crumbs: Crumb[];
  onReveal: (rowKey: string) => void;
}) {
  if (crumbs.length <= 1) return null;
  return (
    <nav className="archive-breadcrumb" aria-label="Location">
      <ol>
        {crumbs.map((crumb, index) => {
          const last = index === crumbs.length - 1;
          return (
            <li key={`${index}:${crumb.label}`}>
              {index > 0 ? (
                <ChevronRight size={12} aria-hidden="true" className="crumb-separator" />
              ) : null}
              {last || crumb.rowKey === null ? (
                <span
                  aria-current={last ? 'location' : undefined}
                  className={crumb.kind === 'archive' ? 'crumb-archive' : undefined}
                >
                  {crumb.label}
                </span>
              ) : (
                <button
                  type="button"
                  className={`crumb-link ${crumb.kind === 'archive' ? 'crumb-archive' : ''}`}
                  title={
                    crumb.kind === 'archive'
                      ? `Show the archive ${crumb.label}`
                      : crumb.kind === 'disk'
                        ? `Show the disk image ${crumb.label}`
                        : crumb.kind === 'partition'
                          ? `Show ${crumb.label}`
                          : `Show the directory ${crumb.label}`
                  }
                  onClick={() => onReveal(crumb.rowKey as string)}
                >
                  {crumb.label}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/**
 * The right panel: one file, with a compact header, one contextual toolbar, the preview filling the rest, and a
 * status bar (decision 0058). Mounted once per selected file, so that choosing another file aborts what this one
 * still had in flight and nothing it receives late can replace the newer file. Its details and metadata are shown
 * on demand (the Info button), never above the preview.
 */
export function FilePanel({
  source,
  onBack,
  onReveal,
  onBrowse,
  onBrowseDisk,
  diskRefusal,
}: {
  source: FileSource;
  onBack: () => void;
  /** Shows a breadcrumb's directory or archive in the tree. */
  onReveal: (rowKey: string) => void;
  /** Opens this file, an archive or a disk image, in the tree. */
  onBrowse: (rowKey: string) => void;
  /** Opens this file in the tree as a disk image, although its name does not say it is one. */
  onBrowseDisk?: (rowKey: string) => void;
  /** Why the server refused to explore this file as a disk image, when it was asked to. */
  diskRefusal?: unknown;
}) {
  const load = useCallback(
    (signal: AbortSignal) =>
      source.problem ? Promise.reject(new Error(source.problem)) : source.details(signal),
    [source],
  );
  const { state, reload } = useAsync(load);
  const [chosen, setChosen] = useState<ArchivePreviewMode | null>(null);
  const [verified, setVerified] = useState<ArchivePreviewBytes['integrity'] | null>(null);
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<HTMLDivElement | null>(null);
  const details = state.status === 'success' ? state.data : null;
  const download = useDownload(source);
  // One request per kind of preview for this file, shared by its modes (Text and Rendered read the same bytes), and
  // aborted with the panel.
  const previews = useRef(new Map<ArchivePreviewKind, Promise<ArchivePreviewBytes>>());
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const requests = previews.current;
    return () => {
      lifetime.current?.abort();
      lifetime.current = null;
      requests.clear();
    };
  }, []);
  const cached = useCallback(
    (kind: Exclude<ArchivePreviewKind, 'hex'>) => {
      let request = previews.current.get(kind);
      if (!request) {
        // Made on first use: a child's effect runs before this component's own.
        lifetime.current ??= new AbortController();
        request = source.preview(kind, lifetime.current.signal);
        // A failure is not kept: trying the mode again asks again.
        request.catch(() => previews.current.delete(kind));
        previews.current.set(kind, request);
      }
      return request;
    },
    [source],
  );
  const onIntegrity = useCallback((integrity: ArchivePreviewBytes['integrity']) => {
    setVerified((current) =>
      current === 'verified' || current === 'complete' ? current : integrity,
    );
  }, []);
  const readHex = useCallback(
    (offset: number, signal: AbortSignal) => source.hex(offset, signal),
    [source],
  );
  const mode = chosen && details?.modes.includes(chosen) ? chosen : (details?.modes[0] ?? null);
  // Any large enough binary file can be explored as a disk, whatever its name (86Box disks often have none): the
  // server decides from its structure, and refuses what is not a disk.
  const explorable =
    source.origin === 'remote' &&
    !source.archiveRowKey &&
    onBrowseDisk !== undefined &&
    details?.detected.kind === 'binary' &&
    (details.entry.sizeBytes ?? 0) >= DISK_PROBE_MIN_BYTES;
  // When its first bytes hold a disk's structure (M3), the file is a potential disk image: its panel says so and offers
  // to explore it, instead of loading its bytes first. Only exploring it makes it a disk.
  const candidate =
    explorable && !diskRefusal && details?.diskCandidate?.verdict === 'disk'
      ? details.diskCandidate
      : null;
  const maybe = explorable && !diskRefusal && details?.diskCandidate?.verdict === 'undecided';
  const [bytesChosen, setBytesChosen] = useState(false);
  const showCandidate = candidate !== null && !bytesChosen && chosen === null;
  const iconKind = fileIconKind(source.name, {
    archive: source.archiveRowKey !== null,
    detected: details?.detected.kind ?? null,
  });
  const entryName = details?.entry.name ?? source.name;

  return (
    <section className="archive-file-panel" aria-label={`File ${source.name}`}>
      <header className="archive-file-header">
        <IconButton icon={ArrowLeft} label="Back to files" className="d-md-none" onClick={onBack} />
        <FileTypeIcon kind={iconKind} size={20} className="flex-shrink-0" />
        <div className="min-w-0 flex-grow-1">
          <h3 className="archive-file-name" title={source.displayPath}>
            {source.name}
          </h3>
          <Breadcrumb crumbs={source.location} onReveal={onReveal} />
        </div>
      </header>
      <Toolbar label="File actions" className="archive-file-toolbar">
        {details && details.modes.length > 1 ? (
          <ToolbarGroup label="Preview mode">
            {details.modes.map((option) => (
              <IconToggleButton
                key={option}
                icon={MODES[option].icon}
                label={MODES[option].text}
                tooltip={MODES[option].tooltip}
                pressed={option === mode}
                onPressedChange={() => setChosen(option)}
              />
            ))}
          </ToolbarGroup>
        ) : null}
        {/* The current viewer's own controls arrive here. */}
        <div ref={setToolbar} className="icon-toolbar-slot" />
        <ToolbarSpacer />
        {source.archiveRowKey ? (
          <IconButton
            icon={source.browseAs === 'disk' ? HardDrive : FolderOpen}
            label={source.browseAs === 'disk' ? 'Browse this disk image' : 'Browse this archive'}
            onClick={() => onBrowse(source.archiveRowKey as string)}
          />
        ) : explorable && !showCandidate && !maybe ? (
          <IconButton
            icon={HardDrive}
            label="Explore as disk image"
            tooltip="Read this file as a disk image: its partitions and filesystems"
            showLabel
            onClick={() => onBrowseDisk?.(source.key)}
          />
        ) : null}
        {details ? (
          download.state.status === 'running' ? (
            <IconButton icon={X} label="Cancel the download" onClick={download.cancel} />
          ) : (
            <IconButton
              icon={Download}
              label="Download file"
              tooltip={details.download.allowed ? undefined : 'Too large to download on its own'}
              disabled={!details.download.allowed}
              onClick={() => void download.start(entryName)}
            />
          )
        ) : null}
        <InfoPopover icon={Info} label="File information" title={entryName} wide>
          {() => <FileFacts source={source} details={details} verified={verified} />}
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
        <div className="archive-preview" data-mode={mode ?? 'none'}>
          {source.problem ? (
            <div className="alert alert-secondary small" role="status">
              {source.problem} Its details are under File information.
            </div>
          ) : null}
          {state.status === 'loading' && !source.problem ? (
            <LoadingState label="Reading the file’s details" />
          ) : null}
          {state.status === 'error' && !source.problem ? (
            <PreviewProblem error={state.error} onRetry={reload} />
          ) : null}
          {diskRefusal ? (
            <div className="alert alert-secondary small py-1 px-2 mb-1" role="status">
              Not explored as a disk image:{' '}
              {problemText(diskRefusal, 'The server did not recognize it as one.')}
            </div>
          ) : null}
          {maybe ? (
            <div className="disk-candidate disk-candidate-inline" role="note">
              <HardDrive size={16} aria-hidden="true" className="flex-shrink-0" />
              <span className="flex-grow-1">
                This file may be a disk image: its first bytes do not settle it.
              </span>
              <IconButton
                icon={HardDrive}
                label="Explore as disk image"
                tooltip="Read this file as a disk image: its partitions and filesystems"
                showLabel
                onClick={() => onBrowseDisk?.(source.key)}
              />
            </div>
          ) : null}
          {details && showCandidate ? (
            <div className="disk-candidate" role="region" aria-label="Potential disk image">
              <div className="d-flex align-items-start gap-2">
                <HardDrive size={20} aria-hidden="true" className="flex-shrink-0 mt-1" />
                <div className="min-w-0">
                  <p className="mb-1 fw-semibold">This file looks like a disk image.</p>
                  <p className="small mb-1">
                    Its first bytes hold {candidate?.structure ?? 'a disk’s structure'}, although
                    its name does not say it is a disk image. Exploring it reads its partitions and
                    filesystems; the server decides from its structure, and says so if it is not
                    one.
                  </p>
                  {details.compression === 'deflated' ? (
                    <p className="small text-body-secondary mb-1">
                      It is compressed in the archive. A large compressed image is read once in
                      full, to build an index, before it can be explored: at once when it is small
                      enough, otherwise only when you ask.
                    </p>
                  ) : null}
                </div>
              </div>
              <div className="d-flex flex-wrap gap-2 mt-1">
                <IconButton
                  icon={HardDrive}
                  label="Explore as disk image"
                  tooltip="Read this file as a disk image: its partitions and filesystems"
                  showLabel
                  variant="primary"
                  onClick={() => onBrowseDisk?.(source.key)}
                />
                <IconButton
                  icon={Binary}
                  label="Show its bytes"
                  tooltip="Hexadecimal bytes"
                  showLabel
                  onClick={() => setBytesChosen(true)}
                />
              </div>
            </div>
          ) : details && mode ? (
            mode === 'hex' ? (
              <HexViewer read={readHex} details={details} />
            ) : (
              <PreviewBody
                key={mode}
                details={details}
                mode={mode}
                cached={cached}
                converter={source.origin === 'nested' ? 'in your browser' : 'by the server'}
                onIntegrity={onIntegrity}
              />
            )
          ) : null}
        </div>
        <footer className="archive-status-bar" aria-label="File status">
          {details && details.detected.kind === 'binary' && !showCandidate ? (
            <StatusItem icon={null}>
              No preview for this kind of file: its bytes are shown.
            </StatusItem>
          ) : null}
          {details
            ? Object.values(details.unavailable).map((reason) => (
                <StatusItem key={reason} tone="warning">
                  {reason} Only the hexadecimal view is available.
                </StatusItem>
              ))
            : null}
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
              {download.state.integrity === 'server'
                ? 'Downloaded and verified.'
                : download.state.integrity === 'nested-crc'
                  ? 'Saved from the nested archive, after matching its CRC-32.'
                  : download.state.integrity === 'guest-none'
                    ? 'Saved from the disk image (its filesystem records no checksum).'
                    : 'Saved from the nested archive (its format records no checksum).'}
            </StatusItem>
          ) : null}
          <div ref={setStatus} className="archive-status-slot" />
        </footer>
      </ViewerChromeContext.Provider>
    </section>
  );
}
