/**
 * QA-owned geometry helpers (independent of the code under test) for privacy assertions.
 */
import type { GPSPoint } from '../../src/domain/types';

const R = 6_371_000;
const toRad = (d: number) => (d * Math.PI) / 180;

export function haversine(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Point at (east, north) metres from an origin. */
export function offset(lat: number, lng: number, east: number, north: number): { lat: number; lng: number } {
  const mPerDeg = (R * Math.PI) / 180;
  return { lat: lat + north / mPerDeg, lng: lng + east / (mPerDeg * Math.cos(toRad(lat))) };
}

/** Minimum distance (m) from point c to the straight segment a->b ([lng,lat] pairs). */
export function segmentDistance(a: [number, number], b: [number, number], c: { lat: number; lng: number }): number {
  let min = Infinity;
  const n = 400;
  for (let i = 0; i <= n; i += 1) {
    const f = i / n;
    min = Math.min(min, haversine(a[1] + (b[1] - a[1]) * f, a[0] + (b[0] - a[0]) * f, c.lat, c.lng));
  }
  return min;
}

/** Closest approach of a segmented public route to `c`: points and connecting chords. */
export function routeClosestApproach(segments: Array<Array<[number, number]>>, c: { lat: number; lng: number }): number {
  let min = Infinity;
  for (const seg of segments) {
    for (let i = 0; i < seg.length; i += 1) {
      min = Math.min(min, haversine(seg[i][1], seg[i][0], c.lat, c.lng));
      if (i > 0) min = Math.min(min, segmentDistance(seg[i - 1], seg[i], c));
    }
  }
  return min;
}

/**
 * A synthetic 1 Hz track that starts at `home`, goes ~2.5 km east, loops north and back
 * THROUGH home, then west and back to home. Per-sample HR/power/cadence included.
 */
export function syntheticTrackThroughHome(home: { lat: number; lng: number }, startMs: number): GPSPoint[] {
  const pts: GPSPoint[] = [];
  let t = startMs;
  const push = (e: number, n: number) => {
    const p = offset(home.lat, home.lng, e, n);
    pts.push({ lat: p.lat, lng: p.lng, ele: 100 + n / 100, time: t, hr: 120 + (pts.length % 40), power: 180, cadence: 85 });
    t += 1000;
  };
  for (let d = 0; d <= 2500; d += 10) push(d, 30 * Math.sin(d / 250));
  const r = 1250;
  for (let a = 0; a <= Math.PI; a += 10 / r) push(1250 + r * Math.cos(a), r * Math.sin(a));
  for (let d = 0; d <= 1500; d += 10) push(-d, 20 * Math.sin(d / 150));
  for (let d = 1500; d >= 0; d -= 10) push(-d, -20 * Math.sin(d / 150));
  push(0, 0);
  return pts;
}

/**
 * Text renderings that would reveal a true location if found in a payload or stored bytes:
 * each coordinate at full (6 dp) precision, and the [lng,lat] pair at 5 and 4 dp. A single
 * coordinate at <= 5 dp is NOT a needle (any point on the same parallel shares it).
 */
export function locationNeedles(p: { lat: number; lng: number }): string[] {
  const pair = (d: number) => `${Number(p.lng.toFixed(d))},${Number(p.lat.toFixed(d))}`;
  return [p.lat.toFixed(6), p.lng.toFixed(6), pair(5), pair(4)];
}
