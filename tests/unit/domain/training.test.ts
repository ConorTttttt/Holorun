import { describe, expect, it } from 'vitest';
import {
  buildCalendarWeeks,
  computeActivityLoad,
  computeTrainingLoadSeries,
  computeZoneTimes,
  digestTelemetry,
  HEART_RATE_ZONES,
  InvalidTrainingSettingsError,
  POWER_ZONES,
  startOfLocalDay,
  validateTrainingSettings,
} from '../../../src/domain/training';
import { asActionHash, asAgentPubKey, type ActivityEntry, type GPSPoint, type HolochainRecord } from '../../../src/domain/types';

const T0 = new Date(2026, 5, 10, 8).getTime();

function track(seconds: number, sample: (i: number) => Partial<GPSPoint>, stepSec = 1): GPSPoint[] {
  return Array.from({ length: Math.floor(seconds / stepSec) + 1 }, (_, i) => ({
    lat: 0, lng: 0, time: T0 + i * stepSec * 1000, ...sample(i),
  }));
}

function entry(over: Partial<ActivityEntry> = {}): ActivityEntry {
  return {
    title: 't', description: '', activityType: 'road_cycling', startedAt: T0, distanceMetres: 1000,
    movingTimeSec: 3600, elapsedTimeSec: 3600, elevationGainMetres: 0, avgSpeedMps: 1, maxSpeedMps: 1,
    visibility: 'private', syncState: 'local_private', ...over,
  };
}

function record(id: string, startedAt: number): HolochainRecord<ActivityEntry> {
  const hash = asActionHash(id);
  return {
    meta: { originalActionHash: hash, actionHash: hash, entryHash: id as never, author: asAgentPubKey('me'), createdAt: 1 },
    entry: entry({ startedAt }),
  };
}

describe('digestTelemetry', () => {
  it('counts a pause as one sampling interval, not as training time', () => {
    const points = track(60, () => ({ hr: 150 }));
    const resumed = points.map((p) => ({ ...p, time: p.time + 3_600_000 }));
    expect(digestTelemetry([...points, ...resumed]).recordedSec).toBe(121);
  });

  it('ignores 0 bpm dropouts but keeps 0 W coasting', () => {
    const d = digestTelemetry(track(100, (i) => ({ hr: i < 50 ? 0 : 140, power: i < 50 ? 0 : 200 })));
    expect([...d.hrSeconds]).toEqual([[140, 50]]);
    expect(d.powerSeconds.get(0)).toBe(50);
  });

  it('normalised power equals steady power and exceeds the mean when power varies', () => {
    expect(digestTelemetry(track(600, () => ({ power: 200 }))).normalisedPowerWatts).toBeCloseTo(200, 6);
    // Sparse samples (30 s apart) must give the same answer.
    expect(digestTelemetry(track(600, () => ({ power: 200 }), 30)).normalisedPowerWatts).toBeCloseTo(200, 6);
    const varied = digestTelemetry(track(1200, (i) => ({ power: Math.floor(i / 120) % 2 ? 300 : 100 })));
    expect(varied.normalisedPowerWatts).toBeGreaterThan(220);
  });

  it('handles empty, single-point and non-increasing tracks', () => {
    for (const points of [[], track(0, () => ({ hr: 150 })), track(5, () => ({ hr: 150, time: T0 }))]) {
      expect(digestTelemetry(points).recordedSec).toBe(0);
    }
  });
});

describe('computeZoneTimes', () => {
  it('assigns boundary values to the higher zone and sums to the whole', () => {
    const zones = computeZoneTimes([new Map([[132, 10], [133, 30], [190, 60]])], HEART_RATE_ZONES, 190);
    expect(zones?.map((z) => z.seconds)).toEqual([0, 10, 30, 0, 60]);
    expect(zones?.[1]).toMatchObject({ min: 114, max: 132, share: 0.1 });
    expect(zones?.[4].max).toBeUndefined();
  });

  it('covers every power level without gaps, and returns null without data', () => {
    const zones = computeZoneTimes([new Map([[0, 1], [250, 1], [900, 1]])], POWER_ZONES, 250);
    expect(zones?.map((z) => z.seconds)).toEqual([1, 0, 0, 1, 0, 0, 1]);
    zones?.slice(1).forEach((z, i) => expect(z.min).toBe((zones[i].max ?? NaN) + 1));
    expect(computeZoneTimes([new Map()], POWER_ZONES, 250)).toBeNull();
  });
});

