import { haversineDistanceMetres } from './analytics';
import type { GPSPoint, PrivacyZone } from './types';

/**
 * Privacy-zone geometry (owner: Agent 4, see docs/SECURITY_MODEL.md §GPS privacy).
 *
 * Scheme
 * ------
 * A zone stores the TRUE protected location, a configured radius `r` and a randomised
 * MASKED centre shifted from the true location by 20%–55% of `r` in a random bearing.
 * The publicly visible gap is a circle centred on the MASKED centre (so the true location
 * is not the geometric centre of the gap), but its radius is the EFFECTIVE radius
 *
 *     R = max(r · (1 + MASK_SHIFT_MAX_FRACTION), r + actualShift) + margin
 *
 * By the triangle inequality every point within `r` of the true location lies within
 * `r + shift ≤ R` of the masked centre, so the full configured disk around the TRUE location
 * is always removed. (The previous implementation masked only radius `r` around the masked
 * centre, which guaranteed just `0.45·r` around the true point.)
 *
 * R deliberately uses the MAXIMUM shift fraction rather than the actual shift, so the visible
 * gap radius does not reveal how far the true point is from the gap centre.
 *
 * Masking never bridges a removed section: the route is split into disconnected segments
 * wherever a point is masked, wherever a straight segment between two retained points would
 * pass through a zone, and at large time/distance gaps.
 */

const METRES_PER_DEG_LAT = 111_320;
/** Same spherical model as `haversineDistanceMetres` (R = 6 371 000 m). */
const SPHERE_METRES_PER_DEG = (6_371_000 * Math.PI) / 180;

/** Randomised masked-centre shift, as a fraction of the configured radius. */
export const MASK_SHIFT_MIN_FRACTION = 0.2;
export const MASK_SHIFT_MAX_FRACTION = 0.55;
/**
 * Absolute safety margin added to the effective radius (metres). Covers output coordinate
 * rounding (5 dp ≤ ~0.8 m), masked-centre rounding (6 dp) and the planar approximation
 * used for straight-segment checks.
 */
export const MASK_SAFETY_MARGIN_METRES = 5;
/** Relative safety margin (fraction of the effective radius) for the planar approximation. */
export const MASK_SAFETY_MARGIN_FRACTION = 0.005;

/** Zone-compatible limits (mirrors `types.rs`). */
export const ROUTE_MAX_SEGMENTS = 16;
export const ROUTE_MAX_POINTS_TOTAL = 512;
export const ROUTE_MIN_POINTS_PER_SEGMENT = 2;
/**
 * Public coordinate precision: 5 decimal places ≈ 1.1 m of latitude. Consumer GPS is only
 * accurate to ~3–5 m, so this loses no real information while not implying sub-metre
 * precision; 4 dp (~11 m) visibly distorts routes. Rounding is NOT a privacy mechanism.
 */
export const ROUTE_COORDINATE_DECIMALS = 5;

function metresPerDegLng(lat: number): number {
  return Math.max(20_000, METRES_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180));
}

/**
 * Computes a randomised offset centre shifted in a random bearing by 20%–55%
 * of the privacy zone radius so the true location is never the geometric centre
 * of the cropped route.
 */
export function computeRandomisedMaskedCenter(
  trueLat: number,
  trueLng: number,
  radiusMetres: number,
  rand: () => number = Math.random,
): { maskedCenterLat: number; maskedCenterLng: number } {
  const clampedRadius = Math.max(200, Math.min(2000, radiusMetres));
  const bearing = rand() * Math.PI * 2;
  const shiftFraction =
    MASK_SHIFT_MIN_FRACTION + rand() * (MASK_SHIFT_MAX_FRACTION - MASK_SHIFT_MIN_FRACTION);
  const shiftMetres = clampedRadius * shiftFraction;

  const dLat = (Math.sin(bearing) * shiftMetres) / METRES_PER_DEG_LAT;
  const dLng = (Math.cos(bearing) * shiftMetres) / metresPerDegLng(trueLat);

  return {
    maskedCenterLat: Number((trueLat + dLat).toFixed(6)),
    maskedCenterLng: Number((trueLng + dLng).toFixed(6)),
  };
}

