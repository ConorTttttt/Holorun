import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  Code2,
  Download,
  KeyRound,
  MapPin,
  Moon,
  Network,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Trophy,
  WifiOff,
} from 'lucide-react';
import {
  computePersonalBests,
  formatDistance,
  formatDuration,
  formatElevation,
  formatPaceOrSpeed,
  getActivityTypeLabel,
  resolveWeeklySportGoals,
} from '../domain/analytics';
import {
  ALL_ACTIVITY_TYPES,
  type ActivityEntry,
  type ActivityType,
  type HolochainRecord,
  type UnitPreference,
} from '../domain/types';
import { useApp } from '../repositories/AppContext';
import { AthleteAvatar } from '../components/AthleteAvatar';
import { GarminSyncStatusCard } from '../components/GarminSyncStatusCard';
import { FollowerSharingPanel } from '../components/FollowerSharingPanel';
import { HiddenAthletesManager } from '../components/HiddenAthletesManager';
import { ONLINE_MAPS_DISCLOSURE } from '../components/OnlineMapsOptIn';
import { PrivacyZonesManager } from '../components/PrivacyZonesManager';
import { NetworkStatusPanel } from '../components/NetworkStatusPanel';
import { useRequestGuard } from '../components/useRequestGuard';
import { userSafeMessage } from '../holochain/errors';
import type { RuntimeConnectionState } from '../domain/types';

function connectionStateLabel(state: RuntimeConnectionState): string {
  switch (state) {
    case 'connected':
      return 'Connected (local conductor)';
    case 'connecting':
      return 'Connecting…';
    case 'reconnecting':
      return 'Reconnecting…';
    case 'error':
      return 'Error';
    case 'disconnected':
      return 'Disconnected';
    default:
      return 'Idle';
  }
}

