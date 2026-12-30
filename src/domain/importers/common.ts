import {
  calculateElapsedTimeSec,
  calculateElevationGainMetres,
  calculateMovingTimeSec,
  calculateSpeedStats,
  calculateTrackDistanceMetres,
} from '../analytics';
import type { ActivityType, GPSPoint } from '../types';

/** Errors whose message is safe and meant to be shown to the user (never contains file data). */
export class ImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportError';
  }
}

export type ImportFileFormat = 'GPX' | 'FIT' | 'TCX' | 'Recorded';

export interface DetectedSensorStreams {
  gps: boolean;
  elevation: boolean;
  heartRate: boolean;
  power: boolean;
  cadence: boolean;
}

export interface ParsedImportActivity {
  title: string;
  description: string;
  activityType: ActivityType;
  startedAt: number;
  rawGpsTrack: GPSPoint[];
  distanceMetres: number;
  movingTimeSec: number;
  elapsedTimeSec: number;
  elevationGainMetres: number;
  avgSpeedMps: number;
  maxSpeedMps: number;
  avgHeartRateBpm?: number;
  avgPowerWatts?: number;
  avgCadenceRpm?: number;
  sourceDevice?: string;
  originalFileName: string;
  originalFileFormat: ImportFileFormat;
  detectedStreams: DetectedSensorStreams;
}

/** One recorded moment. Position is optional: indoor and pre-GPS-lock samples have none. */
export type Sample = Omit<GPSPoint, 'lat' | 'lng'> & { lat?: number; lng?: number };

/** Totals the device wrote to the file. Used where the samples cannot answer. */
export interface FileTotals {
  startedAt?: number;
  distanceMetres?: number;
  timerSec?: number;
  elapsedSec?: number;
  ascentMetres?: number;
  maxSpeedMps?: number;
  avgHeartRateBpm?: number;
  avgPowerWatts?: number;
  avgCadenceRpm?: number;
}

/** Same ceiling as the analytics' own max-speed filter: anything faster is a GPS glitch. */
const MAX_PLAUSIBLE_SPEED_MPS = 40;
/** A segment boundary shorter than this is an ordinary recording interval, not a pause. */
const MIN_BREAK_MS = 10_000;

export function normaliseSportType(rawSport?: string, rawSubSport?: string): ActivityType {
  const sport = `${rawSport ?? ''} ${rawSubSport ?? ''}`.toLowerCase().trim();
  // Words that would otherwise match "cycl", "mountain", "trail" or "road" below.
  if (/motor|atv|driv|ski|snow|skat|wheelchair|transition|multisport/.test(sport)) return 'other';
  if (sport.includes('swim')) return 'swimming';
  if (/cycl|bik|ride|mtb/.test(sport)) {
    if (/indoor|virtual|spin/.test(sport)) return 'indoor_cycling';
    if (sport.includes('gravel')) return 'gravel_cycling';
    if (/mountain|mtb|downhill/.test(sport)) return 'mountain_biking';
    return 'road_cycling';
  }
  if (/hik|mountaineer/.test(sport)) return 'hiking';
  if (sport.includes('walk')) return 'walking';
  if (/run|jog|treadmill/.test(sport)) return 'running';
  if (sport.includes('gravel')) return 'gravel_cycling';
  if (sport.includes('mountain')) return 'mountain_biking';
  if (sport.includes('road')) return 'road_cycling';
  if (sport.includes('trail')) return 'running';
  return 'other';
}

/** One sport keeps its type; a triathlon or other mix has no single type in this app. */
export function combineSports(sports: readonly ActivityType[]): {
  activityType: ActivityType;
  mixed: boolean;
} {
  const unique = new Set(sports);
  return unique.size === 1
    ? { activityType: sports[0], mixed: false }
    : { activityType: 'other', mixed: unique.size > 1 };
}

/** Undefined for out-of-range values and for exactly 0,0, which devices write for "no fix". */
export function validPosition(
  lat: number | undefined,
  lng: number | undefined,
): { lat: number; lng: number } | undefined {
  if (lat === undefined || lng === undefined) return undefined;
  if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180) || (lat === 0 && lng === 0)) return undefined;
  return { lat, lng };
}

