import type { MediaConfirmation } from '@emucat/contracts';
import { useEffect, useRef, useState } from 'react';
import { ApiRequestError, confirmBox86Media, listBox86MediaConfirmations } from '../api';
import { useModalDialog } from './Gallery';

const LABEL: Record<MediaConfirmation['operation'], string> = {
  start: 'Start',
  volatile: 'Volatile Start',
  dry_run: 'Dry Run',
  register: 'Register',
  publish: 'Save version',
  clone: 'Clone',
};

function MediaDialog({ item, onClosed }: { item: MediaConfirmation; onClosed: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const volatile = item.operation === 'volatile' || item.operation === 'dry_run';
  const archiving = ['register', 'publish', 'clone'].includes(item.operation);
  const blockedTitle =
    item.operation === 'register'
      ? 'Cannot register virtual machine'
      : item.operation === 'clone'
        ? 'Cannot clone virtual machine'
        : 'Cannot save virtual machine version';
  const choose = async (proceed: boolean) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await confirmBox86Media(item.challengeId, proceed);
      onClosed();
    } catch (failure) {
      if (failure instanceof ApiRequestError && failure.code === 'media_confirmation_expired') {
        onClosed();
      } else {
        setError(
          failure instanceof Error ? failure.message : 'The media decision could not be sent.',
        );
      }
    } finally {
      setBusy(false);
    }
  };
  useModalDialog(dialog, cancel, () => {
    void choose(false);
  });
  return (
    <div className="modal-backdrop-custom">
      <div
        ref={dialog}
        className="modal-dialog-custom"
        role="dialog"
        aria-modal="true"
        aria-labelledby="box86-media-title"
      >
        <h2 className="h5" id="box86-media-title">
          {item.blocking
            ? blockedTitle
            : volatile
              ? 'External media in volatile session'
              : 'Review virtual machine media'}
        </h2>
        <p>
          <strong>{LABEL[item.operation]}:</strong> {item.vmName}
        </p>
        <p>
          {item.blocking
            ? 'The hard disk references below cannot be included in a self-contained archive. No new version was published. Any working copy and its changes were preserved.'
            : volatile
              ? 'Changes to external writable media may persist after this session ends. Only the working copy managed by EmuCat is discarded.'
              : archiving
                ? 'External or missing media are not included in the virtual machine archive and may not be available on other workstations. Changes to external writable media persist independently of the archive.'
                : 'Some media are outside this virtual machine or cannot be verified. Changes to external writable media persist independently of the virtual machine.'}
        </p>
        <ul className="text-break">
          {item.warnings.map((warning, index) => (
            <li key={index}>{warning}</li>
          ))}
        </ul>
        {error && (
          <p className="alert alert-danger" role="alert">
            {error}
          </p>
        )}
        <div className="d-flex justify-content-end gap-2">
          <button
            ref={cancel}
            type="button"
            className="btn btn-outline-secondary"
            disabled={busy}
            onClick={() => void choose(false)}
          >
            {item.blocking ? 'Close' : 'Cancel'}
          </button>
          {!item.blocking && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => void choose(true)}
            >
              Continue
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Consent follows the administrator's in-flight operation, even when its initiating dialog closes. */
export function Box86MediaConfirmations() {
  const [pending, setPending] = useState<MediaConfirmation[]>([]);
  const closed = useRef(new Map<string, number>());
  useEffect(() => {
    const lifetime = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        if (document.visibilityState !== 'hidden') {
          const current = await listBox86MediaConfirmations(lifetime.signal);
          if (lifetime.signal.aborted) return;
          const now = Date.now();
          for (const [id, expires] of closed.current) {
            if (expires <= now) closed.current.delete(id);
          }
          setPending(current.filter((item) => !closed.current.has(item.challengeId)));
        }
      } catch {
        // A temporary read error is retried. The worker does not treat an unanswered prompt as approval.
      } finally {
        if (!lifetime.signal.aborted)
          timer = setTimeout(() => {
            void refresh();
          }, 1800);
      }
    };
    timer = setTimeout(() => {
      void refresh();
    }, 450);
    return () => {
      lifetime.abort();
      clearTimeout(timer);
    };
  }, []);
  const item = pending[0];
  if (!item) return null;
  return (
    <MediaDialog
      key={item.challengeId}
      item={item}
      onClosed={() => {
        closed.current.set(item.challengeId, Date.parse(item.expiresAt));
        setPending((items) => items.filter((pending) => pending.challengeId !== item.challengeId));
      }}
    />
  );
}