export function SettingsPage() {
  const {
    repository,
    localRepository,
    backendMode,
    setBackendMode,
    networkStatus,
    currentProfile,
    isRepositoryReady,
    networkProfileMissing,
    followerSharing,
    setupGuide,
    openSetupGuide,
    connectionState,
    activeDemoHub,
    theme,
    toggleTheme,
    onlineMaps,
    setOnlineMaps,
    unit,
    toggleUnit,
    developerMode,
    setDeveloperMode,
    dataVersion,
    openActivityDetail,
    showToast,
  } = useApp();

  const [displayName, setDisplayName] = useState('');
  const [bio, setBio] = useState('');
  const [location, setLocation] = useState('');
  const [favouriteSports, setFavouriteSports] = useState<ActivityType[]>([]);
  const [unitPreference, setUnitPreference] = useState<UnitPreference>('metric');
  const [runningGoalKm, setRunningGoalKm] = useState('30');
  const [cyclingGoalKm, setCyclingGoalKm] = useState('80');
  const [hikingGoalKm, setHikingGoalKm] = useState('20');
  const [profileError, setProfileError] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);

  const [myActivities, setMyActivities] = useState<Array<HolochainRecord<ActivityEntry>>>([]);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);

  useEffect(() => {
    if (!currentProfile) return;
    const sportGoals = resolveWeeklySportGoals(currentProfile.entry);
    setDisplayName(currentProfile.entry.displayName);
    setBio(currentProfile.entry.bio);
    setLocation(currentProfile.entry.location ?? '');
    setFavouriteSports(currentProfile.entry.favouriteSports);
    setUnitPreference(currentProfile.entry.unitPreference);
    setRunningGoalKm(String(sportGoals.runningKm));
    setCyclingGoalKm(String(sportGoals.cyclingKm));
    setHikingGoalKm(String(sportGoals.hikingWalkingKm));
  }, [currentProfile]);

  const beginRequest = useRequestGuard();
  const isNetwork = backendMode === 'holochain_network';

  const loadMyActivities = useCallback(async () => {
    const isCurrent = beginRequest();
    if (!isRepositoryReady) {
      setMyActivities([]);
      return;
    }
    try {
      const agent = await repository.getCurrentAgent();
      const rows = await repository.listActivities({ author: agent });
      if (isCurrent()) setMyActivities(rows);
    } catch {
      if (isCurrent()) setMyActivities([]);
    }
  }, [beginRequest, isRepositoryReady, repository]);

  useEffect(() => {
    void loadMyActivities();
  }, [loadMyActivities, dataVersion]);

  const personalBests = useMemo(() => computePersonalBests(myActivities), [myActivities]);

  const toggleFavouriteSport = (sport: ActivityType) => {
    setFavouriteSports((prev) =>
      prev.includes(sport) ? prev.filter((s) => s !== sport) : [...prev, sport],
    );
  };

  const handleSaveProfile = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setProfileError(null);
    if (!displayName.trim()) {
      setProfileError('Display name is required.');
      return;
    }

    const rGoal = Number(runningGoalKm);
    const cGoal = Number(cyclingGoalKm);
    const hGoal = Number(hikingGoalKm);

    if (
      !Number.isFinite(rGoal) ||
      rGoal < 1 ||
      rGoal > 500 ||
      !Number.isFinite(cGoal) ||
      cGoal < 1 ||
      cGoal > 1500 ||
      !Number.isFinite(hGoal) ||
      hGoal < 1 ||
      hGoal > 500
    ) {
      setProfileError('Please enter valid weekly sport goals (Running/Hiking 1–500 km, Cycling 1–1,500 km).');
      return;
    }

    setSavingProfile(true);
    try {
      await repository.updateProfile({
        displayName: displayName.trim(),
        bio: bio.trim(),
        location: location.trim() || undefined,
        avatarUrl: currentProfile?.entry.avatarUrl,
        favouriteSports: favouriteSports.length > 0 ? favouriteSports : ['running'],
        unitPreference,
        weeklyDistanceGoalKm: Math.round(rGoal + cGoal + hGoal),
        weeklyGoalsBySport: {
          runningKm: Math.round(rGoal),
          cyclingKm: Math.round(cGoal),
          hikingWalkingKm: Math.round(hGoal),
        },
      });
      showToast(
        isNetwork
          ? followerSharing?.privateProfile
            ? 'Profile saved. Only your name is public; approved followers see the rest.'
            : 'Athlete profile published; units and goals saved as a private entry.'
          : 'Athlete profile and sport goals saved locally.',
      );
    } catch (err) {
      setProfileError(userSafeMessage(err, 'Unable to save profile.'));
    } finally {
      setSavingProfile(false);
    }
  };

  const handleResetDemo = async () => {
    setResetting(true);
    try {
      await localRepository.resetDemoData();
      setConfirmReset(false);
      if (backendMode !== 'local_demo') {
        setBackendMode('local_demo');
      }
      showToast('Demo data regenerated around a newly randomised outdoor hub.');
    } catch (err) {
      showToast(userSafeMessage(err, 'Unable to reset demo data.'));
    } finally {
      setResetting(false);
    }
  };

  const handleExportJson = async () => {
    try {
      const json = await localRepository.exportLocalActivitiesJson();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `trailmesh-local-export-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      showToast('Local activity archive downloaded as JSON.');
    } catch (err) {
      showToast(userSafeMessage(err, 'Unable to export local data.'));
    }
  };

  return (
    <div className="space-y-6 max-w-5xl">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] dark:text-[#F1F5F9]">
          Profile &amp; Settings
        </h1>
        <p className="text-sm text-[#64748B] dark:text-[#94A3B8] mt-0.5">
          Manage your appearance, measurement units, sport goals, local exports, and network backend.
        </p>
      </div>

      {/* Appearance & Display (Primary access on Mobile & Desktop) */}
      <section className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="h-4 w-4 text-[#FF6B35]" aria-hidden="true" />
          <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            Appearance &amp; Display
          </h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-4 flex items-center justify-between gap-3">
            <div>
              <div className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                Theme
              </div>
              <div className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                {theme === 'dark' ? 'Dark mode (default)' : 'Light mode'}
              </div>
            </div>
            <button
              type="button"
              onClick={toggleTheme}
              data-testid="settings-theme-toggle"
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] hover:border-[#FF6B35] px-3.5 py-2 text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9] cursor-pointer"
            >
              {theme === 'dark' ? (
                <>
                  <Sun className="h-3.5 w-3.5 text-[#FF6B35]" aria-hidden="true" />
                  Switch to Light
                </>
              ) : (
                <>
                  <Moon className="h-3.5 w-3.5 text-[#FF6B35]" aria-hidden="true" />
                  Switch to Dark
                </>
              )}
            </button>
          </div>

          <div className="rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-4 flex items-center justify-between gap-3">
            <div>
              <div className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                Measurement Units
              </div>
              <div className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                {unit === 'metric' ? 'Kilometres & metres' : 'Miles & feet'}
              </div>
            </div>
            <div
              className="inline-flex rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-0.5 text-xs font-semibold"
              role="group"
              aria-label="Measurement units"
            >
              <button
                type="button"
                onClick={() => {
                  if (unit !== 'metric') void toggleUnit();
                  setUnitPreference('metric');
                }}
                aria-pressed={unit === 'metric'}
                className={`rounded-lg px-3 py-1.5 transition-colors cursor-pointer ${
                  unit === 'metric'
                    ? 'bg-[#FF6B35] text-[#0B1015]'
                    : 'text-[#64748B] dark:text-[#94A3B8]'
                }`}
              >
                Metric
              </button>
              <button
                type="button"
                onClick={() => {
                  if (unit !== 'imperial') void toggleUnit();
                  setUnitPreference('imperial');
                }}
                aria-pressed={unit === 'imperial'}
                className={`rounded-lg px-3 py-1.5 transition-colors cursor-pointer ${
                  unit === 'imperial'
                    ? 'bg-[#FF6B35] text-[#0B1015]'
                    : 'text-[#64748B] dark:text-[#94A3B8]'
                }`}
              >
                Imperial
              </button>
            </div>
          </div>

          <div className="sm:col-span-2 rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-4 flex items-center justify-between gap-3">
            <div>
              <div className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                Online Maps: {onlineMaps ? 'On' : 'Off'}
              </div>
              <div className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5 max-w-xl">
                {onlineMaps
                  ? 'Map images come from OpenFreeMap, which can see your IP address and the areas you view.'
                  : `Routes are drawn on a plain background and no map server is contacted. ${ONLINE_MAPS_DISCLOSURE}`}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOnlineMaps(!onlineMaps)}
              data-testid="settings-online-maps-toggle"
              className="shrink-0 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] hover:border-[#FF6B35] px-3.5 py-2 text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9] cursor-pointer"
            >
              {onlineMaps ? 'Turn Off' : 'Turn On'}
            </button>
          </div>
        </div>
      </section>

      {/* Athlete Totals & Personal Bests */}
      {isRepositoryReady && currentProfile && (
        <section className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <AthleteAvatar
                name={currentProfile?.entry.displayName ?? 'Athlete'}
                avatarUrl={currentProfile?.entry.avatarUrl}
                size="lg"
              />
              <div>
                <h2 className="text-lg font-bold text-[#0F172A] dark:text-[#F1F5F9]">
                  {currentProfile?.entry.displayName ?? 'TrailMesh Athlete'}
                </h2>
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                  {currentProfile?.entry.location ?? activeDemoHub?.name ?? 'Local Athlete'}
                </p>
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-5 tabular-nums">
              <div>
                <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Activities</div>
                <div className="text-base font-bold">{personalBests.totalActivities}</div>
              </div>
              <div>
                <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Total Distance</div>
                <div className="text-base font-bold">
                  {formatDistance(personalBests.totalDistanceMetres, unit)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Total Climb</div>
                <div className="text-base font-bold">
                  {formatElevation(personalBests.totalElevationGainMetres, unit)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Moving Time</div>
                <div className="text-base font-bold">
                  {formatDuration(personalBests.totalMovingTimeSec)}
                </div>
              </div>
            </div>
          </div>

          {/* Computed Personal Bests */}
          <div className="pt-4 border-t border-[#E2E8F0] dark:border-[#25313D]">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#334155] dark:text-[#CBD5E1] mb-3">
              <Trophy className="h-3.5 w-3.5 text-[#FF6B35]" aria-hidden="true" />
              Personal Bests (computed from stored activities)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {personalBests.longestActivity && (
                <button
                  type="button"
                  onClick={() => openActivityDetail(personalBests.longestActivity!.meta.originalActionHash)}
                  className="text-left rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] hover:border-[#FF6B35]/60 p-3.5 transition-colors cursor-pointer"
                >
                  <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Longest Distance</div>
                  <div className="text-base font-bold tabular-nums mt-0.5">
                    {formatDistance(personalBests.longestActivity.entry.distanceMetres, unit)}
                  </div>
                  <div className="text-xs text-[#64748B] dark:text-[#94A3B8] truncate mt-1">
                    {personalBests.longestActivity.entry.title}
                  </div>
                </button>
              )}
              {personalBests.biggestClimbActivity && (
                <button
                  type="button"
                  onClick={() =>
                    openActivityDetail(personalBests.biggestClimbActivity!.meta.originalActionHash)
                  }
                  className="text-left rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] hover:border-[#FF6B35]/60 p-3.5 transition-colors cursor-pointer"
                >
                  <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Biggest Climb</div>
                  <div className="text-base font-bold tabular-nums mt-0.5">
                    {formatElevation(personalBests.biggestClimbActivity.entry.elevationGainMetres, unit)}
                  </div>
                  <div className="text-xs text-[#64748B] dark:text-[#94A3B8] truncate mt-1">
                    {personalBests.biggestClimbActivity.entry.title}
                  </div>
                </button>
              )}
              {personalBests.fastestRunActivity && (
                <button
                  type="button"
                  onClick={() =>
                    openActivityDetail(personalBests.fastestRunActivity!.meta.originalActionHash)
                  }
                  className="text-left rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] hover:border-[#FF6B35]/60 p-3.5 transition-colors cursor-pointer"
                >
                  <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Fastest Run Pace</div>
                  <div className="text-base font-bold tabular-nums mt-0.5">
                    {formatPaceOrSpeed(
                      personalBests.fastestRunActivity.entry.avgSpeedMps,
                      'running',
                      unit,
                    )}
                  </div>
                  <div className="text-xs text-[#64748B] dark:text-[#94A3B8] truncate mt-1">
                    {personalBests.fastestRunActivity.entry.title}
                  </div>
                </button>
              )}
              {personalBests.fastestRideActivity && (
                <button
                  type="button"
                  onClick={() =>
                    openActivityDetail(personalBests.fastestRideActivity!.meta.originalActionHash)
                  }
                  className="text-left rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] hover:border-[#FF6B35]/60 p-3.5 transition-colors cursor-pointer"
                >
                  <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Fastest Ride Speed</div>
                  <div className="text-base font-bold tabular-nums mt-0.5">
                    {formatPaceOrSpeed(
                      personalBests.fastestRideActivity.entry.avgSpeedMps,
                      'road_cycling',
                      unit,
                    )}
                  </div>
                  <div className="text-xs text-[#64748B] dark:text-[#94A3B8] truncate mt-1">
                    {personalBests.fastestRideActivity.entry.title}
                  </div>
                </button>
              )}
            </div>
          </div>
        </section>
      )}

      {isNetwork && isRepositoryReady && <FollowerSharingPanel />}

      {/* Athlete Profile & Sport-Specific Weekly Goals Form */}
      {isRepositoryReady && (
        <section
          data-testid="profile-form-section"
          className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 sm:p-6"
        >
          <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            {networkProfileMissing ? 'Create Your Athlete Profile' : 'Athlete Profile & Sport Goals'}
          </h2>
          {isNetwork && (
            <p className="mt-1 text-xs text-[#64748B] dark:text-[#94A3B8]">
              {followerSharing?.privateProfile
                ? 'Your profile is private: everyone sees your display name, and only approved followers see the rest.'
                : 'Display name, bio, location and favourite sports are public on the network.'}{' '}
              Units and weekly goals are stored as a private entry on your source chain.
            </p>
          )}

          <form onSubmit={handleSaveProfile} data-testid="profile-form" className="mt-4 space-y-4">
            {profileError && (
              <div
                role="alert"
                className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-sm text-red-700 dark:text-red-300"
              >
                {profileError}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="profile-name"
                  className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1.5"
                >
                  Display Name *
                </label>
                <input
                  id="profile-name"
                  type="text"
                  value={displayName}
                  onChange={(ev) => setDisplayName(ev.target.value)}
                  className="w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-3.5 py-2.5 text-sm text-[#0F172A] dark:text-[#F1F5F9] focus:border-[#FF6B35] focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="profile-location"
                  className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1.5"
                >
                  Location (optional)
                </label>
                <input
                  id="profile-location"
                  type="text"
                  value={location}
                  onChange={(ev) => setLocation(ev.target.value)}
                  placeholder="e.g. Keswick, United Kingdom"
                  className="w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-3.5 py-2.5 text-sm text-[#0F172A] dark:text-[#F1F5F9] placeholder:text-[#94A3B8]/80 dark:placeholder:text-[#64748B] focus:border-[#FF6B35] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="profile-bio"
                className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1.5"
              >
                Bio
              </label>
              <textarea
                id="profile-bio"
                rows={2}
                value={bio}
                onChange={(ev) => setBio(ev.target.value)}
                className="w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-3.5 py-2.5 text-sm text-[#0F172A] dark:text-[#F1F5F9] focus:border-[#FF6B35] focus:outline-none"
              />
            </div>

            {/* Separate Sport-Specific Weekly Goals */}
            <div className="rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-4 space-y-3">
              <div>
                <h3 className="text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                  Weekly Sport Goals (kilometres)
                </h3>
                <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                  Tracked separately so cycling distances are never combined into running totals.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label
                    htmlFor="profile-goal-running"
                    className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1"
                  >
                    Running (km/wk)
                  </label>
                  <input
                    id="profile-goal-running"
                    type="number"
                    min="1"
                    max="500"
                    value={runningGoalKm}
                    onChange={(ev) => setRunningGoalKm(ev.target.value)}
                    className="w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] px-3 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9] tabular-nums focus:border-[#FF6B35] focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="profile-goal-cycling"
                    className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1"
                  >
                    Cycling (km/wk)
                  </label>
                  <input
                    id="profile-goal-cycling"
                    type="number"
                    min="1"
                    max="1500"
                    value={cyclingGoalKm}
                    onChange={(ev) => setCyclingGoalKm(ev.target.value)}
                    className="w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] px-3 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9] tabular-nums focus:border-[#FF6B35] focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="profile-goal-hiking"
                    className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1"
                  >
                    Hiking &amp; Walking (km/wk)
                  </label>
                  <input
                    id="profile-goal-hiking"
                    type="number"
                    min="1"
                    max="500"
                    value={hikingGoalKm}
                    onChange={(ev) => setHikingGoalKm(ev.target.value)}
                    className="w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] px-3 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9] tabular-nums focus:border-[#FF6B35] focus:outline-none"
                  />
                </div>
              </div>
            </div>

            <div>
              <span className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-2">
                Favourite Sports
              </span>
              <div className="flex flex-wrap gap-2">
                {ALL_ACTIVITY_TYPES.map((sport) => {
                  const selected = favouriteSports.includes(sport);
                  return (
                    <button
                      key={sport}
                      type="button"
                      onClick={() => toggleFavouriteSport(sport)}
                      aria-pressed={selected}
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                        selected
                          ? 'border-[#FF6B35] bg-[#FF6B35]/12 text-[#D94E1F] dark:text-[#FF8559]'
                          : 'border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] text-[#475569] dark:text-[#94A3B8]'
                      }`}
                    >
                      {selected && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                      {getActivityTypeLabel(sport)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pt-2">
              <button
                type="submit"
                disabled={savingProfile}
                className="rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] disabled:opacity-60 px-5 py-2.5 text-sm font-semibold text-[#0B1015] transition-colors cursor-pointer"
              >
                {savingProfile ? 'Saving...' : networkProfileMissing ? 'Create Profile' : 'Save Profile'}
              </button>
            </div>
          </form>
        </section>
      )}

      {isNetwork && isRepositoryReady && (
        <section className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 sm:p-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              Sharing &amp; Privacy Guide
            </h2>
            <p className="mt-1 text-xs text-[#64748B] dark:text-[#94A3B8]">
              What other people can see, how privacy zones work, and what to check before publishing.
            </p>
          </div>
          <button
            type="button"
            onClick={openSetupGuide}
            data-testid="settings-open-setup-guide"
            className="rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] hover:border-[#2DD4BF] px-4 py-2 text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9] cursor-pointer"
          >
            Read it again
          </button>
        </section>
      )}

      {/* Randomised Privacy Zones Manager (the setup guide shows its own while open) */}
      {isRepositoryReady && setupGuide === 'closed' && <PrivacyZonesManager />}

      {isRepositoryReady && <HiddenAthletesManager />}

      {/* Watch and bike computer import: device folder and what does not work yet */}
      <GarminSyncStatusCard />

      {/* Identity & Network Backend */}
      <section className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 sm:p-6 space-y-5">
        <div className="flex items-center gap-2">
          <Network className="h-4 w-4 text-[#2DD4BF]" aria-hidden="true" />
          <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            Storage &amp; Network Backend
          </h2>
        </div>

        {/* Mode Switcher */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <button
            type="button"
            onClick={() => setBackendMode('local_demo')}
            aria-pressed={backendMode === 'local_demo'}
            className={`text-left rounded-xl border p-4 transition-colors cursor-pointer ${
              backendMode === 'local_demo'
                ? 'border-[#2DD4BF] bg-[#2DD4BF]/8'
                : 'border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] hover:border-[#94A3B8]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                <ShieldCheck className="h-4 w-4 text-[#2DD4BF]" aria-hidden="true" />
                Local Demo Mode
              </span>
              <span className="text-xs font-medium text-[#0F766E] dark:text-[#2DD4BF]">
                {backendMode === 'local_demo' ? 'Active' : 'Select'}
              </span>
            </div>
            <p className="mt-1.5 text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed">
              Stored locally in your browser with full offline persistence and randomised demonstration routes. Nothing is broadcast over a network.
            </p>
          </button>

          <button
            type="button"
            onClick={() => setBackendMode('holochain_network')}
            aria-pressed={backendMode === 'holochain_network'}
            className={`text-left rounded-xl border p-4 transition-colors cursor-pointer ${
              backendMode === 'holochain_network'
                ? 'border-[#FF6B35] bg-[#FF6B35]/10'
                : 'border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] hover:border-[#94A3B8]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                {isNetwork && connectionState === 'connected' ? (
                  <Network className="h-4 w-4 text-[#2DD4BF]" aria-hidden="true" />
                ) : (
                  <WifiOff className="h-4 w-4 text-amber-500" aria-hidden="true" />
                )}
                Holochain Network Mode
              </span>
              <span
                data-testid="network-mode-status"
                className={`text-xs font-medium ${
                  isNetwork && connectionState === 'connected'
                    ? 'text-[#0F766E] dark:text-[#2DD4BF]'
                    : 'text-amber-600 dark:text-amber-400'
                }`}
              >
                {isNetwork ? connectionStateLabel(connectionState) : 'Select'}
              </span>
            </div>
            <p className="mt-1.5 text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed">
              Connects to your local Holochain 0.7 conductor (via @holochain/client 0.21.2) for peer-to-peer sharing. Never fabricates peers or falls back silently to demo data.
            </p>
          </button>
        </div>

        {/* Live runtime details (Network Mode only) */}
        {isNetwork && <NetworkStatusPanel />}

        {/* Collapsed-by-default Advanced Technical Identity Details */}
        <details className="rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] overflow-hidden group">
          <summary className="flex items-center justify-between gap-3 px-4 py-3 cursor-pointer select-none list-none text-xs font-semibold text-[#334155] dark:text-[#CBD5E1]">
            <span className="inline-flex items-center gap-2">
              <KeyRound className="h-3.5 w-3.5 text-[#2DD4BF]" aria-hidden="true" />
              Advanced Identity &amp; Key Inspector
            </span>
            <ChevronDown
              className="h-4 w-4 text-[#64748B] transition-transform group-open:rotate-180"
              aria-hidden="true"
            />
          </summary>

          <div className="px-4 pb-4 pt-2 border-t border-[#E2E8F0] dark:border-[#25313D] grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1">
              <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                Local Demo Identity
              </div>
              <div className="font-mono text-[11px] text-[#334155] dark:text-[#CBD5E1] break-all">
                {networkStatus?.localDemoId && networkStatus.localDemoId !== 'none'
                  ? networkStatus.localDemoId
                  : 'Inactive while in Holochain Network Mode'}
              </div>
              <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8] leading-relaxed">
                Browser-scoped demonstration identifier stored only in IndexedDB. Not a cryptographic Holochain keypair.
              </p>
            </div>

            <div className="space-y-1">
              <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                Holochain Agent Public Key
              </div>
              <div className="font-mono text-[11px] text-amber-700 dark:text-amber-300">
                {networkStatus?.agentPubKey ?? (isNetwork ? 'Not available (no live conductor session)' : 'Inactive in Local Demo Mode')}
              </div>
              <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8] leading-relaxed">
                A genuine Ed25519 AgentPubKey issued by your local Holochain 0.7 conductor and lair-keystore. The zome-call signing key and capability secret for this browser session are held in memory only.
              </p>
            </div>
          </div>
        </details>
      </section>

      {/* Developer Settings (Opt-in, Off by Default) */}
      <section className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 sm:p-6 space-y-3">
        <div className="flex items-center gap-2">
          <Code2 className="h-4 w-4 text-[#64748B] dark:text-[#94A3B8]" aria-hidden="true" />
          <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            Developer Settings
          </h2>
        </div>

        <label className="flex items-start justify-between gap-4 rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-4 cursor-pointer">
          <div>
            <div className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              Developer Mode
            </div>
            <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5 leading-relaxed max-w-2xl">
              Off by default. When enabled, unlocks optional simulated GPS track generation inside the manual activity log form for testing maps and charts without importing a GPX or FIT file.
            </p>
          </div>
          <input
            type="checkbox"
            data-testid="developer-mode-toggle"
            checked={developerMode}
            onChange={(ev) => {
              setDeveloperMode(ev.target.checked);
              showToast(
                ev.target.checked
                  ? 'Developer Mode enabled — simulated GPS option available in Log Activity.'
                  : 'Developer Mode disabled.',
              );
            }}
            className="mt-1 h-4 w-4 rounded accent-[#FF6B35] shrink-0"
          />
        </label>
      </section>

      {/* Local Data Management: Export & Reset Demo Data */}
      <section className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 sm:p-6 space-y-4">
        <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
          Local Data &amp; Demonstration Hub
        </h2>

        {activeDemoHub && (
          <div className="flex items-start gap-2.5 rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-3.5 text-xs">
            <MapPin className="h-4 w-4 text-[#FF6B35] mt-0.5 shrink-0" aria-hidden="true" />
            <div>
              <span className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                Active Demo Location: {activeDemoHub.name}, {activeDemoHub.country}
              </span>
              <p className="text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                Terrain profile: {activeDemoHub.terrainStyle} (baseline {activeDemoHub.baseElevationM} m). Resetting demo data picks a fresh international outdoor hub and regenerates routes and clubs.
              </p>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="button"
            onClick={() => void handleExportJson()}
            className="inline-flex items-center gap-2 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] hover:border-[#2DD4BF] px-4 py-2.5 text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9] transition-colors cursor-pointer"
          >
            <Download className="h-4 w-4 text-[#2DD4BF]" aria-hidden="true" />
            Export Local Activities (JSON)
          </button>

          {confirmReset ? (
            <div className="inline-flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-1.5">
              <span className="text-xs font-medium text-amber-800 dark:text-amber-300">
                Replace local data with a newly randomised hub?
              </span>
              <button
                type="button"
                disabled={resetting}
                onClick={() => void handleResetDemo()}
                className="rounded-lg bg-[#FF6B35] hover:bg-[#FF7E4F] px-3 py-1.5 text-xs font-semibold text-[#0B1015] cursor-pointer"
              >
                {resetting ? 'Regenerating...' : 'Confirm Reset'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="rounded-lg border border-[#CBD5E1] dark:border-[#25313D] px-2.5 py-1.5 text-xs cursor-pointer"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmReset(true)}
              className="inline-flex items-center gap-2 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] hover:border-[#FF6B35] px-4 py-2.5 text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9] transition-colors cursor-pointer"
            >
              <RefreshCw className="h-4 w-4 text-[#FF6B35]" aria-hidden="true" />
              Reset Demo Data
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
