import { describe, expect, it } from 'vitest';
import { haversineDistanceMetres } from '../../../src/domain/analytics';
import {
  applyPrivacyZones,
  computeRandomisedMaskedCenter,
  createPrivacyZone,
  effectiveMaskRadiusMetres,
  isPointInsidePrivacyZone,
  maskPublicSegments,
  maskRouteToSegments,
  MASK_SHIFT_MAX_FRACTION,
  ROUTE_MAX_POINTS_TOTAL,
  ROUTE_MAX_SEGMENTS,
} from '../../../src/domain/privacyZones';
import type { GPSPoint, PrivacyZone } from '../../../src/domain/types';
import { homeLoopTrack, minDistanceSegmentToPoint, offset, seededRand } from './helpers';

const HOME = { lat: 54.6013, lng: -3.1347 };

function assertRouteProtects(
  segments: Array<Array<[number, number]>>,
  trueCentres: Array<{ lat: number; lng: number; r: number }>,
) {
  expect(segments.length).toBeLessThanOrEqual(ROUTE_MAX_SEGMENTS);
  const total = segments.reduce((n, s) => n + s.length, 0);
  expect(total).toBeLessThanOrEqual(ROUTE_MAX_POINTS_TOTAL);
  for (const seg of segments) {
    expect(seg.length).toBeGreaterThanOrEqual(2);
    for (const [lng, lat] of seg) {
      for (const c of trueCentres) {
        expect(haversineDistanceMetres(lat, lng, c.lat, c.lng)).toBeGreaterThanOrEqual(c.r);
      }
    }
    for (let i = 1; i < seg.length; i += 1) {
      for (const c of trueCentres) {
        expect(minDistanceSegmentToPoint(seg[i - 1], seg[i], c)).toBeGreaterThanOrEqual(c.r);
      }
    }
  }
}

