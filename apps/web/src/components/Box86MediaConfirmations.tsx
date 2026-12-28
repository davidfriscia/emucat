import type { MediaConfirmation } from '@emucat/contracts';
import { CircleX, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ApiRequestError, confirmBox86Media, listBox86MediaConfirmations } from '../api';
import { DialogFrame } from './Dialogs';

const COPY = {
  start: {
    action: 'Start',
    warning:
      'These media are external to the VM or could not be verified. Changes to external writable media persist independently of the VM.',
  },
  volatile: {
    action: 'Volatile Start',
    warning:
      'Only the EmuCat working copy is discarded. Changes to external writable media can remain after the session.',
  },
  dry_run: {
    action: 'Dry Run',
    warning:
      'The test uses a separate working copy but does not isolate external writable media. Changes to those media can remain after the test.',
  },
  register: {
    action: 'Registration',
    blocked: {
      title: 'Cannot register virtual machine',
      description: 'One or more hard disks cannot be included. The local VM was not changed.',
    },
    warning:
      'Registration does not copy external media. External or missing media may not be available on other workstations.',
  },
  clone: {
    action: 'Clone',
    blocked: {
      title: 'Cannot clone virtual machine',
      description: 'One or more hard disks cannot be included. The source VM was not changed.',
    },
    warning: 'The clone keeps these removable media references. It does not copy external media.',
  },
  publish: {
    action: 'Save version',
    blocked: {
      title: 'Cannot save virtual machine version',
      description: 'The version was not saved. Your working copy was kept.',
    },
    warning:
      'The new version keeps these media references but does not include external or missing media.',
  },
  snapshot: {
    action: 'Snapshot',
    blocked: {
      title: 'Cannot create snapshot',
      description: 'The snapshot was not created. Your working copy was kept.',
    },
    warning:
      'The snapshot keeps these media references but does not include external or missing media.',
  },
  remaster: {
    action: 'Remaster',
    blocked: {
      title: 'Cannot remaster virtual machine',
      description: 'The master was not replaced. Your working copy was kept.',
    },
    warning:
      'The replacement master keeps these media references but does not include external or missing media.',
  },
  apply: {
    action: 'Apply tested workspace',
    blocked: {
      title: 'Cannot apply tested workspace',
      description: 'The tested workspace was kept. The master was not replaced.',
    },
    warning:
      'The master from the tested workspace keeps these media references but does not include external or missing media.',
  },
} satisfies Record<
  MediaConfirmation['operation'] | NonNullable<MediaConfirmation['publication']>,
  { action: string; blocked?: { title: string; description: string }; warning: string }
>;

const FIX_HDD =
  'In 86Box, attach each required disk from inside the VM folder using a relative path, or detach any disk you do not need. Retry after saving the configuration.';

// Both the Agent and server include a quoted configured path when one is available.
// Keep unknown, truncated or unparseable diagnostics verbatim rather than losing information.
function diagnosticParts(message: string): { media: string; path: string; reason: string } | null {
  const match = /^(.+?) \(("(?:[^"\\]|\\.)*")\): (.+)$/s.exec(message);
  if (!match) return null;
  const [, media, quotedPath, reason] = match;
  if (!media || !quotedPath || !reason) return null;
  try {
    const path: unknown = JSON.parse(quotedPath);
    return typeof path === 'string' ? { media, path, reason } : null;
  } catch {
    return null;
  }
}

function MediaDiagnostics({ warnings }: { warnings: string[] }) {
  return (
    <ul className="list-group text-break mb-3" aria-label="Affected media">
      {warnings.map((warning, index) => {
        const detail = diagnosticParts(warning);
        return (
          <li key={index} className="list-group-item px-3 py-2">
            {detail ? (
              <>
                <strong className="d-block">{detail.media}</strong>
                <code className="d-block text-body my-1">{detail.path}</code>
                <span className="small text-body-secondary">{detail.reason}</span>
              </>
            ) : (
              warning
            )}
          </li>
        );
      })}
    </ul>
  );
}

function MediaDialog({ item, onClosed }: { item: MediaConfirmation; onClosed: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const cancel = useRef<HTMLButtonElement>(null);
  const operation = item.operation === 'publish' ? (item.publication ?? 'publish') : item.operation;
  const copy = COPY[operation];
  const blocked = item.blocking && 'blocked' in copy ? copy.blocked : null;
  const title = blocked?.title ?? `${copy.action}: review media`;
  const Icon = item.blocking ? CircleX : TriangleAlert;
  const description = item.blocking
    ? (blocked?.description ?? 'The operation was blocked. Your working copy was kept.')
    : copy.warning;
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
  return (
    <DialogFrame
      titleId="box86-media-title"
      descriptionId="box86-media-description"
      initialFocus={cancel}
      onClose={() => void choose(false)}
      centered
    >
      <header className="card-header bg-transparent px-3 px-sm-4 py-3 d-flex align-items-start gap-2">
        <Icon
          size={20}
          aria-hidden="true"
          className={`flex-shrink-0 mt-1 ${item.blocking ? 'text-danger' : 'text-warning-emphasis'}`}
        />
        <div className="text-break">
          <h2 className="h5 mb-1" id="box86-media-title">
            {title}
          </h2>
          <p className="small text-body-secondary mb-0">
            <span className="fw-semibold">VM:</span> <span>{item.vmName}</span>
          </p>
        </div>
      </header>
      <div
        className="card-body overflow-y-auto px-3 px-sm-4"
        role="region"
        aria-label="Media validation details"
        tabIndex={0}
      >
        <p id="box86-media-description">{description}</p>
        <p className="small mb-3">
          {item.blocking
            ? FIX_HDD
            : 'If you do not want to use these references, cancel and correct the media settings in 86Box before retrying.'}
        </p>
        <MediaDiagnostics warnings={item.warnings} />
        {error && (
          <p className="alert alert-danger mt-3 mb-0" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer className="card-footer bg-transparent d-flex flex-wrap justify-content-end gap-2 px-3 px-sm-4 py-3">
        <button
          ref={cancel}
          type="button"
          className="btn btn-outline-secondary theme-button"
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
      </footer>
    </DialogFrame>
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
