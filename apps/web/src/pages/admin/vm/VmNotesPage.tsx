import { Navigate } from 'react-router';
import { vmSectionRoute } from '../../../navigation';
import { useVmManage } from './VmManageLayout';

/** Notes: the VM's Markdown notes (decision 0053). Opening the section reads them; it never creates the file. */
export function VmNotesPage() {
  const { identity } = useVmManage();
  return <Navigate to={`${vmSectionRoute(identity, 'info')}#vm-notes-heading`} replace />;
}
