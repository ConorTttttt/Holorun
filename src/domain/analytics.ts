import type {
  ActivityEntry,
  ActivityType,
  ActivityVisibility,
  AthleteProfileEntry,
  BackendMode,
  GPSPoint,
  HolochainRecord,
  UnitPreference,
  WeeklySportGoals,
} from './types';

const EARTH_RADIUS_METRES = 6_371_000;
export const METRES_PER_KM = 1000;
export const METRES_PER_MILE = 1609.344;
export const FEET_PER_METRE = 3.280839895;

export interface TrackChartPoint {
  index: number;
  distanceMetres: number;
  distanceDisplay: number;
  elevationMetres: number;
  elevationDisplay: number;
  speedMps: number;
  speedDisplay: number;
  /** Pace in minutes per km or minutes per mile (capped for chart readability) */
  paceMinPerUnit: number;
  hr?: number;
  power?: number;
  cadence?: number;
  lat: number;
  lng: number;
  elapsedSec: number;
}

export interface SplitRow {
  splitNumber: number;
  distanceMetres: number;
  movingTimeSec: number;
  elapsedTimeSec: number;
  hasPauses: boolean;
  isPartial: boolean;
  avgSpeedMps: number;
  elevationGainMetres: number;
  elevationLossMetres: number;
  avgHeartRateBpm?: number;
  avgPowerWatts?: number;
}

export interface WeeklySummary {
  distanceMetres: number;
  movingTimeSec: number;
  elevationGainMetres: number;
  activityCount: number;
  weekStartMs: number;
}

export type WeeklyGoalCategory = 'running' | 'cycling' | 'hiking_walking';

export interface SportWeeklyGoalProgress {
  category: WeeklyGoalCategory;
  label: string;
  distanceMetres: number;
  movingTimeSec: number;
  elevationGainMetres: number;
  activityCount: number;
  goalKm: number;
  percent: number;
}

export interface PersonalBests {
  totalActivities: number;
  totalDistanceMetres: number;
  totalElevationGainMetres: number;
  totalMovingTimeSec: number;
  longestActivity: HolochainRecord<ActivityEntry> | null;
  biggestClimbActivity: HolochainRecord<ActivityEntry> | null;
  fastestRunActivity: HolochainRecord<ActivityEntry> | null;
  fastestRideActivity: HolochainRecord<ActivityEntry> | null;
}

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Haversine great-circle distance in metres between two WGS84 coordinates.
 */
