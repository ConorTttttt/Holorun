import { useMemo, useState } from 'react';
import { Check, ChevronLeft, ChevronRight } from 'lucide-react';
import { formatDistance, formatDuration, getActivityTypeLabel } from '../domain/analytics';
import { buildCalendarWeeks, startOfLocalDay, type ActivityLoad } from '../domain/training';
import { occurrencesBetween, resolveOccurrences, toDateKey, type ResolvedOccurrence } from '../domain/plannedWorkouts';
import type {
  ActionHashB64,
  ActivityEntry,
  HolochainRecord,
  PlannedWorkout,
  UnitPreference,
} from '../domain/types';
import { PlannedWorkoutRow, type PlannedWorkoutActions } from './PlannedWorkoutRow';
import { SportIcon } from './SportIcon';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const monthFormat = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' });
const dayFormat = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
const timeFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });

function totals(records: ReadonlyArray<HolochainRecord<ActivityEntry>>) {
  return records.reduce(
    (sum, r) => ({
      distanceMetres: sum.distanceMetres + r.entry.distanceMetres,
      movingTimeSec: sum.movingTimeSec + r.entry.movingTimeSec,
    }),
    { distanceMetres: 0, movingTimeSec: 0 },
  );
}

interface TrainingCalendarProps {
  activities: ReadonlyArray<HolochainRecord<ActivityEntry>>;
  /** Null while the vault is locked or still loading: plans are then left out. */
  plans: readonly PlannedWorkout[] | null;
  planActions: PlannedWorkoutActions;
  onPlanDay: (date: string) => void;
  loadByHash: ReadonlyMap<string, ActivityLoad>;
  unit: UnitPreference;
  onOpenActivity: (hash: ActionHashB64) => void;
}

function describeDay(activityCount: number, plannedCount: number): string {
  const parts: string[] = [];
  if (activityCount > 0) parts.push(`${activityCount} ${activityCount === 1 ? 'activity' : 'activities'}`);
  if (plannedCount > 0) parts.push(`${plannedCount} planned ${plannedCount === 1 ? 'workout' : 'workouts'}`);
  return parts.length > 0 ? parts.join(', ') : 'no activities';
}

