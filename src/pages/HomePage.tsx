import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronRight,
  Database,
  MapPin,
  Minus,
  Plus,
  ShieldCheck,
  Target,
  Users,
} from 'lucide-react';
import {
  computeSportWeeklySummaries,
  computeWeeklySummary,
  formatDistance,
  formatDuration,
  formatElevation,
  formatGoalDistance,
  getActivityTypeLabel,
  resolveWeeklySportGoals,
  type WeeklyGoalCategory,
} from '../domain/analytics';
import type {
  AgentPubKeyB64,
  AthleteProfileEntry,
  ClubEntry,
  FeedItem,
  HolochainRecord,
} from '../domain/types';
import { useApp } from '../repositories/AppContext';
import { ActivityFeedCard } from '../components/ActivityFeedCard';
import { AthleteAvatar } from '../components/AthleteAvatar';
import { FollowLabel, followToast } from '../components/FollowLabel';
import { HolochainDisconnectedState } from '../components/HolochainDisconnectedState';
import { NetworkProfileSetupBanner } from '../components/NetworkProfileSetupBanner';
import { useRequestGuard } from '../components/useRequestGuard';
import { userSafeMessage } from '../holochain/errors';

type FeedScope = 'following' | 'community' | 'mine';

export function HomePage() {
  const {
    repository,
    backendMode,
    isRepositoryReady,
    currentAgent,
    currentProfile,
    activeDemoHub,
    unit,
    dataVersion,
    globalSearch,
    setGlobalSearch,
    hiddenByAgent,
    navigate,
    openCreateActivityModal,
    showToast,
  } = useApp();

  const [scope, setScope] = useState<FeedScope>('following');
  const [feedItems, setFeedItems] = useState<FeedItem[]>([]);
  const [myActivities, setMyActivities] = useState<Array<HolochainRecord<FeedItem['record']['entry']>>>([]);
  const [profiles, setProfiles] = useState<Array<HolochainRecord<AthleteProfileEntry>>>([]);
  const [following, setFollowing] = useState<AgentPubKeyB64[]>([]);
  const [requested, setRequested] = useState<AgentPubKeyB64[]>([]);
  const [clubs, setClubs] = useState<Array<HolochainRecord<ClubEntry>>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingGoal, setSavingGoal] = useState(false);

  const beginRequest = useRequestGuard();

  const loadData = useCallback(async () => {
    const isCurrent = beginRequest();
    if (!isRepositoryReady) {
      setFeedItems([]);
      setMyActivities([]);
      setProfiles([]);
      setFollowing([]);
      setRequested([]);
      setClubs([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const agent = await repository.getCurrentAgent();
      const [feed, mine, allProfiles, followingAgents, requestedAgents, allClubs] = await Promise.all([
        repository.getFeed(scope),
        repository.listActivities({ author: agent }),
        repository.listProfiles(),
        repository.listFollowing(agent),
        repository.listRequestedFollows(),
        repository.listClubs(),
      ]);
      if (!isCurrent()) return;
      setFeedItems(feed);
      setMyActivities(mine);
      setProfiles(allProfiles);
      setFollowing(followingAgents);
      setRequested(requestedAgents);
      setClubs(allClubs);
    } catch (err) {
      if (!isCurrent()) return;
      setError(userSafeMessage(err, 'Unable to load activity feed.'));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [beginRequest, isRepositoryReady, repository, scope]);

  useEffect(() => {
    void loadData();
  }, [loadData, dataVersion]);

  const profilesByAgent = useMemo(() => {
    const map = new Map<string, HolochainRecord<AthleteProfileEntry>>();
    profiles.forEach((p) => map.set(p.meta.author, p));
    return map;
  }, [profiles]);

  const requestedSet = useMemo(() => new Set<string>(requested), [requested]);
  const followingSet = useMemo(() => new Set<string>(following), [following]);

  const weeklySummary = useMemo(() => computeWeeklySummary(myActivities), [myActivities]);
  const weeklySportGoals = useMemo(
    () => resolveWeeklySportGoals(currentProfile?.entry),
    [currentProfile],
  );
  const sportWeeklyProgress = useMemo(
    () => computeSportWeeklySummaries(myActivities, weeklySportGoals),
    [myActivities, weeklySportGoals],
  );

  const filteredFeed = useMemo(() => {
    const q = globalSearch.trim().toLowerCase();
    if (!q) return feedItems;
    return feedItems.filter((item) => {
      const hay = `${item.record.entry.title} ${item.record.entry.description} ${
        item.authorProfile?.entry.displayName ?? ''
      } ${getActivityTypeLabel(item.record.entry.activityType)}`.toLowerCase();
      return hay.includes(q);
    });
  }, [feedItems, globalSearch]);

  const suggestedAthletes = useMemo(() => {
    return profiles
      .filter((p) => p.meta.author !== currentAgent && !hiddenByAgent.has(p.meta.author))
      .sort((a, b) => {
        const aFollowed = followingSet.has(a.meta.author) ? 1 : 0;
        const bFollowed = followingSet.has(b.meta.author) ? 1 : 0;
        return aFollowed - bFollowed;
      })
      .slice(0, 4);
  }, [profiles, currentAgent, followingSet, hiddenByAgent]);

  const handleToggleFollow = async (targetAgent: AgentPubKeyB64) => {
    try {
      const nowFollowing = await repository.toggleFollow(targetAgent);
      const targetName = profilesByAgent.get(targetAgent)?.entry.displayName ?? 'Athlete';
      const approved = nowFollowing && currentAgent ? await repository.listFollowing(currentAgent) : [];
      showToast(followToast(targetName, nowFollowing, approved.includes(targetAgent)));
    } catch (err) {
      showToast(userSafeMessage(err, 'Unable to update follow status.'));
    }
  };

  const handleToggleKudos = async (item: FeedItem) => {
    try {
      await repository.toggleKudos(item.record.meta.originalActionHash);
    } catch (err) {
      showToast(userSafeMessage(err, 'Unable to update kudos.'));
    }
  };

  const handleAdjustSportGoal = async (category: WeeklyGoalCategory, deltaKm: number) => {
    if (!currentProfile) return;
    const current = resolveWeeklySportGoals(currentProfile.entry);
    const keyMap: Record<WeeklyGoalCategory, keyof typeof current> = {
      running: 'runningKm',
      cycling: 'cyclingKm',
      hiking_walking: 'hikingWalkingKm',
    };
    const key = keyMap[category];
    const nextVal = Math.max(5, Math.min(500, current[key] + deltaKm));
    if (nextVal === current[key]) return;
    const updatedGoals = { ...current, [key]: nextVal };
    setSavingGoal(true);
    try {
      await repository.updateProfile({
        ...currentProfile.entry,
        weeklyGoalsBySport: updatedGoals,
      });
    } finally {
      setSavingGoal(false);
    }
  };

  if (!isRepositoryReady) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] dark:text-[#F1F5F9]">
            Activity Feed
          </h1>
          <p className="text-sm text-[#64748B] dark:text-[#94A3B8] mt-1">
            Peer-to-peer fitness feed over Holochain 0.7
          </p>
        </div>
        <HolochainDisconnectedState />
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_320px] gap-6 items-start">
      {/* Main Feed Column */}
      <div className="space-y-5 min-w-0">
        <NetworkProfileSetupBanner />
        {/* Weekly Training Summary Card with Sport-Specific Goals */}
        <section
          aria-labelledby="weekly-summary-heading"
          className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-4 sm:p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1
                id="weekly-summary-heading"
                className="text-lg font-semibold text-[#0F172A] dark:text-[#F1F5F9]"
              >
                This Week&apos;s Training
              </h1>
              <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                Separate weekly goals by sport since Monday
                {activeDemoHub ? ` · Hub: ${activeDemoHub.name}` : ''}
              </p>
            </div>
            <div className="flex items-center gap-3 text-xs text-[#64748B] dark:text-[#94A3B8] tabular-nums">
              <span>{weeklySummary.activityCount} sessions</span>
              <span aria-hidden="true">·</span>
              <span>{formatDuration(weeklySummary.movingTimeSec)}</span>
              <span aria-hidden="true">·</span>
              <span>{formatElevation(weeklySummary.elevationGainMetres, unit)} climb</span>
            </div>
          </div>

          {/* Sport-Specific Weekly Goal Progress */}
          <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            {sportWeeklyProgress.map((item) => (
              <div
                key={item.category}
                data-testid={`weekly-goal-${item.category}`}
                className="rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#334155] dark:text-[#CBD5E1]">
                    {item.label}
                  </span>
                  <span className="text-[11px] font-semibold text-[#0F766E] dark:text-[#2DD4BF] tabular-nums">
                    {item.percent}%
                  </span>
                </div>
                <div className="mt-1.5 flex items-baseline gap-1.5 tabular-nums">
                  <span className="text-lg font-bold text-[#0F172A] dark:text-[#F1F5F9]">
                    {formatDistance(item.distanceMetres, unit)}
                  </span>
                  <span className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                    / {formatGoalDistance(item.goalKm, unit)}
                  </span>
                </div>
                <div
                  className="mt-2.5 h-1.5 w-full rounded-full bg-[#E2E8F0] dark:bg-[#1E293B] overflow-hidden"
                  role="progressbar"
                  aria-valuenow={item.percent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label={`${item.label} weekly distance goal progress`}
                >
                  <div
                    className="h-full rounded-full bg-[#2DD4BF] transition-all duration-300"
                    style={{ width: `${item.percent}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Feed Filter Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            role="tablist"
            aria-label="Activity feed scope"
            className="inline-flex items-center rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-1"
          >
            {(
              [
                { id: 'following', label: 'Following' },
                { id: 'community', label: 'Community' },
                { id: 'mine', label: 'My Activities' },
              ] as const
            ).map((tab) => {
              const active = scope === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`feed-scope-${tab.id}`}
                  onClick={() => setScope(tab.id)}
                  className={`rounded-lg px-3.5 py-1.5 text-xs sm:text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-[#FF6B35] text-[#0B1015] font-semibold'
                      : 'text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {globalSearch && (
            <div className="flex items-center gap-2 text-xs text-[#64748B] dark:text-[#94A3B8]">
              <span>
                Filtered by &ldquo;{globalSearch}&rdquo; ({filteredFeed.length})
              </span>
              <button
                type="button"
                onClick={() => setGlobalSearch('')}
                className="text-[#D94E1F] dark:text-[#FF8559] font-medium hover:underline cursor-pointer"
              >
                Clear
              </button>
            </div>
          )}
        </div>

        {/* Feed Content */}
        {error ? (
          <div className="rounded-2xl border border-red-500/30 bg-red-500/10 p-6 text-sm text-red-700 dark:text-red-300">
            {error}
          </div>
        ) : loading ? (
          <div className="space-y-4">
            {[1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 animate-pulse space-y-4"
              >
                <div className="flex items-center gap-3">
                  <div className="h-10 w-10 rounded-full bg-[#E2E8F0] dark:bg-[#25313D]" />
                  <div className="space-y-2 flex-1">
                    <div className="h-3.5 w-36 rounded bg-[#E2E8F0] dark:bg-[#25313D]" />
                    <div className="h-3 w-52 rounded bg-[#E2E8F0] dark:bg-[#25313D]" />
                  </div>
                </div>
                <div className="h-32 rounded-xl bg-[#F1F5F9] dark:bg-[#0E151C]" />
              </div>
            ))}
          </div>
        ) : filteredFeed.length === 0 ? (
          <div className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-10 text-center">
            <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              No matching activities found
            </h2>
            <p className="mt-1.5 text-sm text-[#64748B] dark:text-[#94A3B8]">
              {globalSearch
                ? 'Try clearing your search term or switching feed tabs.'
                : 'Log a manual session or follow peer athletes to populate this feed.'}
            </p>
            <div className="mt-5 flex items-center justify-center gap-3">
              {globalSearch && (
                <button
                  type="button"
                  onClick={() => setGlobalSearch('')}
                  className="rounded-xl border border-[#CBD5E1] dark:border-[#25313D] px-4 py-2 text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9] cursor-pointer"
                >
                  Clear Search
                </button>
              )}
              <button
                type="button"
                onClick={openCreateActivityModal}
                className="rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] px-4 py-2 text-sm font-semibold text-[#0B1015] cursor-pointer"
              >
                Log Activity
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4" data-testid="feed-list">
            {filteredFeed.map((item) => (
              <ActivityFeedCard
                key={item.record.meta.originalActionHash}
                item={item}
                isFollowingAuthor={followingSet.has(item.record.meta.author)}
                hasRequestedAuthor={requestedSet.has(item.record.meta.author)}
                profilesByAgent={profilesByAgent}
                onToggleFollow={handleToggleFollow}
                onToggleKudos={handleToggleKudos}
              />
            ))}
          </div>
        )}
      </div>

      {/* Contextual Right Sidebar */}
      <aside className="space-y-5 xl:sticky xl:top-20">
        {/* Local Demo Mode Status */}
        <div className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F766E] dark:text-[#2DD4BF]">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              {backendMode === 'local_demo' ? 'Local Demo Mode' : 'Holochain Network Mode'}
            </span>
            <button
              type="button"
              onClick={() => navigate('settings')}
              className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] cursor-pointer"
            >
              Configure
            </button>
          </div>
          <p className="mt-2 text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed">
            {backendMode === 'local_demo'
              ? 'Your activities, kudos, and comments are persisted locally in IndexedDB. No cloud account or tracking servers are connected.'
              : 'Connected to your local Holochain conductor. Public summaries, kudos, comments, follows and clubs are shared with peers; private activities and raw telemetry stay on this device and your source chain.'}
          </p>
          {activeDemoHub && (
            <div className="mt-3 pt-3 border-t border-[#E2E8F0] dark:border-[#25313D] flex items-start gap-2 text-xs text-[#475569] dark:text-[#94A3B8]">
              <MapPin className="h-3.5 w-3.5 text-[#FF6B35] mt-0.5 shrink-0" aria-hidden="true" />
              <div>
                <div className="font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                  {activeDemoHub.name}
                </div>
                <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                  {activeDemoHub.country} · {activeDemoHub.terrainStyle}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Sport-Specific Weekly Goal Adjusters */}
        <div className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              <Target className="h-4 w-4 text-[#2DD4BF]" aria-hidden="true" />
              Weekly Sport Goals
            </div>
            <button
              type="button"
              onClick={() => navigate('settings')}
              className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] cursor-pointer"
            >
              Edit
            </button>
          </div>
          <div className="mt-3.5 space-y-2.5">
            {sportWeeklyProgress.map((item) => {
              const step = item.category === 'cycling' ? 10 : 5;
              return (
                <div key={item.category} className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#475569] dark:text-[#94A3B8]">
                    {item.label}
                  </span>
                  <div className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={savingGoal}
                      onClick={() => void handleAdjustSportGoal(item.category, -step)}
                      aria-label={`Decrease weekly ${item.label} goal by ${step} kilometres`}
                      className="h-7 w-7 inline-flex items-center justify-center rounded-lg border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] text-[#0F172A] dark:text-[#F1F5F9] hover:border-[#FF6B35] transition-colors cursor-pointer"
                    >
                      <Minus className="h-3.5 w-3.5" />
                    </button>
                    <span className="w-16 text-center text-xs font-bold text-[#0F172A] dark:text-[#F1F5F9] tabular-nums">
                      {formatGoalDistance(item.goalKm, unit)}
                    </span>
                    <button
                      type="button"
                      disabled={savingGoal}
                      onClick={() => void handleAdjustSportGoal(item.category, step)}
                      aria-label={`Increase weekly ${item.label} goal by ${step} kilometres`}
                      className="h-7 w-7 inline-flex items-center justify-center rounded-lg border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] text-[#0F172A] dark:text-[#F1F5F9] hover:border-[#FF6B35] transition-colors cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Suggested Athletes */}
        <div className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5">
          <h2 className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            Suggested Athletes
          </h2>
          <ul className="mt-3.5 space-y-3">
            {suggestedAthletes.map((athlete) => {
              const isFollowed = followingSet.has(athlete.meta.author);
              const isRequested = !isFollowed && requestedSet.has(athlete.meta.author);
              return (
                <li key={athlete.meta.author} className="flex items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <AthleteAvatar
                      name={athlete.entry.displayName}
                      avatarUrl={athlete.entry.avatarUrl}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9] truncate">
                        {athlete.entry.displayName}
                      </div>
                      <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] truncate">
                        {athlete.entry.location ?? getActivityTypeLabel(athlete.entry.favouriteSports[0] ?? 'running')}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleToggleFollow(athlete.meta.author)}
                    aria-label={
                      isFollowed
                        ? `Unfollow ${athlete.entry.displayName}`
                        : isRequested
                          ? `Withdraw follow request to ${athlete.entry.displayName}`
                          : `Follow ${athlete.entry.displayName}`
                    }
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer shrink-0 ${
                      isFollowed || isRequested
                        ? 'border-[#CBD5E1] dark:border-[#25313D] text-[#475569] dark:text-[#94A3B8]'
                        : 'border-[#FF6B35]/50 bg-[#FF6B35]/10 text-[#D94E1F] dark:text-[#FF8559] hover:bg-[#FF6B35]/20'
                    }`}
                  >
                    <FollowLabel following={isFollowed} requested={isRequested} />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>

        {/* Nearby Clubs Preview */}
        <div className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              Nearby Clubs
            </h2>
            <button
              type="button"
              onClick={() => navigate('clubs')}
              className="inline-flex items-center gap-0.5 text-xs font-medium text-[#D94E1F] dark:text-[#FF8559] hover:underline cursor-pointer"
            >
              View all
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          <ul className="mt-3.5 space-y-3">
            {clubs.slice(0, 3).map((club) => (
              <li
                key={club.meta.originalActionHash}
                className="pb-3 last:pb-0 border-b last:border-b-0 border-[#E2E8F0] dark:border-[#25313D]"
              >
                <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                  {club.entry.name}
                </div>
                <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                  <span>{getActivityTypeLabel(club.entry.sport)}</span>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 tabular-nums">
                    <Users className="h-3 w-3" aria-hidden="true" />
                    {club.entry.memberCount} members
                  </span>
                </div>
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => navigate('vault')}
            className="mt-4 w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] py-2 text-xs font-medium text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] transition-colors cursor-pointer"
          >
            <Database className="h-3.5 w-3.5 text-[#2DD4BF]" aria-hidden="true" />
            Inspect Local Data Vault
          </button>
        </div>
      </aside>
    </div>
  );
}
