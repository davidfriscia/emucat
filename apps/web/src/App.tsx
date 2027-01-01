import { Navigate, Route, Routes, useLocation } from 'react-router';
import type { ReactNode } from 'react';
import { AuthProvider, useAuth } from './auth';
import { RequireAdmin, RequireSession } from './components/Guards';
import { Layout } from './components/Layout';
import { ADMIN_HOME, VM_SECTIONS } from './navigation';
import { AccountPage } from './pages/AccountPage';
import { AdminLayout } from './pages/admin/AdminLayout';
import { AgentDetailPage } from './pages/admin/AgentDetailPage';
import { AgentsPage } from './pages/admin/AgentsPage';
import { AppearancePage } from './pages/admin/AppearancePage';
import { ApplicationUpdatesPage } from './pages/admin/ApplicationUpdatesPage';
import { BrowserHardwareLibraryPage } from './pages/admin/BrowserHardwareLibraryPage';
import { RegistrationsPage } from './pages/admin/RegistrationsPage';
import { RepositoriesPage } from './pages/admin/RepositoriesPage';
import { VmCopiesPage } from './pages/admin/vm/VmCopiesPage';
import { VmGeneralPage, VmRunPage } from './pages/admin/vm/VmGeneralPage';
import { VmDeletionPage } from './pages/admin/vm/VmDeletionPage';
import { VmManageLayout } from './pages/admin/vm/VmManageLayout';
import { VmNotesPage } from './pages/admin/vm/VmNotesPage';
import { VmScreenshotsPage } from './pages/admin/vm/VmScreenshotsPage';
import { VmVersionsPage } from './pages/admin/vm/VmVersionsPage';
import { VmHardwarePage } from './pages/admin/vm/VmHardwarePage';
import { CatalogPage } from './pages/CatalogPage';
import { BrowserVmCreatorPage } from './pages/BrowserVmCreatorPage';
import { BrowserSoftwareLibraryPage } from './pages/BrowserSoftwareLibrary';
import { FirmwareLibraryPage } from './pages/FirmwareLibrary';
import { EmulatorLibraryPage } from './pages/admin/EmulatorLibraryPage';
import {
  BrowserHardwareHistoryPage,
  EditBrowserHardwarePage,
  MachineConfiguratorPage,
} from './pages/MachineConfigurator';
import { LoginPage } from './pages/LoginPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { SettingsPage } from './pages/SettingsPage';
import { SetupPage } from './pages/SetupPage';
import { PublicBrowserVmDetailPage, VmDetailPage } from './pages/VmDetailPage';
import { WorkbenchPage } from './pages/WorkbenchPage';
import { ThemeProvider } from './theme';

/** The old catalog management page is the catalog now: its filters, visibility included, still apply. */
function ToCatalog() {
  const { search } = useLocation();
  return <Navigate to={{ pathname: '/', search }} replace />;
}

function BrowserLibrary({ children }: { children: ReactNode }) {
  return useAuth().browserEmulationEnabled ? children : <NotFoundPage />;
}
function HardwareConfiguration({
  children = <MachineConfiguratorPage />,
}: {
  children?: ReactNode;
}) {
  return useAuth().hardwareConfigurationEnabled ? children : <NotFoundPage />;
}
function FirmwareLibrary() {
  const { firmwareLibraryEnabled, hardwareConfigurationEnabled } = useAuth();
  return firmwareLibraryEnabled ? (
    <FirmwareLibraryPage hardwareConfigurationEnabled={hardwareConfigurationEnabled} />
  ) : (
    <NotFoundPage />
  );
}

function EmulatorLibrary() {
  return useAuth().emulatorLibraryEnabled ? <EmulatorLibraryPage /> : <NotFoundPage />;
}

/**
 * Every route (docs/architecture.md, "Navigation"). Guards decide who may see a page here; the API decides it for
 * every request regardless.
 */
