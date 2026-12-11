import { useCallback, useEffect, useState } from 'react';
import { Compass, MapPin, Milestone } from 'lucide-react';
import {
  formatDistance,
  formatElevation,
  getActivityTypeLabel,
} from '../domain/analytics';
import type { FeedItem } from '../domain/types';
import { useApp } from '../repositories/AppContext';
import { HolochainDisconnectedState } from '../components/HolochainDisconnectedState';
import { RoutePolylineSvg } from '../components/RoutePolylineSvg';
import { SportIcon } from '../components/SportIcon';

export function ExplorePage() {
  const { repository, backendMode, activeDemoHub, unit, dataVersion, openActivityDetail } = useApp();
  const [routes, setRoutes] = useState<FeedItem[]>([]);
  const [loading, setLoading] = useState(true);

  const loadRoutes = useCallback(async () => {
    if (backendMode !== 'local_demo') {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const feed = await repository.getFeed('community');
      setRoutes(
        feed
          .filter(
            (item) =>
              item.record.entry.visibility === 'public' &&
              !item.record.entry.hideMap &&
              (item.record.entry.publicRoutePoints?.length ?? 0) >= 2,
          )
          .slice(0, 6),
      );
    } finally {
      setLoading(false);
    }
  }, [backendMode, repository]);

  useEffect(() => {
    void loadRoutes();
  }, [loadRoutes, dataVersion]);

  if (backendMode === 'holochain_network') {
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
            Public community routes around{' '}
            {activeDemoHub ? `${activeDemoHub.name}, ${activeDemoHub.country}` : 'your active hub'}. Private and map-hidden activities are strictly excluded.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0F766E] dark:text-[#2DD4BF]">
          <Milestone className="h-4 w-4" aria-hidden="true" />
          Opt-in P2P discovery scheduled for v0.4
        </span>
      </div>

      {/* Public Route Previews */}
      <section className="space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
          <MapPin className="h-4 w-4 text-[#FF6B35]" aria-hidden="true" />
          Public Routes in Current Demo Dataset
        </div>

        {loading ? (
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
                onClick={() => openActivityDetail(item.record.meta.originalActionHash)}
                className="text-left rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] hover:border-[#FF6B35]/60 p-4 space-y-3 transition-colors cursor-pointer"
              >
                <RoutePolylineSvg
                  points={item.record.entry.publicRoutePoints}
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
