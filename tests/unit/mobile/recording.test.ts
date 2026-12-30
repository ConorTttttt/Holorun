import { describe, expect, it } from 'vitest';
import { ImportError } from '../../../src/domain/importers/common';
import type { RecordedPoint } from '../../../src/mobile/native';
import { liveStats, recordingToActivity, splitSegments } from '../../../src/mobile/recording';

const START = Date.UTC(2026, 5, 1, 9, 0, 0);
/** About 3 m/s due north, one point a second. */
const leg = (segment: number, fromSec: number, count: number, lat0: number): RecordedPoint[] =>
  Array.from({ length: count }, (_, i) => ({
    time: START + (fromSec + i) * 1000,
    lat: lat0 + (i * 3) / 111_195,
    lng: 0.1,
    ele: 100,
    segment,
  }));

describe('phone recordings', () => {
  // 100 s running, a 10 minute pause spent moving 1 km away, then 100 s more.
  const points = [...leg(0, 0, 101, 51), ...leg(1, 700, 101, 51.012)];

  it('does not count distance or time across a pause', () => {
    const parsed = recordingToActivity(points, { startedAt: START, recordedMs: 200_000 }, 'running', 'Running');
    expect(parsed.distanceMetres).toBeGreaterThan(590);
    expect(parsed.distanceMetres).toBeLessThan(610);
    expect(parsed.movingTimeSec).toBe(200);
    expect(parsed.elapsedTimeSec).toBe(800);
    expect(liveStats(splitSegments(points)).distanceMetres).toBeCloseTo(600, -1);
  });

  it('keeps the raw track, and names neither the phone nor invented sensors', () => {
    const parsed = recordingToActivity(points, { startedAt: START, recordedMs: 200_000 }, 'running', 'Running');
    expect(parsed.rawGpsTrack).toHaveLength(202);
    expect(parsed.rawGpsTrack[0]).not.toHaveProperty('segment');
    expect(parsed.sourceDevice).toBe('TrailMesh phone app');
    expect(parsed.avgHeartRateBpm).toBeUndefined();
    expect(parsed.originalFileFormat).toBe('Recorded');
  });

  it('saves a recording without GPS as time only', () => {
    const parsed = recordingToActivity([], { startedAt: START, recordedMs: 60_000 }, 'walking', 'Walking');
    expect(parsed).toMatchObject({ distanceMetres: 0, movingTimeSec: 60, startedAt: START, rawGpsTrack: [] });
  });

  it('refuses a recording with no duration', () => {
    expect(() => recordingToActivity([], { startedAt: START, recordedMs: 0 }, 'running', 'Running')).toThrow(ImportError);
  });
});
