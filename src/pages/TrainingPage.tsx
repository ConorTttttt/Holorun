import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarPlus, Lock } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  formatDistance,
  formatDuration,
  formatElevation,
  getActivityTypeLabel,
  getStartOfIsoWeekMs,
  isCyclingSport,
  METRES_PER_KM,
  METRES_PER_MILE,
} from '../domain/analytics';
import {
  computeActivityLoad,
  computeTrainingLoadSeries,
  computeZoneTimes,
  digestTelemetry,
  HEART_RATE_ZONES,
  POWER_ZONES,
  startOfLocalDay,
  type ActivityLoad,
  type SensorDigest,
} from '../domain/training';
import {
  firstDate,
  InvalidPlannedWorkoutError,
  markDate,
  removeFromDate,
  replaceFromDate,
  toDateKey,
} from '../domain/plannedWorkouts';
import type {
  ActivityEntry,
  ActivityType,
  HolochainRecord,
  PlannedWorkout,
  PlannedWorkoutChange,
  TrainingSettings,
} from '../domain/types';
import { useApp } from '../repositories/AppContext';
import { HolochainDisconnectedState } from '../components/HolochainDisconnectedState';
import type { PlannedWorkoutActions } from '../components/PlannedWorkoutRow';
import { PlanWorkoutDialog } from '../components/PlanWorkoutDialog';
import { TrainingCalendar } from '../components/TrainingCalendar';
import { TrainingLoadPanel } from '../components/TrainingLoadPanel';
import { TrainingSettingsForm } from '../components/TrainingSettingsForm';
import { UpcomingWorkouts } from '../components/UpcomingWorkouts';
import { HEART_RATE_BAR_CLASS, POWER_BAR_CLASS, ZoneBars } from '../components/ZoneBars';
import { useRequestGuard } from '../components/useRequestGuard';
import { userSafeMessage } from '../holochain/errors';

const ZONE_DAYS = 28;
/** Older activities no longer move a 42-day average, so their tracks are not read. */
const LOAD_HISTORY_DAYS = 365;

interface TrainingAnalytics {
  settings: TrainingSettings;
  locked: boolean;
  digests: Map<string, SensorDigest>;
}

/** What the plan dialog is open for. */
type PlanDialog = { kind: 'add'; date: string } | { kind: 'edit'; plan: PlannedWorkout; date: string };

const cardClass =
  'rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-4 sm:p-6';
const headingClass = 'text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]';
const mutedClass = 'text-sm text-[#64748B] dark:text-[#94A3B8]';

