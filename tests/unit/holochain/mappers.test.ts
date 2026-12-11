import { describe, expect, it } from 'vitest';
import { decodeHashFromBase64, encodeHashToBase64 } from '@holochain/client';
import {
  boundRouteSegments,
  decodeHash,
  encodeHash,
  expectedSharingStatus,
  flattenRouteSegments,
  fromActionHashB64,
  isLocalChangeSignal,
  isValidHashB64,
  isVisibilityClassChange,
  mapActivityRecord,
  mapKudos,
  mapProfileRecord,
  mapRecordMeta,
  microsToMillis,
  millisToMicros,
  profileEntryToWire,
  signalZomeToEventType,
  standardBase64ToBytes,
  bytesToStandardBase64,
  toActionHashB64,
  toAgentPubKeyB64,
} from '../../../src/holochain/mappers';
import { TrailMeshNetworkError } from '../../../src/holochain/errors';
import { unitFixtureHashes, wireActivity, wireMeta, wireSummary } from './fixtures';

describe('timestamps (µs <-> ms)', () => {
  it('floors microseconds to milliseconds', () => {
    expect(microsToMillis(1_765_000_000_123_456)).toBe(1_765_000_000_123);
    expect(microsToMillis(999)).toBe(0);
    expect(microsToMillis(BigInt('1765000000123456'))).toBe(1_765_000_000_123);
  });
  it('ms -> µs is exact and round-trips', () => {
    const ms = 1_765_000_000_123;
    expect(millisToMicros(ms)).toBe(1_765_000_000_123_000);
    expect(microsToMillis(millisToMicros(ms))).toBe(ms);
    expect(Number.isSafeInteger(millisToMicros(Date.UTC(2100, 0, 1)))).toBe(true);
  });
});

describe('hash encoding (unit fixtures from fakeXHash)', () => {
  it('round-trips action/agent/entry hashes', async () => {
    const h = await unitFixtureHashes();
    const a = toActionHashB64(h.action);
    expect(a.startsWith('u')).toBe(true);
    expect(a).toBe(encodeHashToBase64(h.action));
    expect(fromActionHashB64(a)).toEqual(h.action);
    expect(decodeHashFromBase64(toAgentPubKeyB64(h.agent))).toEqual(h.agent);
    expect(encodeHash(h.entry, 'entry')).toBe(encodeHashToBase64(h.entry));
  });
  it('rejects hashes of the wrong kind or length', async () => {
    const h = await unitFixtureHashes();
    expect(() => encodeHash(h.agent, 'action')).toThrow(TrailMeshNetworkError);
    expect(() => encodeHash(h.action.slice(0, 38), 'action')).toThrow(TrailMeshNetworkError);
    expect(() => decodeHash(encodeHashToBase64(h.agent), 'action')).toThrow(TrailMeshNetworkError);
    expect(() => decodeHash('not-a-hash', 'action')).toThrow(TrailMeshNetworkError);
    expect(() => decodeHash('u!!!', 'action')).toThrow(TrailMeshNetworkError);
    expect(isValidHashB64(encodeHashToBase64(h.action), 'action')).toBe(true);
    expect(isValidHashB64(encodeHashToBase64(h.action), 'agent')).toBe(false);
  });
  it('INVALID_INPUT error text never echoes the input', () => {
    try {
      decodeHash('uSECRETVALUE', 'action');
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).not.toContain('SECRETVALUE');
      expect((e as TrailMeshNetworkError).code).toBe('INVALID_INPUT');
    }
  });
});

