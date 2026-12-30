/**
 * Export -> restore round trips. Network Mode uses the real repository, vault, sanitiser and
 * outgoing guard with an in-memory source chain in place of the conductor (mock transport).
 */
import { IDBFactory } from 'fake-indexeddb';
import { encodeHashToBase64, fakeActionHash, fakeAgentPubKey, fakeDnaHash, fakeEntryHash } from '@holochain/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrivacyZone } from '../../../src/domain/privacyZones';
import type { ActivityEntry, PrivateActivityData } from '../../../src/domain/types';
import type { WireActivityRecord, WireCreateActivityInput, WireProfileRecord } from '../../../src/holochain/contract';
import { TrailMeshNetworkError } from '../../../src/holochain/errors';
import { BackupError, parseBackup } from '../../../src/privacy/backup';
import { HolochainFitnessRepository } from '../../../src/repositories/HolochainFitnessRepository';
import { LocalFitnessRepository } from '../../../src/repositories/LocalFitnessRepository';
import { locationNeedles, routeClosestApproach, syntheticTrackThroughHome } from '../../shared/geo';

const HOME = { lat: 47.3769183, lng: 8.5417123 };
const START = Date.UTC(2026, 11, 1, 6);
const PASS = 'unit vault passphrase 123';
let nextHash = 1;

function entry(title: string, over: Partial<ActivityEntry> = {}): ActivityEntry {
  return {
    title,
    description: 'loop',
    activityType: 'running',
    startedAt: START,
    distanceMetres: 9_000.4,
    movingTimeSec: 2_900,
    elapsedTimeSec: 3_000,
    elevationGainMetres: 40,
    avgSpeedMps: 3.1,
    maxSpeedMps: 4.5,
    avgHeartRateBpm: 142,
    visibility: 'private',
    syncState: 'local_private',
    ...over,
  };
}

const telemetry = (): PrivateActivityData => ({
  rawGpsTrack: syntheticTrackThroughHome(HOME, START),
  originalFileName: 'loop.fit',
  originalFileFormat: 'fit',
  privacyZoneApplied: false,
});

/** One device: its own IndexedDB and source chain. */
async function device(agentSeed: number, factory = new IDBFactory(), chain: WireActivityRecord[] = []) {
  const agent = await fakeAgentPubKey(agentSeed);
  const dna = await fakeDnaHash(8);
  const repo = new HolochainFitnessRepository();
  const calls: Array<{ key: string; payload: unknown }> = [];
  const hooks: { failCreate?: (n: number) => Error | null } = {};
  let profile: WireProfileRecord | null = null;
  let creates = 0;
  const activeAgent = { value: encodeHashToBase64(agent) };
  vi.spyOn(repo.connection, 'getInfo').mockImplementation(() => ({
    state: 'connected',
    agentPubKey: activeAgent.value,
    dnaHash: encodeHashToBase64(dna),
    generation: 1,
    reconnectAttempt: 0,
  }));
  vi.spyOn(repo.connection, 'getGeneration').mockReturnValue(1);
  const meta = async () => {
    const h = await fakeActionHash(nextHash++);
    return {
      original_action_hash: h,
      action_hash: h,
      entry_hash: await fakeEntryHash(nextHash++),
      author: agent,
      created_at: Date.now() * 1000,
      updated_at: null,
    };
  };
  vi.spyOn(repo.connection, 'call').mockImplementation((async (key: string, payload: unknown) => {
    calls.push({ key, payload: structuredClone(payload) });
    if (key === 'activities.list_my_activities') return [...chain];
    if (key === 'profiles.get_my_profile') return profile;
    if (key === 'profiles.upsert_profile') {
      profile = { meta: await meta(), ...(payload as object) } as WireProfileRecord;
      return profile;
    }
    if (key === 'activities.create_activity') {
      const failure = hooks.failCreate?.(++creates);
      if (failure) throw failure;
      const input = payload as WireCreateActivityInput;
      const rec: WireActivityRecord = {
        meta: await meta(),
        summary: input.summary,
        visibility: input.visibility,
        sharing_status: input.visibility === 'public' ? 'published' : 'private',
        club_hash: null,
      };
      chain.push(rec);
      return rec;
    }
    if (key === 'sharing.get_sharing_info') return [{ agent, enabled: false, private_profile: false }];
    if (key === 'sharing.list_my_access') return [];
    throw new Error(`unexpected call ${key}`);
  }) as never);
  /** Each device sees only its own database. */
  const on = async <T>(fn: () => Promise<T>): Promise<T> => {
    (globalThis as { indexedDB: IDBFactory }).indexedDB = factory;
    return fn();
  };
  return { repo, calls, chain, hooks, on, activeAgent };
}