export function TrainingPage() {
  const { repository, isRepositoryReady, unit, theme, dataVersion, navigate, openActivityDetail, showToast } =
    useApp();
  const [analytics, setAnalytics] = useState<TrainingAnalytics | null>(null);
  const [activities, setActivities] = useState<Array<HolochainRecord<ActivityEntry>>>([]);
  const [planned, setPlanned] = useState<{ plans: PlannedWorkout[]; locked: boolean } | null>(null);
  const [planDialog, setPlanDialog] = useState<PlanDialog | null>(null);
  const [loading, setLoading] = useState(true);

  const [error, setError] = useState<string | null>(null);
  const beginRequest = useRequestGuard();
  const shownFor = useRef<{ repository: unknown; agent: string } | null>(null);

  const loadActivities = useCallback(async () => {
    const isCurrent = beginRequest();
    if (!isRepositoryReady) {
      setActivities([]);
      setAnalytics(null);
      setPlanned(null);
      setPlanDialog(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const agent = await repository.getCurrentAgent();
      if (!isCurrent()) return;
      if (shownFor.current?.repository !== repository || shownFor.current.agent !== agent) {
        // Never show one identity's results under another while the new ones load.
        shownFor.current = { repository, agent };
        setActivities([]);
        setAnalytics(null);
        setPlanned(null);
        setPlanDialog(null);
      }
      const [list, plannedWorkouts] = await Promise.all([
        repository.listActivities({ author: agent }),
        repository.getPlannedWorkouts(),
      ]);
      if (!isCurrent()) return;
      setActivities(list);
      setPlanned(plannedWorkouts);
      if (plannedWorkouts.locked) setPlanDialog(null);
      setLoading(false);

      const { settings, locked } = await repository.getTrainingSettings();
      const digests = new Map<string, SensorDigest>();
      const cutoff = startOfLocalDay(Date.now(), -LOAD_HISTORY_DAYS);
      if (!locked) {
        // One at a time: raw tracks are large, and only the small digest is kept.
        for (const { entry, meta } of list) {
          if (!isCurrent()) return;
          if (entry.startedAt < cutoff) continue;
          const row = await repository
            .getPrivateActivityData(meta.originalActionHash)
            .catch(() => null); // one unreadable track must not hide the others
          if (row?.data) digests.set(meta.originalActionHash, digestTelemetry(row.data.rawGpsTrack));
        }
      }
      if (!isCurrent()) return;
      setAnalytics({ settings, locked, digests });
    } catch (err) {
      if (isCurrent()) setError(userSafeMessage(err, 'Unable to load your training data.'));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [beginRequest, isRepositoryReady, repository]);

  useEffect(() => {
    void loadActivities();
  }, [loadActivities, dataVersion]);

  const saveSettings = async (settings: TrainingSettings) => {
    await repository.saveTrainingSettings(settings);
    showToast('Training settings saved on this device.');
  };

  const today = toDateKey(Date.now());
  const changePlans = async (change: PlannedWorkoutChange, doneMessage: string) => {
    try {
      await repository.changePlannedWorkouts(change);
      showToast(doneMessage);
    } catch (err) {
      showToast(
        err instanceof InvalidPlannedWorkoutError ? err.message : userSafeMessage(err, 'Unable to change your plan.'),
      );
    }
  };
  const planActions: PlannedWorkoutActions = {
    edit: (plan, date) => setPlanDialog({ kind: 'edit', plan, date }),
    mark: (plan, key, date, on) =>
      changePlans(
        markDate(plan, key, date, on),
        key === 'doneDates' ? (on ? 'Marked as done.' : 'No longer marked as done.') : on ? 'Skipped.' : 'Back in your plan.',
      ),
    remove: (plan, date) => changePlans(removeFromDate(plan, date), 'Deleted from your plan.'),
    openActivity: openActivityDetail,
  };
  /** Editing a series from its second or later workout: the earlier ones keep the old plan. */
  const editsLaterPart =
    planDialog?.kind === 'edit' && planDialog.plan.repeat !== undefined && planDialog.date !== firstDate(planDialog.plan);
  const closePlanDialog = () => setPlanDialog(null);
  const savePlan = async (next: PlannedWorkout) => {
    await repository.changePlannedWorkouts(
      planDialog?.kind === 'edit' ? replaceFromDate(planDialog.plan, planDialog.date, next) : { put: [next] },
    );
    showToast(next.repeat ? 'Repeating workout saved on this device.' : 'Workout saved on this device.');
  };

  const loads = useMemo(() => {
    const byHash = new Map<string, ActivityLoad>();
    const scored: Array<{ startedAt: number; points: number }> = [];
    let unscoredCount = 0;
    let averagedCount = 0;
    if (analytics && !analytics.locked) {
      const cutoff = startOfLocalDay(Date.now(), -LOAD_HISTORY_DAYS);
      for (const { entry, meta } of activities) {
        if (entry.startedAt < cutoff) continue;
        const load = computeActivityLoad(entry, analytics.digests.get(meta.originalActionHash), analytics.settings);
        if (!load) {
          unscoredCount += 1;
          continue;
        }
        if (load.fromAverage) averagedCount += 1;
        byHash.set(meta.originalActionHash, load);
        scored.push({ startedAt: entry.startedAt, points: load.points });
      }
    }
    return { byHash, series: computeTrainingLoadSeries(scored), unscoredCount, averagedCount };
  }, [activities, analytics]);

  const zones = useMemo(() => {
    const cutoff = startOfLocalDay(Date.now(), 1 - ZONE_DAYS);
    const heartRate: Array<Map<number, number>> = [];
    const power: Array<Map<number, number>> = [];
    for (const { entry, meta } of activities) {
      const digest = analytics?.digests.get(meta.originalActionHash);
      if (!digest || entry.startedAt < cutoff) continue;
      heartRate.push(digest.hrSeconds);
      if (isCyclingSport(entry.activityType)) power.push(digest.powerSeconds);
    }
    const { maxHeartRateBpm, thresholdPowerWatts } = analytics?.settings ?? {};
    return {
      heartRate: maxHeartRateBpm ? computeZoneTimes(heartRate, HEART_RATE_ZONES, maxHeartRateBpm) : null,
      power: thresholdPowerWatts ? computeZoneTimes(power, POWER_ZONES, thresholdPowerWatts) : null,
    };
  }, [activities, analytics]);

  const weeklyBuckets = useMemo(() => {
    const thisWeekStart = getStartOfIsoWeekMs(Date.now());
    const weekMs = 7 * 86_400_000;
    const divisor = unit === 'metric' ? METRES_PER_KM : METRES_PER_MILE;

    const buckets = Array.from({ length: 5 }, (_, idx) => {
      const offset = 4 - idx;
      const start = thisWeekStart - offset * weekMs;
      const end = start + weekMs;
      const label =
        offset === 0
          ? 'This Week'
          : new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(
              new Date(start),
            );
      return { start, end, label, distanceMetres: 0, elevationMetres: 0, count: 0 };
    });

    for (const act of activities) {
      const match = buckets.find(
        (b) => act.entry.startedAt >= b.start && act.entry.startedAt < b.end,
      );
      if (match) {
        match.distanceMetres += act.entry.distanceMetres;
        match.elevationMetres += act.entry.elevationGainMetres;
        match.count += 1;
      }
    }

    return buckets.map((b) => ({
      label: b.label,
      distance: Number((b.distanceMetres / divisor).toFixed(1)),
      elevationMetres: b.elevationMetres,
      count: b.count,
    }));
  }, [activities, unit]);

  const sportBreakdown = useMemo(() => {
    const map = new Map<
      ActivityType,
      { count: number; distanceMetres: number; movingTimeSec: number; elevationMetres: number }
    >();

    for (const act of activities) {
      const prev = map.get(act.entry.activityType) ?? {
        count: 0,
        distanceMetres: 0,
        movingTimeSec: 0,
        elevationMetres: 0,
      };
      prev.count += 1;
      prev.distanceMetres += act.entry.distanceMetres;
      prev.movingTimeSec += act.entry.movingTimeSec;
      prev.elevationMetres += act.entry.elevationGainMetres;
      map.set(act.entry.activityType, prev);
    }

    return Array.from(map.entries()).sort((a, b) => b[1].distanceMetres - a[1].distanceMetres);
  }, [activities]);

  if (!isRepositoryReady) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold tracking-tight">Training</h1>
        <HolochainDisconnectedState />
      </div>
    );
  }

  const hasZoneSettings = Boolean(
    analytics?.settings.maxHeartRateBpm || analytics?.settings.thresholdPowerWatts,
  );
  const distUnit = unit === 'metric' ? 'km' : 'mi';
  const gridStroke = theme === 'dark' ? '#25313D' : '#E2E8F0';
  const axisTick = theme === 'dark' ? '#94A3B8' : '#64748B';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] dark:text-[#F1F5F9]">
            Training
          </h1>
          <p className="text-sm text-[#64748B] dark:text-[#94A3B8] mt-0.5">
            Computed on this device from your stored activities. Nothing here is shared.
          </p>
        </div>
        {planned && !planned.locked && (
          <button
            type="button"
            onClick={() => setPlanDialog({ kind: 'add', date: today })}
            className="inline-flex items-center gap-2 rounded-lg bg-[#0F766E] px-4 py-2 text-sm font-semibold text-white hover:bg-[#115E59]"
          >
            <CalendarPlus className="h-4 w-4" aria-hidden="true" />
            Plan a workout
          </button>
        )}
      </div>

      {error && (
        <div className="rounded-2xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {planned && (
        <section className={cardClass} aria-labelledby="upcoming-heading">
          <h2 id="upcoming-heading" className={`${headingClass} flex items-center gap-2`}>
            {planned.locked && <Lock className="h-4 w-4" aria-hidden="true" />}
            Upcoming
          </h2>
          {planned.locked ? (
            <p className={`mt-1 ${mutedClass}`}>
              Your planned workouts are in your Data Vault, which is locked.{' '}
              <button
                type="button"
                onClick={() => navigate('vault')}
                className="font-medium text-[#0F766E] dark:text-[#2DD4BF] underline"
              >
                Unlock it
              </button>{' '}
              to see them.
            </p>
          ) : (
            <UpcomingWorkouts
              plans={planned.plans}
              activities={activities}
              today={today}
              unit={unit}
              actions={planActions}
            />
          )}
        </section>
      )}

      <TrainingCalendar
        activities={activities}
        plans={planned && !planned.locked ? planned.plans : null}
        planActions={planActions}
        onPlanDay={(date) => setPlanDialog({ kind: 'add', date })}
        loadByHash={loads.byHash}
        unit={unit}
        onOpenActivity={openActivityDetail}
      />

      {analytics?.locked ? (
        <section className={cardClass}>
          <h2 className={`${headingClass} flex items-center gap-2`}>
            <Lock className="h-4 w-4" aria-hidden="true" />
            Zones and Training Load
          </h2>
          <p className={`mt-1 ${mutedClass}`}>
            These need the heart rate and power in your Data Vault, which is locked.{' '}
            <button
              type="button"
              onClick={() => navigate('vault')}
              className="font-medium text-[#0F766E] dark:text-[#2DD4BF] underline"
            >
              Unlock it
            </button>{' '}
            to see them.
          </p>
        </section>
      ) : analytics ? (
        <>
          <section className={`${cardClass} space-y-5`}>
            <div>
              <h2 className={headingClass}>Training Load</h2>
              {loads.series.length === 0 && (
                <p className={`mt-1 ${mutedClass}`}>
                  {hasZoneSettings
                    ? 'No activity from the past year has the heart rate or power this needs.'
                    : 'Add your maximum heart rate or threshold power below to see your training load.'}
                </p>
              )}
            </div>
            <TrainingLoadPanel
              series={loads.series}
              theme={theme}
              unscoredCount={loads.unscoredCount}
              averagedCount={loads.averagedCount}
            />
          </section>

          <section className={`${cardClass} space-y-5`}>
            <div>
              <h2 className={headingClass}>Time in Zones</h2>
              <p className={`mt-1 ${mutedClass}`}>
                {!hasZoneSettings
                  ? 'Enter your numbers to split your training into zones.'
                  : zones.heartRate || zones.power
                    ? 'Past 4 weeks, from recorded heart rate and power.'
                    : 'No recorded heart rate or power in the past 4 weeks matches your settings.'}
              </p>
            </div>
            {(zones.heartRate || zones.power) && (
              <div className="grid items-start gap-8 lg:grid-cols-2">
                {zones.heartRate && (
                  <ZoneBars title="Heart rate" zones={zones.heartRate} valueUnit="bpm" barClass={HEART_RATE_BAR_CLASS} />
                )}
                {zones.power && (
                  <ZoneBars title="Cycling power" zones={zones.power} valueUnit="W" barClass={POWER_BAR_CLASS} />
                )}
              </div>
            )}
            <div className="border-t border-[#E2E8F0] dark:border-[#25313D] pt-5">
              <h3 className="mb-3 text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">Your numbers</h3>
              <TrainingSettingsForm settings={analytics.settings} onSave={saveSettings} />
            </div>
          </section>
        </>
      ) : (
        !error && <div className="h-56 rounded-2xl bg-[#F1F5F9] dark:bg-[#141C24] animate-pulse" />
      )}

      {/* 5-Week Volume Chart */}
      <section className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-6">
        <div className="flex items-center justify-between gap-2 mb-4">
          <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            Weekly Distance Trend ({distUnit})
          </h2>
          <span className="text-xs text-[#64748B] dark:text-[#94A3B8] tabular-nums">
            Past 5 weeks
          </span>
        </div>

        {loading ? (
          <div className="h-56 rounded-xl bg-[#F1F5F9] dark:bg-[#0B1015] animate-pulse" />
        ) : (
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={weeklyBuckets}>
                <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 12, fill: axisTick }} />
                <YAxis tick={{ fontSize: 12, fill: axisTick }} width={44} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: theme === 'dark' ? '#0B1015' : '#FFFFFF',
                    borderColor: theme === 'dark' ? '#25313D' : '#CBD5E1',
                    borderRadius: '10px',
                    fontSize: '12px',
                  }}
                  formatter={(val) => [`${val} ${distUnit}`, 'Distance']}
                />
                <Bar dataKey="distance" fill="#FF6B35" radius={[6, 6, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      {/* Sport Breakdown Table */}
      <section className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E2E8F0] dark:border-[#25313D]">
          <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            Volume by Sport
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-[#E2E8F0] dark:border-[#25313D] text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
                <th className="py-3 px-6">Sport</th>
                <th className="py-3 px-6 text-right">Sessions</th>
                <th className="py-3 px-6 text-right">Distance</th>
                <th className="py-3 px-6 text-right">Moving Time</th>
                <th className="py-3 px-6 text-right">Elevation Gain</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] dark:divide-[#25313D] tabular-nums">
              {sportBreakdown.map(([sport, stats]) => (
                <tr key={sport}>
                  <td className="py-3 px-6 font-medium">{getActivityTypeLabel(sport)}</td>
                  <td className="py-3 px-6 text-right">{stats.count}</td>
                  <td className="py-3 px-6 text-right font-semibold">
                    {formatDistance(stats.distanceMetres, unit)}
                  </td>
                  <td className="py-3 px-6 text-right text-[#475569] dark:text-[#94A3B8]">
                    {formatDuration(stats.movingTimeSec)}
                  </td>
                  <td className="py-3 px-6 text-right text-[#475569] dark:text-[#94A3B8]">
                    {formatElevation(stats.elevationMetres, unit)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {planDialog && (
        <PlanWorkoutDialog
          initial={planDialog.kind === 'edit' ? planDialog.plan : undefined}
          defaultDate={planDialog.date}
          minDate={editsLaterPart ? planDialog.date : today}
          keepsEarlier={editsLaterPart}
          unit={unit}
          onSave={savePlan}
          onClose={closePlanDialog}
        />
      )}
    </div>
  );
}
