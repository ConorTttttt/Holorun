import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CalendarPlus } from 'lucide-react';
import { getActivityTypeLabel, METRES_PER_KM, METRES_PER_MILE } from '../domain/analytics';
import {
  describeRepeat,
  firstDate,
  InvalidPlannedWorkoutError,
  isDateKey,
  MAX_PLAN_NOTE_LENGTH,
  MAX_REPEAT_WEEKS,
  validatePlannedWorkout,
  WEEKDAY_NAMES,
  weekdayOf,
} from '../domain/plannedWorkouts';
import { ALL_ACTIVITY_TYPES, type ActivityType, type PlannedWorkout, type UnitPreference } from '../domain/types';
import { userSafeMessage } from '../holochain/errors';
import { dayLabel } from './PlannedWorkoutRow';

const WEEKDAY_FULL = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const LABEL_CLASS = 'block text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9]';
const INPUT_CLASS =
  'w-full rounded-lg border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#0B1015] px-3 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9]';
const HINT_CLASS = 'text-xs text-[#64748B] dark:text-[#94A3B8]';

interface PlanWorkoutDialogProps {
  /** The plan being edited, starting at the chosen date; absent when adding. */
  initial?: PlannedWorkout;
  defaultDate: string;
  /** Earliest date that can be chosen. */
  minDate: string;
  /** Editing part of a series: earlier workouts keep the old plan. */
  keepsEarlier?: boolean;
  unit: UnitPreference;
  onSave: (plan: PlannedWorkout) => Promise<void>;
  onClose: () => void;
}

