import { useCallback, useEffect, useMemo, useState } from 'react';
import { BarChart3, Milestone } from 'lucide-react';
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
  METRES_PER_KM,
  METRES_PER_MILE,
} from '../domain/analytics';
import type { ActivityEntry, ActivityType, HolochainRecord } from '../domain/types';
import { useApp } from '../repositories/AppContext';
import { HolochainDisconnectedState } from '../components/HolochainDisconnectedState';
import { useRequestGuard } from '../components/useRequestGuard';
import { userSafeMessage } from '../holochain/errors';

export function TrainingPage() {
  const { repository, isRepositoryReady, unit, theme, dataVersion } = useApp();
  const [activities, setActivities] = useState<Array<HolochainRecord<ActivityEntry>>>([]);
  const [loading, setLoading] = useState(true);

  const [error, setError] = useState<string | null>(null);
  const beginRequest = useRequestGuard();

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
      const list = await repository.listActivities({ author: agent });
      if (!isCurrent()) return;
      setActivities(list);
    } catch (err) {
      if (isCurrent()) setError(userSafeMessage(err, 'Unable to load your training data.'));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [beginRequest, isRepositoryReady, repository]);

  useEffect(() => {
    void loadActivities();
  }, [loadActivities, dataVersion]);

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
            Five-week volume overview computed locally from your stored activities.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0F766E] dark:text-[#2DD4BF]">
          <Milestone className="h-4 w-4" aria-hidden="true" />
          Personalised load &amp; zones scheduled for v0.3
        </span>
      </div>

      {error && (
        <div className="rounded-2xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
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

      {/* Upcoming Training Capabilities */}
      <section className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-6">
        <div className="flex items-start gap-3">
          <BarChart3 className="h-5 w-5 text-[#2DD4BF] mt-0.5 shrink-0" aria-hidden="true" />
          <div>
            <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              Upcoming Training Analytics (v0.3)
            </h2>
            <p className="mt-1 text-sm text-[#475569] dark:text-[#94A3B8] leading-relaxed max-w-3xl">
              Personalised heart-rate and power zone distributions, acute vs chronic training load (CTL/ATL), and an interactive training calendar will compute entirely client-side from your private telemetry vault without sharing raw biometric streams.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
