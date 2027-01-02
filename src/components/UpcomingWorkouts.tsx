import { useMemo, useState } from 'react';
import { nextOccurrences, resolveOccurrences } from '../domain/plannedWorkouts';
import type { ActivityEntry, HolochainRecord, PlannedWorkout, UnitPreference } from '../domain/types';
import { PlannedWorkoutRow, type PlannedWorkoutActions } from './PlannedWorkoutRow';

const PAGE_SIZE = 5;

interface UpcomingWorkoutsProps {
  plans: readonly PlannedWorkout[];
  activities: ReadonlyArray<HolochainRecord<ActivityEntry>>;
  today: string;
  unit: UnitPreference;
  actions: PlannedWorkoutActions;
}

/** Today's planned workouts and the next ones, soonest first. */
export function UpcomingWorkouts({ plans, activities, today, unit, actions }: UpcomingWorkoutsProps) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  // One extra tells whether there is more to show.
  const next = useMemo(() => nextOccurrences(plans, today, limit + 1), [plans, today, limit]);
  const shown = useMemo(
    () => resolveOccurrences(next.slice(0, limit), activities, today),
    [next, limit, activities, today],
  );

  if (shown.length === 0) {
    return (
      <p className="mt-1 text-sm text-[#64748B] dark:text-[#94A3B8]">
        Nothing planned yet. Add a single workout, or one that repeats, such as every Tuesday.
      </p>
    );
  }
  return (
    <>
      <ul className="mt-2 divide-y divide-[#E2E8F0] dark:divide-[#25313D]" data-testid="upcoming-workouts">
        {shown.map((occurrence) => (
          <PlannedWorkoutRow
            key={`${occurrence.plan.id}|${occurrence.date}`}
            occurrence={occurrence}
            today={today}
            unit={unit}
            showDate
            actions={actions}
          />
        ))}
      </ul>
      {next.length > limit && (
        <button
          type="button"
          onClick={() => setLimit((n) => n + PAGE_SIZE * 2)}
          className="mt-2 rounded-lg px-2 py-1.5 text-sm font-medium text-[#0F766E] dark:text-[#2DD4BF] hover:bg-[#F1F5F9] dark:hover:bg-[#1B2530]"
        >
          Show more
        </button>
      )}
    </>
  );
}