describe('computeActivityLoad', () => {
  const settings = { maxHeartRateBpm: 190, restingHeartRateBpm: 50, thresholdPowerWatts: 250 };

  it('scores one hour at threshold as 100 from either sensor', () => {
    const power = computeActivityLoad(entry(), digestTelemetry(track(3600, () => ({ power: 250 }))), settings);
    expect(power).toMatchObject({ source: 'power', fromAverage: false });
    expect(power?.points).toBeCloseTo(100, 6);
    // 85% of a 140 bpm reserve above 50 bpm = 169 bpm.
    const hr = computeActivityLoad(entry(), digestTelemetry(track(3600, () => ({ hr: 169 }))), settings);
    expect(hr?.source).toBe('heart_rate');
    expect(hr?.points).toBeCloseTo(100, 6);
  });

  it('never scores running power against cycling threshold power', () => {
    const digest = digestTelemetry(track(3600, () => ({ power: 250, hr: 169 })));
    expect(computeActivityLoad(entry({ activityType: 'running' }), digest, settings)?.source).toBe('heart_rate');
    expect(computeActivityLoad(entry({ activityType: 'running' }), digest, { thresholdPowerWatts: 250 })).toBeNull();
  });

  it('skips a power meter that covered little of the ride', () => {
    const digest = digestTelemetry(track(3600, (i) => ({ hr: 150, power: i < 600 ? 250 : undefined })));
    expect(computeActivityLoad(entry(), digest, settings)?.source).toBe('heart_rate');
  });

  it('falls back to averages, then to null', () => {
    const averaged = computeActivityLoad(entry({ avgHeartRateBpm: 169 }), undefined, settings);
    expect(averaged).toMatchObject({ source: 'heart_rate', fromAverage: true });
    expect(averaged?.points).toBeCloseTo(100, 6);
    expect(computeActivityLoad(entry(), undefined, settings)).toBeNull();
    expect(computeActivityLoad(entry({ avgHeartRateBpm: 169, avgPowerWatts: 250 }), undefined, {})).toBeNull();
  });
});

describe('computeTrainingLoadSeries', () => {
  it('has one row per day to today, merges same-day load and ignores future activities', () => {
    const now = new Date(2026, 5, 20, 12).getTime();
    const series = computeTrainingLoadSeries(
      [{ startedAt: T0, points: 40 }, { startedAt: T0 + 3_600_000, points: 44 }, { startedAt: now + 5 * 86_400_000, points: 500 }],
      now,
    );
    expect(series).toHaveLength(11);
    expect(series[0]).toMatchObject({ load: 84, fitness: 2, fatigue: 12, form: 0 });
    expect(series[1].form).toBe(-10);
    expect(series.at(-1)?.dayStartMs).toBe(startOfLocalDay(now));
    expect(series.slice(1).every((d) => d.load === 0)).toBe(true);
  });

  it('settles at the daily load for steady training, and is empty without data', () => {
    const now = new Date(2026, 11, 1, 12).getTime();
    const scored = Array.from({ length: 330 }, (_, i) => ({ startedAt: startOfLocalDay(now, -i) + 1000, points: 60 }));
    const last = computeTrainingLoadSeries(scored, now).at(-1);
    expect(last?.fitness).toBeCloseTo(60, 0);
    expect(last?.fatigue).toBeCloseTo(60, 5);
    expect(last?.form).toBeCloseTo(0, 0);
    expect(computeTrainingLoadSeries([], now)).toEqual([]);
  });
});

describe('buildCalendarWeeks', () => {
  it('builds Monday-first weeks and places activities on their local day', () => {
    // June 2026 starts on a Monday; August 2026 starts on a Saturday and needs six weeks.
    const june = buildCalendarWeeks([record('late', new Date(2026, 5, 30, 23, 59).getTime())], 2026, 5);
    expect(june).toHaveLength(5);
    expect(new Date(june[0][0].dayStartMs).getDate()).toBe(1);
    expect(june[4][1].activities.map((r) => r.meta.originalActionHash)).toEqual(['late']);
    const august = buildCalendarWeeks([], 2026, 7);
    expect(august).toHaveLength(6);
    expect(august[0].filter((d) => d.inMonth)).toHaveLength(2);
  });

  it('keeps every day at local midnight across clock changes', () => {
    for (const month of [2, 9, 10]) {
      const days = buildCalendarWeeks([], 2026, month).flat();
      expect(new Set(days.map((d) => d.dayStartMs)).size).toBe(days.length);
      expect(days.every((d) => d.dayStartMs === startOfLocalDay(d.dayStartMs))).toBe(true);
    }
  });
});

describe('validateTrainingSettings', () => {
  it('accepts valid and empty settings and drops unknown fields', () => {
    expect(validateTrainingSettings({})).toEqual({});
    expect(validateTrainingSettings({ maxHeartRateBpm: 190, extra: 1 } as never)).toEqual({ maxHeartRateBpm: 190 });
  });

  it.each([{ maxHeartRateBpm: 90 }, { maxHeartRateBpm: 180.5 }, { thresholdPowerWatts: Number.NaN }, { maxHeartRateBpm: 110, restingHeartRateBpm: 100 }])(
    'rejects %o', (bad) => {
      expect(() => validateTrainingSettings(bad)).toThrow(InvalidTrainingSettingsError);
    },
  );
});