export function haversineDistanceMetres(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const radLat1 = toRadians(lat1);
  const radLat2 = toRadians(lat2);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(radLat1) * Math.cos(radLat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_RADIUS_METRES * c;
}

/**
 * Total cumulative track distance in metres using Haversine segments.
 */
export function calculateTrackDistanceMetres(points: readonly GPSPoint[]): number {
  if (points.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += haversineDistanceMetres(
      points[i - 1].lat,
      points[i - 1].lng,
      points[i].lat,
      points[i].lng,
    );
  }
  return total;
}

/**
 * Cumulative elevation gain using a 3.5-metre hysteresis smoothing filter
 * to prevent barometric/GPS altitude jitter from inflating climbing totals.
 */
export function calculateElevationGainMetres(
  points: readonly GPSPoint[],
  hysteresisMetres = 3.5,
): number {
  const elevations = points
    .map((p) => p.ele)
    .filter((ele): ele is number => typeof ele === 'number' && Number.isFinite(ele));

  if (elevations.length < 2) return 0;

  let totalGain = 0;
  let anchorEle = elevations[0];
  let highWater = elevations[0];
  let lowWater = elevations[0];
  let trend: 'flat' | 'up' | 'down' = 'flat';

  for (let i = 1; i < elevations.length; i += 1) {
    const ele = elevations[i];

    if (trend === 'flat') {
      if (ele >= anchorEle + hysteresisMetres) {
        trend = 'up';
        highWater = ele;
      } else if (ele <= anchorEle - hysteresisMetres) {
        trend = 'down';
        lowWater = ele;
      }
    } else if (trend === 'up') {
      if (ele > highWater) {
        highWater = ele;
      } else if (ele <= highWater - hysteresisMetres) {
        totalGain += highWater - anchorEle;
        anchorEle = ele;
        lowWater = ele;
        trend = 'down';
      }
    } else {
      if (ele < lowWater) {
        lowWater = ele;
      } else if (ele >= lowWater + hysteresisMetres) {
        anchorEle = lowWater;
        highWater = ele;
        trend = 'up';
      }
    }
  }

  if (trend === 'up' && highWater > anchorEle) {
    totalGain += highWater - anchorEle;
  }

  return Math.round(totalGain);
}

/**
 * Moving time in seconds, counting only segments where instantaneous speed
 * meets or exceeds `speedThresholdMps` (default 0.5 m/s).
 */
export function calculateMovingTimeSec(
  points: readonly GPSPoint[],
  speedThresholdMps = 0.5,
): number {
  if (points.length < 2) return 0;
  let movingMs = 0;

  for (let i = 1; i < points.length; i += 1) {
    const dtMs = points[i].time - points[i - 1].time;
    if (dtMs <= 0) continue;
    const distM = haversineDistanceMetres(
      points[i - 1].lat,
      points[i - 1].lng,
      points[i].lat,
      points[i].lng,
    );
    const speedMps = distM / (dtMs / 1000);
    if (speedMps >= speedThresholdMps) {
      movingMs += dtMs;
    }
  }

  return Math.round(movingMs / 1000);
}

export function calculateElapsedTimeSec(points: readonly GPSPoint[]): number {
  if (points.length < 2) return 0;
  const elapsedMs = points[points.length - 1].time - points[0].time;
  return Math.max(0, Math.round(elapsedMs / 1000));
}

export function calculateSpeedStats(points: readonly GPSPoint[]): {
  avgSpeedMps: number;
  maxSpeedMps: number;
} {
  if (points.length < 2) {
    return { avgSpeedMps: 0, maxSpeedMps: 0 };
  }

  const distance = calculateTrackDistanceMetres(points);
  const movingSec = calculateMovingTimeSec(points);
  const avgSpeedMps = movingSec > 0 ? distance / movingSec : 0;

  let maxSpeedMps = 0;
  for (let i = 1; i < points.length; i += 1) {
    const dtSec = (points[i].time - points[i - 1].time) / 1000;
    if (dtSec <= 0) continue;
    const dist = haversineDistanceMetres(
      points[i - 1].lat,
      points[i - 1].lng,
      points[i].lat,
      points[i].lng,
    );
    const speed = dist / dtSec;
    if (speed > maxSpeedMps && speed < 40) {
      maxSpeedMps = speed;
    }
  }

  return {
    avgSpeedMps: Number(avgSpeedMps.toFixed(2)),
    maxSpeedMps: Number(Math.max(maxSpeedMps, avgSpeedMps).toFixed(2)),
  };
}

/**
 * Produces a simplified [lng, lat] polyline suitable for the public ActivityEntry.
 * When `applyPrivacyTrim` is enabled, trims a short buffer from start & finish.
 */
export function simplifyRouteToPublicPolyline(
  points: readonly GPSPoint[],
  maxPoints = 72,
  applyPrivacyTrim = false,
): Array<[number, number]> {
  if (points.length === 0) return [];

  let slice = points;
  if (applyPrivacyTrim && points.length > 24) {
    const trimCount = Math.min(4, Math.floor(points.length * 0.05));
    slice = points.slice(trimCount, points.length - trimCount);
  }

  if (slice.length <= maxPoints) {
    return slice.map((p) => [Number(p.lng.toFixed(5)), Number(p.lat.toFixed(5))]);
  }

  const result: Array<[number, number]> = [];
  const step = (slice.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i += 1) {
    const idx = Math.round(i * step);
    const pt = slice[Math.min(idx, slice.length - 1)];
    result.push([Number(pt.lng.toFixed(5)), Number(pt.lat.toFixed(5))]);
  }
  return result;
}

/**
 * Generates synchronised chart series points for Recharts and MapLibre hover highlighting.
 */
export function computeTrackSeries(
  points: readonly GPSPoint[],
  unit: UnitPreference,
): TrackChartPoint[] {
  if (points.length === 0) return [];
  const unitDivisor = unit === 'metric' ? METRES_PER_KM : METRES_PER_MILE;
  const speedMultiplier = unit === 'metric' ? 3.6 : 2.236936292;
  const startTime = points[0].time;

  let cumulativeMetres = 0;
  const series: TrackChartPoint[] = [];

  for (let i = 0; i < points.length; i += 1) {
    const current = points[i];
    let instSpeedMps = 0;

    if (i > 0) {
      const prev = points[i - 1];
      const segDist = haversineDistanceMetres(prev.lat, prev.lng, current.lat, current.lng);
      cumulativeMetres += segDist;
      const dtSec = Math.max(0.5, (current.time - prev.time) / 1000);
      instSpeedMps = segDist / dtSec;
    } else if (points.length > 1) {
      const next = points[1];
      const segDist = haversineDistanceMetres(current.lat, current.lng, next.lat, next.lng);
      const dtSec = Math.max(0.5, (next.time - current.time) / 1000);
      instSpeedMps = segDist / dtSec;
    }

    const eleM = current.ele ?? 0;
    const eleDisplay = unit === 'metric' ? eleM : eleM * FEET_PER_METRE;
    const speedDisplay = instSpeedMps * speedMultiplier;
    const rawPace = instSpeedMps > 0.35 ? unitDivisor / instSpeedMps / 60 : 18;
    const paceMinPerUnit = Math.min(20, Math.max(1.5, rawPace));

    series.push({
      index: i,
      distanceMetres: cumulativeMetres,
      distanceDisplay: Number((cumulativeMetres / unitDivisor).toFixed(2)),
      elevationMetres: Number(eleM.toFixed(1)),
      elevationDisplay: Math.round(eleDisplay),
      speedMps: Number(instSpeedMps.toFixed(2)),
      speedDisplay: Number(speedDisplay.toFixed(1)),
      paceMinPerUnit: Number(paceMinPerUnit.toFixed(2)),
      hr: current.hr,
      power: current.power,
      cadence: current.cadence,
      lat: current.lat,
      lng: current.lng,
      elapsedSec: Math.max(0, Math.round((current.time - startTime) / 1000)),
    });
  }

  return series;
}

/**
 * Extracts a compact elevation profile (in metres) from a GPS track for SVG sparklines.
 * Returns an empty array if the track contains no genuine elevation data.
 */
export function computeElevationSparkline(
  points: readonly GPSPoint[],
  samples = 24,
): number[] {
  const withEle = points.filter(
    (p): p is GPSPoint & { ele: number } => typeof p.ele === 'number' && Number.isFinite(p.ele),
  );
  if (withEle.length < 2) return [];
  if (withEle.length <= samples) {
    return withEle.map((p) => Number(p.ele.toFixed(1)));
  }

  const out: number[] = [];
  const step = (withEle.length - 1) / (samples - 1);
  for (let i = 0; i < samples; i += 1) {
    const idx = Math.min(withEle.length - 1, Math.round(i * step));
    out.push(Number(withEle[idx].ele.toFixed(1)));
  }
  return out;
}

/**
 * Computes per-kilometre (metric) or per-mile (imperial) split rows from a GPS track.
 * Interpolates cleanly at exact split boundaries so moving time and pace agree mathematically,
 * while tracking both moving time and elapsed time whenever pauses occur.
 */
export function computeSplits(points: readonly GPSPoint[], unit: UnitPreference): SplitRow[] {
  if (points.length < 2) return [];
  const splitSizeMetres = unit === 'metric' ? METRES_PER_KM : METRES_PER_MILE;

  const splits: SplitRow[] = [];
  let splitNumber = 1;
  let accDist = 0;
  let accMovingSec = 0;
  let accElapsedSec = 0;
  let accEleGain = 0;
  let accEleLoss = 0;
  let hrWeightedSum = 0;
  let hrWeight = 0;
  let powerWeightedSum = 0;
  let powerWeight = 0;

  const flushSplit = (isPartial: boolean) => {
    if (accDist < 40) return;
    const movingTimeSec = Math.max(1, Math.round(accMovingSec > 0 ? accMovingSec : accElapsedSec));
    const elapsedTimeSec = Math.max(movingTimeSec, Math.round(accElapsedSec));
    const exactDistance = isPartial ? Math.round(accDist) : Math.round(splitSizeMetres);
    // Compute avgSpeedMps from exact split distance and exact movingTimeSec so pace matches time
    const avgSpeedMps = exactDistance / movingTimeSec;
    splits.push({
      splitNumber,
      distanceMetres: exactDistance,
      movingTimeSec,
      elapsedTimeSec,
      hasPauses: elapsedTimeSec - movingTimeSec >= 5,
      isPartial,
      avgSpeedMps,
      elevationGainMetres: Math.round(accEleGain),
      elevationLossMetres: Math.round(accEleLoss),
      avgHeartRateBpm: hrWeight > 0 ? Math.round(hrWeightedSum / hrWeight) : undefined,
      avgPowerWatts: powerWeight > 0 ? Math.round(powerWeightedSum / powerWeight) : undefined,
    });
    splitNumber += 1;
    accDist = 0;
    accMovingSec = 0;
    accElapsedSec = 0;
    accEleGain = 0;
    accEleLoss = 0;
    hrWeightedSum = 0;
    hrWeight = 0;
    powerWeightedSum = 0;
    powerWeight = 0;
  };

  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1];
    const curr = points[i];
    let remDist = haversineDistanceMetres(prev.lat, prev.lng, curr.lat, curr.lng);
    let remElapsed = Math.max(0, (curr.time - prev.time) / 1000);
    const isMoving = remElapsed > 0 && remDist / remElapsed >= 0.5;
    let remMoving = isMoving ? remElapsed : 0;
    let remEle =
      typeof curr.ele === 'number' && typeof prev.ele === 'number' ? curr.ele - prev.ele : 0;

    // Handle stationary pause segments with zero distance
    if (remDist <= 0.0001) {
      accElapsedSec += remElapsed;
      continue;
    }

    while (accDist + remDist >= splitSizeMetres) {
      const needDist = splitSizeMetres - accDist;
      const frac = Math.min(1, Math.max(0, needDist / remDist));

      const sliceElapsed = remElapsed * frac;
      const sliceMoving = remMoving * frac;
      const sliceEle = remEle * frac;

      accDist += needDist;
      accElapsedSec += sliceElapsed;
      accMovingSec += sliceMoving;
      if (sliceEle > 0) accEleGain += sliceEle;
      if (sliceEle < 0) accEleLoss += Math.abs(sliceEle);

      const weight = Math.max(0.1, sliceElapsed);
      if (typeof curr.hr === 'number') {
        hrWeightedSum += curr.hr * weight;
        hrWeight += weight;
      }
      if (typeof curr.power === 'number') {
        powerWeightedSum += curr.power * weight;
        powerWeight += weight;
      }

      flushSplit(false);

      remDist -= needDist;
      remElapsed -= sliceElapsed;
      remMoving -= sliceMoving;
      remEle -= sliceEle;
    }

    if (remDist > 0.0001) {
      accDist += remDist;
      accElapsedSec += remElapsed;
      accMovingSec += remMoving;
      if (remEle > 0) accEleGain += remEle;
      if (remEle < 0) accEleLoss += Math.abs(remEle);

      const weight = Math.max(0.1, remElapsed);
      if (typeof curr.hr === 'number') {
        hrWeightedSum += curr.hr * weight;
        hrWeight += weight;
      }
      if (typeof curr.power === 'number') {
        powerWeightedSum += curr.power * weight;
        powerWeight += weight;
      }
    }
  }

  flushSplit(true);
  return splits;
}

