import { describe, expect, it } from 'vitest';
import {
  addDays,
  applyPlannedWorkoutChange,
  describeRepeat,
  firstDate,
  InvalidPlannedWorkoutError,
  isDateKey,
  markDate,
  MAX_PLANNED_WORKOUTS,
  nextOccurrences,
  occurrencesBetween,
  removeFromDate,
  replaceFromDate,
  resolveOccurrences,
  toDateKey,
  validatePlannedWorkout,
  weekdayOf,
} from '../../../src/domain/plannedWorkouts';
import {
  asActionHash,
  type ActivityEntry,
  type HolochainRecord,
  type PlannedWorkout,
} from '../../../src/domain/types';

const plan = (over: Partial<PlannedWorkout> = {}): PlannedWorkout => ({
  id: 'p1',
  activityType: 'running',
  date: '2027-01-05', // a Tuesday
  ...over,
});
const tueThu = (over: Partial<PlannedWorkout> = {}) => plan({ repeat: { everyWeeks: 1, weekdays: [1, 3] }, ...over });
const dates = (plans: PlannedWorkout[], from: string, to: string) => occurrencesBetween(plans, from, to).map((o) => o.date);

let n = 0;
function activity(startedAt: Date, over: Partial<ActivityEntry> = {}): HolochainRecord<ActivityEntry> {
  const hash = asActionHash(`activity-${(n += 1)}`);
  return {
    meta: { originalActionHash: hash, actionHash: hash } as HolochainRecord<ActivityEntry>['meta'],
    entry: {
      activityType: 'running',
      startedAt: startedAt.getTime(),
      distanceMetres: 10_000,
      movingTimeSec: 3_000,
      ...over,
    } as ActivityEntry,
  };
}

describe('dates', () => {
  it('handles weekdays, month ends and invalid dates', () => {
    expect(weekdayOf('2027-01-04')).toBe(0);
    expect(weekdayOf('2027-01-10')).toBe(6);
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(toDateKey(new Date(2027, 0, 5, 23, 59).getTime())).toBe('2027-01-05');
    expect(isDateKey('2027-02-29')).toBe(false);
    expect(isDateKey('2027-13-01')).toBe(false);
    expect(isDateKey(20270105)).toBe(false);
  });
});

describe('repeat rules', () => {
  it('a single workout falls on its own date only', () => {
    expect(dates([plan()], '2027-01-01', '2027-12-31')).toEqual(['2027-01-05']);
    expect(dates([plan()], '2027-01-06', '2027-12-31')).toEqual([]);
  });

  it('repeats weekly on several days, bounded by start and end dates', () => {
    const p = tueThu({ repeat: { everyWeeks: 1, weekdays: [1, 3], until: '2027-01-14' } });
    expect(dates([p], '2026-01-01', '2027-12-31')).toEqual(['2027-01-05', '2027-01-07', '2027-01-12', '2027-01-14']);
    expect(dates([p], '2027-01-07', '2027-01-12')).toEqual(['2027-01-07', '2027-01-12']);
  });

  it('counts every second week from the first workout, wherever the range starts', () => {
    // Starts on a Friday, so the first Tuesday is in the following week.
    const p = plan({ date: '2027-01-08', repeat: { everyWeeks: 2, weekdays: [1] } });
    expect(firstDate(p)).toBe('2027-01-12');
    expect(dates([p], '2027-01-01', '2027-02-28')).toEqual(['2027-01-12', '2027-01-26', '2027-02-09', '2027-02-23']);
    expect(dates([p], '2027-01-27', '2027-02-10')).toEqual(['2027-02-09']);
  });

  it('does not drift across daylight-saving changes and years', () => {
    const p = plan({ repeat: { everyWeeks: 1, weekdays: [1] } });
    const all = dates([p], '2027-01-01', '2028-12-31');
    expect(all).toHaveLength(104);
    expect(all.every((d) => weekdayOf(d) === 1)).toBe(true);
  });

  it('lists the next ones in order without skipped dates', () => {
    const one = plan({ id: 'one', date: '2027-01-06' });
    const p = tueThu({ skippedDates: ['2027-01-07'] });
    expect(nextOccurrences([p, one], '2027-01-05', 3).map((o) => [o.plan.id, o.date])).toEqual([
      ['p1', '2027-01-05'],
      ['one', '2027-01-06'],
      ['p1', '2027-01-12'],
    ]);
  });

  it('describes rules in words', () => {
    expect(describeRepeat({ everyWeeks: 1, weekdays: [1] })).toBe('Every week on Tue');
    expect(describeRepeat({ everyWeeks: 2, weekdays: [0, 2, 4], until: '2027-03-01' })).toBe(
      'Every 2 weeks on Mon, Wed and Fri, until 1 Mar 2027',
    );
    expect(describeRepeat({ everyWeeks: 1, weekdays: [0, 1, 2, 3, 4, 5, 6] })).toBe('Every day');
  });
});

