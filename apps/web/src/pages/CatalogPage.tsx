import {
  browserGalleryPath,
  browserVmRoute,
  publicMediaPath,
  publicVmRoute,
  vmTitle,
} from '@emucat/contracts';
import { useCallback } from 'react';
import { Link } from 'react-router';
import {
  ApiRequestError,
  fetchBrowserCatalog,
  fetchPublicCatalog,
  fetchUnifiedCatalog,
} from '../api';
import { useAuth } from '../auth';
import {
  CatalogControls,
  Pagination,
  useCatalogFilters,
  VisibilityBadge,
  VmCard,
} from '../components/Catalog';
import { EmptyState, ErrorState, LoadingState } from '../components/States';
import { useAsync } from '../useAsync';
import { AdminCatalog } from './admin/AdminCatalog';

/**
 * The catalog: the application's first area, and the only way into a VM's management. Everyone else sees the public
 * catalog; an administrator sees every registered VM, public or private, and opens one to manage it.
 */
export function CatalogPage() {
  const { state, browserEmulationEnabled } = useAuth();
  if (state.status === 'loading') return <LoadingState label="Loading the catalog" />;
  const user = state.status === 'authenticated' ? state.session.user : null;
  return (
    <CatalogView
      key={user?.id ?? 'public'}
      admin={user?.role === 'admin'}
      showBrowser={browserEmulationEnabled}
      showOwned={!!user && browserEmulationEnabled}
    />
  );
}

function CatalogView({
  admin,
  showBrowser,
  showOwned,
}: {
  admin: boolean;
  showBrowser: boolean;
  showOwned: boolean;
}) {
  const filters = useCatalogFilters();
  const { browserOnly, q, emulatorType, visibility, browserPage, update } = filters;
  return (
    <>
      {admin && showBrowser && browserOnly && visibility === 'private' ? (
        <>
          <title>Catalog · EmuCat</title>
          <h1 className="h3 mb-3">Catalog</h1>
          <CatalogControls filters={filters} showBrowser showVisibility={admin} />
        </>
      ) : admin && !(showBrowser && browserOnly) ? (
        <AdminCatalog showBrowser={showBrowser} />
      ) : (
        <PublicCatalog showBrowser={showBrowser} showVisibility={admin} />
      )}
      {showOwned && !emulatorType && !(admin && visibility === 'public') ? (
        <OwnedCatalog
          q={q}
          page={browserPage}
          privateOnly={admin && visibility === 'private'}
          onPage={(page) => update({ browserPage: page === 1 ? undefined : String(page) })}
        />
      ) : null}
    </>
  );
}

function OwnedCatalog({
  q,
  page,
  privateOnly,
  onPage,
}: {
  q: string;
  page: number;
  privateOnly: boolean;
  onPage: (page: number) => void;
}) {
  const { state: auth, hardwareConfigurationEnabled } = useAuth();
  const load = useCallback(
    (signal: AbortSignal) =>
      fetchBrowserCatalog({ q, page, ...(privateOnly ? { visibility: 'private' } : {}) }, signal),
    [q, page, privateOnly],
  );
  const { state, reload } = useAsync(load);
  if (
    state.status === 'error' &&
    state.error instanceof ApiRequestError &&
    state.error.status === 404
  ) {
    return null;
  }
  return (
    <section className="mt-4" aria-labelledby="browser-catalog-heading">
      <h2 id="browser-catalog-heading" className="h4">
        My browser virtual machines
      </h2>
      <Link
        to={
          hardwareConfigurationEnabled &&
          auth.status === 'authenticated' &&
          auth.session.user.role === 'admin'
            ? '/browser-vms/configure'
            : '/browser-vms/new'
        }
        className="btn btn-outline-primary mb-3"
      >
        Create browser VM
      </Link>
      {state.status === 'loading' ? (
        <LoadingState label="Loading browser virtual machines" />
      ) : null}
      {state.status === 'error' ? (
        <ErrorState
          title="Browser virtual machines could not be loaded"
          error={state.error}
          onRetry={reload}
        />
      ) : null}
      {state.status === 'success' ? (
        <>
          {state.data.items.length === 0 ? (
            <EmptyState
              title={
                q ? 'No browser virtual machines match' : 'No browser virtual machines on this page'
              }
            >
              {state.data.pagination.total === 0 ? (
                'No browser virtual machines are available for this view.'
              ) : (
                <button type="button" className="btn btn-outline-primary" onClick={() => onPage(1)}>
                  Back to the first page
                </button>
              )}
            </EmptyState>
          ) : (
            <div className="vm-grid">
              {state.data.items.map((vm) => (
                <VmCard
                  key={vm.vmName}
                  to={browserVmRoute(vm)}
                  title={vmTitle(vm)}
                  emulatorType={vm.emulatorType}
                  summary={vm.summary}
                  tags={vm.tags}
                  imageSrc={vm.mainImage ? browserGalleryPath(vm.mainImage.id, 'thumbnail') : null}
                  badges={
                    <>
                      <span className="badge text-bg-info">Browser</span>
                      <VisibilityBadge visibility={vm.visibility} />
                    </>
                  }
                />
              ))}
            </div>
          )}
          <Pagination pagination={state.data.pagination} onPage={onPage} />
        </>
      ) : null}
    </section>
  );
}

