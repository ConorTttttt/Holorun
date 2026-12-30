/**
 * Planned workouts: repeat rules, and matching plans against recorded activities.
 *
 * Plans live only in the device-local vault. Whether a plan was done is worked out from the
 * athlete's activities each time rather than stored, so it stays right when an activity is
 * edited or deleted. Only a tick set by hand is stored.
 *
 * Days are local calendar dates (`YYYY-MM-DD`), not instants: a Tuesday run stays on Tuesday
 * across time zones and daylight-saving changes.
 */
import { isCyclingSport } from './analytics';
import {
  ALL_ACTIVITY_TYPES,
  type ActivityEntry,
  type ActivityType,
  type HolochainRecord,
  type PlannedWorkout,
  type PlannedWorkoutChange,
  type WeeklyRepeat,
} from './types';

export const MAX_PLANNED_WORKOUTS = 1_000;
export const MAX_PLAN_NOTE_LENGTH = 500;
export const MAX_PLAN_DISTANCE_METRES = 1_000_000;
export const MAX_PLAN_DURATION_SEC = 48 * 3_600;
export const MAX_REPEAT_WEEKS = 4;
const MAX_MARKED_DATES = 5_000;

export class InvalidPlannedWorkoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidPlannedWorkoutError';
  }
}

// ------------------------------------------------------------------- dates ---

const MS_PER_DAY = 86_400_000;

/** Local calendar date of an instant. */
export function toDateKey(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number, width = 2) => String(n).padStart(width, '0');
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local midnight at the start of a calendar date. */
export function dateKeyToLocalMs(date: string): number {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(year, month - 1, day).getTime();
}

/** Whole days since 1970-01-01, free of time zones. */
function dayNumber(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / MS_PER_DAY;
}

function fromDayNumber(day: number): string {
  return new Date(day * MS_PER_DAY).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  return fromDayNumber(dayNumber(date) + days);
}

/** 0 = Monday … 6 = Sunday. 1970-01-01 was a Thursday. */
function weekdayOfDay(day: number): number {
  return (((day + 3) % 7) + 7) % 7;
}

export function weekdayOf(date: string): number {
  return weekdayOfDay(dayNumber(date));
}

export function isDateKey(value: unknown): value is string {
  if (typeof value !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const day = dayNumber(value);
  return Number.isFinite(day) && fromDayNumber(day) === value;
}

// -------------------------------------------------------------- validation ---

function validateDates(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_MARKED_DATES || !value.every(isDateKey)) {
    throw new InvalidPlannedWorkoutError('This planned workout is damaged.');
  }
  return value.length > 0 ? [...new Set<string>(value)].sort() : undefined;
}

function validateRepeat(repeat: WeeklyRepeat, start: string): WeeklyRepeat {
  const { everyWeeks, weekdays, until } = repeat;
  if (!Number.isInteger(everyWeeks) || everyWeeks < 1 || everyWeeks > MAX_REPEAT_WEEKS) {
    throw new InvalidPlannedWorkoutError(`Repeat every 1 to ${MAX_REPEAT_WEEKS} weeks.`);
  }
  if (
    !Array.isArray(weekdays) ||
    weekdays.length === 0 ||
    !weekdays.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)
  ) {
    throw new InvalidPlannedWorkoutError('Choose at least one day of the week.');
  }
  const clean: WeeklyRepeat = { everyWeeks, weekdays: [...new Set(weekdays)].sort((a, b) => a - b) };
  if (until !== undefined) {
    if (!isDateKey(until)) throw new InvalidPlannedWorkoutError('Choose a valid end date.');
    if (until < start) throw new InvalidPlannedWorkoutError('The end date must be after the start date.');
    clean.until = until;
  }
  return clean;
}

/** Returns a copy holding only known, in-range fields; throws `InvalidPlannedWorkoutError`. */
export function validatePlannedWorkout(input: PlannedWorkout): PlannedWorkout {
  if (typeof input?.id !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(input.id)) {
    throw new InvalidPlannedWorkoutError('This planned workout is damaged.');
  }
  if (!ALL_ACTIVITY_TYPES.includes(input.activityType)) throw new InvalidPlannedWorkoutError('Choose a sport.');
  if (!isDateKey(input.date)) throw new InvalidPlannedWorkoutError('Choose a valid date.');
  const clean: PlannedWorkout = { id: input.id, activityType: input.activityType, date: input.date };

  const { distanceMetres, durationSec, note } = input;
  if (distanceMetres !== undefined) {
    if (!Number.isFinite(distanceMetres) || distanceMetres <= 0 || distanceMetres > MAX_PLAN_DISTANCE_METRES) {
      throw new InvalidPlannedWorkoutError('Distance must be above 0 and at most 1,000 km.');
    }
    clean.distanceMetres = distanceMetres;
  }
  if (durationSec !== undefined) {
    if (!Number.isInteger(durationSec) || durationSec <= 0 || durationSec > MAX_PLAN_DURATION_SEC) {
      throw new InvalidPlannedWorkoutError('Time must be between 1 minute and 48 hours.');
    }
    clean.durationSec = durationSec;
  }
  if (note !== undefined) {
    if (typeof note !== 'string' || note.length > MAX_PLAN_NOTE_LENGTH) {
      throw new InvalidPlannedWorkoutError(`Keep the note under ${MAX_PLAN_NOTE_LENGTH} characters.`);
    }
    if (note.trim()) clean.note = note.trim();
  }
  if (input.repeat !== undefined) {
    clean.repeat = validateRepeat(input.repeat, clean.date);
    if (firstDate(clean) === null) {
      throw new InvalidPlannedWorkoutError('None of the chosen days fall before the end date.');
    }
  }
  const skippedDates = validateDates(input.skippedDates);
  const doneDates = validateDates(input.doneDates);
  if (skippedDates) clean.skippedDates = skippedDates;
  if (doneDates) clean.doneDates = doneDates;
  return clean;
}