/**
 * Returns the Monday 00:00:00 local time boundary for a given timestamp.
 */
export function getStartOfIsoWeekMs(referenceMs: number = Date.now()): number {
  const date = new Date(referenceMs);
  const day = date.getDay();
  const diffToMonday = day === 0 ? -6 : 1 - day;
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate() + diffToMonday);
  monday.setHours(0, 0, 0, 0);
  return monday.getTime();
}

export function computeWeeklySummary(
  records: ReadonlyArray<HolochainRecord<ActivityEntry>>,
  nowMs: number = Date.now(),
): WeeklySummary {
  const weekStartMs = getStartOfIsoWeekMs(nowMs);
  let distanceMetres = 0;
  let movingTimeSec = 0;
  let elevationGainMetres = 0;
  let activityCount = 0;

  for (const record of records) {
    if (record.entry.startedAt >= weekStartMs && record.entry.startedAt <= nowMs + 86_400_000) {
      distanceMetres += record.entry.distanceMetres;
      movingTimeSec += record.entry.movingTimeSec;
      elevationGainMetres += record.entry.elevationGainMetres;
      activityCount += 1;
    }
  }

  return {
    distanceMetres,
    movingTimeSec,
    elevationGainMetres,
    activityCount,
    weekStartMs,
  };
}

