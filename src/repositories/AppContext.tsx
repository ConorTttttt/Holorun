import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type {
  ActionHashB64,
  ActivityEntry,
  AgentPubKeyB64,
  AthleteProfileEntry,
  BackendMode,
  DemoHubMetadata,
  HolochainRecord,
  NetworkStatus,
  UnitPreference,
} from '../domain/types';
import type { FitnessRepository } from './FitnessRepository';
import { HolochainFitnessRepository } from './HolochainFitnessRepository';
import { LocalFitnessRepository } from './LocalFitnessRepository';

export type AppPage =
  | 'home'
  | 'activities'
  | 'activity-detail'
  | 'explore'
  | 'clubs'
  | 'training'
  | 'vault'
  | 'settings';

export type ThemeMode = 'dark' | 'light';

interface AppContextValue {
  repository: FitnessRepository;
  localRepository: LocalFitnessRepository;
  holochainRepository: HolochainFitnessRepository;
  backendMode: BackendMode;
  setBackendMode: (mode: BackendMode) => void;
  conductorUrl: string;
  setConductorUrl: (url: string) => void;
  networkStatus: NetworkStatus | null;
  currentAgent: AgentPubKeyB64 | null;
  currentProfile: HolochainRecord<AthleteProfileEntry> | null;
  activeDemoHub: DemoHubMetadata | null;
  dataVersion: number;
  isBootstrapping: boolean;
  bootstrapError: string | null;

  theme: ThemeMode;
  toggleTheme: () => void;
  unit: UnitPreference;
  toggleUnit: () => Promise<void>;
  developerMode: boolean;
  setDeveloperMode: (enabled: boolean) => void;

  page: AppPage;
  selectedActivityHash: ActionHashB64 | null;
  navigate: (page: AppPage, activityHash?: ActionHashB64) => void;
  openActivityDetail: (hash: ActionHashB64) => void;

  globalSearch: string;
  setGlobalSearch: (query: string) => void;

  activityModalOpen: boolean;
  editingActivity: HolochainRecord<ActivityEntry> | null;
  openCreateActivityModal: () => void;
  openEditActivityModal: (record: HolochainRecord<ActivityEntry>) => void;
  closeActivityModal: () => void;

  importModalOpen: boolean;
  openImportModal: () => void;
  closeImportModal: () => void;

  toastMessage: string | null;
  showToast: (message: string) => void;
  refreshContext: () => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

const THEME_STORAGE_KEY = 'trailmesh_theme';
const MODE_STORAGE_KEY = 'trailmesh_backend_mode';
const DEV_MODE_STORAGE_KEY = 'trailmesh_developer_mode';

const localRepoSingleton = new LocalFitnessRepository();
const holochainRepoSingleton = new HolochainFitnessRepository();

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [backendMode, setBackendModeState] = useState<BackendMode>(() => {
    const saved = window.localStorage.getItem(MODE_STORAGE_KEY);
    return saved === 'holochain_network' ? 'holochain_network' : 'local_demo';
  });

