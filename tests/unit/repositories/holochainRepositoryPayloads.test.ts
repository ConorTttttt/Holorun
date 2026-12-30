/**
 * S11 / outgoing-payload privacy for Network Mode (unit, recording fake transport).
 *
 * `HolochainFitnessRepository` is exercised with its real publication pipeline, real
 * NetworkVault (fake-indexeddb + WebCrypto) and real outgoing guard. Only the transport
 * (`connection.call`) is replaced by a recorder; hashes returned are UNIT FIXTURES generated
 * by @holochain/client's fake-hash helpers. Category: mock transport, NOT network.
 */
import { IDBFactory } from 'fake-indexeddb';
import { fakeActionHash, fakeAgentPubKey, fakeDnaHash, fakeEntryHash, encodeHashToBase64 } from '@holochain/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/privacy/outgoingGuard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/privacy/outgoingGuard')>();
  return { ...actual, assertSafeOutgoingPayload: vi.fn(actual.assertSafeOutgoingPayload) };
});

import { assertSafeOutgoingPayload } from '../../../src/privacy/outgoingGuard';
import { HolochainFitnessRepository } from '../../../src/repositories/HolochainFitnessRepository';
import { createPrivacyZone } from '../../../src/domain/privacyZones';
import type { ActivityEntry, PrivateActivityData } from '../../../src/domain/types';
import type { WireActivityRecord, WireCreateActivityInput } from '../../../src/holochain/contract';
import { locationNeedles, routeClosestApproach, syntheticTrackThroughHome } from '../../shared/geo';

const HOME = { lat: 47.3769183, lng: 8.5417123 };
const PASS = 'unit vault passphrase 123';
const FILE_MARKER = 'QA-FILE-NAME-MARKER-55aa.fit';
const ZONE_LABEL = 'QA-ZONE-LABEL-home';

interface Recorded {
  key: string;
  payload: unknown;
}

function toJson(v: unknown): string {
  return JSON.stringify(v, (_k, val) => (val instanceof Uint8Array ? Array.from(val) : val));
}

async function setup() {
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  const repo = new HolochainFitnessRepository();
  const agent = await fakeAgentPubKey(7);
  const dna = await fakeDnaHash(8);
  const recorded: Recorded[] = [];
  const conn = repo.connection;
  vi.spyOn(conn, 'getInfo').mockReturnValue({
    state: 'connected',
    agentPubKey: encodeHashToBase64(agent),
    dnaHash: encodeHashToBase64(dna),
    generation: 1,
    reconnectAttempt: 0,
  });
  vi.spyOn(conn, 'getGeneration').mockReturnValue(1);
  vi.spyOn(conn, 'ready').mockResolvedValue(undefined);
  let n = 10;
  vi.spyOn(conn, 'call').mockImplementation((async (key: string, payload: unknown) => {
    recorded.push({ key, payload: structuredClone(payload) });
    if (key === 'activities.create_activity') {
      const input = payload as WireCreateActivityInput;
      const h = await fakeActionHash(n++);
      const rec: WireActivityRecord = {
        meta: {
          original_action_hash: h,
          action_hash: h,
          entry_hash: await fakeEntryHash(n++),
          author: agent,
          created_at: Date.now() * 1000,
          updated_at: null,
        },
        summary: input.summary,
        visibility: input.visibility,
        sharing_status: input.visibility === 'public' ? 'published' : input.visibility === 'private' ? 'private' : 'restricted_unavailable',
        club_hash: null,
      };
      return rec;
    }
    if (key === 'social.get_kudos' || key === 'social.add_kudos' || key === 'social.remove_kudos') return [];
    if (key === 'sharing.get_sharing_info') return [{ agent, enabled: false, private_profile: false }];
    throw new Error(`unexpected call ${key}`);
  }) as never);
  return { repo, recorded };
}

function entry(visibility: ActivityEntry['visibility']): ActivityEntry {
  return {
    title: 'Morning loop',
    description: 'from home',
    activityType: 'running',
    startedAt: Date.UTC(2026, 11, 1, 6),
    distanceMetres: 9_000,
    movingTimeSec: 2_900,
    elapsedTimeSec: 3_000,
    elevationGainMetres: 40,
    avgSpeedMps: 3.1,
    maxSpeedMps: 4.5,
    avgHeartRateBpm: 142,
    visibility,
    syncState: 'local_private',
  };
}

function telemetry(): PrivateActivityData {
  return {
    rawGpsTrack: syntheticTrackThroughHome(HOME, Date.UTC(2026, 11, 1, 6)),
    originalFileName: FILE_MARKER,
    originalFileFormat: 'fit',
    privacyZoneApplied: false,
  };
}