export function TrainingCalendar({
  activities,
  plans,
  planActions,
  onPlanDay,
  loadByHash,
  unit,
  onOpenActivity,
}: TrainingCalendarProps) {
  const today = startOfLocalDay(Date.now());
  const [month, setMonth] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const [selectedDay, setSelectedDay] = useState(today);

  const weeks = useMemo(
    () => buildCalendarWeeks(activities, month.year, month.month),
    [activities, month],
  );
  const plannedByDate = useMemo(() => {
    const byDate = new Map<string, ResolvedOccurrence[]>();
    if (!plans || plans.length === 0) return byDate;
    const days = weeks.flat();
    const from = toDateKey(days[0].dayStartMs);
    const to = toDateKey(days[days.length - 1].dayStartMs);
    for (const o of resolveOccurrences(occurrencesBetween(plans, from, to), activities, toDateKey(today))) {
      byDate.set(o.date, [...(byDate.get(o.date) ?? []), o]);
    }
    return byDate;
  }, [plans, activities, weeks, today]);
  const monthActivities = weeks.flat().flatMap((d) => (d.inMonth ? d.activities : []));
  const monthTotals = totals(monthActivities);
  const selected = weeks.flat().find((d) => d.dayStartMs === selectedDay);
  const selectedPlans = plannedByDate.get(toDateKey(selectedDay)) ?? [];

  const showMonth = (offset: number) => {
    const next = new Date(month.year, month.month + offset, 1);
    setMonth({ year: next.getFullYear(), month: next.getMonth() });
    setSelectedDay(next.getTime());
  };
  const showToday = () => {
    const now = new Date();
    setMonth({ year: now.getFullYear(), month: now.getMonth() });
    setSelectedDay(startOfLocalDay(now.getTime()));
  };

  const navButton =
    'inline-flex h-9 min-w-9 items-center justify-center rounded-lg border border-[#E2E8F0] dark:border-[#25313D] px-2 text-sm font-medium hover:bg-[#F1F5F9] dark:hover:bg-[#1B2530]';

  return (
    <section
      aria-labelledby="training-calendar-heading"
      className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-4 sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h2 id="training-calendar-heading" className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            Training Calendar
          </h2>
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5 tabular-nums" aria-live="polite">
            {monthFormat.format(new Date(month.year, month.month, 1))}: {monthActivities.length}{' '}
            {monthActivities.length === 1 ? 'activity' : 'activities'}
            {monthActivities.length > 0 &&
              `, ${formatDistance(monthTotals.distanceMetres, unit)}, ${formatDuration(monthTotals.movingTimeSec)}`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className={navButton} onClick={() => showMonth(-1)} aria-label="Previous month">
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>
          <button type="button" className={navButton} onClick={showToday}>
            Today
          </button>
          <button type="button" className={navButton} onClick={() => showMonth(1)} aria-label="Next month">
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-7 lg:grid-cols-8 gap-1 text-xs">
        {WEEKDAYS.map((d) => (
          <div key={d} className="pb-1 text-center font-medium text-[#64748B] dark:text-[#94A3B8]">
            {d}
          </div>
        ))}
        <div className="hidden lg:block pb-1 text-right font-medium text-[#64748B] dark:text-[#94A3B8]">
          Week
        </div>

        {weeks.map((week) => {
          const weekActivities = week.flatMap((d) => d.activities);
          const weekTotals = totals(weekActivities);
          return (
            <div key={week[0].dayStartMs} className="contents">
              {week.map((day) => {
                const isSelected = day.dayStartMs === selectedDay;
                const count = day.activities.length;
                const dayTotals = totals(day.activities);
                const dayPlans = plannedByDate.get(toDateKey(day.dayStartMs)) ?? [];
                const open = dayPlans.filter((o) => o.status === 'planned' || o.status === 'missed');
                const hasDone = dayPlans.some((o) => o.status === 'done');
                return (
                  <button
                    key={day.dayStartMs}
                    type="button"
                    aria-pressed={isSelected}
                    aria-current={day.dayStartMs === today ? 'date' : undefined}
                    aria-label={`${dayFormat.format(new Date(day.dayStartMs))}, ${describeDay(
                      count,
                      dayPlans.filter((o) => o.status !== 'skipped').length,
                    )}`}
                    onClick={() => setSelectedDay(day.dayStartMs)}
                    className={`flex min-h-14 sm:min-h-20 min-w-0 flex-col items-start gap-1 rounded-lg border p-1.5 text-left ${
                      isSelected
                        ? 'border-[#0F766E] dark:border-[#2DD4BF]'
                        : 'border-[#E2E8F0] dark:border-[#25313D] hover:border-[#94A3B8] dark:hover:border-[#475569]'
                    } ${count > 0 ? 'bg-[#0F766E]/10 dark:bg-[#2DD4BF]/10' : ''} ${day.inMonth ? '' : 'opacity-50'}`}
                  >
                    <span
                      className={`tabular-nums ${
                        day.dayStartMs === today
                          ? 'rounded-full bg-[#0F766E] px-1.5 font-semibold text-white dark:bg-[#2DD4BF] dark:text-[#0B1015]'
                          : 'text-[#64748B] dark:text-[#94A3B8]'
                      }`}
                    >
                      {new Date(day.dayStartMs).getDate()}
                    </span>
                    {count > 0 && (
                      <>
                        <span className="flex flex-wrap items-center gap-0.5 text-[#0F766E] dark:text-[#2DD4BF]">
                          {day.activities.slice(0, 2).map((r) => (
                            <SportIcon
                              key={r.meta.originalActionHash}
                              type={r.entry.activityType}
                              className="h-3.5 w-3.5"
                            />
                          ))}
                          {count > 2 && <span className="text-[10px] font-medium">+{count - 2}</span>}
                        </span>
                        <span className="hidden sm:block max-w-full truncate font-medium tabular-nums text-[#0F172A] dark:text-[#F1F5F9]">
                          {dayTotals.distanceMetres > 0
                            ? formatDistance(dayTotals.distanceMetres, unit)
                            : formatDuration(dayTotals.movingTimeSec)}
                        </span>
                      </>
                    )}
                    {(open.length > 0 || hasDone) && (
                      <span className="flex flex-wrap items-center gap-0.5 text-[#C2410C] dark:text-[#FF6B35]">
                        {hasDone && (
                          <Check className="h-3.5 w-3.5 text-[#0F766E] dark:text-[#2DD4BF]" aria-hidden="true" />
                        )}
                        {open.slice(0, 2).map((o) => (
                          <span
                            key={o.plan.id}
                            className={`rounded border border-dashed border-current p-0.5 ${
                              o.status === 'missed' ? 'opacity-50' : ''
                            }`}
                          >
                            <SportIcon type={o.plan.activityType} className="h-3 w-3" />
                          </span>
                        ))}
                        {open.length > 2 && <span className="text-[10px] font-medium">+{open.length - 2}</span>}
                      </span>
                    )}
                  </button>
                );
              })}
              <div className="hidden lg:flex flex-col items-end justify-center tabular-nums text-[#64748B] dark:text-[#94A3B8]">
                {weekActivities.length > 0 && (
                  <>
                    <span className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                      {formatDistance(weekTotals.distanceMetres, unit)}
                    </span>
                    <span>{formatDuration(weekTotals.movingTimeSec)}</span>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {selected && (
        <div className="mt-4 border-t border-[#E2E8F0] dark:border-[#25313D] pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              {dayFormat.format(new Date(selected.dayStartMs))}
            </h3>
            {plans && selected.dayStartMs >= today && (
              <button type="button" className={navButton} onClick={() => onPlanDay(toDateKey(selected.dayStartMs))}>
                Plan for this day
              </button>
            )}
          </div>
          {selectedPlans.length > 0 && (
            <ul className="mt-2 space-y-1">
              {selectedPlans.map((o) => (
                <PlannedWorkoutRow
                  key={`${o.plan.id}|${o.date}`}
                  occurrence={o}
                  today={toDateKey(today)}
                  unit={unit}
                  actions={planActions}
                />
              ))}
            </ul>
          )}
          {selected.activities.length === 0 ? (
            selectedPlans.length === 0 && (
              <p className="mt-1 text-sm text-[#64748B] dark:text-[#94A3B8]">Nothing on this day.</p>
            )
          ) : (
            <ul className="mt-2 space-y-1">
              {selected.activities.map((r) => {
                const load = loadByHash.get(r.meta.originalActionHash);
                return (
                  <li key={r.meta.originalActionHash}>
                    <button
                      type="button"
                      onClick={() => onOpenActivity(r.meta.originalActionHash)}
                      className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-sm hover:bg-[#F1F5F9] dark:hover:bg-[#1B2530]"
                    >
                      <SportIcon
                        type={r.entry.activityType}
                        className="h-4 w-4 shrink-0 text-[#0F766E] dark:text-[#2DD4BF]"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                          {r.entry.title}
                        </span>
                        <span className="block text-xs text-[#64748B] dark:text-[#94A3B8] tabular-nums">
                          {timeFormat.format(new Date(r.entry.startedAt))},{' '}
                          {getActivityTypeLabel(r.entry.activityType)},{' '}
                          {formatDistance(r.entry.distanceMetres, unit)},{' '}
                          {formatDuration(r.entry.movingTimeSec)}
                        </span>
                      </span>
                      {load && (
                        <span className="shrink-0 text-xs text-[#64748B] dark:text-[#94A3B8] tabular-nums">
                          Load{' '}
                          <span className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                            {Math.round(load.points)}
                          </span>
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