export function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <Routes>
          <Route path="vms/:emulatorType/:vmName/workbench" element={<WorkbenchPage />} />
          <Route element={<Layout />}>
            <Route index element={<CatalogPage />} />
            <Route path="vms/:emulatorType/:vmName" element={<VmDetailPage />} />
            <Route
              path="catalog/vms/:emulatorType/:vmName"
              element={<PublicBrowserVmDetailPage />}
            />
            <Route path="login" element={<LoginPage />} />
            <Route path="setup" element={<SetupPage />} />
            <Route element={<RequireSession />}>
              <Route
                path="browser-vms/deletions/:deletionId"
                element={<VmDeletionPage browser />}
              />
              <Route
                path="browser-vms/new"
                element={
                  <BrowserLibrary>
                    <BrowserVmCreatorPage />
                  </BrowserLibrary>
                }
              />
              <Route path="account" element={<AccountPage />} />
              <Route path="settings" element={<SettingsPage />} />
              <Route element={<RequireAdmin />}>
                <Route path="browser-vms/configure" element={<HardwareConfiguration />} />
                <Route
                  path="vms/:emulatorType/:vmName/hardware-edit"
                  element={
                    <HardwareConfiguration>
                      <EditBrowserHardwarePage />
                    </HardwareConfiguration>
                  }
                />
                <Route
                  path="vms/:emulatorType/:vmName/hardware-history"
                  element={
                    <HardwareConfiguration>
                      <BrowserHardwareHistoryPage />
                    </HardwareConfiguration>
                  }
                />
              </Route>
              <Route path="admin" element={<RequireAdmin />}>
                <Route element={<AdminLayout />}>
                  <Route index element={<Navigate to={ADMIN_HOME} replace />} />
                  <Route path="agents" element={<AgentsPage />} />
                  <Route path="agents/:agentId" element={<AgentDetailPage />} />
                  <Route path="registrations" element={<RegistrationsPage />} />
                  <Route path="vm-deletions/:deletionId" element={<VmDeletionPage />} />
                  <Route path="repositories" element={<RepositoriesPage />} />
                  <Route path="appearance" element={<AppearancePage />} />
                  <Route path="updates" element={<ApplicationUpdatesPage />} />
                  <Route path="firmware-library" element={<FirmwareLibrary />} />
                  <Route path="emulator-library" element={<EmulatorLibrary />} />
                  <Route path="emulator-library/:packageId" element={<EmulatorLibrary />} />
                  <Route
                    path="browser-hardware"
                    element={
                      <BrowserLibrary>
                        <BrowserHardwareLibraryPage />
                      </BrowserLibrary>
                    }
                  />
                  <Route
                    path="browser-software"
                    element={
                      <BrowserLibrary>
                        <BrowserSoftwareLibraryPage />
                      </BrowserLibrary>
                    }
                  />
                </Route>
                <Route path="catalog" element={<ToCatalog />} />
                <Route path="vms/:emulatorType/:vmName" element={<VmManageLayout />}>
                  <Route index element={<VmGeneralPage />} />
                  <Route path={VM_SECTIONS.run} element={<VmRunPage />} />
                  <Route path={VM_SECTIONS.versions} element={<VmVersionsPage />} />
                  <Route path={VM_SECTIONS.hardware} element={<VmHardwarePage />} />
                  <Route path={VM_SECTIONS.copies} element={<VmCopiesPage />} />
                  <Route path={VM_SECTIONS.notes} element={<VmNotesPage />} />
                  <Route path={VM_SECTIONS.screenshots} element={<VmScreenshotsPage />} />
                  {/* The media page of earlier releases. */}
                  <Route
                    path="media"
                    element={
                      <Navigate to={`../${VM_SECTIONS.screenshots}`} relative="path" replace />
                    }
                  />
                  <Route path="*" element={<NotFoundPage />} />
                </Route>
              </Route>
            </Route>
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Routes>
      </AuthProvider>
    </ThemeProvider>
  );
}