beforeEach(() => {
  vi.mocked(assertSafeOutgoingPayload).mockClear();
});

describe('HolochainFitnessRepository outgoing payloads (S10/S11 unit evidence)', () => {
  it('public publish: guard runs, no telemetry/vault material, route avoids privacy zone', async () => {
    const { repo, recorded } = await setup();
    const zone = createPrivacyZone({ label: ZONE_LABEL, trueLat: HOME.lat, trueLng: HOME.lng, radiusMetres: 300 });
    await repo.savePrivacyZone(zone);
    await repo.enableVaultEncryption(PASS);
    await repo.createActivity(entry('public'), telemetry(), { confirmPublic: true });

    const create = recorded.filter((r) => r.key === 'activities.create_activity');
    expect(create).toHaveLength(1);
    expect(vi.mocked(assertSafeOutgoingPayload)).toHaveBeenCalledWith('activities.create_activity', expect.anything());
    expect(vi.mocked(assertSafeOutgoingPayload).mock.calls.length).toBe(recorded.length);

    const input = create[0].payload as WireCreateActivityInput;
    expect(input.confirm_public).toBe(true);
    const json = toJson(recorded.map((r) => r.payload));
    for (const forbidden of [FILE_MARKER, PASS, ZONE_LABEL, zone.id, 'rawGpsTrack', 'salt', 'ciphertext', '"iv"', '"hr"', '"power"', '"cadence"']) {
      expect(json, `payload contains ${forbidden}`).not.toContain(forbidden);
    }
    for (const needle of locationNeedles(HOME)) {
      expect(json, `true location ${needle} leaked`).not.toContain(needle);
    }
    const segments = input.summary.route?.segments ?? [];
    expect(segments.length).toBeGreaterThan(1); // route was split at the zone
    const points = segments.reduce((s, x) => s + x.length, 0);
    expect(points).toBeLessThanOrEqual(512);
    expect(points).toBeLessThan(telemetry().rawGpsTrack.length); // never the raw track
    expect(routeClosestApproach(segments, HOME)).toBeGreaterThan(zone.radiusMetres);
  }, 60_000);

  it('public without confirmation is refused before any zome call', async () => {
    const { repo, recorded } = await setup();
    await expect(repo.createActivity(entry('public'), undefined, {})).rejects.toMatchObject({ code: 'CONFIRMATION_REQUIRED' });
    expect(recorded.filter((r) => r.key === 'activities.create_activity')).toHaveLength(0);
  });

  it('followers/club are sent as requested and never with confirm_public', async () => {
    const { repo, recorded } = await setup();
    const rec = await repo.createActivity(entry('followers'), undefined, { confirmPublic: true });
    const input = recorded.find((r) => r.key === 'activities.create_activity')!.payload as WireCreateActivityInput;
    expect(input.visibility).toBe('followers');
    expect(input.confirm_public).toBe(false);
    expect(rec.entry.sharingStatus).toBe('restricted_unavailable');
  });

  it('locked vault blocks route publication (fail closed) without calling the conductor', async () => {
    const { repo, recorded } = await setup();
    await repo.savePrivacyZone(createPrivacyZone({ label: ZONE_LABEL, trueLat: HOME.lat, trueLng: HOME.lng, radiusMetres: 300 }));
    await repo.enableVaultEncryption(PASS);
    await repo.lockVault();
    await expect(repo.createActivity(entry('public'), telemetry(), { confirmPublic: true })).rejects.toMatchObject({ code: 'VAULT_LOCKED' });
    expect(recorded.filter((r) => r.key === 'activities.create_activity')).toHaveLength(0);
  }, 60_000);

  it('hide_map / hide_biometrics strip route and biometrics from the payload', async () => {
    const { repo, recorded } = await setup();
    await repo.createActivity({ ...entry('public'), hideMap: true, hideBiometrics: true }, telemetry(), { confirmPublic: true });
    const input = recorded.find((r) => r.key === 'activities.create_activity')!.payload as WireCreateActivityInput;
    expect(input.summary.route).toBeNull();
    expect(input.summary.elevation_profile).toEqual([]);
    expect(input.summary.avg_heart_rate_bpm).toBeNull();
    expect(input.summary.hide_map).toBe(true);
  });

  it('the guard rejects telemetry-shaped payloads', async () => {
    const actual = await vi.importActual<typeof import('../../../src/privacy/outgoingGuard')>('../../../src/privacy/outgoingGuard');
    expect(() => actual.assertSafeOutgoingPayload('activities.create_activity', { rawGpsTrack: [{ lat: 1, lng: 2 }] })).toThrow();
    expect(() => actual.assertSafeOutgoingPayload('activities.create_activity', { passphrase: 'x' })).toThrow();
  });
});