/** Applies a change to a stored list. Everything written is validated. */
export function applyPlannedWorkoutChange(
  plans: readonly PlannedWorkout[],
  change: PlannedWorkoutChange,
): PlannedWorkout[] {
  const byId = new Map(plans.map((p) => [p.id, p]));
  for (const id of change.remove ?? []) byId.delete(id);
  for (const plan of change.put ?? []) byId.set(plan.id, validatePlannedWorkout(plan));
  if (byId.size > MAX_PLANNED_WORKOUTS) {
    throw new InvalidPlannedWorkoutError(
      `You can keep up to ${MAX_PLANNED_WORKOUTS.toLocaleString('en-GB')} planned workouts. Delete some old ones first.`,
    );
  }
  return [...byId.values()];
}

// ------------------------------------------------------------- repeat rules ---

/** Every date the plan falls on from `from`, in order, skipped ones included. May be endless. */
function* datesFrom(plan: PlannedWorkout, from: string): Generator<string> {
  const start = dayNumber(plan.date);
  const fromDay = dayNumber(from);
  if (!plan.repeat) {
    if (start >= fromDay) yield plan.date;
    return;
  }
  const { everyWeeks, weekdays, until } = plan.repeat;
  const days = [...weekdays].sort((a, b) => a - b);
  if (days.length === 0) return;
  const last = until === undefined ? dayNumber('2099-12-31') : dayNumber(until);
  // Weeks are counted from the week of the first workout, which can be after the start date.
  let first = start;
  while (!days.includes(weekdayOfDay(first))) first += 1;
  const firstMonday = first - weekdayOfDay(first);
  const period = everyWeeks * 7;
  const skipped = Math.max(0, Math.floor((fromDay - firstMonday) / period));
  for (let monday = firstMonday + skipped * period; monday <= last; monday += period) {
    for (const weekday of days) {
      const day = monday + weekday;
      if (day > last) return;
      if (day >= first && day >= fromDay) yield fromDayNumber(day);
    }
  }
}

/** The first date the plan falls on, or null if its end date comes first. */
export function firstDate(plan: PlannedWorkout): string | null {
  return datesFrom(plan, plan.date).next().value ?? null;
}

export interface PlannedOccurrence {
  plan: PlannedWorkout;
  date: string;
}

const byDate = (a: PlannedOccurrence, b: PlannedOccurrence) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

/** Every occurrence from `from` to `to`, both included, skipped ones too. */
export function occurrencesBetween(
  plans: readonly PlannedWorkout[],
  from: string,
  to: string,
): PlannedOccurrence[] {
  const result: PlannedOccurrence[] = [];
  for (const plan of plans) {
    for (const date of datesFrom(plan, from)) {
      if (date > to) break;
      result.push({ plan, date });
    }
  }
  return result.sort(byDate);
}

/** The next `limit` occurrences from `from`, without skipped ones. */
export function nextOccurrences(
  plans: readonly PlannedWorkout[],
  from: string,
  limit: number,
): PlannedOccurrence[] {
  const result: PlannedOccurrence[] = [];
  for (const plan of plans) {
    const skipped = new Set(plan.skippedDates);
    let found = 0;
    for (const date of datesFrom(plan, from)) {
      if (found >= limit) break;
      if (skipped.has(date)) continue;
      result.push({ plan, date });
      found += 1;
    }
  }
  return result.sort(byDate).slice(0, limit);
}

// ------------------------------------------------------------------ edits ---

function withDates(plan: PlannedWorkout, keep: (date: string) => boolean): PlannedWorkout {
  const { skippedDates, doneDates, ...rest } = plan;
  const skipped = skippedDates?.filter(keep) ?? [];
  const done = doneDates?.filter(keep) ?? [];
  return {
    ...rest,
    ...(skipped.length > 0 ? { skippedDates: skipped } : {}),
    ...(done.length > 0 ? { doneDates: done } : {}),
  };
}

