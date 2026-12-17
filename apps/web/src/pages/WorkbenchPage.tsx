import {
  browserVmRoute,
  pcx86GeometrySchema,
  vmNameKey,
  type BrowserSoftwareMountItem,
  type BrowserVmIdentity,
} from '@emucat/contracts';
import { useCallback } from 'react';
import { useNavigate } from 'react-router';
import {
  ApiRequestError,
  browserSoftwareWorkbenchList,
  fetchBrowserLaunch,
  fetchWorkbenchLibraryDisk,
  fetchWorkbenchOpticalBlock,
} from '../api';
import { useAuth } from '../auth';
import { ErrorState, LoadingState } from '../components/States';
import { useBrowserVmRouteIdentity } from '../navigation';
import { useAsync } from '../useAsync';
import { Workbench } from '../workbench/Workbench';
import type { CollectionMember, WorkbenchLibrary } from '../workbench/library-media';
import { NotFoundPage } from './NotFoundPage';

function libraryMember({
  title,
  release,
  distribution,
  set,
  item,
  image,
}: BrowserSoftwareMountItem): CollectionMember {
  const geometry = image.geometry;
  const chs =
    geometry &&
    pcx86GeometrySchema.safeParse([
      geometry.cylinders,
      geometry.heads,
      geometry.sectorsPerTrack,
      geometry.bytesPerSector,
    ]);
  return {
    id: item?.id ?? image.id,
    disk: {
      id: image.id,
      label: item?.label ?? image.name,
      filename: image.originalFilename,
      format: image.format,
      size: image.size,
      sha256: image.sha256,
      geometry: geometry
        ? `${geometry.cylinders} × ${geometry.heads} × ${geometry.sectorsPerTrack} × ${geometry.bytesPerSector}`
        : null,
      ...(chs?.success ? { chs: chs.data } : {}),
      capacity: image.availability === 'available' ? image.capacity : null,
      opticalMountable: image.opticalMountable,
      availability: {
        available: 'Available',
        missing: 'The repository file is missing or unavailable',
        modified: 'The file changed; scan and reconcile it before mounting',
        incompatible:
          image.format === 'iso'
            ? 'The runtime or selected machine does not support CD-ROM mounting'
            : 'The runtime or selected machine does not support this geometry',
        unrecognized: 'The file format was not recognized',
        ambiguous: 'The file geometry could not be determined reliably',
      }[image.availability],
    },
    collection:
      title && release && distribution && set && item
        ? {
            titleId: title.id,
            title: title.name,
            releaseId: release.id,
            release: release.name,
            distributionId: distribution.id,
            distribution: distribution.name,
            setId: set.id,
            set: set.name,
            ordinal: item.ordinal,
          }
        : null,
  };
}

function OwnedWorkbench({ vm, accountId }: { vm: BrowserVmIdentity; accountId: string }) {
  const navigate = useNavigate();
  const load = useCallback(
    async (signal: AbortSignal) => {
      const launch = await fetchBrowserLaunch(vm, signal);
      if (
        'kind' in launch &&
        (launch.vm.emulatorType !== vm.emulatorType ||
          vmNameKey(launch.vm.vmName) !== vmNameKey(vm.vmName))
      )
        throw new ApiRequestError(
          502,
          'browser_launch_mismatch',
          'The launch descriptor does not match this virtual machine.',
        );
      const initial = await browserSoftwareWorkbenchList(vm, { limit: 50 }, signal);
      const install =
        'kind' in launch
          ? undefined
          : 'machine' in launch
            ? launch.referenceInstall
            : launch.assets.install;
      const reference = install && initial.reference ? libraryMember(initial.reference) : null;
      if (
        install &&
        (!reference ||
          reference.disk.sha256 !== install.sha256 ||
          reference.disk.size !== install.size ||
          reference.disk.capacity !== 360)
      )
        throw new ApiRequestError(
          503,
          'browser_media_unavailable',
          'The reference library image is unavailable',
        );
      const members = initial.items.map(libraryMember);
      const library: WorkbenchLibrary = {
        members:
          !reference || members.some(({ id }) => id === reference.id)
            ? members
            : [reference, ...members],
        nextOffset: initial.nextOffset,
        reference,
        readDisk: (disk, readSignal) => fetchWorkbenchLibraryDisk(vm, disk.id, disk, readSignal),
        readOptical: (disc, offset, length, signal) =>
          fetchWorkbenchOpticalBlock(vm, disc, offset, length, signal),
        readPage: async (q, offset, pageSignal, format) => {
          const page = await browserSoftwareWorkbenchList(
            vm,
            { ...(q ? { q } : {}), ...(format && { format }), offset, limit: 50 },
            pageSignal,
          );
          return { members: page.items.map(libraryMember), nextOffset: page.nextOffset };
        },
        readSet: async (parentId, setSignal) => {
          const members: CollectionMember[] = [];
          let offset = 0;
          for (let index = 0; index < 2; index++) {
            const page = await browserSoftwareWorkbenchList(
              vm,
              { parentId, offset, limit: 50 },
              setSignal,
            );
            members.push(
              ...page.items
                .map(libraryMember)
                .filter((entry) => entry.collection?.setId === parentId),
            );
            if (page.nextOffset === null) return members;
            if (page.nextOffset <= offset) break;
            offset = page.nextOffset;
          }
          throw new ApiRequestError(
            502,
            'browser_library_invalid',
            'The media set response exceeded its bounds',
          );
        },
      };
      return { launch, library };
    },
    [vm],
  );
  const { state, reload } = useAsync(load);
  if (state.status === 'loading') return <LoadingState label="Loading Workbench" />;
  if (state.status === 'error') {
    if (state.error instanceof ApiRequestError && [401, 404].includes(state.error.status)) {
      return <NotFoundPage />;
    }
    return (
      <ErrorState title="Workbench could not be opened" error={state.error} onRetry={reload} />
    );
  }
  return (
    <Workbench
      key={state.data.launch.storageIdentity?.vmId ?? vm.vmName}
      vm={vm}
      accountId={accountId}
      launch={state.data.launch}
      library={state.data.library}
      exit={() => {
        void navigate(browserVmRoute(vm), { replace: true });
      }}
    />
  );
}

export function WorkbenchPage() {
  const vm = useBrowserVmRouteIdentity();
  const { state, browserEmulationEnabled, retry } = useAuth();
  if (state.status === 'loading') return <LoadingState label="Loading Workbench" />;
  if (state.status === 'unavailable')
    return <ErrorState title="The session could not be checked" error={null} onRetry={retry} />;
  if (!vm || state.status !== 'authenticated' || !browserEmulationEnabled) return <NotFoundPage />;
  const accountId = state.session.user.id;
  return <OwnedWorkbench key={`${accountId}/${vm.vmName}`} vm={vm} accountId={accountId} />;
}