export function computePersonalBests(
  records: ReadonlyArray<HolochainRecord<ActivityEntry>>,
): PersonalBests {
  let totalDistanceMetres = 0;
  let totalElevationGainMetres = 0;
  let totalMovingTimeSec = 0;
  let longestActivity: HolochainRecord<ActivityEntry> | null = null;
  let biggestClimbActivity: HolochainRecord<ActivityEntry> | null = null;
  let fastestRunActivity: HolochainRecord<ActivityEntry> | null = null;
  let fastestRideActivity: HolochainRecord<ActivityEntry> | null = null;

  for (const record of records) {
    const e = record.entry;
    totalDistanceMetres += e.distanceMetres;
    totalElevationGainMetres += e.elevationGainMetres;
    totalMovingTimeSec += e.movingTimeSec;

    if (!longestActivity || e.distanceMetres > longestActivity.entry.distanceMetres) {
      longestActivity = record;
    }
    if (!biggestClimbActivity || e.elevationGainMetres > biggestClimbActivity.entry.elevationGainMetres) {
      biggestClimbActivity = record;
    }
    if (
      e.activityType === 'running' &&
      e.distanceMetres >= 1000 &&
      (!fastestRunActivity || e.avgSpeedMps > fastestRunActivity.entry.avgSpeedMps)
    ) {
      fastestRunActivity = record;
    }
    if (
      (e.activityType === 'road_cycling' ||
        e.activityType === 'gravel_cycling' ||
        e.activityType === 'mountain_biking') &&
      e.distanceMetres >= 5000 &&
      (!fastestRideActivity || e.avgSpeedMps > fastestRideActivity.entry.avgSpeedMps)
    ) {
      fastestRideActivity = record;
    }
  }

  return {
    totalActivities: records.length,
    totalDistanceMetres,
    totalElevationGainMetres,
    totalMovingTimeSec,
    longestActivity,
    biggestClimbActivity,
    fastestRunActivity,
    fastestRideActivity,
  };
}

