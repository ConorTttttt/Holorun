import { useState } from 'react';
import { CheckCircle2, Repeat } from 'lucide-react';
import { formatDistance, formatDuration, getActivityTypeLabel } from '../domain/analytics';
import { dateKeyToLocalMs, describeRepeat, type ResolvedOccurrence } from '../domain/plannedWorkouts';
import type { ActionHashB64, PlannedWorkout, UnitPreference } from '../domain/types';
import { SportIcon } from './SportIcon';

const dayFormat = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });

export function dayLabel(date: string): string {
  return dayFormat.format(new Date(dateKeyToLocalMs(date)));
}

export interface PlannedWorkoutActions {
  edit: (plan: PlannedWorkout, date: string) => void;
  mark: (plan: PlannedWorkout, key: 'skippedDates' | 'doneDates', date: string, on: boolean) => Promise<void>;
  /** Removes this workout and, when it repeats, every later one. */
  remove: (plan: PlannedWorkout, date: string) => Promise<void>;
  openActivity: (hash: ActionHashB64) => void;
}

function formatTargetDuration(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h > 0 ? `${h}h` : '', m > 0 || h === 0 ? `${m}m` : ''].filter(Boolean).join(' ');
}

/** For example "Running, 10.0 km, 1h". */
export function describePlan(plan: PlannedWorkout, unit: UnitPreference): string {
  return [
    getActivityTypeLabel(plan.activityType),
    plan.distanceMetres ? formatDistance(plan.distanceMetres, unit) : '',
    plan.durationSec ? formatTargetDuration(plan.durationSec) : '',
  ]
    .filter(Boolean)
    .join(', ');
}

const actionClass =
  'rounded-md px-2 py-1.5 text-xs font-medium text-[#0F766E] dark:text-[#2DD4BF] hover:bg-[#F1F5F9] dark:hover:bg-[#1B2530]';
const mutedClass = 'text-xs text-[#64748B] dark:text-[#94A3B8]';

interface PlannedWorkoutRowProps {
  occurrence: ResolvedOccurrence;
  today: string;
  unit: UnitPreference;
  /** Hidden in the calendar, where the day is already the heading. */
  showDate?: boolean;
  actions: PlannedWorkoutActions;
}

export function PlannedWorkoutRow({ occurrence, today, unit, showDate = false, actions }: PlannedWorkoutRowProps) {
  const { plan, date, status, activity } = occurrence;
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const repeats = plan.repeat !== undefined;
  const name = `${describePlan(plan, unit)} on ${dayLabel(date)}`;
  const tickedByHand = status === 'done' && !activity;

  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-1 px-2 py-2 text-sm" data-testid="planned-workout">
      {showDate && (
        <span className="w-20 shrink-0 font-medium tabular-nums text-[#475569] dark:text-[#94A3B8]">
          {date === today ? 'Today' : dayLabel(date)}
        </span>
      )}
      {status === 'done' ? (
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#0F766E] dark:text-[#2DD4BF]" aria-hidden="true" />
      ) : (
        <SportIcon type={plan.activityType} className="mt-0.5 h-4 w-4 shrink-0 text-[#C2410C] dark:text-[#FF6B35]" />
      )}
      <div className="min-w-0 flex-1 basis-40">
        <p
          className={`font-medium ${
            status === 'skipped'
              ? 'text-[#64748B] dark:text-[#94A3B8] line-through'
              : 'text-[#0F172A] dark:text-[#F1F5F9]'
          }`}
        >
          {describePlan(plan, unit)}
        </p>
        {plan.note && <p className="break-words text-[#475569] dark:text-[#94A3B8]">{plan.note}</p>}
        {plan.repeat && (
          <p className={`flex items-center gap-1 ${mutedClass}`}>
            <Repeat className="h-3 w-3 shrink-0" aria-hidden="true" />
            {describeRepeat(plan.repeat)}
          </p>
        )}
        <p className={mutedClass}>
          {status === 'missed' && 'No matching activity'}
          {status === 'skipped' && 'Skipped'}
          {tickedByHand && 'Done, ticked by you'}
          {activity && (
            <>
              Done:{' '}
              <button
                type="button"
                onClick={() => actions.openActivity(activity.meta.originalActionHash)}
                className="inline text-left font-medium text-[#0F766E] dark:text-[#2DD4BF] underline"
              >
                {activity.entry.title}
              </button>
              , {formatDistance(activity.entry.distanceMetres, unit)},{' '}
              {formatDuration(activity.entry.movingTimeSec)}
            </>
          )}
        </p>
      </div>
      {confirmingDelete ? (
        <div className="ml-auto flex flex-wrap items-center gap-1" role="group" aria-label={`Delete ${name}`}>
          <span className="text-xs text-[#0F172A] dark:text-[#F1F5F9]">
            {repeats ? 'Delete this and all later ones?' : 'Delete this workout?'}
          </span>
          <button
            type="button"
            autoFocus
            onClick={() => void actions.remove(plan, date)}
            className="rounded-md bg-red-600 px-2 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
          >
            Delete
          </button>
          <button type="button" onClick={() => setConfirmingDelete(false)} className={actionClass}>
            Cancel
          </button>
        </div>
      ) : (
        <div className="ml-auto flex flex-wrap items-center">
          {(status === 'missed' || (status === 'planned' && date === today)) && (
            <button
              type="button"
              className={actionClass}
              aria-label={`Mark done: ${name}`}
              onClick={() => void actions.mark(plan, 'doneDates', date, true)}
            >
              Mark done
            </button>
          )}
          {tickedByHand && (
            <button
              type="button"
              className={actionClass}
              aria-label={`Undo done: ${name}`}
              onClick={() => void actions.mark(plan, 'doneDates', date, false)}
            >
              Undo
            </button>
          )}
          {status === 'skipped' && (
            <button
              type="button"
              className={actionClass}
              aria-label={`Undo skip: ${name}`}
              onClick={() => void actions.mark(plan, 'skippedDates', date, false)}
            >
              Undo
            </button>
          )}
          {(status === 'planned' || status === 'missed') && repeats && (
            <button
              type="button"
              className={actionClass}
              aria-label={`Skip: ${name}`}
              onClick={() => void actions.mark(plan, 'skippedDates', date, true)}
            >
              Skip
            </button>
          )}
          {status === 'planned' && (
            <button
              type="button"
              className={actionClass}
              aria-label={`Edit: ${name}`}
              onClick={() => actions.edit(plan, date)}
            >
              Edit
            </button>
          )}
          <button
            type="button"
            className={actionClass}
            aria-label={`Delete: ${name}`}
            onClick={() => setConfirmingDelete(true)}
          >
            Delete
          </button>
        </div>
      )}
    </li>
  );
}
