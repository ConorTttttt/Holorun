import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Globe,
  LayoutGrid,
  List,
  Lock,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  formatDateTime,
  formatDistance,
  formatDuration,
  formatElevation,
  formatPaceOrSpeed,
  getActivityTypeLabel,
  getVisibilityLabel,
} from '../domain/analytics';
import {
  ALL_ACTIVITY_TYPES,
  ALL_VISIBILITIES,
  type ActionHashB64,
  type ActivityEntry,
  type ActivityType,
  type ActivityVisibility,
  type HolochainRecord,
} from '../domain/types';
import { useApp } from '../repositories/AppContext';
import { getEntrySyncStatus } from '../components/syncStatus';
import { useRequestGuard } from '../components/useRequestGuard';
import { DeletionRetentionNotice } from '../components/DeletionRetentionNotice';
import { userSafeMessage } from '../holochain/errors';
import { HolochainDisconnectedState } from '../components/HolochainDisconnectedState';
import { RoutePolylineSvg } from '../components/RoutePolylineSvg';
import { SportIcon } from '../components/SportIcon';

export function ActivitiesPage() {
  const {
    repository,
    backendMode,
    isRepositoryReady,
    unit,
    dataVersion,
    globalSearch,
    openActivityDetail,
    openCreateActivityModal,
    openEditActivityModal,
    openImportModal,
    showToast,
  } = useApp();

  const [activities, setActivities] = useState<Array<HolochainRecord<ActivityEntry>>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [localSearch, setLocalSearch] = useState('');
  const [sportFilter, setSportFilter] = useState<ActivityType | 'all'>('all');
  const [visibilityFilter, setVisibilityFilter] = useState<ActivityVisibility | 'all'>('all');
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
  const [confirmDeleteHash, setConfirmDeleteHash] = useState<ActionHashB64 | null>(null);

  const combinedSearch = (localSearch || globalSearch).trim();

  const beginRequest = useRequestGuard();
  const isNetwork = backendMode === 'holochain_network';

  const loadActivities = useCallback(async () => {
    const isCurrent = beginRequest();
    if (!isRepositoryReady) {
      setActivities([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const agent = await repository.getCurrentAgent();
      const rows = await repository.listActivities({
        author: agent,
        activityType: sportFilter,
        visibility: visibilityFilter,
        search: combinedSearch || undefined,
      });
      if (!isCurrent()) return;
      setActivities(rows);
    } catch (err) {
      if (isCurrent()) setError(userSafeMessage(err, 'Unable to load your activities.'));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [beginRequest, isRepositoryReady, repository, sportFilter, visibilityFilter, combinedSearch]);

  useEffect(() => {
    void loadActivities();
  }, [loadActivities, dataVersion]);

  const totals = useMemo(() => {
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    let filteredDist = 0;
    let filteredEle = 0;
    let filteredTime = 0;
    let thisMonthDist = 0;
    let thisMonthCount = 0;

    for (const a of activities) {
      filteredDist += a.entry.distanceMetres;
      filteredEle += a.entry.elevationGainMetres;
      filteredTime += a.entry.movingTimeSec;
      if (a.entry.startedAt >= monthStart) {
        thisMonthDist += a.entry.distanceMetres;
        thisMonthCount += 1;
      }
    }

    return {
      filteredCount: activities.length,
      filteredDist,
      filteredEle,
      filteredTime,
      thisMonthDist,
      thisMonthCount,
    };
  }, [activities]);

  const handleDelete = async (hash: ActionHashB64) => {
    try {
      await repository.deleteActivity(hash);
      setConfirmDeleteHash(null);
      showToast(
        isNetwork
          ? 'Activity deleted and withdrawn from feeds. Peers that already received it may keep a copy.'
          : 'Activity permanently removed from local storage.',
      );
    } catch (err) {
      showToast(userSafeMessage(err, 'Unable to delete activity.'));
    }
  };

  if (!isRepositoryReady) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] dark:text-[#F1F5F9]">
          My Activities
        </h1>
        <HolochainDisconnectedState />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] dark:text-[#F1F5F9]">
            My Activities
          </h1>
          <p className="text-sm text-[#64748B] dark:text-[#94A3B8] mt-0.5">
            Complete local training log with full edit, privacy, and export ownership.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={openImportModal}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] px-4 py-2 text-sm font-semibold text-[#0B1015] transition-colors cursor-pointer whitespace-nowrap"
          >
            <Upload className="h-4 w-4" aria-hidden="true" />
            Import Activity
          </button>
          <button
            type="button"
            onClick={openCreateActivityModal}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] hover:border-[#FF6B35] px-4 py-2 text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9] transition-colors cursor-pointer whitespace-nowrap"
          >
            <Plus className="h-4 w-4 text-[#FF6B35]" aria-hidden="true" />
            Manual Entry
          </button>
        </div>
      </div>

      {/* Monthly & Filtered Totals Bar */}
      <section
        aria-label="Filtered activity totals"
        className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 grid grid-cols-2 lg:grid-cols-5 gap-4"
      >
        <div>
          <div className="text-xs text-[#64748B] dark:text-[#94A3B8]">Matching Sessions</div>
          <div className="text-xl font-bold text-[#0F172A] dark:text-[#F1F5F9] tabular-nums mt-0.5">
            {totals.filteredCount}
          </div>
        </div>
        <div>
          <div className="text-xs text-[#64748B] dark:text-[#94A3B8]">Filtered Distance</div>
          <div className="text-xl font-bold text-[#0F172A] dark:text-[#F1F5F9] tabular-nums mt-0.5">
            {formatDistance(totals.filteredDist, unit)}
          </div>
        </div>
        <div>
          <div className="text-xs text-[#64748B] dark:text-[#94A3B8]">Filtered Climbing</div>
          <div className="text-xl font-bold text-[#0F172A] dark:text-[#F1F5F9] tabular-nums mt-0.5">
            {formatElevation(totals.filteredEle, unit)}
          </div>
        </div>
        <div>
          <div className="text-xs text-[#64748B] dark:text-[#94A3B8]">Moving Time</div>
          <div className="text-xl font-bold text-[#0F172A] dark:text-[#F1F5F9] tabular-nums mt-0.5">
            {formatDuration(totals.filteredTime)}
          </div>
        </div>
        <div className="col-span-2 lg:col-span-1 lg:border-l lg:border-[#E2E8F0] dark:lg:border-[#25313D] lg:pl-4">
          <div className="text-xs text-[#0F766E] dark:text-[#2DD4BF] font-medium">This Month</div>
          <div className="text-xl font-bold text-[#0F172A] dark:text-[#F1F5F9] tabular-nums mt-0.5">
            {formatDistance(totals.thisMonthDist, unit)}
          </div>
          <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] tabular-nums">
            {totals.thisMonthCount} {totals.thisMonthCount === 1 ? 'activity' : 'activities'}
          </div>
        </div>
      </section>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search
            className="h-4 w-4 text-[#64748B] dark:text-[#94A3B8] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={localSearch}
            onChange={(ev) => setLocalSearch(ev.target.value)}
            placeholder="Filter your activities by title or notes..."
            aria-label="Filter your activities"
            className="w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] pl-10 pr-3.5 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9] placeholder:text-[#94A3B8] focus:border-[#FF6B35] focus:outline-none"
          />
        </div>

        <select
          aria-label="Filter by sport"
          value={sportFilter}
          onChange={(ev) => setSportFilter(ev.target.value as ActivityType | 'all')}
          className="rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] px-3.5 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9] focus:border-[#FF6B35] focus:outline-none"
        >
          <option value="all">All Sports</option>
          {ALL_ACTIVITY_TYPES.map((t) => (
            <option key={t} value={t}>
              {getActivityTypeLabel(t)}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by visibility"
          value={visibilityFilter}
          onChange={(ev) => setVisibilityFilter(ev.target.value as ActivityVisibility | 'all')}
          className="rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] px-3.5 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9] focus:border-[#FF6B35] focus:outline-none"
        >
          <option value="all">All Visibilities</option>
          {ALL_VISIBILITIES.map((v) => (
            <option key={v} value={v}>
              {v.charAt(0).toUpperCase() + v.slice(1)}
            </option>
          ))}
        </select>

        {/* List / Grid Switcher */}
        <div
          className="inline-flex rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-0.5"
          role="group"
          aria-label="Layout view mode"
        >
          <button
            type="button"
            onClick={() => setViewMode('list')}
            aria-pressed={viewMode === 'list'}
            aria-label="List view"
            className={`rounded-lg p-2 transition-colors cursor-pointer ${
              viewMode === 'list'
                ? 'bg-[#FF6B35] text-[#0B1015]'
                : 'text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9]'
            }`}
          >
            <List className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setViewMode('grid')}
            aria-pressed={viewMode === 'grid'}
            aria-label="Grid view"
            className={`rounded-lg p-2 transition-colors cursor-pointer ${
              viewMode === 'grid'
                ? 'bg-[#FF6B35] text-[#0B1015]'
                : 'text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9]'
            }`}
          >
            <LayoutGrid className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Results */}
      {isNetwork && confirmDeleteHash && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5">
          <DeletionRetentionNotice />
        </div>
      )}
      {error ? (
        <div className="rounded-2xl border border-red-500/30 bg-red-500/10 p-6 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      ) : loading ? (
        <div className="space-y-3">
          {[1, 2, 3, 4].map((n) => (
            <div
              key={n}
              className="h-20 rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] animate-pulse"
            />
          ))}
        </div>
      ) : activities.length === 0 ? (
        <div className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-10 text-center">
          <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            No activities match these filters
          </h2>
          <p className="text-sm text-[#64748B] dark:text-[#94A3B8] mt-1">
            Adjust your sport or visibility filter, or log a new session.
          </p>
          <button
            type="button"
            onClick={() => {
              setLocalSearch('');
              setSportFilter('all');
              setVisibilityFilter('all');
            }}
            className="mt-4 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] px-4 py-2 text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9] cursor-pointer"
          >
            Reset Filters
          </button>
        </div>
      ) : viewMode === 'list' ? (
        <div className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E2E8F0] dark:border-[#25313D] text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
                  <th className="py-3.5 px-4">Activity</th>
                  <th className="py-3.5 px-4">Date</th>
                  <th className="py-3.5 px-4 text-right">Distance</th>
                  <th className="py-3.5 px-4 text-right">Time</th>
                  <th className="py-3.5 px-4 text-right">Elevation</th>
                  <th className="py-3.5 px-4 text-right">Pace / Speed</th>
                  <th className="py-3.5 px-4">Privacy</th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] dark:divide-[#25313D] text-sm">
                {activities.map((record) => {
                  const { entry, meta } = record;
                  const syncStatus = getEntrySyncStatus(entry, backendMode);
                  const confirming = confirmDeleteHash === meta.originalActionHash;

                  return (
                    <tr
                      key={meta.originalActionHash}
                      className="hover:bg-[#F8FAFC] dark:hover:bg-[#19232E] transition-colors"
                    >
                      <td className="py-3.5 px-4 max-w-[260px]">
                        <button
                          type="button"
                          onClick={() => openActivityDetail(meta.originalActionHash)}
                          className="block w-full max-w-[240px] overflow-hidden text-left group cursor-pointer focus:outline-none"
                        >
                          <div
                            className="font-semibold text-[#0F172A] dark:text-[#F1F5F9] group-hover:text-[#D94E1F] dark:group-hover:text-[#FF8559] truncate"
                            title={entry.title}
                          >
                            {entry.title}
                          </div>
                          <div className="mt-0.5 inline-flex items-center gap-1.5 text-xs text-[#64748B] dark:text-[#94A3B8] max-w-full">
                            <SportIcon type={entry.activityType} className="h-3.5 w-3.5 text-[#FF6B35] shrink-0" />
                            <span className="shrink-0">{getActivityTypeLabel(entry.activityType)}</span>
                            {entry.editedTotals && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-amber-600 dark:text-amber-400 font-medium shrink-0">
                                  Edited totals
                                </span>
                              </>
                            )}
                            {entry.sourceDevice && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="truncate">{entry.sourceDevice}</span>
                              </>
                            )}
                          </div>
                        </button>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-[#475569] dark:text-[#94A3B8] whitespace-nowrap tabular-nums">
                        {formatDateTime(entry.startedAt)}
                      </td>
                      <td className="py-3.5 px-4 text-right font-semibold text-[#0F172A] dark:text-[#F1F5F9] tabular-nums whitespace-nowrap">
                        {formatDistance(entry.distanceMetres, unit)}
                      </td>
                      <td className="py-3.5 px-4 text-right text-[#334155] dark:text-[#CBD5E1] tabular-nums whitespace-nowrap">
                        {formatDuration(entry.movingTimeSec)}
                      </td>
                      <td className="py-3.5 px-4 text-right text-[#334155] dark:text-[#CBD5E1] tabular-nums whitespace-nowrap">
                        {formatElevation(entry.elevationGainMetres, unit)}
                      </td>
                      <td className="py-3.5 px-4 text-right text-[#334155] dark:text-[#CBD5E1] tabular-nums whitespace-nowrap">
                        {formatPaceOrSpeed(entry.avgSpeedMps, entry.activityType, unit)}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 text-xs font-medium ${
                            syncStatus.isPrivate
                              ? 'text-[#0F766E] dark:text-[#2DD4BF]'
                              : 'text-[#475569] dark:text-[#94A3B8]'
                          }`}
                        >
                          {syncStatus.isPrivate ? (
                            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <Globe className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          {isNetwork
                            ? syncStatus.shortLabel
                            : syncStatus.isPrivate
                              ? 'Stored locally'
                              : `${getVisibilityLabel(entry.visibility)} · Demo`}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        {confirming ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleDelete(meta.originalActionHash)}
                              className="rounded-lg bg-red-600 hover:bg-red-700 px-2.5 py-1 text-xs font-semibold text-white cursor-pointer"
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteHash(null)}
                              className="rounded-lg border border-[#CBD5E1] dark:border-[#25313D] px-2 py-1 text-xs text-[#475569] dark:text-[#94A3B8] cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => openEditActivityModal(record)}
                              aria-label={`Edit ${entry.title}`}
                              className="rounded-lg p-1.5 text-[#64748B] dark:text-[#94A3B8] hover:bg-[#E2E8F0]/60 dark:hover:bg-[#25313D] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] transition-colors cursor-pointer"
                            >
                              <Pencil className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteHash(meta.originalActionHash)}
                              aria-label={`Delete ${entry.title}`}
                              className="rounded-lg p-1.5 text-[#64748B] dark:text-[#94A3B8] hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {activities.map((record) => {
            const { entry, meta } = record;
            const syncStatus = getEntrySyncStatus(entry, backendMode);
            const confirming = confirmDeleteHash === meta.originalActionHash;

            return (
              <article
                key={meta.originalActionHash}
                className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-4 flex flex-col justify-between gap-3.5"
              >
                <div>
                  <div className="flex items-center justify-between gap-2 text-xs text-[#64748B] dark:text-[#94A3B8]">
                    <span className="inline-flex items-center gap-1.5 font-medium text-[#334155] dark:text-[#CBD5E1]">
                      <SportIcon type={entry.activityType} className="h-3.5 w-3.5 text-[#FF6B35]" />
                      {getActivityTypeLabel(entry.activityType)}
                    </span>
                    <span className={syncStatus.isPrivate ? 'text-[#0F766E] dark:text-[#2DD4BF] font-medium' : ''}>
                      {syncStatus.shortLabel}
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={() => openActivityDetail(meta.originalActionHash)}
                    className="mt-2 block text-left group cursor-pointer focus:outline-none w-full"
                  >
                    <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9] group-hover:text-[#D94E1F] dark:group-hover:text-[#FF8559] truncate">
                      {entry.title}
                    </h2>
                    <div className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5 tabular-nums flex items-center gap-1.5">
                      <span>{formatDateTime(entry.startedAt)}</span>
                      {entry.editedTotals && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-amber-600 dark:text-amber-400 font-medium">
                            Edited totals
                          </span>
                        </>
                      )}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => openActivityDetail(meta.originalActionHash)}
                    aria-label={`Open details for ${entry.title}`}
                    className="mt-3 block w-full cursor-pointer"
                  >
                    <RoutePolylineSvg
                      points={entry.publicRoutePoints}
                      segments={entry.publicRouteSegments}
                      elevationProfile={entry.elevationProfile}
                      hiddenByPrivacy={Boolean(entry.hideMap)}
                      height={118}
                    />
                  </button>
                </div>

                <div>
                  <div className="grid grid-cols-3 gap-2 py-2.5 border-y border-[#E2E8F0] dark:border-[#25313D]">
                    <div>
                      <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Distance</div>
                      <div className="text-sm font-semibold tabular-nums">
                        {formatDistance(entry.distanceMetres, unit)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Time</div>
                      <div className="text-sm font-semibold tabular-nums">
                        {formatDuration(entry.movingTimeSec)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Climb</div>
                      <div className="text-sm font-semibold tabular-nums">
                        {formatElevation(entry.elevationGainMetres, unit)}
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => openActivityDetail(meta.originalActionHash)}
                      className="text-xs font-medium text-[#D94E1F] dark:text-[#FF8559] hover:underline cursor-pointer"
                    >
                      Inspect Activity
                    </button>
                    {confirming ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleDelete(meta.originalActionHash)}
                          className="rounded-lg bg-red-600 px-2.5 py-1 text-xs font-semibold text-white cursor-pointer"
                        >
                          Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteHash(null)}
                          className="rounded-lg border border-[#CBD5E1] dark:border-[#25313D] px-2 py-1 text-xs cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openEditActivityModal(record)}
                          aria-label={`Edit ${entry.title}`}
                          className="rounded-lg p-1.5 text-[#64748B] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] cursor-pointer"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteHash(meta.originalActionHash)}
                          aria-label={`Delete ${entry.title}`}
                          className="rounded-lg p-1.5 text-[#64748B] hover:text-red-500 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
