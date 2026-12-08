import { browserVmRoute, type BrowserVmIdentity } from '@emucat/contracts';
import { useCallback } from 'react';
import { useNavigate } from 'react-router';
import { ApiRequestError, fetchBrowserLaunch } from '../api';
import { useAuth } from '../auth';
import { ErrorState, LoadingState } from '../components/States';
import { useBrowserVmRouteIdentity } from '../navigation';
import { useAsync } from '../useAsync';
import { Workbench } from '../workbench/Workbench';
import { NotFoundPage } from './NotFoundPage';

function OwnedWorkbench({ vm }: { vm: BrowserVmIdentity }) {
  const navigate = useNavigate();
  const load = useCallback((signal: AbortSignal) => fetchBrowserLaunch(vm, signal), [vm]);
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
      vm={vm}
      launch={state.data}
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
  return <OwnedWorkbench key={`${state.session.user.id}/${vm.vmName}`} vm={vm} />;
}