export function PlanWorkoutDialog({
  initial,
  defaultDate,
  minDate,
  keepsEarlier = false,
  unit,
  onSave,
  onClose,
}: PlanWorkoutDialogProps) {
  const metresPerUnit = unit === 'metric' ? METRES_PER_KM : METRES_PER_MILE;
  const initialDistance = initial?.distanceMetres
    ? String(Number((initial.distanceMetres / metresPerUnit).toFixed(2)))
    : '';
  const initialMinutes = initial?.durationSec ? Math.round(initial.durationSec / 60) : 0;

  const [activityType, setActivityType] = useState<ActivityType>(initial?.activityType ?? 'running');
  const [date, setDate] = useState(defaultDate);
  const [distance, setDistance] = useState(initialDistance);
  const [hours, setHours] = useState(initialMinutes >= 60 ? String(Math.floor(initialMinutes / 60)) : '');
  const [minutes, setMinutes] = useState(initialMinutes % 60 > 0 ? String(initialMinutes % 60) : '');
  const [note, setNote] = useState(initial?.note ?? '');
  const [everyWeeks, setEveryWeeks] = useState(initial?.repeat?.everyWeeks ?? 0);
  const [weekdays, setWeekdays] = useState<number[]>(initial?.repeat?.weekdays ?? [weekdayOf(defaultDate)]);
  const [until, setUntil] = useState(initial?.repeat?.until ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sportRef = useRef<HTMLSelectElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    sportRef.current?.focus();
    return () => previous?.focus?.();
  }, []);

  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const changeDate = (next: string) => {
    // While the only repeat day is the date's own weekday, it follows the date.
    if (isDateKey(next) && isDateKey(date) && weekdays.length === 1 && weekdays[0] === weekdayOf(date)) {
      setWeekdays([weekdayOf(next)]);
    }
    setDate(next);
  };

  const toggleWeekday = (day: number) => {
    setWeekdays((prev) => (prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day]).sort((a, b) => a - b));
  };

  const repeat = everyWeeks > 0 ? { everyWeeks, weekdays, ...(until ? { until } : {}) } : undefined;
  let summary: string | null = null;
  if (repeat && weekdays.length > 0 && isDateKey(date) && (!until || isDateKey(until))) {
    const first = firstDate({ id: 'preview', activityType, date, repeat });
    summary = first
      ? `${describeRepeat(repeat)}. First one: ${dayLabel(first)}.`
      : 'None of the chosen days fall before the end date.';
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSaving(true);
    try {
      if (!isDateKey(date) || date < minDate) {
        throw new InvalidPlannedWorkoutError(`Choose ${dayLabel(minDate)} or a later date.`);
      }
      const totalMinutes = Number(hours || 0) * 60 + Number(minutes || 0);
      const plan = validatePlannedWorkout({
        id: crypto.randomUUID(),
        activityType,
        date,
        repeat,
        // An untouched distance keeps its exact value instead of the rounded one on screen.
        distanceMetres: !distance.trim()
          ? undefined
          : distance === initialDistance
            ? initial?.distanceMetres
            : Number(distance) * metresPerUnit,
        durationSec: hours.trim() || minutes.trim() ? Math.round(totalMinutes * 60) : undefined,
        note,
      });
      await onSave(plan);
      onClose();
    } catch (err) {
      setError(
        err instanceof InvalidPlannedWorkoutError ? err.message : userSafeMessage(err, 'Unable to save this workout.'),
      );
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[80] m-0 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="plan-workout-title"
      data-testid="plan-workout-dialog"
    >
      <form
        onSubmit={(event) => void handleSubmit(event)}
        noValidate
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-6 space-y-4 shadow-xl"
      >
        <div className="flex items-start gap-3">
          <div className="rounded-xl p-2.5 shrink-0 bg-[#2DD4BF]/10 text-[#0F766E] dark:text-[#2DD4BF]">
            <CalendarPlus className="h-5 w-5" aria-hidden="true" />
          </div>
          <h2 id="plan-workout-title" className="pt-2 text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            {initial ? 'Edit planned workout' : 'Plan a workout'}
          </h2>
        </div>
        {keepsEarlier && (
          <p className="text-sm text-[#475569] dark:text-[#94A3B8]">
            This changes the workout on {dayLabel(minDate)} and all later ones. Earlier ones stay as they were.
          </p>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor="plan-sport" className={LABEL_CLASS}>
              Sport
            </label>
            <select
              id="plan-sport"
              ref={sportRef}
              value={activityType}
              onChange={(ev) => setActivityType(ev.target.value as ActivityType)}
              className={INPUT_CLASS}
            >
              {ALL_ACTIVITY_TYPES.map((type) => (
                <option key={type} value={type}>
                  {getActivityTypeLabel(type)}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="plan-date" className={LABEL_CLASS}>
              {everyWeeks > 0 ? 'Starting from' : 'Date'}
            </label>
            <input
              id="plan-date"
              type="date"
              min={minDate}
              value={date}
              onChange={(ev) => changeDate(ev.target.value)}
              className={INPUT_CLASS}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="plan-distance" className={LABEL_CLASS}>
              Distance ({unit === 'metric' ? 'km' : 'miles'})
            </label>
            <input
              id="plan-distance"
              type="number"
              inputMode="decimal"
              min={0}
              step="any"
              value={distance}
              onChange={(ev) => setDistance(ev.target.value)}
              aria-describedby="plan-target-hint"
              className={INPUT_CLASS}
            />
          </div>
          <fieldset className="min-w-0 space-y-1" aria-describedby="plan-target-hint">
            <legend className={`${LABEL_CLASS} mb-1`}>Time</legend>
            <div className="flex items-center gap-2">
              <input
                type="number"
                inputMode="numeric"
                min={0}
                step={1}
                value={hours}
                onChange={(ev) => setHours(ev.target.value)}
                aria-label="Hours"
                className={INPUT_CLASS}
              />
              <span className={HINT_CLASS}>h</span>
              <input
                type="number"
                inputMode="numeric"
                min={0}
                step={1}
                value={minutes}
                onChange={(ev) => setMinutes(ev.target.value)}
                aria-label="Minutes"
                className={INPUT_CLASS}
              />
              <span className={HINT_CLASS}>min</span>
            </div>
          </fieldset>
        </div>
        <p id="plan-target-hint" className={`-mt-2 ${HINT_CLASS}`}>
          Set a distance, a time, both or neither.
        </p>

        <div className="space-y-1">
          <label htmlFor="plan-repeat" className={LABEL_CLASS}>
            Repeat
          </label>
          <select
            id="plan-repeat"
            value={everyWeeks}
            onChange={(ev) => setEveryWeeks(Number(ev.target.value))}
            className={INPUT_CLASS}
          >
            <option value={0}>Does not repeat</option>
            {Array.from({ length: MAX_REPEAT_WEEKS }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n === 1 ? 'Every week' : `Every ${n} weeks`}
              </option>
            ))}
          </select>
        </div>

        {everyWeeks > 0 && (
          <div className="space-y-4 rounded-xl border border-[#E2E8F0] dark:border-[#25313D] p-3">
            <fieldset>
              <legend className={`${LABEL_CLASS} mb-2`}>On these days</legend>
              <div className="grid grid-cols-7 gap-1">
                {WEEKDAY_NAMES.map((name, day) => {
                  const on = weekdays.includes(day);
                  return (
                    <button
                      key={name}
                      type="button"
                      aria-pressed={on}
                      aria-label={WEEKDAY_FULL[day]}
                      onClick={() => toggleWeekday(day)}
                      className={`min-h-9 rounded-lg border text-xs font-medium ${
                        on
                          ? 'border-[#0F766E] bg-[#0F766E] text-white'
                          : 'border-[#CBD5E1] dark:border-[#25313D] text-[#475569] dark:text-[#94A3B8] hover:bg-[#F1F5F9] dark:hover:bg-[#1B2530]'
                      }`}
                    >
                      {name}
                    </button>
                  );
                })}
              </div>
            </fieldset>
            <div className="space-y-1">
              <label htmlFor="plan-until" className={LABEL_CLASS}>
                Until (optional)
              </label>
              <input
                id="plan-until"
                type="date"
                min={date}
                value={until}
                onChange={(ev) => setUntil(ev.target.value)}
                className={INPUT_CLASS}
              />
            </div>
            {summary && (
              <p className="text-sm text-[#475569] dark:text-[#94A3B8]" aria-live="polite" data-testid="plan-summary">
                {summary}
              </p>
            )}
          </div>
        )}

        <div className="space-y-1">
          <label htmlFor="plan-note" className={LABEL_CLASS}>
            Note (optional)
          </label>
          <textarea
            id="plan-note"
            rows={2}
            maxLength={MAX_PLAN_NOTE_LENGTH}
            value={note}
            onChange={(ev) => setNote(ev.target.value)}
            placeholder="Such as easy pace, or 6 × 400 m"
            className={INPUT_CLASS}
          />
        </div>

        {error && (
          <p role="alert" className="text-sm text-red-700 dark:text-red-300">
            {error}
          </p>
        )}
        <p className={HINT_CLASS}>Only you can see your plans. They stay on this device.</p>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[#CBD5E1] dark:border-[#25313D] px-4 py-2 text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-[#0F766E] px-4 py-2 text-sm font-semibold text-white hover:bg-[#115E59] disabled:opacity-60"
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}
