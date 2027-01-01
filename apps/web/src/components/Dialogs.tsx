import { useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { useModalDialog } from './Gallery';
import { FormError } from './States';
import { AgentActivity } from './operations/AgentActivity';

export function DialogFrame({
  titleId,
  descriptionId,
  initialFocus,
  onClose,
  centered = false,
  panelClassName,
  children,
}: {
  titleId: string;
  descriptionId?: string;
  initialFocus: RefObject<HTMLElement | null>;
  onClose: () => void;
  centered?: boolean;
  panelClassName?: string;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  useModalDialog(dialog, initialFocus, onClose);
  return (
    <div className={`modal-backdrop-custom${centered ? ' align-items-center' : ''}`}>
      <div
        ref={dialog}
        className={`card restore-dialog${centered ? ' mh-100 shadow' : ''}${panelClassName ? ` ${panelClassName}` : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * A single click confirms a consequential action. Focus starts on Cancel for destructive actions.
 */
export function ConfirmDialog({
  title,
  children,
  action,
  danger = false,
  cancelLabel = 'Cancel',
  agent,
  showActivity = false,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  action: string;
  danger?: boolean;
  cancelLabel?: string;
  agent?: string | undefined;
  showActivity?: boolean;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const first = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  };

  return (
    <DialogFrame titleId="confirm-dialog-title" initialFocus={first} onClose={onClose}>
      <form className="card-body" onSubmit={(event) => void submit(event)}>
        <h2 id="confirm-dialog-title" className="h5 card-title">
          {title}
        </h2>
        <div className="small mb-3">{children}</div>
        <FormError error={error} />
        {busy && (agent || showActivity) ? (
          <div className="mb-2">
            <AgentActivity operation={action} agent={agent} phase="dispatching" />
          </div>
        ) : null}
        <div className="d-flex flex-wrap gap-2">
          <button
            type="submit"
            ref={danger ? undefined : first}
            className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
            disabled={busy}
          >
            {busy ? 'Working…' : action}
          </button>
          <button
            type="button"
            ref={danger ? first : undefined}
            className="btn btn-outline-secondary theme-button"
            onClick={onClose}
          >
            {cancelLabel}
          </button>
        </div>
      </form>
    </DialogFrame>
  );
}

/** A destructive action with its consequences in a danger alert. */
export function ConfirmDestructive({
  title,
  explanation,
  action,
  cancelLabel = 'Cancel',
  agent,
  showActivity,
  onConfirm,
  onClose,
}: {
  title: string;
  explanation: string;
  action: string;
  cancelLabel?: string;
  agent?: string | undefined;
  showActivity?: boolean | undefined;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  return (
    <ConfirmDialog
      title={title}
      action={action}
      danger
      cancelLabel={cancelLabel}
      agent={agent}
      showActivity={showActivity ?? false}
      onClose={onClose}
      onConfirm={onConfirm}
    >
      <div className="alert alert-danger small mb-0" role="alert">
        {explanation}
      </div>
    </ConfirmDialog>
  );
}

/** A dialog that only shows something, with a Close button. */
export function InfoDialog({
  title,
  children,
  onClose,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  return (
    <DialogFrame titleId="info-dialog-title" initialFocus={close} onClose={onClose}>
      <div className="card-body">
        <div className="d-flex align-items-start gap-2 mb-3">
          <h2 id="info-dialog-title" className="h5 card-title mb-0 flex-grow-1">
            {title}
          </h2>
          <button
            ref={close}
            type="button"
            className="btn btn-sm btn-outline-secondary theme-button"
            onClick={onClose}
          >
            Close
          </button>
        </div>
        {children}
      </div>
    </DialogFrame>
  );
}