async function filledDevice() {
  const a = await device(7);
  const zone = createPrivacyZone({ label: 'Home', trueLat: HOME.lat, trueLng: HOME.lng, radiusMetres: 300 });
  const json = await a.on(async () => {
    await a.repo.savePrivacyZone(zone);
    await a.repo.updateProfile({
      displayName: 'Robin', bio: 'hi', favouriteSports: ['running'], unitPreference: 'imperial', weeklyDistanceGoalKm: 42,
    });
    await a.repo.createActivity(entry('Public loop', { visibility: 'public' }), telemetry(), { confirmPublic: true });
    await a.repo.createActivity(entry('Private loop', { startedAt: START + 86_400_000 }), telemetry());
    await a.repo.createActivity(entry('Pool', { startedAt: START + 2 * 86_400_000, activityType: 'swimming' }));
    return a.repo.exportLocalActivitiesJson();
  });
  return { a, zone, json };
}

const parse = (json: string) => parseBackup(json, 'holochain_network');

beforeEach(() => {
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
});

describe('restore in Network Mode', () => {
  it('brings activities, raw tracks and zones to a new identity, all private', async () => {
    const { a, zone, json } = await filledDevice();
    const b = await device(9);
    await b.on(async () => {
      const backup = parse(json);
      expect(await b.repo.previewRestore(backup)).toEqual({
        newActivities: 3, tracksToReattach: 0, alreadyHere: 0, newZones: 1,
      });
      expect(b.chain).toHaveLength(0);

      const events: string[] = [];
      b.repo.subscribe((e) => events.push(e.type));
      const result = await b.repo.restoreBackup(backup);
      expect(result).toMatchObject({ activitiesAdded: 3, zonesAdded: 1, profileRestored: false, failedTitles: [] });
      expect(events.filter((e) => e === 'activities_changed')).toHaveLength(1);

      const creates = b.calls.filter((c) => c.key === 'activities.create_activity');
      for (const c of creates) {
        expect(c.payload).toMatchObject({ visibility: 'private', confirm_public: false, club_hash: null });
        const wire = JSON.stringify(c.payload);
        for (const needle of locationNeedles(HOME)) expect(wire).not.toContain(needle);
      }
      expect(b.calls.some((c) => c.key === 'profiles.upsert_profile')).toBe(false);
      expect(await b.repo.listPrivacyZones()).toEqual([zone]);
      // Same summaries and masked routes as on the old device.
      const summaries = (d: typeof a) => d.chain.map((r) => r.summary);
      expect(summaries(b)).toEqual(summaries(a));
      expect((await b.repo.getVaultSummary()).storedRawTelemetryTracks).toBe(2);
      // The new device's own backup carries the same raw tracks.
      const again = parse(await b.repo.exportLocalActivitiesJson());
      expect(again.activities.map((x) => x.privateData)).toEqual(parse(json).activities.map((x) => x.privateData));
    });
  }, 60_000);

  it('running it again adds nothing', async () => {
    const { json } = await filledDevice();
    const b = await device(9);
    await b.on(async () => {
      await b.repo.restoreBackup(parse(json));
      const second = await b.repo.restoreBackup(parse(json));
      expect(second).toMatchObject({ activitiesAdded: 0, tracksReattached: 0, alreadyHere: 3, zonesAdded: 0 });
      expect(b.chain).toHaveLength(3);
    });
  }, 60_000);

  it('continues after a lost connection without duplicates', async () => {
    const { json } = await filledDevice();
    const b = await device(9);
    await b.on(async () => {
      b.hooks.failCreate = (n) => (n === 2 ? new TrailMeshNetworkError('CONNECTION_LOST') : null);
      await expect(b.repo.restoreBackup(parse(json))).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
      expect(b.chain).toHaveLength(1);
      expect(await b.repo.restoreBackup(parse(json))).toMatchObject({ activitiesAdded: 2, alreadyHere: 1 });
      expect(b.chain).toHaveLength(3);
    });
  }, 60_000);

  it('one rejected activity is reported and the rest continue', async () => {
    const { json } = await filledDevice();
    const b = await device(9);
    await b.on(async () => {
      b.hooks.failCreate = (n) => (n === 1 ? new TrailMeshNetworkError('INVALID_INPUT') : null);
      expect(await b.repo.restoreBackup(parse(json))).toMatchObject({ activitiesAdded: 2, failedTitles: ['Public loop'] });
    });
  }, 60_000);

  it('same identity after browser data was cleared: tracks are put back, no new records', async () => {
    const { a, json } = await filledDevice();
    const same = await device(7, new IDBFactory(), a.chain);
    await same.on(async () => {
      expect(await same.repo.restoreBackup(parse(json))).toMatchObject({
        activitiesAdded: 0, tracksReattached: 2, alreadyHere: 3, zonesAdded: 1,
      });
      expect(same.calls.some((c) => c.key === 'activities.create_activity')).toBe(false);
    });
  }, 60_000);

  it('never derives a route from a raw track whose zones are missing from the backup', async () => {
    const { json } = await filledDevice();
    const noZones = JSON.stringify({ ...JSON.parse(json), privacyZones: { status: 'excluded' } });
    const b = await device(9);
    await b.on(async () => {
      await b.repo.restoreBackup(parse(noZones));
      for (const r of b.chain) {
        if (r.summary.route) expect(routeClosestApproach(r.summary.route.segments, HOME)).toBeGreaterThan(300);
      }
    });
  }, 60_000);

  it('keeps separate activities that look alike', async () => {
    const a = await device(7);
    const json = await a.on(async () => {
      await a.repo.createActivity(entry('One'));
      await a.repo.createActivity(entry('Two'));
      return a.repo.exportLocalActivitiesJson();
    });
    const b = await device(9);
    await b.on(async () => {
      expect((await b.repo.restoreBackup(parse(json))).activitiesAdded).toBe(2);
      expect((await b.repo.restoreBackup(parse(json))).activitiesAdded).toBe(0);
    });
  });

  it('a locked vault refuses before anything is written; an unlocked one encrypts what is restored', async () => {
    const { json } = await filledDevice();
    const b = await device(9);
    await b.on(async () => {
      await b.repo.enableVaultEncryption(PASS);
      await b.repo.lockVault();
      await expect(b.repo.previewRestore(parse(json))).rejects.toMatchObject({ code: 'VAULT_LOCKED' });
      await expect(b.repo.restoreBackup(parse(json))).rejects.toMatchObject({ code: 'VAULT_LOCKED' });
      expect(b.chain).toHaveLength(0);
      await b.repo.unlockVault(PASS);
      await b.repo.restoreBackup(parse(json));
      expect(Object.values((await b.repo.getVaultSummary()).telemetryStatusByHash).sort()).toEqual([
        'encrypted', 'encrypted', 'none',
      ]);
    });
  }, 60_000);

  it('stops if the identity changes part-way', async () => {
    const { json } = await filledDevice();
    const b = await device(9);
    await b.on(async () => {
      const other = encodeHashToBase64(await fakeAgentPubKey(11));
      await expect(
        b.repo.restoreBackup(parse(json), {
          onProgress: (done) => {
            if (done === 1) b.activeAgent.value = other;
          },
        }),
      ).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
      expect(b.chain).toHaveLength(1);
    });
  }, 60_000);

  it('restores the public profile only when asked', async () => {
    const { json } = await filledDevice();
    const b = await device(9);
    await b.on(async () => {
      expect((await b.repo.restoreBackup(parse(json), { restoreProfile: true })).profileRestored).toBe(true);
      const call = b.calls.find((c) => c.key === 'profiles.upsert_profile');
      expect(call?.payload).toMatchObject({
        profile: { display_name: 'Robin' },
        preferences: { unit_preference: 'imperial', weekly_distance_goal_km: 42 },
      });
    });
  }, 60_000);
});

