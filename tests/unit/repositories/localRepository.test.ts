/**
 * Local Demo Mode regression tests (LocalFitnessRepository + fake-indexeddb).
 * Category: unit (in-memory IndexedDB, real WebCrypto). No network involved.
 */
import { IDBFactory } from 'fake-indexeddb';
import { openDB } from 'idb';
import { beforeEach, describe, expect, it } from 'vitest';
import { LocalFitnessRepository } from '../../../src/repositories/LocalFitnessRepository';
import { InvalidVaultPassphraseError } from '../../../src/domain/vaultCrypto';
import type { ActivityEntry, AgentPubKeyB64, PrivacyZone, PrivateActivityData } from '../../../src/domain/types';

const MARKER = 'LOCAL-PRIVATE-MARKER-41c2';
const PASS = 'correct horse battery staple';

function entry(title: string, visibility: ActivityEntry['visibility'] = 'public'): ActivityEntry {
  return {
    title,
    description: 'unit',
    activityType: 'running',
    startedAt: Date.UTC(2026, 10, 1, 7),
    distanceMetres: 10_000,
    movingTimeSec: 3_000,
    elapsedTimeSec: 3_100,
    elevationGainMetres: 50,
    avgSpeedMps: 3.3,
    maxSpeedMps: 5,
    visibility,
    syncState: 'local_private',
  };
}

function privateData(): PrivateActivityData {
  return {
    rawGpsTrack: [
      { lat: 48.1234567, lng: 11.7654321, time: 1, hr: 150 },
      { lat: 48.1235, lng: 11.7655, time: 2, hr: 151 },
    ],
    originalFileName: `${MARKER}.gpx`,
    originalFileFormat: 'gpx',
    privacyZoneApplied: false,
  };
}

async function rawPrivateRows(): Promise<string> {
  const db = await openDB('trailmesh_local_v1');
  const rows = await db.getAll('privateData');
  db.close();
  return JSON.stringify(rows);
}

let repo: LocalFitnessRepository;
beforeEach(() => {
  // Fresh in-memory IndexedDB per test.
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  repo = new LocalFitnessRepository();
});