describe('record mapping', () => {
  it('maps RecordMeta from actions (ms timestamps, b64 hashes)', async () => {
    const m = mapRecordMeta(await wireMeta(1_765_000_100_000_500));
    expect(m.createdAt).toBe(1_765_000_000_999);
    expect(m.updatedAt).toBe(1_765_000_100_000);
    expect(m.originalActionHash).not.toBe(m.actionHash);
    const m2 = mapRecordMeta(await wireMeta(null));
    expect(m2.updatedAt).toBeUndefined();
    expect(m2.originalActionHash).toBe(m2.actionHash);
  });
  it('maps an activity record including segmented route', async () => {
    const r = mapActivityRecord(await wireActivity());
    expect(r.entry.title).toBe('Unit fixture ride');
    expect(r.entry.activityType).toBe('road_cycling');
    expect(r.entry.startedAt).toBe(1_765_000_000_123);
    expect(r.entry.sharingStatus).toBe('published');
    expect(r.entry.syncState).toBe('published_dht');
    expect(r.entry.publicRouteSegments).toHaveLength(2);
    expect(r.entry.publicRoutePoints).toHaveLength(5);
    expect(r.entry.avgPowerWatts).toBeUndefined();
    expect(r.entry.avgHeartRateBpm).toBe(140);
  });
  it('private/restricted records map to local_private', async () => {
    const r = mapActivityRecord(
      await wireActivity({ visibility: 'followers', sharing_status: 'restricted_unavailable' }),
    );
    expect(r.entry.syncState).toBe('local_private');
    expect(r.entry.sharingStatus).toBe('restricted_unavailable');
    expect(r.entry.visibility).toBe('followers');
  });
  it('drops degenerate route segments and has no route when hidden', async () => {
    const r = mapActivityRecord(
      await wireActivity({ summary: wireSummary({ route: { segments: [[[0, 0]]] } }) }),
    );
    expect(r.entry.publicRouteSegments).toBeUndefined();
    const r2 = mapActivityRecord(await wireActivity({ summary: wireSummary({ route: null, hide_map: true }) }));
    expect(r2.entry.publicRoutePoints).toBeUndefined();
  });
  it('maps kudos and profiles (others get default prefs)', async () => {
    const h = await unitFixtureHashes();
    const k = mapKudos(toActionHashB64(h.action), [
      { giver: h.agent, link_action_hash: h.action2, created_at: 2_000_000 },
    ]);
    expect(k[0].author).toBe(toAgentPubKeyB64(h.agent));
    expect(k[0].createdAt).toBe(2000);
    const p = mapProfileRecord({
      meta: await wireMeta(),
      profile: { display_name: 'Bob', bio: '', location: null, avatar_url: null, favourite_sports: ['running'] },
      preferences: null,
    });
    expect(p.entry.displayName).toBe('Bob');
    expect(p.entry.unitPreference).toBe('metric');
  });
});

describe('route bounding and wire helpers', () => {
  it('bounds segments to contract limits without bridging', () => {
    const seg = (n: number, x0: number) => Array.from({ length: n }, (_, i) => [x0 + i * 1e-4, 0] as [number, number]);
    const many = Array.from({ length: 20 }, (_, i) => seg(40, i));
    const out = boundRouteSegments(many)!;
    expect(out.length).toBeLessThanOrEqual(16);
    expect(out.reduce((s, x) => s + x.length, 0)).toBeLessThanOrEqual(512);
    expect(out.every((s) => s.length >= 2)).toBe(true);
    expect(boundRouteSegments([[[200, 0], [0, 0]]])).toBeNull();
    expect(boundRouteSegments([[[Number.NaN, 0], [0, 0], [1, 1]]])).toEqual([[[0, 0], [1, 1]]]);
    expect(flattenRouteSegments([[[0, 0], [1, 1]], [[2, 2], [3, 3]]])).toHaveLength(4);
  });
  it('visibility helpers follow API contract §6', () => {
    expect(expectedSharingStatus('public')).toBe('published');
    expect(expectedSharingStatus('private')).toBe('private');
    expect(expectedSharingStatus('followers')).toBe('restricted_unavailable');
    expect(expectedSharingStatus('club')).toBe('restricted_unavailable');
    expect(isVisibilityClassChange('public', 'private')).toBe(true);
    expect(isVisibilityClassChange('private', 'followers')).toBe(false);
  });
  it('profile to wire trims, dedupes, and sanitises numbers', () => {
    const w = profileEntryToWire({
      displayName: '  Ann ',
      bio: 'b',
      location: '  ',
      avatarUrl: undefined,
      favouriteSports: ['running', 'running'],
      unitPreference: 'metric',
      weeklyDistanceGoalKm: Number.NaN,
    } as never);
    expect(w.profile.display_name).toBe('Ann');
    expect(w.profile.location).toBeNull();
    expect(w.profile.favourite_sports).toEqual(['running']);
    expect(w.preferences.weekly_distance_goal_km).toBe(0);
  });
  it('signals and base64', () => {
    expect(isLocalChangeSignal({ type: 'local_change', zome: 'social', kind: 'create' })).toBe(true);
    expect(isLocalChangeSignal({ type: 'other' })).toBe(false);
    expect(signalZomeToEventType('clubs')).toBe('clubs_changed');
    expect(signalZomeToEventType('x')).toBeNull();
    const bytes = new Uint8Array([0, 1, 254, 255]);
    expect(standardBase64ToBytes(bytesToStandardBase64(bytes))).toEqual(bytes);
  });
});
