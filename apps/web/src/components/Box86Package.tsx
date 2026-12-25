import { useCallback, useState } from 'react';
import { Link } from 'react-router';
import {
  associateBox86Package,
  fetchBox86Binding,
  fetchEmulatorPackage,
  fetchEmulatorPackages,
} from '../api';
import { useAsync } from '../useAsync';

export function Box86PackagePicker({
  id,
  value,
  onChange,
  excludeBinding,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  excludeBinding?: string | undefined;
}) {
  const [after, setAfter] = useState<string>();
  const { state } = useAsync(
    useCallback(
      (signal) => fetchEmulatorPackages(after, signal, excludeBinding),
      [after, excludeBinding],
    ),
  );
  return (
    <>
      <label className="form-label" htmlFor={id}>
        {excludeBinding ? 'Target emulator package' : 'Emulator package'}
      </label>
      <select
        id={id}
        className="form-select"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">Select a verified 86Box package</option>
        {state.status === 'success' &&
          state.data.packages
            .filter((pkg) => pkg.state === 'ready' && pkg.verification === 'verified')
            .map((pkg) => (
              <option key={pkg.packageId} value={pkg.packageId}>
                86Box {pkg.emulatorVersion} · Windows {pkg.architecture} · {pkg.variant} ·{' '}
                {pkg.repositoryName} · {pkg.packageId.slice(0, 12)}
                {excludeBinding ? ' · Verified' : ''}
              </option>
            ))}
      </select>
      {state.status === 'loading' && <p>Loading emulator packages…</p>}
      {state.status === 'error' && <p role="alert">Could not load the package catalog.</p>}
      {excludeBinding && state.status === 'success' && !state.data.packages.length && (
        <p role="status">No other verified package is available from an authorized repository.</p>
      )}
      {after && (
        <button
          className="btn btn-link"
          type="button"
          onClick={() => {
            onChange('');
            setAfter(undefined);
          }}
        >
          First page
        </button>
      )}
      {state.status === 'success' && state.data.next && (
        <button
          className="btn btn-link"
          type="button"
          onClick={() => {
            onChange('');
            setAfter(state.data.next ?? undefined);
          }}
        >
          Next page
        </button>
      )}
    </>
  );
}

function BoundPackage({ id }: { id: string }) {
  const { state } = useAsync(useCallback((signal) => fetchEmulatorPackage(id, signal), [id]));
  return (
    <>
      <p>Managed 86Box. This VM and all its snapshots use the same package.</p>
      {state.status === 'success' && (
        <p>
          {state.data.emulatorVersion} · Windows {state.data.architecture} · {state.data.variant} ·{' '}
          {state.data.repositoryName}
        </p>
      )}
      {state.status === 'error' && (
        <p role="alert">The bound package details could not be loaded.</p>
      )}
      <p>
        <Link to={`/admin/emulator-library/${id}`}>View bound package</Link>
      </p>
      <p>
        The Agent checks its local copy at launch and downloads the exact package if it has not been
        installed.
      </p>
    </>
  );
}

export function Box86Binding({ name }: { name: string }) {
  const { state, setData } = useAsync(
    useCallback((signal) => fetchBox86Binding(name, signal), [name]),
  );
  const [selection, select] = useState('');
  const [ack, acknowledge] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <section className="card mb-4">
      <div className="card-body">
        <h2 className="h5">86Box execution</h2>
        {state.status === 'loading' && <p>Loading emulator binding…</p>}
        {state.status === 'error' && <p role="alert">Could not load the emulator binding.</p>}
        {state.status === 'success' &&
          (state.data.packageId ? (
            <BoundPackage id={state.data.packageId} />
          ) : (
            <form
              onSubmit={async (event) => {
                event.preventDefault();
                if (!ack || !selection || busy) return;
                setBusy(true);
                setError(undefined);
                try {
                  setData(await associateBox86Package(name, selection));
                } catch (failure) {
                  setError(
                    failure instanceof Error ? failure.message : 'Package association failed.',
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              <p>External 86Box (legacy). No package is associated.</p>
              <Box86PackagePicker
                id="associate-box86-package"
                value={selection}
                onChange={(value) => {
                  select(value);
                  acknowledge(false);
                }}
              />
              <p className="mt-2">
                Association is permanent and applies to the master and every snapshot. It does not
                convert the VM configuration or alter disks or archives.
              </p>
              <label>
                <input
                  type="checkbox"
                  checked={ack}
                  onChange={(event) => acknowledge(event.target.checked)}
                />{' '}
                Confirm permanent association
              </label>
              <p>
                <button
                  className="btn btn-primary"
                  type="submit"
                  disabled={busy || !ack || !selection}
                >
                  Associate emulator package
                </button>
              </p>
              {error && <p role="alert">{error}</p>}
            </form>
          ))}
      </div>
    </section>
  );
}