/** Removes the occurrence on `date` and every later one; earlier ones stay in the calendar. */
export function removeFromDate(plan: PlannedWorkout, date: string): PlannedWorkoutChange {
  const first = firstDate(plan);
  if (!plan.repeat || first === null || date <= first) return { remove: [plan.id] };
  const ended = { ...plan, repeat: { ...plan.repeat, until: addDays(date, -1) } };
  return { put: [withDates(ended, (d) => d < date)] };
}

/**
 * Replaces the occurrence on `date` and every later one with `next`. Earlier occurrences keep
 * the old plan, so an edit never rewrites training that is already in the past.
 */
export function replaceFromDate(plan: PlannedWorkout, date: string, next: PlannedWorkout): PlannedWorkoutChange {
  const removal = removeFromDate(plan, date);
  const marked = withDates({ ...next, skippedDates: plan.skippedDates, doneDates: plan.doneDates }, (d) => d >= date);
  // Same plan throughout: keep its identity.
  if (removal.remove) return { put: [{ ...marked, id: plan.id }] };
  return { put: [...(removal.put ?? []), marked] };
}

/** Adds or clears a hand-set mark on one date. */
export function markDate(
  plan: PlannedWorkout,
  key: 'skippedDates' | 'doneDates',
  date: string,
  on: boolean,
): PlannedWorkoutChange {
  const dates = new Set(plan[key]);
  if (on) dates.add(date);
  else dates.delete(date);
  return { put: [{ ...plan, [key]: [...dates] }] };
}

// --------------------------------------------------------------- matching ---

export type PlannedStatus = 'planned' | 'done' | 'missed' | 'skipped';

export interface ResolvedOccurrence extends PlannedOccurrence {
  status: PlannedStatus;
  /** The recorded activity that completed it; absent when it was ticked by hand. */
  activity?: HolochainRecord<ActivityEntry>;
}

/** Sports close enough that one can stand in for another, such as an indoor ride. */
function sportFamily(type: ActivityType): string {
  if (isCyclingSport(type)) return 'cycling';
  return type === 'walking' || type === 'hiking' ? 'foot' : type;
}

/** How far an activity is from the target, as a ratio; 0 without a target. */
function targetGap(plan: PlannedWorkout, entry: ActivityEntry): number {
  if (plan.distanceMetres) return Math.abs(entry.distanceMetres - plan.distanceMetres) / plan.distanceMetres;
  if (plan.durationSec) return Math.abs(entry.movingTimeSec - plan.durationSec) / plan.durationSec;
  return 0;
}

/**
 * Works out what happened to each occurrence. An activity completes at most one plan, on the
 * same local day and in the same kind of sport. The exact sport is preferred, then the activity
 * closest to the target. The target itself does not have to be reached.
 */
export function resolveOccurrences(
  occurrences: readonly PlannedOccurrence[],
  activities: ReadonlyArray<HolochainRecord<ActivityEntry>>,
  today: string,
): ResolvedOccurrence[] {
  const days = new Set(occurrences.map((o) => o.date));
  const available = new Map<string, Array<HolochainRecord<ActivityEntry>>>();
  for (const activity of activities) {
    const date = toDateKey(activity.entry.startedAt);
    if (!days.has(date)) continue;
    available.set(date, [...(available.get(date) ?? []), activity]);
  }

  const matched = new Map<PlannedOccurrence, HolochainRecord<ActivityEntry>>();
  for (const exact of [true, false]) {
    for (const occurrence of occurrences) {
      const { plan, date } = occurrence;
      if (matched.has(occurrence) || plan.skippedDates?.includes(date)) continue;
      const pool = available.get(date) ?? [];
      const candidates = pool.filter((a) =>
        exact
          ? a.entry.activityType === plan.activityType
          : sportFamily(a.entry.activityType) === sportFamily(plan.activityType),
      );
      if (candidates.length === 0) continue;
      const best = candidates.reduce((a, b) => (targetGap(plan, b.entry) < targetGap(plan, a.entry) ? b : a));
      matched.set(occurrence, best);
      pool.splice(pool.indexOf(best), 1);
    }
  }

  return occurrences.map((occurrence) => {
    const { plan, date } = occurrence;
    if (plan.skippedDates?.includes(date)) return { ...occurrence, status: 'skipped' };
    const activity = matched.get(occurrence);
    if (activity) return { ...occurrence, status: 'done', activity };
    if (plan.doneDates?.includes(date)) return { ...occurrence, status: 'done' };
    return { ...occurrence, status: date < today ? 'missed' : 'planned' };
  });
}

// ---------------------------------------------------------------- wording ---

export const WEEKDAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

/** For example "Every week on Tue and Thu, until 1 Mar 2027". */
export function describeRepeat(repeat: WeeklyRepeat): string {
  const { everyWeeks, weekdays, until } = repeat;
  const names = weekdays.map((d) => WEEKDAY_NAMES[d]);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
  const often = everyWeeks === 1 ? 'Every week' : `Every ${everyWeeks} weeks`;
  const base = weekdays.length === 7 && everyWeeks === 1 ? 'Every day' : `${often} on ${list}`;
  if (!until) return base;
  const end = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  return `${base}, until ${end.format(new Date(dateKeyToLocalMs(until)))}`;
}