/** The public catalog. It works without signing in, and only ever shows public VMs. */
function PublicCatalog({
  showBrowser,
  showVisibility,
}: {
  showBrowser: boolean;
  showVisibility: boolean;
}) {
  const filters = useCatalogFilters();
  const { q, emulatorType, browserOnly, page, filtered, update } = filters;
  const load = useCallback(
    async (signal: AbortSignal) =>
      showBrowser
        ? fetchUnifiedCatalog(
            { q, emulatorType: browserOnly ? 'pcjs' : emulatorType, page },
            signal,
          )
        : fetchPublicCatalog({ q, emulatorType, page }, signal),
    [q, emulatorType, browserOnly, page, showBrowser],
  );
  const { state, reload } = useAsync(load);

  const noResults =
    state.status === 'success' &&
    state.data.items.length === 0 &&
    state.data.pagination.total === 0;
  // With nothing registered and no filter applied, search controls would have nothing to offer.
  const nothingAtAll = noResults && !filtered && !browserOnly;

  return (
    <>
      <title>Catalog · EmuCat</title>
      <h1 className="h3 mb-3">Catalog</h1>
      {nothingAtAll && !showBrowser ? null : (
        <CatalogControls
          filters={filters}
          showBrowser={showBrowser}
          showVisibility={showVisibility}
        />
      )}
      {state.status === 'loading' ? <LoadingState label="Loading the catalog" /> : null}
      {state.status === 'error' ? (
        <ErrorState title="The catalog could not be loaded" error={state.error} onRetry={reload} />
      ) : null}
      {nothingAtAll ? (
        <EmptyState title="No virtual machines yet">
          Nothing has been published to this catalog so far.
        </EmptyState>
      ) : null}
      {noResults && !nothingAtAll ? (
        <EmptyState
          title="Nothing matches"
          action={
            <button
              type="button"
              className="btn btn-outline-primary"
              onClick={() => update({ q: undefined, emulator: undefined })}
            >
              Clear filters
            </button>
          }
        >
          No public virtual machine matches your search and filters.
        </EmptyState>
      ) : null}
      {state.status === 'success' && state.data.items.length > 0 ? (
        <>
          <div className="vm-grid">
            {state.data.items.map((vm) => (
              <VmCard
                key={`${vm.emulatorType}/${vm.vmName}`}
                to={publicVmRoute(vm)}
                title={vmTitle(vm)}
                emulatorType={vm.emulatorType}
                summary={vm.summary}
                tags={vm.tags}
                imageSrc={vm.mainImage ? publicMediaPath(vm.mainImage.id, 'thumbnail') : null}
                badges={
                  vm.emulatorType === 'pcjs' ? (
                    <span className="badge text-bg-info">Browser</span>
                  ) : undefined
                }
              />
            ))}
          </div>
          <Pagination
            pagination={state.data.pagination}
            onPage={(next) => update({ page: String(next) })}
          />
        </>
      ) : null}
      {state.status === 'success' && state.data.items.length === 0 && !noResults ? (
        <EmptyState
          title="This page is empty"
          action={
            <button
              type="button"
              className="btn btn-outline-primary"
              onClick={() => update({ page: undefined })}
            >
              Back to the first page
            </button>
          }
        >
          There are fewer pages than that now.
        </EmptyState>
      ) : null}
    </>
  );
}
