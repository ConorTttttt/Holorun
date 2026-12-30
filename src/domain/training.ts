/**
 * Training analytics: heart-rate/power zones, training load and the calendar grid.
 *
 * Everything here is computed on this device from the Personal Data Vault. Neither the
 * settings nor any result is part of an entry, link, signal or zome payload.
 *
 * Load is on one scale for both sensors: 100 points = one hour at threshold.
 * - Power (cycling only): hours x (normalised power / threshold power)^2 x 100.
 * - Heart rate: Banister's exponential TRIMP, divided by the TRIMP of one hour at an
 *   assumed threshold of 85% of heart-rate reserve.
 */
import { isCyclingSport } from './analytics';
import type { ActivityEntry, GPSPoint, HolochainRecord, TrainingSettings } from './types';

// ---------------------------------------------------------------- settings ---

export const TRAINING_SETTING_LIMITS = {
  maxHeartRateBpm: { min: 100, max: 240 },
  restingHeartRateBpm: { min: 25, max: 110 },
  thresholdPowerWatts: { min: 40, max: 700 },
} as const satisfies Record<keyof TrainingSettings, { min: number; max: number }>;

export const DEFAULT_RESTING_HEART_RATE_BPM = 60;
const MIN_HEART_RATE_RESERVE_BPM = 30;

export class InvalidTrainingSettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidTrainingSettingsError';
  }
}

/** Returns a copy holding only known, in-range whole numbers; throws otherwise. */
export function validateTrainingSettings(input: TrainingSettings): TrainingSettings {
  const clean: TrainingSettings = {};
  const labels: Record<keyof TrainingSettings, string> = {
    maxHeartRateBpm: 'Maximum heart rate',
    restingHeartRateBpm: 'Resting heart rate',
    thresholdPowerWatts: 'Threshold power',
  };
  for (const key of Object.keys(TRAINING_SETTING_LIMITS) as Array<keyof TrainingSettings>) {
    const value = input[key];
    if (value === undefined) continue;
    const { min, max } = TRAINING_SETTING_LIMITS[key];
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new InvalidTrainingSettingsError(`${labels[key]} must be a whole number from ${min} to ${max}.`);
    }
    clean[key] = value;
  }
  if (
    clean.maxHeartRateBpm !== undefined &&
    clean.maxHeartRateBpm - restingHeartRate(clean) < MIN_HEART_RATE_RESERVE_BPM
  ) {
    throw new InvalidTrainingSettingsError(
      `Maximum heart rate must be at least ${MIN_HEART_RATE_RESERVE_BPM} bpm above resting heart rate.`,
    );
  }
  return clean;
}

function restingHeartRate(settings: TrainingSettings): number {
  return settings.restingHeartRateBpm ?? DEFAULT_RESTING_HEART_RATE_BPM;
}

// --------------------------------------------------------- telemetry digest ---

/** Settings-independent digest of one raw track. Holds no positions or timestamps. */
export interface SensorDigest {
  /** Seconds spent at each heart rate (bpm -> seconds). */
  hrSeconds: Map<number, number>;
  /** Seconds spent at each power (watts -> seconds). Coasting (0 W) is included. */
  powerSeconds: Map<number, number>;
  normalisedPowerWatts?: number;
  recordedSec: number;
}

const NORMALISED_POWER_WINDOW_SEC = 30;
const MAX_TRACK_SEC = 7 * 86_400;

function sumSeconds(histogram: ReadonlyMap<number, number>): number {
  let total = 0;
  for (const sec of histogram.values()) total += sec;
  return total;
}

/**
 * Each sample stands for the time until the next one. A gap much longer than the track's
 * usual sampling interval is a pause, so it only counts for one usual interval.
 */
export function digestTelemetry(points: readonly GPSPoint[]): SensorDigest {
  const hrSeconds = new Map<number, number>();
  const powerSeconds = new Map<number, number>();
  const gaps: number[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const sec = (points[i].time - points[i - 1].time) / 1000;
    if (Number.isFinite(sec) && sec > 0) gaps.push(sec);
  }
  if (gaps.length === 0) return { hrSeconds, powerSeconds, recordedSec: 0 };
  const typicalSec = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
  const pauseSec = Math.max(10, typicalSec * 5);

  let recordedSec = 0;
  const powerRuns: Array<{ watts: number; sec: number }> = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const rawSec = (points[i + 1].time - points[i].time) / 1000;
    if (!Number.isFinite(rawSec) || rawSec <= 0) continue;
    const sec = rawSec > pauseSec ? typicalSec : rawSec;
    if (recordedSec + sec > MAX_TRACK_SEC) break;
    recordedSec += sec;
    const { hr, power } = points[i];
    // 0 bpm is a sensor dropout; 0 W is genuine coasting.
    if (hr !== undefined && Number.isFinite(hr) && hr > 0) {
      const bpm = Math.round(hr);
      hrSeconds.set(bpm, (hrSeconds.get(bpm) ?? 0) + sec);
    }
    if (power !== undefined && Number.isFinite(power) && power >= 0) {
      const watts = Math.round(power);
      powerSeconds.set(watts, (powerSeconds.get(watts) ?? 0) + sec);
      powerRuns.push({ watts, sec });
    }
  }
  return { hrSeconds, powerSeconds, normalisedPowerWatts: normalisedPower(powerRuns), recordedSec };
}