export const DEFAULT_WEEKLY_SPORT_GOALS: WeeklySportGoals = {
  runningKm: 30,
  cyclingKm: 80,
  hikingWalkingKm: 20,
};

export function resolveWeeklySportGoals(
  profile?: AthleteProfileEntry | null,
): WeeklySportGoals {
  const custom = profile?.weeklyGoalsBySport;
  if (custom) {
    return {
      runningKm: Math.max(1, Math.round(custom.runningKm || DEFAULT_WEEKLY_SPORT_GOALS.runningKm)),
      cyclingKm: Math.max(1, Math.round(custom.cyclingKm || DEFAULT_WEEKLY_SPORT_GOALS.cyclingKm)),
      hikingWalkingKm: Math.max(
        1,
        Math.round(custom.hikingWalkingKm || DEFAULT_WEEKLY_SPORT_GOALS.hikingWalkingKm),
      ),
    };
  }
  return { ...DEFAULT_WEEKLY_SPORT_GOALS };
}

export function isCyclingSport(activityType: ActivityType): boolean {
  return (
    activityType === 'road_cycling' ||
    activityType === 'gravel_cycling' ||
    activityType === 'mountain_biking' ||
    activityType === 'indoor_cycling'
  );
}

/**
 * Returns the sport-appropriate cadence unit:
 * - 'spm' (steps/strokes per minute) for running, walking, hiking, and swimming
 * - 'rpm' (revolutions per minute) strictly for cycling and general equipment
 */
export function getCadenceUnit(activityType: ActivityType): 'spm' | 'rpm' {
  if (
    activityType === 'running' ||
    activityType === 'walking' ||
    activityType === 'hiking' ||
    activityType === 'swimming'
  ) {
    return 'spm';
  }
  return 'rpm';
}