describe('changing part of a series', () => {
  it('deleting from a date keeps earlier workouts and their marks', () => {
    const p = tueThu({ doneDates: ['2027-01-05', '2027-01-12'] });
    const [kept] = applyPlannedWorkoutChange([p], removeFromDate(p, '2027-01-12'));
    expect(dates([kept], '2027-01-01', '2027-12-31')).toEqual(['2027-01-05', '2027-01-07']);
    expect(kept.doneDates).toEqual(['2027-01-05']);
    expect(applyPlannedWorkoutChange([p], removeFromDate(p, '2027-01-05'))).toEqual([]);
  });

  it('editing from a date splits the series; editing from the first replaces it', () => {
    const p = tueThu({ skippedDates: ['2027-01-07', '2027-01-14'] });
    const next = plan({ id: 'p2', date: '2027-01-12', distanceMetres: 8_000, repeat: { everyWeeks: 1, weekdays: [3] } });
    const split = applyPlannedWorkoutChange([p], replaceFromDate(p, '2027-01-12', next));
    expect(occurrencesBetween(split, '2027-01-01', '2027-01-21').map((o) => [o.plan.id, o.date])).toEqual([
      ['p1', '2027-01-05'],
      ['p1', '2027-01-07'],
      ['p2', '2027-01-14'],
      ['p2', '2027-01-21'],
    ]);
    expect(split.map((s) => s.skippedDates)).toEqual([['2027-01-07'], ['2027-01-14']]);

    const whole = applyPlannedWorkoutChange([p], replaceFromDate(p, '2027-01-05', { ...next, date: '2027-01-05' }));
    expect(whole).toHaveLength(1);
    expect(whole[0]).toMatchObject({ id: 'p1', distanceMetres: 8_000 });
  });

  it('marks can be set and cleared', () => {
    const p = tueThu();
    const [on] = applyPlannedWorkoutChange([p], markDate(p, 'skippedDates', '2027-01-07', true));
    expect(on.skippedDates).toEqual(['2027-01-07']);
    const [off] = applyPlannedWorkoutChange([on], markDate(on, 'skippedDates', '2027-01-07', false));
    expect(off).toEqual(p);
  });
});

describe('matching recorded activities', () => {
  const day = (h: number) => new Date(2027, 0, 5, h);
  const resolve = (plans: PlannedWorkout[], activities: Array<HolochainRecord<ActivityEntry>>, today = '2027-01-06') =>
    resolveOccurrences(occurrencesBetween(plans, '2027-01-05', '2027-01-05'), activities, today);

  it('is planned until the day has passed, then missed; a hand tick or skip wins over missed', () => {
    expect(resolve([plan()], [], '2027-01-05')[0].status).toBe('planned');
    expect(resolve([plan()], [])[0].status).toBe('missed');
    const [ticked] = resolve([plan({ doneDates: ['2027-01-05'] })], []);
    expect(ticked.status).toBe('done');
    expect(ticked.activity).toBeUndefined();
    expect(resolve([plan({ skippedDates: ['2027-01-05'] })], [activity(day(7))])[0].status).toBe('skipped');
  });

  it('needs the same local day and the same kind of sport', () => {
    expect(resolve([plan()], [activity(day(23))])[0].status).toBe('done');
    expect(resolve([plan()], [activity(new Date(2027, 0, 6, 0, 5))])[0].status).toBe('missed');
    expect(resolve([plan()], [activity(day(7), { activityType: 'swimming' })])[0].status).toBe('missed');
    expect(
      resolve([plan({ activityType: 'road_cycling' })], [activity(day(7), { activityType: 'indoor_cycling' })])[0].status,
    ).toBe('done');
  });

  it('uses each activity once, preferring the exact sport and then the closest target', () => {
    const short = activity(day(7), { distanceMetres: 5_100 });
    const long = activity(day(18), { distanceMetres: 19_000 });
    const result = resolve(
      [plan({ id: 'long', distanceMetres: 20_000 }), plan({ id: 'short', distanceMetres: 5_000 }), plan({ id: 'extra' })],
      [short, long],
    );
    expect(result.map((r) => r.activity)).toEqual([long, short, undefined]);

    const gravel = activity(day(8), { activityType: 'gravel_cycling' });
    const cycling = resolve(
      [plan({ id: 'road', activityType: 'road_cycling' }), plan({ id: 'gravel', activityType: 'gravel_cycling' })],
      [gravel],
    );
    expect(cycling.map((r) => r.activity)).toEqual([undefined, gravel]);
  });
});

describe('validation', () => {
  it('copies known fields only', () => {
    const input = { ...tueThu({ note: '  easy  ', durationSec: 1_800 }), extra: 1 } as PlannedWorkout;
    expect(validatePlannedWorkout(input)).toEqual(tueThu({ note: 'easy', durationSec: 1_800 }));
  });

  it.each([
    { id: '' },
    { date: '2027-02-30' },
    { activityType: 'flying' as never },
    { distanceMetres: 0 },
    { distanceMetres: Number.NaN },
    { durationSec: 0 },
    { note: 'x'.repeat(501) },
    { repeat: { everyWeeks: 1, weekdays: [] } },
    { repeat: { everyWeeks: 0, weekdays: [1] } },
    { repeat: { everyWeeks: 1, weekdays: [7] } },
    { repeat: { everyWeeks: 1, weekdays: [1], until: '2027-01-01' } },
    { repeat: { everyWeeks: 1, weekdays: [3], until: '2027-01-06' } },
    { doneDates: ['nope'] },
  ])('refuses %j', (over) => {
    expect(() => validatePlannedWorkout(plan(over))).toThrow(InvalidPlannedWorkoutError);
  });

  it('caps the number of plans', () => {
    const full = Array.from({ length: MAX_PLANNED_WORKOUTS }, (_, i) => plan({ id: `x${i}` }));
    expect(() => applyPlannedWorkoutChange(full, { put: [plan()] })).toThrow(InvalidPlannedWorkoutError);
  });
});
