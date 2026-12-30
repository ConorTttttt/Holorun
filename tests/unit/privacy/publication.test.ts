import { describe, expect, it } from 'vitest';
import { haversineDistanceMetres } from '../../../src/domain/analytics';
import { createPrivacyZone, maskRouteToSegments } from '../../../src/domain/privacyZones';
import type { ActivityEntry } from '../../../src/domain/types';
import { assertSafeOutgoingPayload } from '../../../src/privacy/outgoingGuard';
import {
  buildPublicationPayload,
  PublicationSanitiserError,
} from '../../../src/privacy/publication';
import { homeLoopTrack, minDistanceSegmentToPoint, seededRand } from './helpers';

const HOME = { lat: 47.3769, lng: 8.5417 };
const SUMMARY_KEYS = [
  'title', 'description', 'activityType', 'startedAt', 'distanceMetres', 'movingTimeSec',
  'elapsedTimeSec', 'elevationGainMetres', 'avgSpeedMps', 'maxSpeedMps', 'avgHeartRateBpm',
  'avgPowerWatts', 'avgCadenceRpm', 'route', 'elevationProfile', 'sourceDevice', 'editedTotals',
  'hideBiometrics', 'hideMap',
].sort();

function baseEntry(over: Partial<ActivityEntry> = {}): ActivityEntry {
  return {
    title: 'Morning loop',
    description: 'Easy run',
    activityType: 'running',
    startedAt: Date.UTC(2026, 5, 1, 6),
    distanceMetres: 12_000,
    movingTimeSec: 3600,
    elapsedTimeSec: 3700,
    elevationGainMetres: 120,
    avgSpeedMps: 3.3,
    maxSpeedMps: 5.1,
    avgHeartRateBpm: 148,
    avgPowerWatts: 250,
    avgCadenceRpm: 172,
    visibility: 'public',
    clubId: 'club-x',
    syncState: 'published_dht',
    sharingStatus: 'published',
    sourceDevice: 'Garmin Forerunner 965',
    ...over,
  };
}

function protects(segments: Array<Array<[number, number]>>, r: number) {
  for (const seg of segments) {
    for (const [lng, lat] of seg) expect(haversineDistanceMetres(lat, lng, HOME.lat, HOME.lng)).toBeGreaterThanOrEqual(r);
    for (let i = 1; i < seg.length; i += 1) expect(minDistanceSegmentToPoint(seg[i - 1], seg[i], HOME)).toBeGreaterThanOrEqual(r);
  }
}