export function getWeeklyGoalCategory(activityType: ActivityType): WeeklyGoalCategory | null {
  if (activityType === 'running') return 'running';
  if (isCyclingSport(activityType)) return 'cycling';
  if (activityType === 'hiking' || activityType === 'walking') return 'hiking_walking';
  return null;
}

/**
 * Computes separate weekly progress buckets for Running, Cycling, and Hiking & Walking
 * so cycling kilometres are never merged into running totals.
 */
export function computeSportWeeklySummaries(
  records: ReadonlyArray<HolochainRecord<ActivityEntry>>,
  goals: WeeklySportGoals,
  nowMs: number = Date.now(),
): SportWeeklyGoalProgress[] {
  const weekStartMs = getStartOfIsoWeekMs(nowMs);
  const buckets: Record<
    WeeklyGoalCategory,
    { label: string; distanceMetres: number; movingTimeSec: number; elevationGainMetres: number; activityCount: number; goalKm: number }
  > = {
    running: {
      label: 'Running',
      distanceMetres: 0,
      movingTimeSec: 0,
      elevationGainMetres: 0,
      activityCount: 0,
      goalKm: goals.runningKm,
    },
    cycling: {
      label: 'Cycling',
      distanceMetres: 0,
      movingTimeSec: 0,
      elevationGainMetres: 0,
      activityCount: 0,
      goalKm: goals.cyclingKm,
    },
    hiking_walking: {
      label: 'Hiking & Walking',
      distanceMetres: 0,
      movingTimeSec: 0,
      elevationGainMetres: 0,
      activityCount: 0,
      goalKm: goals.hikingWalkingKm,
    },
  };

  for (const record of records) {
    if (record.entry.startedAt < weekStartMs || record.entry.startedAt > nowMs + 86_400_000) {
      continue;
    }
    const category = getWeeklyGoalCategory(record.entry.activityType);
    if (!category) continue;
    const b = buckets[category];
    b.distanceMetres += record.entry.distanceMetres;
    b.movingTimeSec += record.entry.movingTimeSec;
    b.elevationGainMetres += record.entry.elevationGainMetres;
    b.activityCount += 1;
  }

  return (['running', 'cycling', 'hiking_walking'] as const).map((category) => {
    const b = buckets[category];
    const goalMetres = Math.max(1, b.goalKm) * METRES_PER_KM;
    const percent = Math.min(100, Math.round((b.distanceMetres / goalMetres) * 100));
    return {
      category,
      label: b.label,
      distanceMetres: b.distanceMetres,
      movingTimeSec: b.movingTimeSec,
      elevationGainMetres: b.elevationGainMetres,
      activityCount: b.activityCount,
      goalKm: b.goalKm,
      percent,
    };
  });
}

export function getVisibilityLabel(visibility: ActivityVisibility): string {
  switch (visibility) {
    case 'private':
      return 'Private';
    case 'followers':
      return 'Followers';
    case 'club':
      return 'Club';
    case 'public':
      return 'Public';
  }
}

export interface HonestSyncStatus {
  label: string;
  shortLabel: string;
  isPrivate: boolean;
}

/**
 * Produces honest, plain-English sync status labels that never claim an activity
 * was "Published to DHT" while running in Local Demo Mode.
 */
export function getHonestSyncStatus(
  visibility: ActivityVisibility,
  backendMode: BackendMode,
): HonestSyncStatus {
  if (visibility === 'private') {
    return {
      label: 'Stored locally',
      shortLabel: 'Stored locally',
      isPrivate: true,
    };
  }
  if (backendMode === 'local_demo') {
    return {
      label: `Demo — Marked shared (${getVisibilityLabel(visibility)})`,
      shortLabel: 'Demo — Marked shared',
      isPrivate: false,
    };
  }
  return {
    label: `Shared with network (${getVisibilityLabel(visibility)})`,
    shortLabel: 'Shared with network',
    isPrivate: false,
  };
}

export function isPaceSport(activityType: ActivityType): boolean {
  return (
    activityType === 'running' ||
    activityType === 'walking' ||
    activityType === 'hiking' ||
    activityType === 'swimming'
  );
}