/** Fourth-power mean of the 30-second rolling average, on a 1 Hz resample. */
function normalisedPower(runs: ReadonlyArray<{ watts: number; sec: number }>): number | undefined {
  const window = new Float64Array(NORMALISED_POWER_WINDOW_SEC);
  let rolling = 0;
  let tick = 0;
  let clock = 0;
  let fourthSum = 0;
  let windows = 0;
  let plainSum = 0;
  for (const { watts, sec } of runs) {
    clock += sec;
    while (tick < Math.round(clock)) {
      const slot = tick % NORMALISED_POWER_WINDOW_SEC;
      rolling += watts - window[slot];
      window[slot] = watts;
      plainSum += watts;
      tick += 1;
      if (tick >= NORMALISED_POWER_WINDOW_SEC) {
        fourthSum += (rolling / NORMALISED_POWER_WINDOW_SEC) ** 4;
        windows += 1;
      }
    }
  }
  if (tick === 0) return undefined;
  return windows > 0 ? (fourthSum / windows) ** 0.25 : plainSum / tick;
}

// ------------------------------------------------------------------- zones ---

export interface ZoneDefinition {
  id: string;
  name: string;
  /** Lower bound as a fraction of max heart rate or threshold power. */
  from: number;
}

/** Share of maximum heart rate. */
export const HEART_RATE_ZONES: readonly ZoneDefinition[] = [
  { id: 'Z1', name: 'Recovery', from: 0 },
  { id: 'Z2', name: 'Endurance', from: 0.6 },
  { id: 'Z3', name: 'Tempo', from: 0.7 },
  { id: 'Z4', name: 'Threshold', from: 0.8 },
  { id: 'Z5', name: 'Maximum', from: 0.9 },
];

/** Share of threshold power (Coggan's seven levels). */
export const POWER_ZONES: readonly ZoneDefinition[] = [
  { id: 'Z1', name: 'Recovery', from: 0 },
  { id: 'Z2', name: 'Endurance', from: 0.56 },
  { id: 'Z3', name: 'Tempo', from: 0.76 },
  { id: 'Z4', name: 'Threshold', from: 0.91 },
  { id: 'Z5', name: 'VO2 max', from: 1.06 },
  { id: 'Z6', name: 'Anaerobic', from: 1.21 },
  { id: 'Z7', name: 'Sprint', from: 1.51 },
];

export interface ZoneTime {
  id: string;
  name: string;
  /** First whole bpm/watt in the zone. */
  min: number;
  /** Last whole bpm/watt in the zone; undefined for the open-ended top zone. */
  max?: number;
  seconds: number;
  /** 0..1 of the total time in all zones. */
  share: number;
}

/** Time per zone, or null when the histograms hold no data. */
export function computeZoneTimes(
  histograms: Iterable<ReadonlyMap<number, number>>,
  zones: readonly ZoneDefinition[],
  reference: number,
): ZoneTime[] | null {
  // Rounding guards against 0.7 * 190 = 132.99999999999997.
  const mins = zones.map((z) => Math.ceil(Number((z.from * reference).toFixed(6))));
  const seconds = zones.map(() => 0);
  let total = 0;
  for (const histogram of histograms) {
    for (const [value, sec] of histogram) {
      let idx = mins.length - 1;
      while (idx > 0 && value < mins[idx]) idx -= 1;
      seconds[idx] += sec;
      total += sec;
    }
  }
  if (total <= 0) return null;
  return zones.map((z, i) => ({
    id: z.id,
    name: z.name,
    min: mins[i],
    max: i + 1 < mins.length ? mins[i + 1] - 1 : undefined,
    seconds: seconds[i],
    share: seconds[i] / total,
  }));
}

// -------------------------------------------------------------------- load ---

const TRIMP_EXPONENT = 1.92;
const THRESHOLD_HEART_RATE_RESERVE = 0.85;
/** A sensor must cover this much of the recording to represent the whole activity. */
const MIN_SENSOR_COVERAGE = 0.5;

export interface ActivityLoad {
  points: number;
  source: 'power' | 'heart_rate';
  /** True when only the activity's average was available, not the recorded samples. */
  fromAverage: boolean;
}

function trimp(minutes: number, reserve: number): number {
  const r = Math.min(1, Math.max(0, reserve));
  return minutes * r * Math.exp(TRIMP_EXPONENT * r);
}

