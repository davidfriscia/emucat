import { CircleCheck, CircleX, Clock, TriangleAlert } from 'lucide-react';
import type { ApiStatus } from '../api';
import { useApiStatus } from '../useApiStatus';
import { StatusChip, type StatusTone } from './ui/StatusChip';

const PRESENTATION = {
  checking: { label: 'Checking API', title: 'Contacting the API', icon: Clock, tone: 'neutral' },
  online: {
    label: 'API online',
    title: 'The API and database are ready',
    icon: CircleCheck,
    tone: 'success',
  },
  degraded: {
    label: 'API degraded',
    title: 'The API is running, but the database or schema is not ready',
    icon: TriangleAlert,
    tone: 'warning',
  },
  offline: {
    label: 'API offline',
    title: 'The API cannot be reached',
    icon: CircleX,
    tone: 'danger',
  },
} satisfies Record<
  ApiStatus,
  { label: string; title: string; icon: typeof Clock; tone: StatusTone }
>;

export function ApiStatusBadge() {
  const { title, ...status } = PRESENTATION[useApiStatus()];
  return (
    <span role="status">
      <StatusChip {...status} detail={`${status.label}: ${title}`} />
    </span>
  );
}
