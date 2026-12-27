import { useCaptureGalleryRefresh } from '../components/CaptureScreenshot';
import {
  adminVmRoute,
  browserGalleryPath,
  browserVmRoute,
  browserWorkbenchRoute,
  EMULATOR_LABELS,
  publicMediaPath,
  publicVmRoute,
  vmTitle,
  type PublicGalleryMedia,
  type PublicBrowserVmDetail,
  type PublicMedia,
  type PublicVmDetail,
  type BrowserVmIdentity,
  type BrowserVmDetail,
  type VmIdentity,
} from '@emucat/contracts';
import { useCallback, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { PublicVmNotes } from '../components/VmNotes';
import {
  ApiRequestError,
  changeBrowserVmMetadata,
  changeBrowserVmVisibility,
  fetchBrowserVm,
  fetchPublicBrowserVm,
  fetchPublicVm,
  removeBrowserVm,
} from '../api';
import { useAuth } from '../auth';
import { EmulatorBadge, VisibilityBadge } from '../components/Catalog';
import { VmLaunchDialog } from '../components/Execution';
import {
  CardSizeControl,
  MainScreenshot,
  ThumbnailGrid,
  useGalleryCardSize,
  useImageViewer,
  type GalleryItem,
} from '../components/Gallery';
import { EmptyState, ErrorState, FormError, LoadingState } from '../components/States';
import { ConfirmDestructive } from '../components/Dialogs';
import { TagList } from '../components/TagList';
import { VmVersionHistory } from '../components/Versions';
import { useBrowserVmRouteIdentity, useVmRouteIdentity } from '../navigation';
import { useAsync } from '../useAsync';
import { nvramCapabilityLabel } from '../nvram-labels';
import { BrowserHardwareSummary } from './BrowserVmCreatorPage';

function MissingVm({ browser = false }: { browser?: boolean }) {
  return (
    <>
      <title>Not available · EmuCat</title>
      <EmptyState
        title="This virtual machine is not available"
        action={
          <Link to="/" className="btn btn-outline-primary">
            Back to the catalog
          </Link>
        }
      >
        {browser
          ? 'It does not exist, or you do not have access.'
          : 'It does not exist, or it is not public.'}
      </EmptyState>
    </>
  );
}

/**
 * The page's main action. Launching is for administrators, so everyone else is told what it takes rather
 * than shown a button that fails.
 */
function LaunchAction({ vm, title }: { vm: VmIdentity; title: string }) {
  const { state: auth } = useAuth();
  const [open, setOpen] = useState(false);

  if (auth.status === 'loading') {
    return (
      <button type="button" className="btn btn-primary btn-lg vm-launch-button" disabled>
        Launch VM
      </button>
    );
  }
  if (auth.status !== 'authenticated') {
    return (
      <Link
        to={`/login?next=${encodeURIComponent(publicVmRoute(vm))}`}
        className="btn btn-primary btn-lg vm-launch-button"
      >
        Sign in to launch
      </Link>
    );
  }
  if (auth.session.user.role !== 'admin') {
    return (
      <div className="vm-launch-button">
        <button
          type="button"
          className="btn btn-primary btn-lg w-100"
          disabled
          aria-describedby="launch-help"
        >
          Launch VM
        </button>
        <div id="launch-help" className="form-text mt-1">
          Only administrators can launch VMs.
        </div>
      </div>
    );
  }
  return (
    <>
      <button
        type="button"
        className="btn btn-primary btn-lg vm-launch-button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        Launch VM
      </button>
      {open ? <VmLaunchDialog vm={vm} title={title} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** What the catalog knows about the VM: nothing more is invented for the page. */
function GeneralInformation({
  vm,
  main,
  onOpen,
}: {
  vm: PublicVmDetail | PublicBrowserVmDetail;
  main: GalleryItem | null;
  onOpen: (id: string, opener: HTMLElement) => void;
}) {
  const count = vm.gallery.length;
  return (
    <section className="card vm-info mb-4" aria-labelledby="vm-info-heading">
      <div className="card-body">
        <h2 id="vm-info-heading" className="h5 card-title">
          General information
        </h2>
        <div className="vm-info-layout">
          <div className="vm-info-cover">
            <MainScreenshot item={main} onOpen={onOpen} />
          </div>
          <div className="vm-info-text">
            <dl className="vm-facts">
              <div>
                <dt>Emulator</dt>
                <dd>
                  {vm.emulatorType === 'pcjs' ? 'PCjs (browser)' : EMULATOR_LABELS[vm.emulatorType]}
                </dd>
              </div>
              <div>
                <dt>VM name</dt>
                <dd className="vm-identity">{vm.vmName}</dd>
              </div>
              <div>
                <dt>Screenshots</dt>
                <dd>{count === 0 ? 'None yet' : count}</dd>
              </div>
            </dl>
            <h3 className="h6 mt-3">Description</h3>
            {vm.description ? (
              <p className="vm-description mb-0">{vm.description}</p>
            ) : (
              <p className="small text-body-secondary mb-0">No description yet.</p>
            )}
            <TagList tags={vm.tags} label={`Tags of ${vmTitle(vm)}`} className="mt-3" />
          </div>
        </div>
      </div>
    </section>
  );
}

function ScreenshotGallery({
  items,
  onOpen,
  registerThumbnail,
  openId,
}: {
  items: readonly GalleryItem[];
  onOpen: (id: string, opener: HTMLElement) => void;
  registerThumbnail: (id: string, element: HTMLElement | null) => void;
  openId: string | null;
}) {
  const [size, setSize] = useGalleryCardSize();
  if (items.length === 0) {
    return <p className="small text-body-secondary">There are no screenshots yet.</p>;
  }
  return (
    <section aria-labelledby="screenshots-heading">
      <div className="d-flex flex-wrap align-items-center gap-2 mb-2">
        <h2 id="screenshots-heading" className="h5 mb-0">
          Screenshots
        </h2>
        <span className="small text-body-secondary flex-grow-1">
          {items.length === 1 ? '1 image' : `${items.length} images`}
        </span>
        <CardSizeControl value={size} onChange={setSize} />
      </div>
      <ThumbnailGrid
        items={items}
        onOpen={onOpen}
        registerThumbnail={registerThumbnail}
        openId={openId}
        size={size}
      />
    </section>
  );
}

type DetailTab = 'screenshots' | 'versions';

/**
 * The third part of the page. Everyone sees the gallery. Administrators also get a tab for the version
 * history, which is never public (decision 0039); the gallery stays the default, so the page reads the
 * same for them until they choose otherwise.
 */
function DetailTabs({
  vm,
  isAdmin,
  gallery,
}: {
  vm: VmIdentity;
  isAdmin: boolean;
  gallery: React.ReactNode;
}) {
  const [tab, setTab] = useState<DetailTab>('screenshots');
  const tabs = useRef<Record<DetailTab, HTMLButtonElement | null>>({
    screenshots: null,
    versions: null,
  });
  if (!isAdmin) return <>{gallery}</>;
  const order: DetailTab[] = ['screenshots', 'versions'];
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = order.indexOf(tab);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? order.length - 1
          : (index + (event.key === 'ArrowRight' ? 1 : order.length - 1)) % order.length;
    const chosen = order[next] as DetailTab;
    setTab(chosen);
    tabs.current[chosen]?.focus();
  };
  const label: Record<DetailTab, string> = {
    screenshots: 'Screenshots',
    versions: 'Version history',
  };
  return (
    <div>
      <div role="tablist" aria-label="VM details" className="nav nav-tabs mb-3" onKeyDown={onKey}>
        {order.map((item) => (
          <button
            key={item}
            ref={(element) => {
              tabs.current[item] = element;
            }}
            type="button"
            role="tab"
            id={`vm-tab-${item}`}
            aria-controls={`vm-panel-${item}`}
            aria-selected={tab === item}
            tabIndex={tab === item ? 0 : -1}
            className={`nav-link${tab === item ? ' active' : ''}`}
            onClick={() => setTab(item)}
          >
            {label[item]}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`vm-panel-${tab}`} aria-labelledby={`vm-tab-${tab}`} tabIndex={0}>
        {tab === 'screenshots' ? gallery : <VmVersionHistory vm={vm} />}
      </div>
    </div>
  );
}

function galleryItems(
  title: string,
  gallery: readonly PublicGalleryMedia[],
  mainImage: PublicMedia | null,
  mediaPath = publicMediaPath,
): GalleryItem[] {
  return gallery.map((image, index) => ({
    id: image.id,
    label:
      image.id === mainImage?.id ? `Screenshot of ${title}` : `Screenshot ${index + 1} of ${title}`,
    thumbnailSrc: mediaPath(image.id, 'thumbnail'),
    fullSrc: mediaPath(image.id, 'full'),
    widthPx: image.widthPx,
    heightPx: image.heightPx,
    isMain: image.id === mainImage?.id,
    tags: image.tags,
  }));
}

function VmDetailContent({ vm, isAdmin }: { vm: PublicVmDetail; isAdmin: boolean }) {
  const title = vmTitle(vm);
  const items = useMemo(
    () => galleryItems(title, vm.gallery, vm.mainImage),
    [title, vm.gallery, vm.mainImage],
  );
  // One viewer for the cover and the thumbnails, so that it moves through the whole gallery from either.
  const { open, registerThumbnail, viewer, openId } = useImageViewer(items);
  const main = items.find((item) => item.isMain) ?? null;
  return (
    <article>
      <title>{`${title} · EmuCat`}</title>
      <nav aria-label="Breadcrumb" className="small mb-3">
        <Link to="/">
          <span aria-hidden="true">← </span>Back to the catalog
        </Link>
      </nav>
      <header className="vm-detail-header mb-4">
        <div className="vm-detail-heading">
          <div className="d-flex flex-wrap align-items-center gap-2 mb-1">
            <h1 className="h2 mb-0">{title}</h1>
            <EmulatorBadge emulatorType={vm.emulatorType} />
          </div>
          {title !== vm.vmName ? (
            <p className="small text-body-secondary vm-identity mb-0">{vm.vmName}</p>
          ) : null}
        </div>
        <div className="vm-detail-actions">
          <LaunchAction vm={vm} title={title} />
          {isAdmin ? (
            <Link to={adminVmRoute(vm)} className="btn btn-outline-primary">
              Manage this VM
            </Link>
          ) : null}
        </div>
      </header>
      <GeneralInformation vm={vm} main={main} onOpen={open} />
      <PublicVmNotes vm={vm} />
      <DetailTabs
        vm={vm}
        isAdmin={isAdmin}
        gallery={
          <ScreenshotGallery
            items={items}
            onOpen={open}
            registerThumbnail={registerThumbnail}
            openId={openId}
          />
        }
      />
      {viewer}
    </article>
  );
}

function VmDetail({ identity }: { identity: VmIdentity }) {
  const { emulatorType, vmName } = identity;
  const load = useCallback(
    (signal: AbortSignal) => fetchPublicVm({ emulatorType, vmName }, signal),
    [emulatorType, vmName],
  );
  const { state, reload, setData } = useAsync(load);
  const refreshCapturedMedia = useCallback(() => {
    void fetchPublicVm({ emulatorType, vmName }).then(setData, () => undefined);
  }, [emulatorType, vmName, setData]);
  useCaptureGalleryRefresh({ emulatorType, vmName }, refreshCapturedMedia);
  const { state: auth } = useAuth();
  const isAdmin = auth.status === 'authenticated' && auth.session.user.role === 'admin';

  if (state.status === 'loading') return <LoadingState label="Loading the virtual machine" />;
  if (state.status === 'error') {
    if (state.error instanceof ApiRequestError && state.error.status === 404) {
      // A private VM is still this administrator's to see, on the page that checks that they may.
      if (auth.status === 'loading') return <LoadingState label="Loading the virtual machine" />;
      if (isAdmin) return <Navigate to={adminVmRoute(identity)} replace />;
      return <MissingVm />;
    }
    return <ErrorState error={state.error} onRetry={reload} />;
  }
  return <VmDetailContent vm={state.data} isAdmin={isAdmin} />;
}

function BrowserVmDetail({ identity }: { identity: BrowserVmIdentity }) {
  const load = useCallback((signal: AbortSignal) => fetchBrowserVm(identity, signal), [identity]);
  const { state, reload } = useAsync(load);
  if (state.status === 'loading') return <LoadingState label="Loading the virtual machine" />;
  if (state.status === 'error') {
    if (state.error instanceof ApiRequestError && [401, 404].includes(state.error.status)) {
      return <MissingVm browser />;
    }
    return (
      <ErrorState
        title="The virtual machine could not be loaded"
        error={state.error}
        onRetry={reload}
      />
    );
  }
  return <BrowserVmContent vm={state.data} reload={reload} />;
}

function BrowserVmContent({ vm, reload }: { vm: BrowserVmDetail; reload: () => void }) {
  const navigate = useNavigate();
  const { hardwareConfigurationEnabled } = useAuth();
  const [edit, setEdit] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const deletionButton = useRef<HTMLButtonElement>(null);
  const [displayName, setDisplayName] = useState(vm.displayName ?? '');
  const [description, setDescription] = useState(vm.description ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [changingVisibility, setChangingVisibility] = useState(false);
  const [publicationError, setPublicationError] = useState<unknown>(null);
  async function togglePublication() {
    setPublicationError(null);
    setChangingVisibility(true);
    try {
      await changeBrowserVmVisibility(vm, vm.visibility === 'public' ? 'private' : 'public');
      reload();
    } catch (failure) {
      setPublicationError(failure);
    } finally {
      setChangingVisibility(false);
    }
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setSaving(true);
    try {
      await changeBrowserVmMetadata(vm, {
        displayName: displayName.trim() || null,
        description: description || null,
      });
      setEdit(false);
      reload();
    } catch (failure) {
      setError(failure);
    } finally {
      setSaving(false);
    }
  }
  const title = vmTitle(vm);
  const items = useMemo(
    () => galleryItems(title, vm.gallery, vm.mainImage, browserGalleryPath),
    [title, vm.gallery, vm.mainImage],
  );
  const { open, registerThumbnail, viewer, openId } = useImageViewer(items);
  const main = items.find((item) => item.isMain) ?? null;
  return (
    <>
      <title>{title} · EmuCat</title>
      <Link to="/">Back to the catalog</Link>
      <h1 className="h3 mt-2">{title}</h1>
      <div className="d-flex gap-1 mb-3">
        <EmulatorBadge emulatorType={vm.emulatorType} />
        <VisibilityBadge visibility={vm.visibility} />
      </div>
      <section className="card vm-info mb-4" aria-labelledby="browser-vm-info">
        <div className="card-body">
          <h2 id="browser-vm-info" className="h5 card-title">
            General information
          </h2>
          <div className="vm-info-layout">
            <div className="vm-info-cover">
              <MainScreenshot item={main} onOpen={open} />
            </div>
            <div className="vm-info-text">
              <dl className="vm-facts">
                <div>
                  <dt>VM name</dt>
                  <dd className="vm-identity">{vm.vmName}</dd>
                </div>
                <div>
                  <dt>Execution model</dt>
                  <dd>Browser</dd>
                </div>
                {vm.nvramCapability && (
                  <div>
                    <dt>NVRAM persistence</dt>
                    <dd>{nvramCapabilityLabel[vm.nvramCapability]}</dd>
                  </div>
                )}
                <div>
                  <dt>Screenshots</dt>
                  <dd>{items.length || 'None yet'}</dd>
                </div>
              </dl>
              <h3 className="h6 mt-3">Description</h3>
              <p>{vm.description ?? 'No description yet.'}</p>
              <TagList tags={vm.tags} label={`Tags of ${title}`} />
            </div>
          </div>
        </div>
      </section>
      <section className="card card-body mb-3">
        <h2 className="h5">Catalog visibility</h2>
        <p>
          Publishing shares the VM title, description, hardware summary and current and future
          screenshots. Workbench and private media remain owner-only.
        </p>
        <FormError error={publicationError} />
        <div className="d-flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-outline-primary"
            disabled={changingVisibility}
            onClick={() => void togglePublication()}
          >
            {vm.visibility === 'public' ? 'Make private' : 'Publish VM'}
          </button>
          {vm.visibility === 'public' ? (
            <Link to={publicVmRoute(vm)} className="btn btn-outline-secondary">
              View public page
            </Link>
          ) : null}
        </div>
      </section>
      {(vm.hardware || vm.generatedHardware) && (
        <section className="card card-body mb-3">
          <h2 className="h5">Hardware and storage</h2>
          {vm.hardware && (
            <>
              <p>
                {vm.hardware.configuration.familyTitle ?? vm.hardware.configuration.family} ·{' '}
                {vm.hardware.configuration.title} · revision {vm.hardware.configuration.revision}
              </p>
              <BrowserHardwareSummary configuration={vm.hardware.configuration} />
              <p>
                {vm.hardware.disk
                  ? `${vm.hardware.disk.controller} type ${vm.hardware.disk.driveType} · ${vm.hardware.disk.chs.join(' × ')} · ${vm.hardware.disk.logicalBytes.toLocaleString()} bytes`
                  : 'No hard disk installed'}
              </p>
            </>
          )}
          {vm.generatedHardware && (
            <>
              <p>
                {vm.generatedHardware.title} · Experimental / Untested
                {vm.generatedHardware.revision && ` · Revision ${vm.generatedHardware.revision}`}
              </p>
              <p>
                {vm.generatedHardware.hasBlankDisk
                  ? 'Hard disk installed'
                  : 'No hard disk installed'}
              </p>
              {vm.generatedHardware.unavailableReason && (
                <p role="status">{vm.generatedHardware.unavailableReason}</p>
              )}
              <details>
                <summary>Hardware diagnostics</summary>
                <code className="text-break">{vm.generatedHardware.digest}</code>
              </details>
            </>
          )}
          {vm.generatedHardware && hardwareConfigurationEnabled ? (
            <div className="d-flex flex-wrap gap-2">
              <Link
                className="btn btn-sm btn-outline-primary"
                to={`${browserVmRoute(vm)}/hardware-edit`}
              >
                Edit hardware
              </Link>
              <Link
                className="btn btn-sm btn-outline-secondary"
                to={`${browserVmRoute(vm)}/hardware-history`}
              >
                Hardware revision history
              </Link>
            </div>
          ) : (
            <p>Hardware is fixed. Create another VM to try a different configuration.</p>
          )}
          {edit ? (
            <form onSubmit={(event) => void save(event)}>
              <label htmlFor="browser-vm-display" className="form-label">
                Display name
              </label>
              <input
                id="browser-vm-display"
                className="form-control mb-2"
                value={displayName}
                maxLength={255}
                onChange={(event) => setDisplayName(event.target.value)}
              />
              <label htmlFor="browser-vm-description" className="form-label">
                Description
              </label>
              <textarea
                id="browser-vm-description"
                className="form-control mb-2"
                value={description}
                maxLength={10000}
                onChange={(event) => setDescription(event.target.value)}
              />
              <FormError error={error} />
              <button className="btn btn-primary me-2" disabled={saving}>
                Save metadata
              </button>
              <button
                className="btn btn-outline-secondary"
                type="button"
                onClick={() => setEdit(false)}
              >
                Cancel
              </button>
            </form>
          ) : (
            <div className="d-flex gap-2">
              <button
                type="button"
                className="btn btn-outline-secondary"
                onClick={() => {
                  setDisplayName(vm.displayName ?? '');
                  setDescription(vm.description ?? '');
                  setError(null);
                  setEdit(true);
                }}
              >
                Edit metadata
              </button>
            </div>
          )}
        </section>
      )}
      <div className="mb-3">
        <button
          ref={deletionButton}
          type="button"
          className="btn btn-outline-danger"
          onClick={() => setDeleting(crypto.randomUUID())}
        >
          Delete browser VM
        </button>
      </div>
      {deleting && (
        <ConfirmDestructive
          title="Delete browser VM"
          explanation="This permanently removes the VM, its Gallery and its server disk and NVRAM. Shared hardware, firmware, software and personal floppies remain available. Saved OPFS copies on other browsers and devices cannot be erased from here."
          action="Delete browser VM"
          showActivity
          onClose={() => {
            setDeleting(null);
            deletionButton.current?.focus();
          }}
          onConfirm={async () => {
            const result = await removeBrowserVm(vm, deleting);
            void navigate(`/browser-vms/deletions/${result.id}`, { replace: true });
          }}
        />
      )}
      {vm.actions.execution === 'workbench' ? (
        <Link className="btn btn-primary mb-3" to={browserWorkbenchRoute(vm)}>
          Open Workbench
        </Link>
      ) : (
        <>
          <button
            type="button"
            className="btn btn-primary"
            disabled
            aria-describedby="workbench-unavailable"
          >
            Open Workbench
          </button>
          <p id="workbench-unavailable" className="form-text">
            Browser runtime integration is not yet available.
          </p>
        </>
      )}
      {items.length > 0 && (
        <ScreenshotGallery
          items={items}
          onOpen={open}
          registerThumbnail={registerThumbnail}
          openId={openId}
        />
      )}
      {viewer}
    </>
  );
}

function OwnedBrowserVm({ identity }: { identity: BrowserVmIdentity }) {
  const { state, browserEmulationEnabled, retry } = useAuth();
  if (state.status === 'loading') return <LoadingState label="Loading the virtual machine" />;
  if (state.status === 'unavailable') {
    return <ErrorState title="The session could not be checked" error={null} onRetry={retry} />;
  }
  if (!browserEmulationEnabled || state.status !== 'authenticated') return <MissingVm browser />;
  return (
    <BrowserVmDetail key={`${state.session.user.id}/${identity.vmName}`} identity={identity} />
  );
}

function PublicBrowserContent({ vm }: { vm: PublicBrowserVmDetail }) {
  const title = vmTitle(vm);
  const items = useMemo(
    () => galleryItems(title, vm.gallery, vm.mainImage),
    [title, vm.gallery, vm.mainImage],
  );
  const { open, registerThumbnail, viewer, openId } = useImageViewer(items);
  const main = items.find((item) => item.isMain) ?? null;
  const { hardware } = vm;
  return (
    <article>
      <title>{`${title} · EmuCat`}</title>
      <nav aria-label="Breadcrumb" className="small mb-3">
        <Link to="/">Back to the catalog</Link>
      </nav>
      <header className="vm-detail-header mb-4">
        <div className="d-flex flex-wrap align-items-center gap-2">
          <h1 className="h2 mb-0">{title}</h1>
          <EmulatorBadge emulatorType={vm.emulatorType} />
          <span className="badge text-bg-info">Browser</span>
        </div>
      </header>
      <GeneralInformation vm={vm} main={main} onOpen={open} />
      {hardware ? (
        <section className="card card-body mb-4">
          <h2 className="h5">Hardware</h2>
          <p>{hardware.title}</p>
          <dl className="vm-facts">
            {hardware.cpu !== null ? (
              <div>
                <dt>CPU</dt>
                <dd>
                  {hardware.cpu}
                  {hardware.cpuHz ? ` · ${hardware.cpuHz.toLocaleString()} Hz` : ''}
                </dd>
              </div>
            ) : null}
            {hardware.memoryBytes !== null ? (
              <div>
                <dt>Memory</dt>
                <dd>{(hardware.memoryBytes / 1024).toLocaleString()} KiB</dd>
              </div>
            ) : null}
            {hardware.video ? (
              <div>
                <dt>Video</dt>
                <dd>{hardware.video}</dd>
              </div>
            ) : null}
          </dl>
        </section>
      ) : null}
      <ScreenshotGallery
        items={items}
        onOpen={open}
        registerThumbnail={registerThumbnail}
        openId={openId}
      />
      {viewer}
    </article>
  );
}

function PublicBrowserVm({ identity }: { identity: BrowserVmIdentity }) {
  const { vmName } = identity;
  const load = useCallback(
    (signal: AbortSignal) => fetchPublicBrowserVm({ emulatorType: 'pcjs', vmName }, signal),
    [vmName],
  );
  const { state, reload } = useAsync(load);
  if (state.status === 'loading') return <LoadingState label="Loading the virtual machine" />;
  if (state.status === 'error') {
    return state.error instanceof ApiRequestError && state.error.status === 404 ? (
      <MissingVm />
    ) : (
      <ErrorState error={state.error} onRetry={reload} />
    );
  }
  return <PublicBrowserContent vm={state.data} />;
}

export function PublicBrowserVmDetailPage() {
  const identity = useBrowserVmRouteIdentity();
  return identity ? <PublicBrowserVm key={identity.vmName} identity={identity} /> : <MissingVm />;
}

export function VmDetailPage() {
  const identity = useVmRouteIdentity();
  const browserIdentity = useBrowserVmRouteIdentity();
  if (browserIdentity) return <OwnedBrowserVm identity={browserIdentity} />;
  if (!identity) return <MissingVm />;
  // Remounted for another VM, so that nothing from the previous one lingers.
  return <VmDetail key={`${identity.emulatorType}/${identity.vmName}`} identity={identity} />;
}
