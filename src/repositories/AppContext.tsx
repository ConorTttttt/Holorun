import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActionHashB64,
  ActivityEntry,
  AgentPubKeyB64,
  AthleteProfileEntry,
  BackendMode,
  DemoHubMetadata,
  FollowerSharingStatus,
  HiddenAthlete,
  HolochainRecord,
  NetworkErrorCode,
  NetworkStatus,
  RuntimeConnectionState,
  UnitPreference,
} from '../domain/types';
import { agentNeedingSetupGuide, markSetupGuideFinished } from '../domain/setupGuide';
import { isTrailMeshNetworkError, userSafeMessage } from '../holochain/errors';
import { NATIVE_AGENT_LABEL, fetchRuntimeAgents, isValidAgentLabel } from '../holochain/session';
import type { ParsedImportActivity } from '../domain/importers';
import { isNativeApp } from '../mobile/native';
import { ONLINE_MAPS_STORAGE_KEY, readOnlineMapsConsent } from '../components/basemap';
import { endRelationship } from './endRelationship';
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
  /** Network Mode: the app WebSocket URL issued by the local runtime (or the session endpoint). */
  conductorUrl: string;
  networkStatus: NetworkStatus | null;
  /** Network Mode runtime connection state ('connected' in Local Demo Mode). */
  connectionState: RuntimeConnectionState;
  connectionErrorCode: NetworkErrorCode | null;
  /** True when the active repository can serve data (demo mode, or a live conductor session). */
  isRepositoryReady: boolean;
  /** Network Mode: connected but this agent has not created a profile yet. */
  networkProfileMissing: boolean;
  /** Network Mode: this athlete's private-sharing settings; null while unknown or in demo mode. */
  followerSharing: FollowerSharingStatus | null;
  /**
   * First-time setup guide. 'required': this network identity has not finished it, so it covers
   * the app until it is finished; 'review': reopened from Settings; 'closed' otherwise.
   */
  setupGuide: 'closed' | 'required' | 'review';
  openSetupGuide: () => void;
  finishSetupGuide: () => void;
  runtimeAgents: string[];
  selectedRuntimeAgent: string;
  setSelectedRuntimeAgent: (label: string) => void;
  reconnect: () => Promise<void>;
  currentAgent: AgentPubKeyB64 | null;
  currentProfile: HolochainRecord<AthleteProfileEntry> | null;
  activeDemoHub: DemoHubMetadata | null;
  dataVersion: number;
  isBootstrapping: boolean;
  bootstrapError: string | null;

  theme: ThemeMode;
  toggleTheme: () => void;
  /** Opt-in for map images from the online tile server; off by default (finding M1). */
  onlineMaps: boolean;
  setOnlineMaps: (enabled: boolean) => void;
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
  /** Set when the import dialog is saving a phone recording instead of a file. */
  recordedActivity: { parsed: ParsedImportActivity; onSaved: () => void } | null;
  openRecordedActivity: (parsed: ParsedImportActivity, onSaved: () => void) => void;
  openImportModal: () => void;
  closeImportModal: () => void;

  /** Athletes muted or blocked on this device, keyed by agent. */
  hiddenByAgent: ReadonlyMap<string, HiddenAthlete>;
  muteAthlete: (agent: AgentPubKeyB64, name: string) => Promise<void>;
  /** Removes a mute or a block. */
  unhideAthlete: (agent: AgentPubKeyB64, name: string) => Promise<void>;
  /** The athlete waiting in the block confirmation dialog. */
  blockTarget: { agent: AgentPubKeyB64; name: string } | null;
  requestBlockAthlete: (agent: AgentPubKeyB64, name: string) => void;
  cancelBlockAthlete: () => void;
  confirmBlockAthlete: () => Promise<void>;

  toastMessage: string | null;
  showToast: (message: string) => void;
  refreshContext: () => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

const THEME_STORAGE_KEY = 'trailmesh_theme';
const MODE_STORAGE_KEY = 'trailmesh_backend_mode';
const DEV_MODE_STORAGE_KEY = 'trailmesh_developer_mode';
const RUNTIME_AGENT_STORAGE_KEY = 'trailmesh_runtime_agent';
const DEFAULT_RUNTIME_AGENT = 'alice';
export const SESSION_ENDPOINT_LABEL = '/__trailmesh/session';