export function getActivityTypeLabel(activityType: ActivityType): string {
  switch (activityType) {
    case 'running':
      return 'Running';
    case 'road_cycling':
      return 'Road Cycling';
    case 'mountain_biking':
      return 'Mountain Biking';
    case 'gravel_cycling':
      return 'Gravel Cycling';
    case 'walking':
      return 'Walking';
    case 'hiking':
      return 'Hiking';
    case 'swimming':
      return 'Swimming';
    case 'indoor_cycling':
      return 'Indoor Cycling';
    case 'other':
      return 'Other';
  }
}

export function formatDistanceValue(
  metres: number,
  unit: UnitPreference,
): { value: string; unitLabel: string } {
  const safeMetres = Math.max(0, metres);
  if (unit === 'metric') {
    const km = safeMetres / METRES_PER_KM;
    return {
      value: km >= 100 ? km.toFixed(1) : km.toFixed(2).replace(/\.00$/, '.0'),
      unitLabel: 'km',
    };
  }
  const miles = safeMetres / METRES_PER_MILE;
  return {
    value: miles >= 100 ? miles.toFixed(1) : miles.toFixed(2).replace(/\.00$/, '.0'),
    unitLabel: 'mi',
  };
}

export function formatDistance(metres: number, unit: UnitPreference): string {
  const { value, unitLabel } = formatDistanceValue(metres, unit);
  return `${value} ${unitLabel}`;
}

export function formatElevation(metres: number, unit: UnitPreference): string {
  const safeMetres = Math.max(0, metres);
  if (unit === 'metric') {
    return `${Math.round(safeMetres).toLocaleString('en-GB')} m`;
  }
  return `${Math.round(safeMetres * FEET_PER_METRE).toLocaleString('en-GB')} ft`;
}

export function formatDuration(seconds: number): string {
  const safeSec = Math.max(0, Math.round(seconds));
  const hours = Math.floor(safeSec / 3600);
  const mins = Math.floor((safeSec % 3600) / 60);
  const secs = safeSec % 60;

  if (hours > 0) {
    return `${hours}h ${mins}m`;
  }
  if (mins > 0) {
    return `${mins}m ${secs.toString().padStart(2, '0')}s`;
  }
  return `${secs}s`;
}

export function formatDurationClock(seconds: number): string {
  const safeSec = Math.max(0, Math.round(seconds));
  const hours = Math.floor(safeSec / 3600);
  const mins = Math.floor((safeSec % 3600) / 60);
  const secs = safeSec % 60;

  if (hours > 0) {
    return `${hours}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function formatPace(speedMps: number, unit: UnitPreference): string {
  if (!Number.isFinite(speedMps) || speedMps <= 0.1) {
    return unit === 'metric' ? '— /km' : '— /mi';
  }
  const metresPerUnit = unit === 'metric' ? METRES_PER_KM : METRES_PER_MILE;
  const secPerUnit = Math.round(metresPerUnit / speedMps);
  const mins = Math.floor(secPerUnit / 60);
  const secs = secPerUnit % 60;
  return `${mins}:${secs.toString().padStart(2, '0')} ${unit === 'metric' ? '/km' : '/mi'}`;
}

export function formatSpeed(speedMps: number, unit: UnitPreference): string {
  if (!Number.isFinite(speedMps) || speedMps <= 0) {
    return unit === 'metric' ? '0.0 km/h' : '0.0 mph';
  }
  if (unit === 'metric') {
    return `${(speedMps * 3.6).toFixed(1)} km/h`;
  }
  return `${(speedMps * 2.236936292).toFixed(1)} mph`;
}

export function formatPaceOrSpeed(
  speedMps: number,
  activityType: ActivityType,
  unit: UnitPreference,
): string {
  return isPaceSport(activityType) ? formatPace(speedMps, unit) : formatSpeed(speedMps, unit);
}

export function formatGoalDistance(goalKm: number, unit: UnitPreference): string {
  if (unit === 'metric') {
    return `${Math.round(goalKm)} km`;
  }
  return `${Math.round((goalKm * METRES_PER_KM) / METRES_PER_MILE)} mi`;
}

export function formatRelativeDate(timestampMs: number, nowMs: number = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays} days ago`;

  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: new Date(timestampMs).getFullYear() !== new Date(nowMs).getFullYear() ? 'numeric' : undefined,
  }).format(new Date(timestampMs));
}

export function formatDateTime(timestampMs: number): string {
  return new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(timestampMs));
}
