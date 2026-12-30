import { ActivityFormModal } from './components/ActivityFormModal';
import { AppShell } from './components/AppShell';
import { BlockAthleteDialog } from './components/BlockAthleteDialog';
import { ImportActivityModal } from './components/ImportActivityModal';
import { RecordActivity } from './components/RecordActivity';
import { SetupGuide } from './components/SetupGuide';
import { ActivitiesPage } from './pages/ActivitiesPage';
import { ActivityDetailPage } from './pages/ActivityDetailPage';
import { ClubsPage } from './pages/ClubsPage';
import { DataVaultPage } from './pages/DataVaultPage';
import { ExplorePage } from './pages/ExplorePage';
import { HomePage } from './pages/HomePage';
import { SettingsPage } from './pages/SettingsPage';
import { TrainingPage } from './pages/TrainingPage';
import { isNativeApp } from './mobile/native';
import { AppProvider, useApp } from './repositories/AppContext';
import { DeviceFolderProvider } from './repositories/DeviceFolderContext';

function TrailMeshRouter() {
  const { page, bootstrapError } = useApp();

  if (bootstrapError) {
    return (
      <div className="rounded-2xl border border-red-500/30 bg-red-500/10 p-6 text-sm text-red-700 dark:text-red-300">
        {bootstrapError}
      </div>
    );
  }

  switch (page) {
    case 'home':
      return <HomePage />;
    case 'activities':
      return <ActivitiesPage />;
    case 'activity-detail':
      return <ActivityDetailPage />;
    case 'explore':
      return <ExplorePage />;
    case 'clubs':
      return <ClubsPage />;
    case 'training':
      return <TrainingPage />;
    case 'vault':
      return <DataVaultPage />;
    case 'settings':
      return <SettingsPage />;
  }
}

/** Dialogs opened from the shell; unreachable while the setup guide covers the app. */
function ActivityDialogs() {
  const { setupGuide } = useApp();
  return (
    <div inert={setupGuide !== 'closed'}>
      <ActivityFormModal />
      <ImportActivityModal />
    </div>
  );
}

export default function App() {
  return (
    <AppProvider>
      <DeviceFolderProvider>
        <AppShell>
          <TrailMeshRouter />
        </AppShell>
        <ActivityDialogs />
        {isNativeApp() && <RecordActivity />}
        <BlockAthleteDialog />
        <SetupGuide />
      </DeviceFolderProvider>
    </AppProvider>
  );
}