describe('buildPublicationPayload', () => {
  const zone = createPrivacyZone({ label: 'Home', trueLat: HOME.lat, trueLng: HOME.lng, radiusMetres: 600, rand: seededRand(7) });
  // Elevation 4321 m inside 1.6 km of home, 100 m elsewhere: the profile must not show 4321.
  const rawTrack = homeLoopTrack(HOME.lat, HOME.lng, {
    ele: (p) => (haversineDistanceMetres(p.lat, p.lng, HOME.lat, HOME.lng) < 600 ? 4321 : 100),
  });

  it('emits exactly the zome ActivitySummary fields and strips non-contract fields', () => {
    const { summary, report } = buildPublicationPayload(baseEntry(), { rawTrack, zones: [zone] });
    expect(Object.keys(summary).sort()).toEqual(SUMMARY_KEYS);
    for (const f of ['visibility', 'clubId', 'syncState', 'sharingStatus']) expect(report.strippedFields).toContain(f);
    expect(JSON.stringify(summary)).not.toMatch(/rawGpsTrack|originalFileName|trueLat|maskedCenter|"hr"|"time"/);
  });

  it('applies privacy zones to the route BEFORE publication and derives elevation from retained points only', () => {
    const { summary, report } = buildPublicationPayload(baseEntry(), { rawTrack, zones: [zone] });
    expect(report.routeSource).toBe('raw_track');
    expect(report.privacyZoneApplied).toBe(true);
    expect(report.maskedPointCount).toBeGreaterThan(0);
    expect(summary.route).not.toBeNull();
    protects(summary.route!.segments, 600);
    expect(summary.route!.segments.length).toBeGreaterThan(1);
    expect(summary.elevationProfile.length).toBeGreaterThan(0);
    expect(summary.elevationProfile.length).toBeLessThanOrEqual(128);
    expect(summary.elevationProfile).not.toContain(4321);
  });

  it('hideMap removes route and elevation profile entirely', () => {
    const { summary, report } = buildPublicationPayload(
      baseEntry({ hideMap: true, elevationProfile: [1, 2, 3], publicRoutePoints: [[8.5, 47.3], [8.6, 47.4]] }),
      { rawTrack, zones: [zone] },
    );
    expect(summary.route).toBeNull();
    expect(summary.elevationProfile).toEqual([]);
    expect(summary.hideMap).toBe(true);
    expect(report.strippedFields).toEqual(expect.arrayContaining(['route', 'elevationProfile']));
  });

  it('hideBiometrics removes HR, power and cadence', () => {
    const { summary, report } = buildPublicationPayload(baseEntry({ hideBiometrics: true }), { zones: [] });
    expect(summary.avgHeartRateBpm).toBeNull();
    expect(summary.avgPowerWatts).toBeNull();
    expect(summary.avgCadenceRpm).toBeNull();
    expect(summary.hideBiometrics).toBe(true);
    expect(report.strippedFields).toEqual(expect.arrayContaining(['avgHeartRateBpm', 'avgPowerWatts', 'avgCadenceRpm']));
  });

  it('hides body stats on a public activity unless sharing was explicitly chosen', () => {
    const byDefault = buildPublicationPayload(baseEntry(), { zones: [] }).summary;
    expect(byDefault).toMatchObject({ hideBiometrics: true, avgHeartRateBpm: null, avgPowerWatts: null, avgCadenceRpm: null });
    const shared = buildPublicationPayload(baseEntry({ hideBiometrics: false }), { zones: [] }).summary;
    expect(shared).toMatchObject({ hideBiometrics: false, avgHeartRateBpm: 148, avgPowerWatts: 250, avgCadenceRpm: 172 });
  });

  it('keeps body stats in the owner-only summary of a private activity', () => {
    const { summary } = buildPublicationPayload(baseEntry({ visibility: 'private' }), { zones: [] });
    expect(summary).toMatchObject({ hideBiometrics: false, avgHeartRateBpm: 148 });
  });

  it('re-masks an existing public route when zones change, and drops its elevation profile', () => {
    const previouslyPublic = maskRouteToSegments(rawTrack, []).segments; // published before the zone existed
    const entry = baseEntry({ publicRouteSegments: previouslyPublic, elevationProfile: [100, 4321, 100] });
    const before = buildPublicationPayload(entry, { zones: [] });
    expect(before.summary.elevationProfile).toEqual([100, 4321, 100]);
    const after = buildPublicationPayload(entry, { zones: [zone] });
    expect(after.report.routeSource).toBe('existing_route');
    expect(after.report.privacyZoneApplied).toBe(true);
    protects(after.summary.route!.segments, 600);
    expect(after.summary.elevationProfile).toEqual([]);
    expect(after.report.strippedFields).toContain('elevationProfile');
  });

  it('legacy publicRoutePoints are re-masked too', () => {
    const legacy = maskRouteToSegments(rawTrack, [], { maxTotalPoints: 96, maxGapMetres: 1e9 }).segments.flat();
    const { summary } = buildPublicationPayload(baseEntry({ publicRoutePoints: legacy }), { zones: [zone] });
    protects(summary.route!.segments, 600);
  });

  it('enforces route limits and text byte limits', () => {
    const { summary, report } = buildPublicationPayload(
      baseEntry({ title: '🏃'.repeat(100), sourceDevice: 'x'.repeat(200) }),
      { rawTrack, zones: [] },
    );
    expect(new TextEncoder().encode(summary.title).length).toBeLessThanOrEqual(120);
    expect(summary.title).toBe('🏃'.repeat(30));
    expect(summary.sourceDevice!.length).toBe(80);
    expect([...report.truncatedFields].sort()).toEqual(['sourceDevice', 'title']);
    const pts = summary.route!.segments.reduce((n, s) => n + s.length, 0);
    expect(pts).toBeLessThanOrEqual(512);
    expect(summary.route!.segments.length).toBeLessThanOrEqual(16);
  });

  it('rejects invalid numbers without echoing the value', () => {
    expect(() => buildPublicationPayload(baseEntry({ distanceMetres: Number.NaN }), { zones: [] })).toThrow(PublicationSanitiserError);
    try {
      buildPublicationPayload(baseEntry({ avgHeartRateBpm: 987654 }), { zones: [] });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(PublicationSanitiserError);
      expect((err as PublicationSanitiserError).field).toBe('avgHeartRateBpm');
      expect((err as Error).message).not.toContain('987654');
    }
  });

  it('rejects a blank title (the zome would reject TITLE_EMPTY)', () => {
    expect(() => buildPublicationPayload(baseEntry({ title: '   ' }), { zones: [] })).toThrow(PublicationSanitiserError);
  });

  it('fails closed when zones are not supplied', () => {
    expect(() =>
      buildPublicationPayload(baseEntry(), {} as unknown as { zones: [] }),
    ).toThrow(PublicationSanitiserError);
  });

  it('output passes the outgoing payload guard', () => {
    const { summary } = buildPublicationPayload(baseEntry(), { rawTrack, zones: [zone] });
    expect(() => assertSafeOutgoingPayload('create_activity', { summary, visibility: 'public', confirm_public: true })).not.toThrow();
  });
});