describe('privacy zone masking (TRUE location protection)', () => {
  it('never keeps a point or a straight segment within the configured radius of the TRUE location (200 random zones)', () => {
    const track = homeLoopTrack(HOME.lat, HOME.lng);
    for (let seed = 1; seed <= 200; seed += 1) {
      const rand = seededRand(seed);
      const radius = 200 + Math.floor(rand() * 1800);
      const zone = createPrivacyZone({ label: 'Home', trueLat: HOME.lat, trueLng: HOME.lng, radiusMetres: radius, rand });
      const result = maskRouteToSegments(track, [zone]);
      expect(result.maskedPointCount).toBeGreaterThan(0);
      expect(result.privacyZoneApplied).toBe(true);
      assertRouteProtects(result.segments, [{ lat: zone.trueLat, lng: zone.trueLng, r: zone.radiusMetres }]);
    }
  });

  it('covers the worst-case shift (55% of r) that the previous scheme left exposed', () => {
    // rand() → 0.9999 gives the maximum 55% shift.
    const zone = createPrivacyZone({ label: 'Home', trueLat: HOME.lat, trueLng: HOME.lng, radiusMetres: 1000, rand: () => 0.9999 });
    const shift = haversineDistanceMetres(zone.trueLat, zone.trueLng, zone.maskedCenterLat, zone.maskedCenterLng);
    expect(shift).toBeGreaterThan(0.5 * zone.radiusMetres);
    // A point 0.9·r from the TRUE location on the far side from the masked centre: the old
    // check (radius r around the masked centre) would have published it.
    const bearingAway = {
      east: (zone.trueLng - zone.maskedCenterLng) * Math.cos((HOME.lat * Math.PI) / 180),
      north: zone.trueLat - zone.maskedCenterLat,
    };
    const norm = Math.hypot(bearingAway.east, bearingAway.north);
    const p = offset(zone.trueLat, zone.trueLng, (bearingAway.east / norm) * 900, (bearingAway.north / norm) * 900);
    expect(haversineDistanceMetres(p.lat, p.lng, zone.maskedCenterLat, zone.maskedCenterLng)).toBeGreaterThan(zone.radiusMetres);
    expect(isPointInsidePrivacyZone(p.lat, p.lng, zone)).toBe(true);
    expect(effectiveMaskRadiusMetres(zone)).toBeGreaterThanOrEqual(zone.radiusMetres + shift);
  });

  it('effective radius does not depend on the random shift (gap size reveals no offset)', () => {
    const a = createPrivacyZone({ label: 'a', trueLat: HOME.lat, trueLng: HOME.lng, radiusMetres: 800, rand: seededRand(3) });
    const b = createPrivacyZone({ label: 'b', trueLat: HOME.lat, trueLng: HOME.lng, radiusMetres: 800, rand: seededRand(99) });
    expect(Math.abs(effectiveMaskRadiusMetres(a) - effectiveMaskRadiusMetres(b))).toBeLessThan(1e-6);
    expect(effectiveMaskRadiusMetres(a)).toBeGreaterThanOrEqual(800 * (1 + MASK_SHIFT_MAX_FRACTION));
  });

  it('stays safe for legacy stored zones whose masked centre is further than 55% away', () => {
    const far = offset(HOME.lat, HOME.lng, 900, 0); // shift 0.9·r
    const zone: PrivacyZone = {
      id: 'legacy', label: 'Legacy', trueLat: HOME.lat, trueLng: HOME.lng,
      maskedCenterLat: far.lat, maskedCenterLng: far.lng, radiusMetres: 1000, enabled: true, createdAt: 1,
    };
    const result = maskRouteToSegments(homeLoopTrack(HOME.lat, HOME.lng), [zone]);
    assertRouteProtects(result.segments, [{ lat: HOME.lat, lng: HOME.lng, r: 1000 }]);
  });

  it('splits a sparse track whose straight segment would cross a zone without any point inside it', () => {
    const zone = createPrivacyZone({ label: 'Home', trueLat: HOME.lat, trueLng: HOME.lng, radiusMetres: 300, rand: seededRand(5) });
    const west = offset(HOME.lat, HOME.lng, -3000, 0);
    const westNear = offset(HOME.lat, HOME.lng, -2500, 0);
    const east = offset(HOME.lat, HOME.lng, 2500, 0);
    const eastFar = offset(HOME.lat, HOME.lng, 3000, 0);
    const track: GPSPoint[] = [
      { ...west, time: 0 },
      { ...westNear, time: 60_000 },
      { ...east, time: 120_000 },
      { ...eastFar, time: 180_000 },
    ];
    const result = maskRouteToSegments(track, [zone], { maxGapMetres: 100_000 });
    expect(result.maskedPointCount).toBe(0);
    expect(result.privacyZoneApplied).toBe(true);
    expect(result.segments).toHaveLength(2);
    assertRouteProtects(result.segments, [{ lat: HOME.lat, lng: HOME.lng, r: 300 }]);
  });

  it('down-sampling never re-creates a straight line across a zone (arc around a zone, tiny budget)', () => {
    const zone = createPrivacyZone({ label: 'Home', trueLat: HOME.lat, trueLng: HOME.lng, radiusMetres: 500, rand: seededRand(11) });
    // Half circle of radius 1.2 km around home: all points outside the zone, but a coarse
    // chord between the arc ends passes straight through it.
    const track: GPSPoint[] = [];
    for (let a = 0; a <= Math.PI; a += 0.01) {
      track.push({ ...offset(HOME.lat, HOME.lng, 1200 * Math.cos(a), 1200 * Math.sin(a)), time: a * 1e5 });
    }
    const result = maskRouteToSegments(track, [zone], { maxTotalPoints: 4 });
    assertRouteProtects(result.segments, [{ lat: HOME.lat, lng: HOME.lng, r: 500 }]);
  });

  it('splits on large time/distance gaps and drops tiny fragments', () => {
    const a = offset(HOME.lat, HOME.lng, 10_000, 0);
    const track: GPSPoint[] = [];
    for (let i = 0; i < 50; i += 1) track.push({ ...offset(a.lat, a.lng, i * 10, 0), time: i * 1000 });
    // teleport 5 km after a 20-minute pause
    for (let i = 0; i < 50; i += 1) track.push({ ...offset(a.lat, a.lng, 5000 + i * 10, 0), time: 1_250_000 + i * 1000 });
    // a two-point 15 m sliver after another gap
    track.push({ ...offset(a.lat, a.lng, 9000, 0), time: 2_000_000 });
    track.push({ ...offset(a.lat, a.lng, 9015, 0), time: 2_001_000 });
    const result = maskRouteToSegments(track, []);
    expect(result.segments).toHaveLength(2);
    expect(result.segmentsRemoved).toBe(1);
    expect(result.privacyZoneApplied).toBe(false);
  });

  it('enforces ≤ 16 segments and ≤ 512 points with many zones', () => {
    const zones: PrivacyZone[] = [];
    const track: GPSPoint[] = [];
    for (let i = 0; i < 20000; i += 1) track.push({ ...offset(HOME.lat, HOME.lng, i * 5, 0), time: i * 1000 });
    for (let k = 1; k <= 25; k += 1) {
      const c = offset(HOME.lat, HOME.lng, k * 3800, 0);
      zones.push(createPrivacyZone({ id: `z${k}`, label: `z${k}`, trueLat: c.lat, trueLng: c.lng, radiusMetres: 200, rand: seededRand(k) }));
    }
    const result = maskRouteToSegments(track, zones);
    expect(result.segments.length).toBe(ROUTE_MAX_SEGMENTS);
    expect(result.segmentsRemoved).toBeGreaterThan(0);
    assertRouteProtects(result.segments, zones.map((z) => ({ lat: z.trueLat, lng: z.trueLng, r: z.radiusMetres })));
  });

  it('rounds coordinates to 5 decimal places', () => {
    const result = maskRouteToSegments(homeLoopTrack(HOME.lat, HOME.lng), []);
    for (const seg of result.segments) {
      for (const [lng, lat] of seg) {
        expect(Math.abs(lng * 1e5 - Math.round(lng * 1e5))).toBeLessThan(1e-6);
        expect(Math.abs(lat * 1e5 - Math.round(lat * 1e5))).toBeLessThan(1e-6);
      }
    }
  });

  it('ignores disabled zones and invalid points', () => {
    const zone = { ...createPrivacyZone({ label: 'Home', trueLat: HOME.lat, trueLng: HOME.lng, radiusMetres: 500 }), enabled: false };
    const track = homeLoopTrack(HOME.lat, HOME.lng);
    track.splice(10, 0, { lat: Number.NaN, lng: 0, time: 0 });
    const result = maskRouteToSegments(track, [zone]);
    expect(result.maskedPointCount).toBe(0);
    expect(result.invalidPointCount).toBe(1);
  });

  it('re-masks already-public segments when a zone is added later', () => {
    const unmasked = maskRouteToSegments(homeLoopTrack(HOME.lat, HOME.lng), []);
    const zone = createPrivacyZone({ label: 'Home', trueLat: HOME.lat, trueLng: HOME.lng, radiusMetres: 700, rand: seededRand(42) });
    const remasked = maskPublicSegments(unmasked.segments, [zone]);
    expect(remasked.maskedPointCount).toBeGreaterThan(0);
    assertRouteProtects(remasked.segments, [{ lat: HOME.lat, lng: HOME.lng, r: 700 }]);
  });

  it('legacy applyPrivacyZones keeps its signature, returns segments and never bridges a gap', () => {
    const zone = createPrivacyZone({ label: 'Home', trueLat: HOME.lat, trueLng: HOME.lng, radiusMetres: 600, rand: seededRand(8) });
    const res = applyPrivacyZones(homeLoopTrack(HOME.lat, HOME.lng), [zone], 96);
    expect(res.privacyZoneApplied).toBe(true);
    expect(res.publicRouteSegments.length).toBeGreaterThan(1);
    expect(res.publicRouteSegments.flat().length).toBeLessThanOrEqual(96);
    // legacy single polyline = one of the segments, so drawing it bridges nothing
    expect(res.publicRouteSegments).toContainEqual(res.publicRoutePoints);
    assertRouteProtects([res.publicRoutePoints], [{ lat: HOME.lat, lng: HOME.lng, r: 600 }]);
  });

  it('masked centre shift stays within 20%–55% of the radius', () => {
    for (let s = 1; s < 100; s += 1) {
      const c = computeRandomisedMaskedCenter(HOME.lat, HOME.lng, 1000, seededRand(s));
      const d = haversineDistanceMetres(HOME.lat, HOME.lng, c.maskedCenterLat, c.maskedCenterLng);
      expect(d).toBeGreaterThan(190);
      expect(d).toBeLessThan(560);
    }
  });
});
