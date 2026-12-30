import { useCallback, useEffect, useMemo, useState } from 'react';
import { Compass, MapPin, Milestone, Users } from 'lucide-react';
import {
  formatDistance,
  formatElevation,
  getActivityTypeLabel,
} from '../domain/analytics';
import type { AgentPubKeyB64, AthleteProfileEntry, FeedItem, HolochainRecord } from '../domain/types';
import { AthleteActionsMenu } from '../components/AthleteActionsMenu';
import { AthleteAvatar } from '../components/AthleteAvatar';
import { useRequestGuard } from '../components/useRequestGuard';
import { userSafeMessage } from '../holochain/errors';
import { useApp } from '../repositories/AppContext';
import { HolochainDisconnectedState } from '../components/HolochainDisconnectedState';
import { RoutePolylineSvg } from '../components/RoutePolylineSvg';
import { FollowLabel, followToast } from '../components/FollowLabel';
import { SportIcon } from '../components/SportIcon';

export function ExplorePage() {
  const {
    repository,
    backendMode,
    isRepositoryReady,
    currentAgent,
    activeDemoHub,
    unit,
    dataVersion,
    openActivityDetail,
    showToast,
    hiddenByAgent,
  } = useApp();
  const [routes, setRoutes] = useState<FeedItem[]>([]);
  const [profiles, setProfiles] = useState<Array<HolochainRecord<AthleteProfileEntry>>>([]);
  const [following, setFollowing] = useState<AgentPubKeyB64[]>([]);
  const [requested, setRequested] = useState<AgentPubKeyB64[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const beginRequest = useRequestGuard();
  const isNetwork = backendMode === 'holochain_network';

  const loadRoutes = useCallback(async () => {
    const isCurrent = beginRequest();
    if (!isRepositoryReady) {
      setRoutes([]);
      setProfiles([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const agent = await repository.getCurrentAgent();
      const [feed, allProfiles, followingAgents, requestedAgents] = await Promise.all([
        repository.getFeed('community'),
        repository.listProfiles(),
        repository.listFollowing(agent),
        repository.listRequestedFollows(),
      ]);
      if (!isCurrent()) return;
      setProfiles(allProfiles);
      setFollowing(followingAgents);
      setRequested(requestedAgents);
      setRoutes(
        feed
          .filter(
            (item) =>
              item.record.entry.visibility === 'public' &&
              (!isNetwork || item.record.entry.sharingStatus === 'published') &&
              !item.record.entry.hideMap &&
              (item.record.entry.publicRoutePoints?.length ?? 0) >= 2,
          )
          .slice(0, isNetwork ? 24 : 6),
      );
    } catch (err) {
      if (isCurrent()) setError(userSafeMessage(err, 'Unable to load community data.'));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [beginRequest, isNetwork, isRepositoryReady, repository]);

  const requestedSet = useMemo(() => new Set<string>(requested), [requested]);
  const followingSet = useMemo(() => new Set<string>(following), [following]);
  const otherAthletes = useMemo(
    () => profiles.filter((p) => p.meta.author !== currentAgent),
    [profiles, currentAgent],
  );

  const handleToggleFollow = async (agent: AgentPubKeyB64, name: string) => {
    try {
      const nowFollowing = await repository.toggleFollow(agent);
      const [nextFollowing, nextRequested] = await Promise.all([
        currentAgent ? repository.listFollowing(currentAgent) : Promise.resolve<AgentPubKeyB64[]>([]),
        repository.listRequestedFollows(),
      ]);
      setFollowing(nextFollowing);
      setRequested(nextRequested);
      showToast(followToast(name, nowFollowing, nextFollowing.includes(agent)));
    } catch (err) {
      showToast(userSafeMessage(err, 'Unable to update follow status.'));
    }
  };

  useEffect(() => {
    void loadRoutes();
  }, [loadRoutes, dataVersion]);

  if (!isRepositoryReady) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold tracking-tight">Explore Routes</h1>
        <HolochainDisconnectedState />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] dark:text-[#F1F5F9]">
            Explore
          </h1>
          <p className="text-sm text-[#64748B] dark:text-[#94A3B8] mt-0.5">
            {isNetwork
              ? 'Public activities published by peers on your TrailMesh network (last 30 days). Private and map-hidden activities are never shown.'
              : <>Public community routes around{' '}
                {activeDemoHub ? `${activeDemoHub.name}, ${activeDemoHub.country}` : 'your active hub'}. Private and map-hidden activities are strictly excluded.</>}
          </p>
        </div>
        {!isNetwork && (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0F766E] dark:text-[#2DD4BF]">
            <Milestone className="h-4 w-4" aria-hidden="true" />
            Opt-in P2P discovery scheduled for v0.4
          </span>
        )}
      </div>

      {/* Public Route Previews */}
      <section className="space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
          <MapPin className="h-4 w-4 text-[#FF6B35]" aria-hidden="true" />
          {isNetwork ? 'Public Routes from the Network' : 'Public Routes in Current Demo Dataset'}
        </div>

        {error ? (
          <div className="rounded-2xl border border-red-500/30 bg-red-500/10 p-6 text-sm text-red-700 dark:text-red-300">
            {error}
          </div>
        ) : loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-56 rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] animate-pulse"
              />
            ))}
          </div>
        ) : routes.length === 0 ? (
          <div className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-8 text-center">
            <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              No public routes with visible maps
            </h2>
            <p className="text-sm text-[#64748B] dark:text-[#94A3B8] mt-1">
              Only activities marked Public with route maps enabled appear in Explore.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {routes.map((item) => (
              <button
                key={item.record.meta.originalActionHash}
                type="button"
                data-testid="explore-route-card"
                onClick={() => openActivityDetail(item.record.meta.originalActionHash)}
                className="text-left rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] hover:border-[#FF6B35]/60 p-4 space-y-3 transition-colors cursor-pointer"
              >
                <RoutePolylineSvg
                  points={item.record.entry.publicRoutePoints}
                  segments={item.record.entry.publicRouteSegments}
                  elevationProfile={item.record.entry.elevationProfile}
                  height={118}
                />
                <div>
                  <div className="flex items-center gap-1.5 text-xs text-[#64748B] dark:text-[#94A3B8]">
                    <SportIcon type={item.record.entry.activityType} className="h-3.5 w-3.5 text-[#FF6B35]" />
                    <span>{getActivityTypeLabel(item.record.entry.activityType)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{item.authorProfile?.entry.displayName ?? 'Athlete'}</span>
                  </div>
                  <div className="mt-1 text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9] truncate">
                    {item.record.entry.title}
                  </div>
                  <div className="mt-1.5 flex items-center gap-3 text-xs text-[#475569] dark:text-[#94A3B8] tabular-nums">
                    <span>{formatDistance(item.record.entry.distanceMetres, unit)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatElevation(item.record.entry.elevationGainMetres, unit)} climb</span>
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </section>

      {isNetwork && (
        <section className="space-y-4" data-testid="explore-athletes">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            <Users className="h-4 w-4 text-[#2DD4BF]" aria-hidden="true" />
            Athletes on this network
          </div>
          {!loading && otherAthletes.length === 0 ? (
            <div className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-6 text-sm text-[#64748B] dark:text-[#94A3B8]">
              No other athlete profiles have been received yet. Profiles appear once peers publish
              them and your conductor has fetched them from the network.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {otherAthletes.map((p) => {
                const isFollowing = followingSet.has(p.meta.author);
                const isRequested = !isFollowing && requestedSet.has(p.meta.author);
                return (
                  <div
                    key={p.meta.author}
                    data-testid="explore-profile"
                    className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-4 flex items-center gap-3"
                  >
                    <AthleteAvatar name={p.entry.displayName} avatarUrl={p.entry.avatarUrl} size="md" />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9] truncate">
                        {p.entry.displayName}
                      </div>
                      <div className="text-xs text-[#64748B] dark:text-[#94A3B8] truncate">
                        {hiddenByAgent.has(p.meta.author) ? 'Muted' : (p.entry.location ?? p.entry.bio)}
                      </div>
                    </div>
                    <button
                      type="button"
                      data-testid="follow-button"
                      aria-pressed={isFollowing || isRequested}
                      title={isRequested ? 'Waiting for approval. Click to withdraw your request.' : undefined}
                      onClick={() => void handleToggleFollow(p.meta.author, p.entry.displayName)}
                      className={`inline-flex items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-medium cursor-pointer ${
                        isFollowing || isRequested
                          ? 'border-[#2DD4BF]/50 bg-[#2DD4BF]/10 text-[#0F766E] dark:text-[#2DD4BF]'
                          : 'border-[#CBD5E1] dark:border-[#25313D] text-[#0F172A] dark:text-[#F1F5F9]'
                      }`}
                    >
                      <FollowLabel following={isFollowing} requested={isRequested} />
                    </button>
                    <AthleteActionsMenu agent={p.meta.author} name={p.entry.displayName} />
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Upcoming Roadmap */}
      <section className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-2 text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
          <Compass className="h-4 w-4 text-[#2DD4BF]" aria-hidden="true" />
          Discovery Roadmap
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
          <div className="rounded-xl border border-[#2DD4BF]/35 bg-[#2DD4BF]/6 p-4">
            <div className="text-xs font-semibold text-[#0F766E] dark:text-[#2DD4BF]">
              Available now (v0.2)
            </div>
            <div className="mt-1 font-semibold">GPX &amp; FIT Route Importer</div>
            <p className="mt-1 text-xs text-[#64748B] dark:text-[#94A3B8] leading-relaxed">
              Drag-and-drop GPS files parsed locally in your browser with randomised Privacy Zone masking.
            </p>
          </div>
          <div className="rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-4">
            <div className="text-xs font-semibold text-[#0F766E] dark:text-[#2DD4BF]">v0.4</div>
            <div className="mt-1 font-semibold">Opt-In Regional Route Index</div>
            <p className="mt-1 text-xs text-[#64748B] dark:text-[#94A3B8] leading-relaxed">
              Browse community-shared trails indexed by geohash anchors across Holochain peer neighbourhoods.
            </p>
          </div>
          <div className="rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-4">
            <div className="text-xs font-semibold text-[#0F766E] dark:text-[#2DD4BF]">v0.5</div>
            <div className="mt-1 font-semibold">Privacy-Preserving Segments</div>
            <p className="mt-1 text-xs text-[#64748B] dark:text-[#94A3B8] leading-relaxed">
              Optional climb and loop leaderboards matched locally on your device before sharing an effort proof.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
