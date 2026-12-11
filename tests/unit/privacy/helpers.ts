import { haversineDistanceMetres } from '../../../src/domain/analytics';
import type { GPSPoint } from '../../../src/domain/types';

/** Deterministic PRNG (mulberry32) for reproducible zone randomisation. */
export function seededRand(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const M_PER_DEG = (6_371_000 * Math.PI) / 180;

/** Point at (east, north) metres from an origin. */
export function offset(lat: number, lng: number, east: number, north: number): { lat: number; lng: number } {
  return {
    lat: lat + north / M_PER_DEG,
    lng: lng + east / (M_PER_DEG * Math.cos((lat * Math.PI) / 180)),
  };
}

/**
 * Out-and-back style loop that STARTS and ENDS at the origin (the "home"), sampled every
 * `stepMetres`, with a wiggle so it is not a straight line. ~1 point per second.
 */
export function homeLoopTrack(lat: number, lng: number, opts: { radiusOut?: number; stepMetres?: number; ele?: (p: { lat: number; lng: number }) => number } = {}): GPSPoint[] {
  const out = opts.radiusOut ?? 4000;
  const step = opts.stepMetres ?? 10;
  const pts: GPSPoint[] = [];
  const t0 = Date.UTC(2026, 5, 1, 6, 0, 0);
  let t = t0;
  const push = (e: number, n: number) => {
    const p = offset(lat, lng, e, n);
    pts.push({ ...p, time: t, ele: opts.ele ? opts.ele(p) : 100, hr: 140, power: 200, cadence: 85 });
    t += 1000;
  };
  // leg 1: east from home with a wiggle
  for (let d = 0; d <= out; d += step) push(d, 60 * Math.sin(d / 300));
  // leg 2: northern arc (centre (out/2, 0)) back to home
  const r = out / 2;
  for (let a = 0; a <= Math.PI; a += step / r) push(out / 2 + r * Math.cos(a), r * Math.sin(a));
  // leg 3: west and back again, passing straight through home twice
  for (let d = 0; d <= out / 2; d += step) push(-d, 40 * Math.sin(d / 200));
  for (let d = out / 2; d >= 0; d -= step) push(-d, -40 * Math.sin(d / 200));
  push(0, 0);
  return pts;
}

/** Minimum haversine distance from `c` to the straight segment a→b (dense sampling). */
export function minDistanceSegmentToPoint(
  a: [number, number],
  b: [number, number],
  c: { lat: number; lng: number },
  samples = 200,
): number {
  let min = Infinity;
  for (let i = 0; i <= samples; i += 1) {
    const f = i / samples;
    const lng = a[0] + (b[0] - a[0]) * f;
    const lat = a[1] + (b[1] - a[1]) * f;
    min = Math.min(min, haversineDistanceMetres(lat, lng, c.lat, c.lng));
  }
  return min;
}