export function sensorFields(raw: {
  ele?: number;
  hr?: number;
  power?: number;
  cadence?: number;
}): Pick<Sample, 'ele' | 'hr' | 'power' | 'cadence'> {
  const out: Pick<Sample, 'ele' | 'hr' | 'power' | 'cadence'> = {};
  if (raw.ele !== undefined && raw.ele > -1_000 && raw.ele < 20_000) out.ele = Number(raw.ele.toFixed(1));
  if (raw.hr !== undefined && raw.hr > 0 && raw.hr <= 255) out.hr = Math.round(raw.hr);
  if (raw.power !== undefined && raw.power >= 0 && raw.power < 10_000) out.power = Math.round(raw.power);
  if (raw.cadence !== undefined && raw.cadence > 0 && raw.cadence <= 300) out.cadence = raw.cadence;
  return out;
}

/**
 * Running cadence is stored one-footed in all three formats: the FIT profile calls it
 * `avgRunningCadence` in "strides/min" (and counts strides for walking too), and brands export
 * the same number to GPX/TCX. The app labels it "spm" (steps), so the raw number is half the truth.
 * Some exporters already write steps; nobody runs at 120 or walks at 80 strides/min, so a
 * median at or above that means the values are steps.
 */
export function cadenceIsInSteps(
  activityType: ActivityType,
  cadences: readonly number[],
): boolean | undefined {
  const limit = activityType === 'running' ? 120 : activityType === 'walking' ? 80 : undefined;
  if (limit === undefined || cadences.length === 0) return undefined;
  const sorted = [...cadences].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] >= limit;
}

export function defined<T>(values: readonly (T | undefined)[]): T[] {
  return values.filter((v): v is T => v !== undefined);
}

/** Sum of the values present; undefined when none is, so "missing" never becomes 0. */
export function sumDefined(values: readonly (number | undefined)[]): number | undefined {
  const present = defined(values);
  return present.length > 0 ? present.reduce((s, v) => s + v, 0) : undefined;
}

export function maxOf(values: Iterable<number | undefined>): number | undefined {
  let max: number | undefined;
  for (const v of values) if (v !== undefined && (max === undefined || v > max)) max = v;
  return max;
}

/** Average of per-lap or per-session averages, weighted by duration. */
export function weightedAverage(
  parts: readonly { value?: number; weight?: number }[],
): number | undefined {
  const present = parts.filter((p) => p.value !== undefined && p.value > 0);
  if (present.length === 1) return present[0].value;
  const total = present.reduce((s, p) => s + (p.weight ?? 0), 0);
  return total > 0
    ? present.reduce((s, p) => s + (p.value ?? 0) * (p.weight ?? 0), 0) / total
    : undefined;
}

function average(values: readonly (number | undefined)[]): number | undefined {
  const present = defined(values);
  return present.length > 0 ? present.reduce((s, v) => s + v, 0) / present.length : undefined;
}

const rounded = (v: number | undefined) => (v === undefined ? undefined : Math.round(v));

/** Orders samples by time and joins segments that are not separated by a real break. */
function tidySegments(segments: readonly Sample[][]): Sample[][] {
  const ordered = segments
    .filter((s) => s.length > 0)
    .map((s) => [...s].sort((a, b) => a.time - b.time))
    .sort((a, b) => a[0].time - b[0].time);
  const out: Sample[][] = [];
  for (const segment of ordered) {
    const previous = out[out.length - 1];
    if (previous && segment[0].time - previous[previous.length - 1].time <= MIN_BREAK_MS) {
      for (const sample of segment) previous.push(sample);
    } else {
      out.push(segment);
    }
  }
  return out;
}

export function titleFromFileName(fileName: string): string {
  const base = fileName.replace(/\.(gpx|fit|tcx)$/i, '');
  return base.replace(/[_-]+/g, ' ').trim() || 'Imported activity';
}