  const [conductorUrl, setConductorUrlState] = useState<string>(() =>
    holochainRepoSingleton.getConductorUrl(),
  );

  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    return saved === 'light' ? 'light' : 'dark';
  });

  const [developerMode, setDeveloperModeState] = useState<boolean>(() => {
    return window.localStorage.getItem(DEV_MODE_STORAGE_KEY) === 'true';
  });

  const [unitFallback, setUnitFallback] = useState<UnitPreference>('metric');
  const [networkStatus, setNetworkStatus] = useState<NetworkStatus | null>(null);
  const [currentAgent, setCurrentAgent] = useState<AgentPubKeyB64 | null>(null);
  const [currentProfile, setCurrentProfile] =
    useState<HolochainRecord<AthleteProfileEntry> | null>(null);
  const [activeDemoHub, setActiveDemoHub] = useState<DemoHubMetadata | null>(null);
  const [dataVersion, setDataVersion] = useState(0);
  const [isBootstrapping, setIsBootstrapping] = useState(true);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);

  const [page, setPage] = useState<AppPage>('home');
  const [selectedActivityHash, setSelectedActivityHash] = useState<ActionHashB64 | null>(null);
  const [globalSearch, setGlobalSearch] = useState('');

  const [activityModalOpen, setActivityModalOpen] = useState(false);
  const [editingActivity, setEditingActivity] = useState<HolochainRecord<ActivityEntry> | null>(
    null,
  );
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const repository: FitnessRepository =
    backendMode === 'local_demo' ? localRepoSingleton : holochainRepoSingleton;

  // Apply dark/light class to <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  }, [theme]);

  const showToast = useCallback((message: string) => {
    setToastMessage(message);
  }, []);

  useEffect(() => {
    if (!toastMessage) return;
    const timer = window.setTimeout(() => setToastMessage(null), 3500);
    return () => window.clearTimeout(timer);
  }, [toastMessage]);

  const loadRepositoryContext = useCallback(async () => {
    setIsBootstrapping(true);
    setBootstrapError(null);
    try {
      const status = await repository.getNetworkStatus();
      setNetworkStatus(status);

      if (backendMode === 'local_demo') {
        const [agent, hub] = await Promise.all([
          repository.getCurrentAgent(),
          repository.getActiveDemoHub(),
        ]);
        const profile = await repository.getProfile(agent);
        setCurrentAgent(agent);
        setCurrentProfile(profile);
        setActiveDemoHub(hub);
        if (profile) {
          setUnitFallback(profile.entry.unitPreference);
        }
      } else {
        setCurrentAgent(null);
        setCurrentProfile(null);
        setActiveDemoHub(null);
      }
    } catch (err) {
      setBootstrapError(err instanceof Error ? err.message : 'Unable to initialise TrailMesh.');
    } finally {
      setIsBootstrapping(false);
    }
  }, [backendMode, repository]);

  useEffect(() => {
    void loadRepositoryContext();
    const unsubscribe = repository.subscribe(() => {
      setDataVersion((v) => v + 1);
      void loadRepositoryContext();
    });
    return unsubscribe;
  }, [loadRepositoryContext, repository]);

  const setBackendMode = useCallback((mode: BackendMode) => {
    window.localStorage.setItem(MODE_STORAGE_KEY, mode);
    setBackendModeState(mode);
    setDataVersion((v) => v + 1);
  }, []);

  const setConductorUrl = useCallback((url: string) => {
    holochainRepoSingleton.setConductorUrl(url);
    setConductorUrlState(holochainRepoSingleton.getConductorUrl());
    setDataVersion((v) => v + 1);
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const setDeveloperMode = useCallback((enabled: boolean) => {
    window.localStorage.setItem(DEV_MODE_STORAGE_KEY, enabled ? 'true' : 'false');
    setDeveloperModeState(enabled);
  }, []);

  const unit: UnitPreference = currentProfile?.entry.unitPreference ?? unitFallback;

  const toggleUnit = useCallback(async () => {
    const nextUnit: UnitPreference = unit === 'metric' ? 'imperial' : 'metric';
    setUnitFallback(nextUnit);
    if (backendMode === 'local_demo' && currentProfile) {
      await repository.updateProfile({
        ...currentProfile.entry,
        unitPreference: nextUnit,
      });
    }
    showToast(
      nextUnit === 'metric' ? 'Switched to metric units (km, m)' : 'Switched to imperial units (mi, ft)',
    );
  }, [backendMode, currentProfile, repository, showToast, unit]);

  const navigate = useCallback((nextPage: AppPage, activityHash?: ActionHashB64) => {
    setPage(nextPage);
    if (activityHash) {
      setSelectedActivityHash(activityHash);
    }
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  const openActivityDetail = useCallback((hash: ActionHashB64) => {
    setSelectedActivityHash(hash);
    setPage('activity-detail');
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  const openCreateActivityModal = useCallback(() => {
    setEditingActivity(null);
    setActivityModalOpen(true);
  }, []);

  const openEditActivityModal = useCallback((record: HolochainRecord<ActivityEntry>) => {
    setEditingActivity(record);
    setActivityModalOpen(true);
  }, []);

  const closeActivityModal = useCallback(() => {
    setActivityModalOpen(false);
    setEditingActivity(null);
  }, []);

  const openImportModal = useCallback(() => {
    setImportModalOpen(true);
  }, []);

  const closeImportModal = useCallback(() => {
    setImportModalOpen(false);
  }, []);

  const value = useMemo<AppContextValue>(
    () => ({
      repository,
      localRepository: localRepoSingleton,
      holochainRepository: holochainRepoSingleton,
      backendMode,
      setBackendMode,
      conductorUrl,
      setConductorUrl,
      networkStatus,
      currentAgent,
      currentProfile,
      activeDemoHub,
      dataVersion,
      isBootstrapping,
      bootstrapError,
      theme,
      toggleTheme,
      unit,
      toggleUnit,
      developerMode,
      setDeveloperMode,
      page,
      selectedActivityHash,
      navigate,
      openActivityDetail,
      globalSearch,
      setGlobalSearch,
      activityModalOpen,
      editingActivity,
      openCreateActivityModal,
      openEditActivityModal,
      closeActivityModal,
      importModalOpen,
      openImportModal,
      closeImportModal,
      toastMessage,
      showToast,
      refreshContext: loadRepositoryContext,
    }),
    [
      repository,
      backendMode,
      setBackendMode,
      conductorUrl,
      setConductorUrl,
      networkStatus,
      currentAgent,
      currentProfile,
      activeDemoHub,
      dataVersion,
      isBootstrapping,
      bootstrapError,
      theme,
      toggleTheme,
      unit,
      toggleUnit,
      developerMode,
      setDeveloperMode,
      page,
      selectedActivityHash,
      navigate,
      openActivityDetail,
      globalSearch,
      activityModalOpen,
      editingActivity,
      openCreateActivityModal,
      openEditActivityModal,
      closeActivityModal,
      importModalOpen,
      openImportModal,
      closeImportModal,
      toastMessage,
      showToast,
      loadRepositoryContext,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error('useApp must be used inside <AppProvider>.');
  }
  return ctx;
}