/** Load for one activity, or null when its data or the settings do not allow one. */
export function computeActivityLoad(
  entry: ActivityEntry,
  digest: SensorDigest | undefined,
  settings: TrainingSettings,
): ActivityLoad | null {
  const covered = (histogram: ReadonlyMap<number, number>): number => {
    const sec = sumSeconds(histogram);
    return digest && sec > 0 && sec >= digest.recordedSec * MIN_SENSOR_COVERAGE ? sec : 0;
  };
  // Threshold power is a cycling figure, so running power is never scored against it.
  const ftp = isCyclingSport(entry.activityType) ? settings.thresholdPowerWatts : undefined;
  const maxHr = settings.maxHeartRateBpm;
  const restHr = restingHeartRate(settings);
  const thresholdHour = trimp(60, THRESHOLD_HEART_RATE_RESERVE);
  const powerPoints = (sec: number, watts: number, threshold: number) =>
    (sec / 3600) * (watts / threshold) ** 2 * 100;

  if (ftp && digest?.normalisedPowerWatts !== undefined) {
    const sec = covered(digest.powerSeconds);
    if (sec > 0) {
      return { points: powerPoints(sec, digest.normalisedPowerWatts, ftp), source: 'power', fromAverage: false };
    }
  }
  if (maxHr && digest && covered(digest.hrSeconds) > 0) {
    let total = 0;
    for (const [bpm, sec] of digest.hrSeconds) {
      total += trimp(sec / 60, (bpm - restHr) / (maxHr - restHr));
    }
    return { points: (total / thresholdHour) * 100, source: 'heart_rate', fromAverage: false };
  }
  if (entry.movingTimeSec > 0) {
    if (ftp && entry.avgPowerWatts) {
      return {
        points: powerPoints(entry.movingTimeSec, entry.avgPowerWatts, ftp),
        source: 'power',
        fromAverage: true,
      };
    }
    if (maxHr && entry.avgHeartRateBpm) {
      const total = trimp(entry.movingTimeSec / 60, (entry.avgHeartRateBpm - restHr) / (maxHr - restHr));
      return { points: (total / thresholdHour) * 100, source: 'heart_rate', fromAverage: true };
    }
  }
  return null;
}

export const FITNESS_DAYS = 42;
export const FATIGUE_DAYS = 7;

export interface TrainingLoadDay {
  dayStartMs: number;
  load: number;
  /** 42-day exponentially weighted average load (CTL). */
  fitness: number;
  /** 7-day exponentially weighted average load (ATL). */
  fatigue: number;
  /** Yesterday's fitness minus yesterday's fatigue (TSB). */
  form: number;
}

/** Local midnight `days` after the given instant's local day (daylight-saving safe). */
export function startOfLocalDay(ms: number, days = 0): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
}

/**
 * One row per local day from the first scored activity to today, both averages starting at 0.
 * Until about FITNESS_DAYS of history exist, fitness therefore reads low.
 */
export function computeTrainingLoadSeries(
  scored: ReadonlyArray<{ startedAt: number; points: number }>,
  nowMs: number = Date.now(),
): TrainingLoadDay[] {
  const today = startOfLocalDay(nowMs);
  const byDay = new Map<number, number>();
  let first = Infinity;
  for (const { startedAt, points } of scored) {
    if (!Number.isFinite(startedAt) || startedAt <= 0) continue;
    const day = startOfLocalDay(startedAt);
    if (day > today) continue;
    byDay.set(day, (byDay.get(day) ?? 0) + points);
    if (day < first) first = day;
  }
  const series: TrainingLoadDay[] = [];
  let fitness = 0;
  let fatigue = 0;
  for (let day = first; day <= today; day = startOfLocalDay(day, 1)) {
    const load = byDay.get(day) ?? 0;
    const form = fitness - fatigue;
    fitness += (load - fitness) / FITNESS_DAYS;
    fatigue += (load - fatigue) / FATIGUE_DAYS;
    series.push({ dayStartMs: day, load, fitness, fatigue, form });
  }
  return series;
}

// ---------------------------------------------------------------- calendar ---

export interface CalendarDay {
  dayStartMs: number;
  inMonth: boolean;
  activities: Array<HolochainRecord<ActivityEntry>>;
}

/** Monday-first weeks covering the given month (`month` is 0-based, local time). */
export function buildCalendarWeeks(
  records: ReadonlyArray<HolochainRecord<ActivityEntry>>,
  year: number,
  month: number,
): CalendarDay[][] {
  const byDay = new Map<number, Array<HolochainRecord<ActivityEntry>>>();
  for (const record of records) {
    const day = startOfLocalDay(record.entry.startedAt);
    const list = byDay.get(day);
    if (list) list.push(record);
    else byDay.set(day, [record]);
  }
  for (const list of byDay.values()) list.sort((a, b) => a.entry.startedAt - b.entry.startedAt);

  const leading = (new Date(year, month, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const weekCount = Math.ceil((leading + daysInMonth) / 7);
  return Array.from({ length: weekCount }, (_week, w) =>
    Array.from({ length: 7 }, (_day, d) => {
      const date = new Date(year, month, 1 - leading + w * 7 + d);
      const dayStartMs = date.getTime();
      return { dayStartMs, inMonth: date.getMonth() === month, activities: byDay.get(dayStartMs) ?? [] };
    }),
  );
}