describe('parseBackup', () => {
  const reason = (fn: () => unknown) => {
    try {
      fn();
    } catch (err) {
      return err instanceof BackupError ? err.reason : err;
    }
    return 'no error';
  };

  it('rejects files that are not backups, the other mode, and damaged zones', async () => {
    const { json } = await filledDevice();
    const raw = JSON.parse(json);
    expect(reason(() => parse('{oops'))).toBe('not_a_backup');
    expect(reason(() => parse('[]'))).toBe('not_a_backup');
    expect(reason(() => parse('{"schema":"other"}'))).toBe('not_a_backup');
    expect(reason(() => parse(JSON.stringify({ ...raw, activities: undefined })))).toBe('not_a_backup');
    expect(reason(() => parseBackup(json, 'local_demo'))).toBe('wrong_mode');
    for (const privacyZones of [undefined, 'x', [{ ...raw.privacyZones[0], radiusMetres: 'big' }], [null]]) {
      expect(reason(() => parse(JSON.stringify({ ...raw, privacyZones })))).toBe('damaged_zones');
    }
  });

  it('leaves out unreadable activities, drops unknown fields and forces private', async () => {
    const { json } = await filledDevice();
    const raw = JSON.parse(json);
    raw.activities[0].record.entry.distanceMetres = -5;
    raw.activities[1].telemetry = { status: 'included', data: { rawGpsTrack: [{ lat: 999, lng: 0, time: 1 }] } };
    raw.activities[2].record.entry = { ...raw.activities[2].record.entry, visibility: 'public', clubId: 'c', evil: 1 };
    const backup = parse(JSON.stringify(raw));
    expect(backup.unreadableCount).toBe(2);
    expect(backup.activities).toHaveLength(1);
    expect(backup.activities[0].wasPublic).toBe(true);
    expect(backup.activities[0].entry.visibility).toBe('private');
    expect(backup.activities[0].entry).not.toHaveProperty('evil');
    expect(backup.activities[0].entry).not.toHaveProperty('clubId');
  });

  it('reports what a locked export left out', async () => {
    const { a } = await filledDevice();
    const json = await a.on(async () => {
      await a.repo.enableVaultEncryption(PASS);
      await a.repo.lockVault();
      return a.repo.exportLocalActivitiesJson();
    });
    const backup = parse(json);
    expect(backup.zonesLocked).toBe(true);
    expect(backup.activities.filter((x) => x.telemetryLocked)).toHaveLength(2);
    expect(backup.activities.every((x) => x.privateData === undefined)).toBe(true);
  }, 60_000);
});

describe('restore in Local Demo Mode', () => {
  it('restores own activities and leaves generated samples out', async () => {
    const first = new LocalFitnessRepository();
    await first.createActivity(entry('Mine', { visibility: 'public' }), telemetry());
    const backup = parseBackup(await first.exportLocalActivitiesJson(), 'local_demo');
    expect(backup.activities.map((x) => x.entry.title)).toEqual(['Mine']);
    expect(backup.sampleCount).toBeGreaterThan(0);

    (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
    const second = new LocalFitnessRepository();
    expect((await second.restoreBackup(backup)).activitiesAdded).toBe(1);
    const mine = (await second.listActivities({ search: 'Mine' }))[0];
    expect(mine.entry.visibility).toBe('private');
    expect((await second.getActivity(mine.meta.originalActionHash))?.privateData?.rawGpsTrack).toHaveLength(
      telemetry().rawGpsTrack.length,
    );
    expect((await second.restoreBackup(backup)).activitiesAdded).toBe(0);
  });
});
