import { Circle, CircleAlert, CircleCheck, CircleX, CloudOff, LoaderCircle } from 'lucide-react';

const phases = {
  dispatching: ['Request submitted', LoaderCircle],
  waiting: ['Waiting for Agent', LoaderCircle],
  preparing: ['Preparing', LoaderCircle],
  working: ['Operation in progress', LoaderCircle],
  active: ['Execution active', Circle],
  completed: ['Completed', CircleCheck],
  cancelled: ['Cancelled', CircleX],
  failed: ['Failed', CircleAlert],
  interrupted: ['Awaiting reconnect or recovery', CloudOff],
} as const;

export function AgentActivity({
  operation,
  agent,
  phase,
  detail,
  transport,
}: {
  operation: string;
  agent?: string | undefined;
  phase: keyof typeof phases;
  detail?: string | undefined;
  transport?: 'sftp' | 'relay' | undefined;
}) {
  const [label, Icon] = phases[phase];
  return (
    <span
      className="agent-activity small d-inline-flex align-items-center gap-1 flex-wrap"
      role="status"
    >
      <Icon
        aria-hidden="true"
        size={16}
        className={
          Icon === LoaderCircle
            ? 'agent-activity-spin'
            : phase === 'active'
              ? 'agent-activity-pulse'
              : undefined
        }
      />
      <span>
        {operation}
        {agent ? ` on ${agent}` : ''}: {label}
      </span>
      {detail ? <span>· {detail}</span> : null}
      {transport ? <span>· {transport === 'relay' ? 'HTTPS relay' : 'Direct SFTP'}</span> : null}
    </span>
  );
}