describe('LocalFitnessRepository (Local Demo Mode)', () => {
  it('seeds a demo dataset with an identity, profiles and activities', async () => {
    const me = await repo.getCurrentAgent();
    expect(me).toBeTruthy();
    expect((await repo.getProfile(me))?.meta.author).toBe(me);
    expect((await repo.listActivities()).length).toBeGreaterThan(0);
    expect((await repo.listProfiles()).length).toBeGreaterThan(1);
    const status = await repo.getNetworkStatus();
    expect(status.mode).toBe('local_demo');
    expect(status.agentPubKey).toBeUndefined();
    expect(await repo.getActiveDemoHub()).not.toBeNull();
  });

  it('create / get / update / history / delete an activity', async () => {
    const rec = await repo.createActivity(entry('Unit run'));
    expect(rec.meta.originalActionHash).toBe(rec.meta.actionHash);
    const got = await repo.getActivity(rec.meta.originalActionHash);
    expect(got?.record.entry.title).toBe('Unit run');
    const upd = await repo.updateActivity(rec.meta.originalActionHash, { title: 'Unit run edited' });
    expect(upd.meta.originalActionHash).toBe(rec.meta.originalActionHash);
    expect(upd.meta.actionHash).not.toBe(rec.meta.actionHash);
    expect(upd.meta.updatedAt).toBeDefined();
    expect((await repo.getActivity(rec.meta.originalActionHash))?.record.entry.title).toBe('Unit run edited');
    await repo.addComment(rec.meta.originalActionHash, 'hello');
    await repo.toggleKudos(rec.meta.originalActionHash);
    await repo.deleteActivity(rec.meta.originalActionHash);
    expect(await repo.getActivity(rec.meta.originalActionHash)).toBeNull();
    expect(await repo.listComments(rec.meta.originalActionHash)).toHaveLength(0);
  });

  it('refuses to update or delete another author’s activity', async () => {
    const me = await repo.getCurrentAgent();
    const other = (await repo.listActivities()).find((a) => a.meta.author !== me);
    expect(other).toBeDefined();
    await expect(repo.updateActivity(other!.meta.originalActionHash, { title: 'x' })).rejects.toThrow();
    await expect(repo.deleteActivity(other!.meta.originalActionHash)).rejects.toThrow();
  });

  it('kudos toggle never inflates (one per author)', async () => {
    const me = await repo.getCurrentAgent();
    const target = (await repo.getFeed('community')).find((f) => f.record.meta.author !== me)!;
    const h = target.record.meta.originalActionHash;
    const before = target.kudos.filter((k) => k.author === me).length;
    const after1 = await repo.toggleKudos(h);
    const after2 = await repo.toggleKudos(h);
    const after3 = await repo.toggleKudos(h);
    const mine = (l: typeof after1) => l.filter((k) => k.author === me).length;
    expect(mine(after1)).toBe(before === 0 ? 1 : 0);
    expect(mine(after2)).toBe(before);
    expect(mine(after3)).toBeLessThanOrEqual(1);
    expect(after3.length).toBe(after1.length);
  });

  it('comments are trimmed, ordered and empty ones rejected', async () => {
    const rec = await repo.createActivity(entry('Commented'));
    await repo.addComment(rec.meta.originalActionHash, '  first  ');
    await new Promise((r) => setTimeout(r, 2));
    await repo.addComment(rec.meta.originalActionHash, 'second');
    const list = await repo.listComments(rec.meta.originalActionHash);
    expect(list.map((c) => c.entry.body)).toEqual(['first', 'second']);
    await expect(repo.addComment(rec.meta.originalActionHash, '   ')).rejects.toThrow();
  });

  it('follow toggle changes the following feed; self-follow is a no-op', async () => {
    const me = await repo.getCurrentAgent();
    const others = (await repo.listProfiles()).map((p) => p.meta.author).filter((a) => a !== me);
    const following = new Set(await repo.listFollowing(me));
    const target = others.find((o) => !following.has(o)) as AgentPubKeyB64;
    expect(await repo.toggleFollow(target)).toBe(true);
    expect(await repo.listFollowing(me)).toContain(target);
    expect(await repo.toggleFollow(target)).toBe(false);
    expect(await repo.listFollowing(me)).not.toContain(target);
    expect(await repo.toggleFollow(me)).toBe(false);
    const feed = await repo.getFeed('following');
    expect(feed.every((f) => f.record.meta.author === me || following.has(f.record.meta.author))).toBe(true);
  });

  it('private activities never appear in following/community feeds', async () => {
    const p = await repo.createActivity(entry(`${MARKER} private`, 'private'));
    for (const scope of ['following', 'community'] as const) {
      const feed = await repo.getFeed(scope);
      expect(feed.some((f) => f.record.meta.originalActionHash === p.meta.originalActionHash)).toBe(false);
      expect(feed.every((f) => f.record.entry.visibility !== 'private')).toBe(true);
    }
    const mine = await repo.getFeed('mine');
    expect(mine.some((f) => f.record.meta.originalActionHash === p.meta.originalActionHash)).toBe(true);
  });

  it('privacy zones: save, list, delete', async () => {
    const zone: PrivacyZone = {
      id: 'unit-zone', label: 'Home', trueLat: 1, trueLng: 2, maskedCenterLat: 1.001,
      maskedCenterLng: 2.001, radiusMetres: 300, enabled: true, createdAt: Date.now() + 1000,
    };
    await repo.savePrivacyZone(zone);
    expect((await repo.listPrivacyZones())[0].id).toBe('unit-zone');
    await repo.deletePrivacyZone('unit-zone');
    expect((await repo.listPrivacyZones()).some((z) => z.id === 'unit-zone')).toBe(false);
  });

  it('vault: encrypt at rest, lock, wrong passphrase, unlock', async () => {
    const rec = await repo.createActivity(entry('With telemetry', 'private'), privateData());
    expect(await rawPrivateRows()).toContain(MARKER); // plaintext before encryption
    await repo.enableVaultEncryption(PASS);
    const raw = await rawPrivateRows();
    expect(raw).not.toContain(MARKER);
    expect(raw).not.toContain('48.1234567');
    expect(raw).not.toContain(PASS);
    const unlocked = await repo.getActivity(rec.meta.originalActionHash);
    expect(unlocked?.privateData?.originalFileName).toBe(`${MARKER}.gpx`);
    await repo.lockVault();
    const locked = await repo.getActivity(rec.meta.originalActionHash);
    expect(locked?.privateDataLocked).toBe(true);
    expect(locked?.privateData).toBeUndefined();
    expect((await repo.getVaultSummary()).vaultUnlocked).toBe(false);
    await expect(repo.createActivity(entry('x', 'private'), privateData())).rejects.toThrow();
    await expect(repo.unlockVault('wrong passphrase!!')).rejects.toBeInstanceOf(InvalidVaultPassphraseError);
    await repo.unlockVault(PASS);
    expect((await repo.getActivity(rec.meta.originalActionHash))?.privateData?.rawGpsTrack).toHaveLength(2);
  }, 60_000);

  it('export: own activities only; locked vault exports ciphertext, never plaintext', async () => {
    const me = await repo.getCurrentAgent();
    await repo.createActivity(entry('Exported', 'private'), privateData());
    await repo.enableVaultEncryption(PASS);
    await repo.lockVault();
    const lockedJson = await repo.exportLocalActivitiesJson();
    const parsed = JSON.parse(lockedJson);
    expect(parsed.schema).toBe('trailmesh.local-export.v0.2');
    expect(parsed.vaultEncrypted).toBe(true);
    expect(parsed.vaultUnlockedDuringExport).toBe(false);
    expect(parsed.activities.every((a: { record: { meta: { author: string } } }) => a.record.meta.author === me)).toBe(true);
    expect(lockedJson).not.toContain(MARKER);
    expect(lockedJson).not.toContain(PASS);
    await repo.unlockVault(PASS);
    expect(await repo.exportLocalActivitiesJson()).toContain(MARKER);
  }, 60_000);

  it('resetDemoData reseeds', async () => {
    const before = await repo.getActiveDemoHub();
    await repo.createActivity(entry('Will vanish'));
    await repo.resetDemoData();
    const titles = (await repo.listActivities()).map((a) => a.entry.title);
    expect(titles).not.toContain('Will vanish');
    expect((await repo.getActiveDemoHub())?.id).not.toBe(before?.id);
  });

  it('hides body stats when first shared, keeps them for the owner, and respects a later choice', async () => {
    const created = await repo.createActivity({ ...entry('HR', 'private'), avgHeartRateBpm: 150 });
    const hash = created.meta.originalActionHash;
    const shared = await repo.updateActivity(hash, { visibility: 'public' });
    expect(shared.entry).toMatchObject({ hideBiometrics: true, avgHeartRateBpm: 150 });
    await repo.updateActivity(hash, { hideBiometrics: false });
    const renamed = await repo.updateActivity(hash, { title: 'Renamed' });
    expect(renamed.entry.hideBiometrics).toBe(false);
  });
});