const localRepoSingleton = new LocalFitnessRepository();
const holochainRepoSingleton = new HolochainFitnessRepository();

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [backendMode, setBackendModeState] = useState<BackendMode>(() => {
    const saved = window.localStorage.getItem(MODE_STORAGE_KEY);
    // The installed app carries its own conductor, so real data is the default there.
    if (saved === null && isNativeApp()) return 'holochain_network';
    return saved === 'holochain_network' ? 'holochain_network' : 'local_demo';
  });

  const [selectedRuntimeAgent, setSelectedRuntimeAgentState] = useState<string>(() => {
    if (isNativeApp()) return NATIVE_AGENT_LABEL;
    const saved = window.localStorage.getItem(RUNTIME_AGENT_STORAGE_KEY);
    return saved && isValidAgentLabel(saved) ? saved : DEFAULT_RUNTIME_AGENT;
  });
  const [runtimeAgents, setRuntimeAgents] = useState<string[]>([]);
  const [connectionState, setConnectionState] = useState<RuntimeConnectionState>(
    () => holochainRepoSingleton.getConnectionInfo().state,
  );
  const [connectionErrorCode, setConnectionErrorCode] = useState<NetworkErrorCode | null>(null);
  /** Request generation: results from an older mode/identity/connection are discarded. */
  const requestGenRef = useRef(0);

  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    return saved === 'light' ? 'light' : 'dark';
  });

  const [developerMode, setDeveloperModeState] = useState<boolean>(() => {
    return window.localStorage.getItem(DEV_MODE_STORAGE_KEY) === 'true';
  });

  const [onlineMaps, setOnlineMapsState] = useState<boolean>(() =>
    readOnlineMapsConsent(window.localStorage),
  );

  const [unitFallback, setUnitFallback] = useState<UnitPreference>('metric');
  const [networkStatus, setNetworkStatus] = useState<NetworkStatus | null>(null);
  const [currentAgent, setCurrentAgent] = useState<AgentPubKeyB64 | null>(null);
  const [currentProfile, setCurrentProfile] =
    useState<HolochainRecord<AthleteProfileEntry> | null>(null);
  const [activeDemoHub, setActiveDemoHub] = useState<DemoHubMetadata | null>(null);
  const [followerSharing, setFollowerSharing] = useState<FollowerSharingStatus | null>(null);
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
  const [recordedActivity, setRecordedActivity] = useState<AppContextValue['recordedActivity']>(null);
  const [hiddenByAgent, setHiddenByAgent] = useState<ReadonlyMap<string, HiddenAthlete>>(new Map());
  const [blockTarget, setBlockTarget] = useState<AppContextValue['blockTarget']>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [setupGuideReview, setSetupGuideReview] = useState(false);
  /** Covers this session when the browser refuses to store that the guide was finished. */
  const [setupGuideFinishedFor, setSetupGuideFinishedFor] = useState<string | null>(null);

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
    const gen = ++requestGenRef.current;
    const isCurrent = () => gen === requestGenRef.current;
    setBootstrapError(null);
    try {
      const status = await repository.getNetworkStatus();
      if (!isCurrent()) return;
      setNetworkStatus(status);

      if (backendMode === 'local_demo') {
        const [agent, hub] = await Promise.all([
          repository.getCurrentAgent(),
          repository.getActiveDemoHub(),
        ]);
        const profile = await repository.getProfile(agent);
        if (!isCurrent()) return;
        setCurrentAgent(agent);
        setCurrentProfile(profile);
        setActiveDemoHub(hub);
        setFollowerSharing(null);
        if (profile) {
          setUnitFallback(profile.entry.unitPreference);
        }
        return;
      }

      setActiveDemoHub(null);
      setConnectionState(status.connectionState ?? 'idle');
      setConnectionErrorCode(status.lastErrorCode ?? null);
      if (!status.connected || !status.agentPubKey) {
        setCurrentAgent(null);
        setCurrentProfile(null);
        setFollowerSharing(null);
        return;
      }
      const agent = status.agentPubKey;
      const [profile, sharing] = await Promise.all([
        repository.getProfile(agent),
        holochainRepoSingleton.getFollowerSharing(),
      ]);
      if (!isCurrent()) return;
      setFollowerSharing(sharing);
      setCurrentAgent(agent);
      setCurrentProfile(profile);
      if (profile) setUnitFallback(profile.entry.unitPreference);
    } catch (err) {
      if (!isCurrent()) return;
      if (backendMode === 'local_demo') {
        setBootstrapError(err instanceof Error ? err.message : 'Unable to initialise TrailMesh.');
      } else {
        // Network failures are reflected in the connection status, never as raw text.
        setConnectionErrorCode(isTrailMeshNetworkError(err) ? err.code : 'CONDUCTOR_ERROR');
      }
    } finally {
      if (isCurrent()) setIsBootstrapping(false);
    }
  }, [backendMode, repository]);

  // Network Mode lifecycle: connect the selected runtime agent; disconnect when leaving.
  useEffect(() => {
    if (backendMode !== 'holochain_network') {
      holochainRepoSingleton.disconnect();
      return;
    }
    let cancelled = false;
    fetchRuntimeAgents()
      .then((agents) => {
        if (!cancelled) setRuntimeAgents(agents);
      })
      .catch(() => {
        if (!cancelled) setRuntimeAgents([]);
      });
    holochainRepoSingleton.connect(selectedRuntimeAgent).catch(() => {
      // The typed error code is exposed through the connection state.
    });
    return () => {
      cancelled = true;
    };
  }, [backendMode, selectedRuntimeAgent]);

  useEffect(() => {
    setIsBootstrapping(true);
    void loadRepositoryContext();
    let lastState = holochainRepoSingleton.getConnectionInfo().state;
    let lastAgent = holochainRepoSingleton.getConnectionInfo().agentPubKey;
    const unsubscribe = repository.subscribe((event) => {
      if (event.type === 'network_changed') {
        const info = holochainRepoSingleton.getConnectionInfo();
        const changed = info.state !== lastState || info.agentPubKey !== lastAgent;
        lastState = info.state;
        lastAgent = info.agentPubKey;
        if (changed) {
          setDataVersion((v) => v + 1);
          void loadRepositoryContext();
        } else {
          const gen = requestGenRef.current;
          void repository.getNetworkStatus().then((status) => {
            if (gen === requestGenRef.current) setNetworkStatus(status);
          });
        }
        return;
      }
      setDataVersion((v) => v + 1);
      if (event.type === 'profile_changed' || event.type === 'demo_reset') {
        void loadRepositoryContext();
      } else {
        const gen = requestGenRef.current;
        void repository.getNetworkStatus().then((status) => {
          if (gen === requestGenRef.current) setNetworkStatus(status);
        });
      }
    });
    return () => {
      // Invalidate in-flight context loads from this repository/mode.
      requestGenRef.current += 1;
      unsubscribe();
    };
  }, [loadRepositoryContext, repository]);

  const setBackendMode = useCallback((mode: BackendMode) => {
    window.localStorage.setItem(MODE_STORAGE_KEY, mode);
    requestGenRef.current += 1;
    setCurrentAgent(null);
    setCurrentProfile(null);
    setNetworkStatus(null);
    setIsBootstrapping(true);
    setBackendModeState(mode);
    setDataVersion((v) => v + 1);
  }, []);

  const setSelectedRuntimeAgent = useCallback((label: string) => {
    if (!isValidAgentLabel(label)) return;
    window.localStorage.setItem(RUNTIME_AGENT_STORAGE_KEY, label);
    requestGenRef.current += 1;
    setCurrentAgent(null);
    setCurrentProfile(null);
    setIsBootstrapping(true);
    setSelectedRuntimeAgentState(label);
    setDataVersion((v) => v + 1);
  }, []);

  const reconnect = useCallback(async () => {
    if (backendMode !== 'holochain_network') return;
    try {
      await holochainRepoSingleton.connect(selectedRuntimeAgent);
    } catch (err) {
      setToastMessage(userSafeMessage(err, 'Reconnection failed.'));
    }
  }, [backendMode, selectedRuntimeAgent]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const setOnlineMaps = useCallback((enabled: boolean) => {
    window.localStorage.setItem(ONLINE_MAPS_STORAGE_KEY, enabled ? 'true' : 'false');
    setOnlineMapsState(enabled);
  }, []);

  const setDeveloperMode = useCallback((enabled: boolean) => {
    window.localStorage.setItem(DEV_MODE_STORAGE_KEY, enabled ? 'true' : 'false');
    setDeveloperModeState(enabled);
  }, []);

  const unit: UnitPreference = currentProfile?.entry.unitPreference ?? unitFallback;

  const toggleUnit = useCallback(async () => {
    const nextUnit: UnitPreference = unit === 'metric' ? 'imperial' : 'metric';
    setUnitFallback(nextUnit);
    if (currentProfile && (backendMode === 'local_demo' || connectionState === 'connected')) {
      await repository.updateProfile({
        ...currentProfile.entry,
        unitPreference: nextUnit,
      });
    }
    showToast(
      nextUnit === 'metric' ? 'Switched to metric units (km, m)' : 'Switched to imperial units (mi, ft)',
    );
  }, [backendMode, connectionState, currentProfile, repository, showToast, unit]);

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
    setRecordedActivity(null);
    setImportModalOpen(true);
  }, []);

  const openRecordedActivity = useCallback((parsed: ParsedImportActivity, onSaved: () => void) => {
    setRecordedActivity({ parsed, onSaved });
    setImportModalOpen(true);
  }, []);

  const closeImportModal = useCallback(() => {
    setImportModalOpen(false);
  }, []);

  // Uses the connection status, not `currentAgent`: that stays null if the profile fails to load,
  // and publishing would still be possible.
  const pendingSetupAgent = agentNeedingSetupGuide(backendMode, networkStatus, window.localStorage);
  const setupGuideAgent = pendingSetupAgent === setupGuideFinishedFor ? null : pendingSetupAgent;
  const setupGuide = setupGuideAgent ? 'required' : setupGuideReview ? 'review' : 'closed';

  const openSetupGuide = useCallback(() => setSetupGuideReview(true), []);

  const finishSetupGuide = useCallback(() => {
    if (setupGuideAgent) {
      markSetupGuideFinished(window.localStorage, setupGuideAgent);
      setSetupGuideFinishedFor(setupGuideAgent);
    }
    setSetupGuideReview(false);
  }, [setupGuideAgent]);

  const conductorUrl = networkStatus?.appWebsocketUrl ?? SESSION_ENDPOINT_LABEL;
  const effectiveConnectionState: RuntimeConnectionState =
    backendMode === 'local_demo' ? 'connected' : connectionState;
  const isRepositoryReady =
    backendMode === 'local_demo' || (connectionState === 'connected' && currentAgent !== null);
  const networkProfileMissing =
    backendMode === 'holochain_network' &&
    connectionState === 'connected' &&
    currentAgent !== null &&
    currentProfile === null &&
    !isBootstrapping;

  useEffect(() => {
    if (!isRepositoryReady) {
      setHiddenByAgent(new Map());
      setBlockTarget(null);
      return;
    }
    let cancelled = false;
    repository
      .listHiddenAthletes()
      .then((list) => {
        if (!cancelled) setHiddenByAgent(new Map(list.map((a) => [a.agent, a])));
      })
      .catch(() => {
        // Feeds read the same list and report the failure instead of showing hidden athletes.
        if (!cancelled) setHiddenByAgent(new Map());
      });
    return () => {
      cancelled = true;
    };
  }, [repository, isRepositoryReady, currentAgent, dataVersion]);

  const muteAthlete = useCallback(
    async (agent: AgentPubKeyB64, name: string) => {
      try {
        await repository.setAthleteHidden(agent, 'muted', name);
        showToast(`Muted ${name}. You can undo this in Settings.`);
      } catch (err) {
        showToast(userSafeMessage(err, `Unable to mute ${name}.`));
      }
    },
    [repository, showToast],
  );

  const unhideAthlete = useCallback(
    async (agent: AgentPubKeyB64, name: string) => {
      const wasBlocked = hiddenByAgent.get(agent)?.level === 'blocked';
      try {
        await repository.setAthleteHidden(agent, null);
        showToast(
          wasBlocked ? `Unblocked ${name}. Follow them again if you want to.` : `Unmuted ${name}.`,
        );
      } catch (err) {
        showToast(userSafeMessage(err, `Unable to update ${name}.`));
      }
    },
    [hiddenByAgent, repository, showToast],
  );

  const requestBlockAthlete = useCallback((agent: AgentPubKeyB64, name: string) => {
    setBlockTarget({ agent, name });
  }, []);
  const cancelBlockAthlete = useCallback(() => setBlockTarget(null), []);

  const confirmBlockAthlete = useCallback(async () => {
    if (!blockTarget) return;
    const { agent, name } = blockTarget;
    try {
      // Hide first: the block must hold even when the network cannot take the unfollow.
      await repository.setAthleteHidden(agent, 'blocked', name);
    } catch (err) {
      showToast(userSafeMessage(err, `Unable to block ${name}.`));
      return;
    }
    setBlockTarget(null);
    const access = backendMode === 'holochain_network' ? holochainRepoSingleton : null;
    const unfinished = await endRelationship(repository, access, agent);
    showToast(
      unfinished.stillFollower
        ? `Blocked ${name}, but they may still see what you share with followers. To retry, remove them from your followers in Settings.`
        : unfinished.stillFollowing
          ? `Blocked ${name}, but you may still follow them. To retry, unblock and block again.`
          : `Blocked ${name}. You can undo this in Settings.`,
    );
  }, [backendMode, blockTarget, repository, showToast]);

  const value = useMemo<AppContextValue>(
    () => ({
      repository,
      localRepository: localRepoSingleton,
      holochainRepository: holochainRepoSingleton,
      backendMode,
      setBackendMode,
      conductorUrl,
      networkStatus,
      connectionState: effectiveConnectionState,
      connectionErrorCode,
      isRepositoryReady,
      networkProfileMissing,
      followerSharing,
      setupGuide,
      openSetupGuide,
      finishSetupGuide,
      runtimeAgents,
      selectedRuntimeAgent,
      setSelectedRuntimeAgent,
      reconnect,
      currentAgent,
      currentProfile,
      activeDemoHub,
      dataVersion,
      isBootstrapping,
      bootstrapError,
      theme,
      toggleTheme,
      onlineMaps,
      setOnlineMaps,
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
      recordedActivity,
      openRecordedActivity,
      openImportModal,
      closeImportModal,
      hiddenByAgent,
      muteAthlete,
      unhideAthlete,
      blockTarget,
      requestBlockAthlete,
      cancelBlockAthlete,
      confirmBlockAthlete,
      toastMessage,
      showToast,
      refreshContext: loadRepositoryContext,
    }),
    [
      repository,
      backendMode,
      setBackendMode,
      conductorUrl,
      networkStatus,
      effectiveConnectionState,
      connectionErrorCode,
      isRepositoryReady,
      networkProfileMissing,
      followerSharing,
      setupGuide,
      openSetupGuide,
      finishSetupGuide,
      runtimeAgents,
      selectedRuntimeAgent,
      setSelectedRuntimeAgent,
      reconnect,
      currentAgent,
      currentProfile,
      activeDemoHub,
      dataVersion,
      isBootstrapping,
      bootstrapError,
      theme,
      toggleTheme,
      onlineMaps,
      setOnlineMaps,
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
      recordedActivity,
      openRecordedActivity,
      openImportModal,
      closeImportModal,
      hiddenByAgent,
      muteAthlete,
      unhideAthlete,
      blockTarget,
      requestBlockAthlete,
      cancelBlockAthlete,
      confirmBlockAthlete,
      toastMessage,
      showToast,
      loadRepositoryContext,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

/** Backend mode, or null outside <AppProvider> (for leaf components that must not throw). */
export function useOptionalBackendMode(): BackendMode | null {
  return useContext(AppContext)?.backendMode ?? null;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error('useApp must be used inside <AppProvider>.');
  }
  return ctx;
}