export function createPrivacyZone(params: {
  id?: string;
  label: string;
  trueLat: number;
  trueLng: number;
  radiusMetres: number;
  enabled?: boolean;
  rand?: () => number;
}): PrivacyZone {
  const radiusMetres = Math.round(Math.max(200, Math.min(2000, params.radiusMetres)));
  const { maskedCenterLat, maskedCenterLng } = computeRandomisedMaskedCenter(
    params.trueLat,
    params.trueLng,
    radiusMetres,
    params.rand,
  );

  return {
    id: params.id ?? `pz_${Date.now().toString(36)}_${randomIdSuffix()}`,
    label: params.label.trim() || 'Privacy Zone',
    trueLat: Number(params.trueLat.toFixed(6)),
    trueLng: Number(params.trueLng.toFixed(6)),
    maskedCenterLat,
    maskedCenterLng,
    radiusMetres,
    enabled: params.enabled ?? true,
    createdAt: Date.now(),
  };
}

function randomIdSuffix(): string {
  const c = globalThis.crypto;
  if (c?.getRandomValues) {
    const bytes = new Uint8Array(6);
    c.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return Math.random().toString(36).slice(2, 8);
}

export function rerandomisePrivacyZone(
  zone: PrivacyZone,
  rand: () => number = Math.random,
): PrivacyZone {
  const { maskedCenterLat, maskedCenterLng } = computeRandomisedMaskedCenter(
    zone.trueLat,
    zone.trueLng,
    zone.radiusMetres,
    rand,
  );
  return {
    ...zone,
    maskedCenterLat,
    maskedCenterLng,
  };
}

function isUsableZone(zone: PrivacyZone): boolean {
  return (
    zone.enabled &&
    Number.isFinite(zone.trueLat) &&
    Number.isFinite(zone.trueLng) &&
    Number.isFinite(zone.maskedCenterLat) &&
    Number.isFinite(zone.maskedCenterLng) &&
    Number.isFinite(zone.radiusMetres) &&
    zone.radiusMetres > 0
  );
}

/**
 * Radius (metres) of the publicly masked circle around `zone.maskedCenter*`.
 * Always ≥ configured radius + actual true→masked shift (+ margin), so the full configured
 * disk around the TRUE location is covered. Backward compatible with stored zones: it is
 * derived from the stored coordinates, whatever shift they were created with.
 */
export function effectiveMaskRadiusMetres(zone: PrivacyZone): number {
  const r = Math.max(0, zone.radiusMetres);
  const actualShift = haversineDistanceMetres(
    zone.trueLat,
    zone.trueLng,
    zone.maskedCenterLat,
    zone.maskedCenterLng,
  );
  const base = Math.max(r * (1 + MASK_SHIFT_MAX_FRACTION), r + actualShift);
  return base * (1 + MASK_SAFETY_MARGIN_FRACTION) + MASK_SAFETY_MARGIN_METRES;
}

/**
 * True when the point lies inside the zone's EFFECTIVE masked circle (centred on the
 * randomised masked centre). Disabled zones never match.
 */
export function isPointInsidePrivacyZone(
  lat: number,
  lng: number,
  zone: PrivacyZone,
): boolean {
  if (!isUsableZone(zone)) return false;
  const dist = haversineDistanceMetres(lat, lng, zone.maskedCenterLat, zone.maskedCenterLng);
  return dist <= effectiveMaskRadiusMetres(zone);
}

interface PreparedZone {
  lat: number;
  lng: number;
  radius: number;
}

function prepareZones(zones: readonly PrivacyZone[]): PreparedZone[] {
  return zones.filter(isUsableZone).map((z) => ({
    lat: z.maskedCenterLat,
    lng: z.maskedCenterLng,
    radius: effectiveMaskRadiusMetres(z),
  }));
}

function insideAny(lat: number, lng: number, zones: readonly PreparedZone[]): boolean {
  for (const z of zones) {
    if (haversineDistanceMetres(lat, lng, z.lat, z.lng) <= z.radius) return true;
  }
  return false;
}

function wrapDegrees(d: number): number {
  let x = d;
  while (x > 180) x -= 360;
  while (x < -180) x += 360;
  return x;
}

/**
 * Minimum distance (metres) from the zone centre to the straight segment A→B, using a local
 * equirectangular projection centred on the zone (accurate to well under 0.5% at zone scale;
 * covered by MASK_SAFETY_MARGIN_FRACTION).
 */
function chordDistanceToCentre(
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number,
  z: PreparedZone,
): number {
  const kx = SPHERE_METRES_PER_DEG * Math.cos((z.lat * Math.PI) / 180);
  const ky = SPHERE_METRES_PER_DEG;
  const ax = wrapDegrees(aLng - z.lng) * kx;
  const ay = (aLat - z.lat) * ky;
  const bx = wrapDegrees(bLng - z.lng) * kx;
  const by = (bLat - z.lat) * ky;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = 0;
  if (len2 > 0) {
    t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
  }
  const px = ax + t * dx;
  const py = ay + t * dy;
  return Math.sqrt(px * px + py * py);
}

function chordCrossesAny(
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number,
  zones: readonly PreparedZone[],
): boolean {
  for (const z of zones) {
    if (chordDistanceToCentre(aLat, aLng, bLat, bLng, z) <= z.radius) return true;
  }
  return false;
}

/**
 * True if the straight line between two [lng, lat] points passes through any enabled zone's
 * effective masked circle (exported for tests and renderers that want to double-check).
 */
export function segmentCrossesPrivacyZone(
  a: readonly [number, number],
  b: readonly [number, number],
  zones: readonly PrivacyZone[],
): boolean {
  return chordCrossesAny(a[1], a[0], b[1], b[0], prepareZones(zones));
}

function validCoordinate(p: { lat: number; lng: number }): boolean {
  return (
    Number.isFinite(p.lat) &&
    Number.isFinite(p.lng) &&
    p.lat >= -90 &&
    p.lat <= 90 &&
    p.lng >= -180 &&
    p.lng <= 180
  );
}

function roundCoord(value: number, decimals: number): number {
  const f = 10 ** decimals;
  const r = Math.round(value * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

function pathLengthMetres(points: ReadonlyArray<{ lat: number; lng: number }>): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += haversineDistanceMetres(points[i - 1].lat, points[i - 1].lng, points[i].lat, points[i].lng);
  }
  return total;
}

export interface RouteMaskOptions {
  /** Total point budget across all segments (≤ 512, zome limit). Default 512. */
  maxTotalPoints?: number;
  /** Maximum number of segments (≤ 16, zome limit). Default 16. */
  maxSegments?: number;
  /** Split when consecutive retained points are further apart than this. Default 1000 m. */
  maxGapMetres?: number;
  /**
   * Split when the time gap exceeds this AND the points moved more than
   * `minTimeGapMoveMetres` (pause then teleport, e.g. recording resumed elsewhere). Default 300 s.
   */
  maxGapSec?: number;
  minTimeGapMoveMetres?: number;
  /** Drop fragments shorter than this path length (zone-edge slivers). Default 50 m. */
  minSegmentMetres?: number;
  /** Output coordinate decimals. Default 5. */
  coordinateDecimals?: number;
}

export interface SegmentMaskResult {
  /** Disconnected [lng, lat] polylines; each ≥ 2 points, ≤ maxSegments, ≤ maxTotalPoints in total. */
  segments: Array<Array<[number, number]>>;
  /** Raw points removed because they fell inside a privacy zone. */
  maskedPointCount: number;
  /** Candidate segments dropped (too short, single point, over the segment limit, invalid). */
  segmentsRemoved: number;
  /** Raw points discarded because their coordinates were invalid. */
  invalidPointCount: number;
  /** True when at least one point was masked or one straight segment was cut by a zone. */
  privacyZoneApplied: boolean;
  /**
   * Retained raw points (in kept segments, before down-sampling). Derive any other public
   * field (e.g. elevation profile) from these only. LOCAL USE ONLY — never publish.
   */
  retainedPoints: GPSPoint[];
}

type Pt = GPSPoint;

function downsample<T>(seg: readonly T[], target: number): T[] {
  if (seg.length <= target) return [...seg];
  const out: T[] = [];
  const step = (seg.length - 1) / (target - 1);
  let last = -1;
  for (let i = 0; i < target; i += 1) {
    const idx = Math.min(seg.length - 1, Math.round(i * step));
    if (idx !== last) {
      out.push(seg[idx]);
      last = idx;
    }
  }
  return out;
}

function allocateBudget(lengths: number[], budget: number, minEach: number): number[] {
  const total = lengths.reduce((a, b) => a + b, 0);
  if (total <= budget) return [...lengths];
  const alloc = lengths.map((n) => Math.min(n, Math.max(minEach, Math.floor((budget * n) / total))));
  let sum = alloc.reduce((a, b) => a + b, 0);
  while (sum > budget) {
    let maxIdx = 0;
    for (let i = 1; i < alloc.length; i += 1) if (alloc[i] > alloc[maxIdx]) maxIdx = i;
    if (alloc[maxIdx] <= minEach) break;
    alloc[maxIdx] -= 1;
    sum -= 1;
  }
  return alloc;
}

function keepLongest<T extends { length: number }>(
  segs: T[],
  lengthOf: (s: T) => number,
  max: number,
): { kept: T[]; removed: number } {
  if (segs.length <= max) return { kept: segs, removed: 0 };
  const ranked = segs
    .map((s, i) => ({ i, len: lengthOf(s) }))
    .sort((a, b) => b.len - a.len || a.i - b.i)
    .slice(0, max)
    .map((x) => x.i)
    .sort((a, b) => a - b);
  return { kept: ranked.map((i) => segs[i]), removed: segs.length - max };
}

/**
 * Applies privacy zones to a raw track and produces disconnected public route segments.
 * Pure; never mutates `rawTrack`. With no enabled zones it still enforces the limits, gap
 * splitting and rounding.
 */
export function maskRouteToSegments(
  rawTrack: readonly GPSPoint[],
  zones: readonly PrivacyZone[],
  options: RouteMaskOptions = {},
): SegmentMaskResult {
  const maxTotalPoints = Math.max(
    ROUTE_MIN_POINTS_PER_SEGMENT,
    Math.min(ROUTE_MAX_POINTS_TOTAL, Math.floor(options.maxTotalPoints ?? ROUTE_MAX_POINTS_TOTAL)),
  );
  const maxSegments = Math.max(
    1,
    Math.min(
      ROUTE_MAX_SEGMENTS,
      Math.floor(options.maxSegments ?? ROUTE_MAX_SEGMENTS),
      Math.floor(maxTotalPoints / ROUTE_MIN_POINTS_PER_SEGMENT),
    ),
  );
  const maxGapMetres = options.maxGapMetres ?? 1000;
  const maxGapSec = options.maxGapSec ?? 300;
  const minTimeGapMove = options.minTimeGapMoveMetres ?? 100;
  const minSegmentMetres = options.minSegmentMetres ?? 50;
  const decimals = Math.max(0, Math.min(7, Math.floor(options.coordinateDecimals ?? ROUTE_COORDINATE_DECIMALS)));

  const prepared = prepareZones(zones);
  let maskedPointCount = 0;
  let invalidPointCount = 0;
  let zoneCut = false;

  // 1. Split the raw track into candidate segments.
  const candidates: Pt[][] = [];
  let current: Pt[] = [];
  const closeCurrent = () => {
    if (current.length > 0) candidates.push(current);
    current = [];
  };

  for (const pt of rawTrack) {
    if (!pt || !validCoordinate(pt)) {
      invalidPointCount += 1;
      closeCurrent();
      continue;
    }
    if (insideAny(pt.lat, pt.lng, prepared)) {
      maskedPointCount += 1;
      closeCurrent();
      continue;
    }
    const prev = current[current.length - 1];
    if (prev) {
      const d = haversineDistanceMetres(prev.lat, prev.lng, pt.lat, pt.lng);
      const dtSec =
        Number.isFinite(pt.time) && Number.isFinite(prev.time) ? (pt.time - prev.time) / 1000 : 0;
      const gap = d > maxGapMetres || (dtSec > maxGapSec && d > minTimeGapMove);
      const crosses = chordCrossesAny(prev.lat, prev.lng, pt.lat, pt.lng, prepared);
      if (crosses) zoneCut = true;
      if (gap || crosses) closeCurrent();
    }
    current.push(pt);
  }
  closeCurrent();

  // 2. Drop single points and zone-edge slivers.
  let segmentsRemoved = 0;
  let segs = candidates.filter((s) => {
    const ok = s.length >= ROUTE_MIN_POINTS_PER_SEGMENT && pathLengthMetres(s) >= minSegmentMetres;
    if (!ok) segmentsRemoved += 1;
    return ok;
  });

  // 3. Segment limit: keep the longest, in original order.
  const limited = keepLongest(segs, pathLengthMetres, maxSegments);
  segs = limited.kept;
  segmentsRemoved += limited.removed;

  const retainedPoints = segs.flat();

  // 4. Point budget + rounding.
  const alloc = allocateBudget(
    segs.map((s) => s.length),
    maxTotalPoints,
    ROUTE_MIN_POINTS_PER_SEGMENT,
  );
  let rounded: Array<Array<[number, number]>> = segs.map((s, i) => {
    const sampled = downsample(s, alloc[i]);
    const out: Array<[number, number]> = [];
    for (const p of sampled) {
      const c: [number, number] = [roundCoord(p.lng, decimals), roundCoord(p.lat, decimals)];
      const last = out[out.length - 1];
      if (!last || last[0] !== c[0] || last[1] !== c[1]) out.push(c);
    }
    return out;
  });

  // 5. Final verification on the OUTPUT geometry: down-sampling can create new straight
  //    segments that cut a zone (e.g. an arc around it), and rounding moves points slightly.
  //    Split again wherever that happens; drop any point that would now be inside.
  const verified: Array<Array<[number, number]>> = [];
  for (const seg of rounded) {
    let cur: Array<[number, number]> = [];
    for (const c of seg) {
      if (insideAny(c[1], c[0], prepared)) {
        if (cur.length > 0) verified.push(cur);
        cur = [];
        zoneCut = true;
        continue;
      }
      const prev = cur[cur.length - 1];
      if (prev && chordCrossesAny(prev[1], prev[0], c[1], c[0], prepared)) {
        verified.push(cur);
        cur = [];
        zoneCut = true;
      }
      cur.push(c);
    }
    if (cur.length > 0) verified.push(cur);
  }
  rounded = verified.filter((s) => {
    const ok = s.length >= ROUTE_MIN_POINTS_PER_SEGMENT;
    if (!ok) segmentsRemoved += 1;
    return ok;
  });
  const lenOf = (s: Array<[number, number]>) =>
    pathLengthMetres(s.map(([lng, lat]) => ({ lat, lng })));
  const finalLimited = keepLongest(rounded, lenOf, maxSegments);
  segmentsRemoved += finalLimited.removed;

  return {
    segments: finalLimited.kept,
    maskedPointCount,
    segmentsRemoved,
    invalidPointCount,
    privacyZoneApplied: maskedPointCount > 0 || zoneCut,
    retainedPoints,
  };
}

/**
 * Applies `maskRouteToSegments` to an already-public route (e.g. an existing entry's
 * segments when the raw track is unavailable). Used to re-mask when zones change.
 */
export function maskPublicSegments(
  segments: ReadonlyArray<ReadonlyArray<readonly [number, number]>>,
  zones: readonly PrivacyZone[],
  options: RouteMaskOptions = {},
): SegmentMaskResult {
  // Treat each input segment as its own track (separated by an invalid marker) so existing
  // disconnections are preserved. Times are unknown, so only distance gaps apply.
  const track: GPSPoint[] = [];
  const separator = { lat: Number.NaN, lng: Number.NaN, time: 0 } as GPSPoint;
  let separators = 0;
  segments.forEach((seg, i) => {
    if (i > 0) {
      track.push(separator);
      separators += 1;
    }
    for (const p of seg) {
      if (Array.isArray(p) && p.length === 2) track.push({ lng: p[0], lat: p[1], time: 0 });
      else track.push(separator);
    }
  });
  const result = maskRouteToSegments(track, zones, options);
  return { ...result, invalidPointCount: Math.max(0, result.invalidPointCount - separators) };
}

export interface PrivacyMaskResult {
  /**
   * LEGACY single polyline. To avoid bridging masked sections it contains only the longest
   * disconnected segment when masking split the route; use `publicRouteSegments`.
   */
  publicRoutePoints: Array<[number, number]>;
  /** Disconnected segments (preferred). */
  publicRouteSegments: Array<Array<[number, number]>>;
  maskedPointCount: number;
  privacyZoneApplied: boolean;
}

/**
 * Strips all GPS points within any enabled zone's effective masked circle and splits the
 * route at every removed section. Kept for existing callers (Local Demo Mode).
 * Never mutates `rawTrack`.
 */
export function applyPrivacyZones(
  rawTrack: readonly GPSPoint[],
  zones: readonly PrivacyZone[],
  maxPoints = 96,
): PrivacyMaskResult {
  if (rawTrack.length === 0) {
    return {
      publicRoutePoints: [],
      publicRouteSegments: [],
      maskedPointCount: 0,
      privacyZoneApplied: false,
    };
  }
  const result = maskRouteToSegments(rawTrack, zones, { maxTotalPoints: maxPoints });
  let longest: Array<[number, number]> = [];
  for (const seg of result.segments) {
    if (seg.length > longest.length) longest = seg;
  }
  return {
    publicRoutePoints: result.segments.length <= 1 ? (result.segments[0] ?? []) : longest,
    publicRouteSegments: result.segments,
    maskedPointCount: result.maskedPointCount,
    privacyZoneApplied: result.privacyZoneApplied,
  };
}

/**
 * Generates a closed GeoJSON ring of [lng, lat] coordinates representing a circle on Earth.
 */
export function generateCirclePolygonCoords(
  centerLat: number,
  centerLng: number,
  radiusMetres: number,
  segments = 48,
): Array<[number, number]> {
  const mPerDegLng = metresPerDegLng(centerLat);
  const ring: Array<[number, number]> = [];
  for (let i = 0; i <= segments; i += 1) {
    const angle = (i / segments) * Math.PI * 2;
    const lat = centerLat + (Math.sin(angle) * radiusMetres) / METRES_PER_DEG_LAT;
    const lng = centerLng + (Math.cos(angle) * radiusMetres) / mPerDegLng;
    ring.push([Number(lng.toFixed(6)), Number(lat.toFixed(6))]);
  }
  return ring;
}
