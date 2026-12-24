import { matchPath, Outlet, useLocation } from 'react-router';
import { useAuth } from '../../auth';
import { SidebarLayout } from '../../components/SidebarLayout';
import { ADMIN_NAV_ITEMS, BROWSER_LIBRARY_NAV_ITEMS } from '../../navigation';

/** The Admin area: its sidebar, and the page chosen in it. Must be inside the administrator guard. */
export function AdminLayout() {
  const { pathname } = useLocation();
  const { browserEmulationEnabled, firmwareLibraryEnabled, emulatorLibraryEnabled } = useAuth();
  const items = [
    ...ADMIN_NAV_ITEMS,
    ...(emulatorLibraryEnabled
      ? [{ label: 'Emulator Library', to: '/admin/emulator-library' }]
      : []),
    ...(browserEmulationEnabled ? BROWSER_LIBRARY_NAV_ITEMS : []),
    ...(firmwareLibraryEnabled
      ? [{ label: 'Firmware Library', to: '/admin/firmware-library' }]
      : []),
  ];
  const current = items.find((item) =>
    matchPath({ path: item.to, end: item.end ?? false }, pathname),
  );
  return (
    <SidebarLayout id="admin-sidebar" label="Admin" items={items} currentLabel={current?.label}>
      <Outlet />
    </SidebarLayout>
  );
}