export function summariseImport(params: {
  /** Recording split at every pause, so distance and time are not counted across one. */
  segments: readonly Sample[][];
  totals: FileTotals;
  title: string;
  description?: string;
  activityType: ActivityType;
  /** Several sports in one file: their cadences have different units, so none is reported. */
  mixedSports?: boolean;
  sourceDevice?: string;
  originalFileName: string;
  originalFileFormat: ImportFileFormat;
}): ParsedImportActivity {
  const { totals, activityType } = params;
  const segments = tidySegments(params.segments);
  let samples = segments.flat();

  let avgCadence: number | undefined;
  if (params.mixedSports) {
    samples = samples.map(({ cadence: _omitted, ...rest }) => rest);
  } else {
    const cadences = defined(samples.map((s) => s.cadence));
    const known = cadences.length > 0 ? cadences : defined([totals.avgCadenceRpm]);
    const factor = cadenceIsInSteps(activityType, known) === false ? 2 : 1;
    avgCadence = average(known.map((c) => c * factor));
    samples = samples.map((s) =>
      s.cadence === undefined ? s : { ...s, cadence: Math.round(s.cadence * factor) },
    );
  }

  const toTrack = (list: readonly Sample[]): GPSPoint[] =>
    list.filter((s): s is GPSPoint => s.lat !== undefined && s.lng !== undefined);
  const fullTrack = toTrack(samples);
  const hasGps = fullTrack.length >= 2;
  const rawGpsTrack = hasGps ? fullTrack : [];
  const tracks = hasGps ? segments.map(toTrack) : [];

  const sum = (values: number[]) => values.reduce((s, v) => s + v, 0);
  const gpsDistance = sum(tracks.map(calculateTrackDistanceMetres));
  // GPS that saw less than half of what the device measured is a stray fix (treadmill, tunnel,
  // late lock), not the activity.
  const useGps = gpsDistance > 0 && gpsDistance >= (totals.distanceMetres ?? 0) / 2;
  const distanceMetres = Math.round(useGps ? gpsDistance : (totals.distanceMetres ?? 0));

  const time = (s: Sample) => s.time;
  const recordedSec = sum(segments.map((s) => (time(s[s.length - 1]) - time(s[0])) / 1000));
  const spanSec =
    samples.length > 1 ? ((maxOf(samples.map(time)) ?? 0) - time(samples[0])) / 1000 : 0;
  const timerSec = totals.timerSec ?? (recordedSec > 0 ? recordedSec : totals.elapsedSec);

  const gpsMoving = useGps ? sum(tracks.map((t) => calculateMovingTimeSec(t, 0.5))) : 0;
  const movingTimeSec = Math.round(
    // Time with the timer stopped is never moving time.
    gpsMoving > 0 ? Math.min(gpsMoving, timerSec ?? gpsMoving) : (timerSec ?? 0),
  );
  if (movingTimeSec <= 0) {
    throw new ImportError('This file does not say how long the activity lasted, so it cannot be imported.');
  }
  const elapsedTimeSec = Math.round(
    Math.max(movingTimeSec, spanSec, calculateElapsedTimeSec(rawGpsTrack), totals.elapsedSec ?? 0),
  );

  const startedAt = samples[0]?.time ?? totals.startedAt;
  if (startedAt === undefined) {
    throw new ImportError('This file does not say when the activity started, so it cannot be imported.');
  }

  const hasElevation = samples.some((s) => s.ele !== undefined);
  // Without GPS the device's own ascent wins; the calculation reads `ele` only, never position.
  const elevationGainMetres =
    hasElevation && (hasGps || totals.ascentMetres === undefined)
      ? calculateElevationGainMetres(samples.map((s) => ({ ...s, lat: 0, lng: 0 })), 3.5)
      : Math.round(totals.ascentMetres ?? 0);

  const avgSpeed = distanceMetres / movingTimeSec;
  const fileMax = totals.maxSpeedMps ?? 0;
  const maxSpeed = useGps
    ? (maxOf(tracks.map((t) => calculateSpeedStats(t).maxSpeedMps)) ?? 0)
    : fileMax <= MAX_PLAUSIBLE_SPEED_MPS
      ? fileMax
      : 0;

  const avgHeartRateBpm = rounded(average(samples.map((s) => s.hr)) ?? totals.avgHeartRateBpm);
  const avgPowerWatts = rounded(average(samples.map((s) => s.power)) ?? totals.avgPowerWatts);

  return {
    title: params.title.trim() || titleFromFileName(params.originalFileName),
    description: params.description?.trim() ?? '',
    activityType,
    startedAt,
    rawGpsTrack,
    distanceMetres,
    movingTimeSec,
    elapsedTimeSec,
    elevationGainMetres,
    avgSpeedMps: Number(avgSpeed.toFixed(2)),
    maxSpeedMps: Number(Math.max(maxSpeed, avgSpeed).toFixed(2)),
    avgHeartRateBpm,
    avgPowerWatts,
    avgCadenceRpm: rounded(avgCadence),
    sourceDevice: params.sourceDevice?.trim() || undefined,
    originalFileName: params.originalFileName,
    originalFileFormat: params.originalFileFormat,
    detectedStreams: {
      gps: hasGps,
      elevation: hasElevation,
      heartRate: avgHeartRateBpm !== undefined,
      power: avgPowerWatts !== undefined,
      cadence: avgCadence !== undefined,
    },
  };
}
