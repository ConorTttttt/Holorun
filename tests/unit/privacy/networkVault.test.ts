import 'fake-indexeddb/auto';
import { deleteDB, openDB } from 'idb';
import { describe, expect, it } from 'vitest';
import { createPrivacyZone } from '../../../src/domain/privacyZones';
import {
  asActionHash,
  asAgentPubKey,
  type ActivityEntry,
  type HolochainRecord,
  type PrivateActivityData,
} from '../../../src/domain/types';
import {
  InvalidVaultPassphraseError,
  NETWORK_EXPORT_SCHEMA,
  NetworkVault,
  networkVaultDbName,
  VaultLockedError,
} from '../../../src/privacy/NetworkVault';

const ITER = { pbkdf2Iterations: 100_000 }; // minimum accepted; keeps tests fast
const PASS = 'correct horse battery staple';
let counter = 0;

function scope(agent = `uhCAk-agent-${++counter}`) {
  return { dnaHash: 'uhC0k-dna-test', agentPubKey: asAgentPubKey(agent) };
}

const H1 = asActionHash('uhCkk-activity-1');
const H2 = asActionHash('uhCkk-activity-2');
const H3 = asActionHash('uhCkk-activity-3');

function telemetry(): PrivateActivityData {
  return {
    rawGpsTrack: [
      { lat: 54.601311, lng: -3.134711, time: 1, hr: 150, power: 222, cadence: 88, ele: 100 },
      { lat: 54.601411, lng: -3.134811, time: 2, hr: 151, power: 223, cadence: 89, ele: 101 },
    ],
    originalFileName: 'home-run-secret.gpx',
    originalFileFormat: 'GPX',
    privacyZoneApplied: true,
    maskedPointCount: 5,
  };
}

function record(hash: string, over: Partial<ActivityEntry>): HolochainRecord<ActivityEntry> {
  return {
    meta: {
      originalActionHash: asActionHash(hash),
      actionHash: asActionHash(hash),
      entryHash: hash as never,
      author: asAgentPubKey('uhCAk-me'),
      createdAt: 1,
    },
    entry: {
      title: 't', description: '', activityType: 'running', startedAt: 1, distanceMetres: 1,
      movingTimeSec: 1, elapsedTimeSec: 1, elevationGainMetres: 0, avgSpeedMps: 1, maxSpeedMps: 1,
      visibility: 'private', syncState: 'local_private', ...over,
    },
  };
}

async function rawRows(dbName: string): Promise<string> {
  const db = await openDB(dbName);
  const parts: unknown[] = [];
  for (const store of Array.from(db.objectStoreNames)) parts.push(await db.getAll(store));
  db.close();
  return JSON.stringify(parts);
}

describe('NetworkVault', () => {
  it('derives a per-identity DB name, separate from Local Demo Mode', async () => {
    const a = scope('uhCAk-alice');
    const b = scope('uhCAk-bob');
    const nameA = await networkVaultDbName(a);
    expect(nameA).toMatch(/^trailmesh_net_vault_v1::[0-9a-f]{32}$/);
    expect(nameA).not.toBe('trailmesh_local_v1');
    expect(nameA).not.toContain('alice');
    expect(await networkVaultDbName(b)).not.toBe(nameA);
    expect(await networkVaultDbName({ ...a, dnaHash: 'uhC0k-other-dna' })).not.toBe(nameA);
    expect(await networkVaultDbName(a)).toBe(nameA);

    const vault = await NetworkVault.open(a, ITER);
    expect(vault.dbName).toBe(nameA);
    vault.close();
    const dbs = (await indexedDB.databases()).map((d) => d.name);
    expect(dbs).not.toContain('trailmesh_local_v1');
  });

  it('isolates telemetry and zones per identity', async () => {
    const va = await NetworkVault.open(scope(), ITER);
    const vb = await NetworkVault.open(scope(), ITER);
    await va.putTelemetry(H1, telemetry());
    await va.savePrivacyZone(createPrivacyZone({ label: 'Home', trueLat: 54.6, trueLng: -3.1, radiusMetres: 500 }));
    expect(await vb.getTelemetry(H1)).toBeNull();
    expect(await vb.listPrivacyZones()).toEqual([]);
    expect((await va.getTelemetry(H1))?.data?.rawGpsTrack).toHaveLength(2);
    va.close();
    vb.close();
  });

  it('encrypts existing telemetry and zones, locks, unlocks, and rejects a wrong passphrase', async () => {
    const s = scope();
    const vault = await NetworkVault.open(s, ITER);
    const zone = createPrivacyZone({ label: 'Secret Home Label', trueLat: 54.601311, trueLng: -3.134711, radiusMetres: 500 });
    await vault.putTelemetry(H1, telemetry());
    await vault.savePrivacyZone(zone);
    expect(await vault.getEncryptionState()).toEqual({ enabled: false, unlocked: true });

    await expect(vault.enableEncryption('short')).rejects.toThrow();
    await vault.enableEncryption(PASS);
    expect(await vault.getEncryptionState()).toEqual({ enabled: true, unlocked: true });

    // No plaintext telemetry, zone coordinates, labels, file names or secrets at rest.
    const stored = await rawRows(vault.dbName);
    for (const needle of ['rawGpsTrack', '54.6013', '-3.1347', 'home-run-secret', 'Secret Home Label', PASS, '"hr"']) {
      expect(stored).not.toContain(needle);
    }

    vault.lock();
    expect(await vault.getEncryptionState()).toEqual({ enabled: true, unlocked: false });
    expect(await vault.getTelemetry(H1)).toEqual({ locked: true });
    await expect(vault.putTelemetry(H2, telemetry())).rejects.toBeInstanceOf(VaultLockedError);
    await expect(vault.listPrivacyZones()).rejects.toBeInstanceOf(VaultLockedError);
    await expect(vault.savePrivacyZone(zone)).rejects.toBeInstanceOf(VaultLockedError);
    await expect(vault.enableEncryption('another passphrase')).rejects.toBeInstanceOf(VaultLockedError);

    await expect(vault.unlock('wrong passphrase!!')).rejects.toBeInstanceOf(InvalidVaultPassphraseError);
    expect(await vault.getTelemetry(H1)).toEqual({ locked: true });

    await vault.unlock(PASS);
    expect((await vault.getTelemetry(H1))?.data).toEqual(telemetry());
    expect((await vault.listPrivacyZones())[0]).toEqual(zone);

    // New writes while unlocked are encrypted too.
    await vault.putTelemetry(H2, telemetry());
    expect(await rawRows(vault.dbName)).not.toContain('rawGpsTrack');
    vault.close();

    // A fresh instance (e.g. page reload) starts locked; passphrase/key were not persisted.
    const reopened = await NetworkVault.open(s, ITER);
    expect(await reopened.getEncryptionState()).toEqual({ enabled: true, unlocked: false });
    await reopened.unlock(PASS);
    expect((await reopened.getTelemetry(H2))?.data?.originalFileName).toBe('home-run-secret.gpx');
    reopened.close();
  });

  it('changes the passphrase when unlocked', async () => {
    const vault = await NetworkVault.open(scope(), ITER);
    await vault.putTelemetry(H1, telemetry());
    await vault.enableEncryption(PASS);
    await vault.enableEncryption('a brand new passphrase');
    vault.lock();
    await expect(vault.unlock(PASS)).rejects.toBeInstanceOf(InvalidVaultPassphraseError);
    await vault.unlock('a brand new passphrase');
    expect((await vault.getTelemetry(H1))?.data?.maskedPointCount).toBe(5);
    vault.close();
  });

  it('moves telemetry (also while locked) and resolves redirect chains cycle-safely', async () => {
    const vault = await NetworkVault.open(scope(), ITER);
    await vault.putTelemetry(H1, telemetry());
    await vault.enableEncryption(PASS);
    vault.lock();
    await vault.moveTelemetry(H1, H2);
    expect(await vault.listTelemetryHashes()).toEqual([H2]);
    await vault.unlock(PASS);
    expect((await vault.getTelemetry(H2))?.data?.rawGpsTrack).toHaveLength(2);

    await vault.setIdentityRedirect(H1, H2);
    await vault.setIdentityRedirect(H2, H3);
    expect(await vault.resolveIdentity(H1)).toBe(H3);
    await vault.setIdentityRedirect(H3, H1); // cycle
    const resolved = await vault.resolveIdentity(H1);
    expect([H1, H2, H3]).toContain(resolved);
    await vault.deleteTelemetry(H2);
    expect(await vault.listTelemetryHashes()).toEqual([]);
    vault.close();
  });

  it('summarise counts only sharingStatus=published as published summaries', async () => {
    const vault = await NetworkVault.open(scope(), ITER);
    await vault.putTelemetry(H1, telemetry());
    await vault.savePrivacyZone(createPrivacyZone({ label: 'Home', trueLat: 54.6, trueLng: -3.1, radiusMetres: 500 }));
    const own = [
      record(H1, { visibility: 'public', sharingStatus: 'published' }),
      record(H2, { visibility: 'followers', sharingStatus: 'restricted_unavailable' }),
      record(H3, { visibility: 'private', sharingStatus: 'private' }),
    ];
    const s = await vault.summarise(own);
    expect(s.totalLocalActivities).toBe(3);
    expect(s.publishedPublicSummaries).toBe(1);
    expect(s.publicActivities).toBe(1);
    expect(s.restrictedActivities).toBe(1);
    expect(s.privateOnlyActivities).toBe(1);
    expect(s.storedRawTelemetryTracks).toBe(1);
    expect(s.telemetryStatusByHash[H1]).toBe('stored');
    expect(s.telemetryStatusByHash[H2]).toBe('none');
    expect(s.privacyZoneAppliedByHash[H1]).toBe(true);
    expect(s.activePrivacyZoneCount).toBe(1);

    await vault.enableEncryption(PASS);
    vault.lock();
    const locked = await vault.summarise(own);
    expect(locked.telemetryStatusByHash[H1]).toBe('locked');
    expect(locked.vaultUnlocked).toBe(false);
    expect(locked.activePrivacyZoneCount).toBe(1);
    vault.close();
  });

  it('export never contains keys/passphrases/salts and states locked items', async () => {
    const s = scope();
    const vault = await NetworkVault.open(s, ITER);
    await vault.putTelemetry(H1, telemetry());
    await vault.savePrivacyZone(createPrivacyZone({ label: 'Home', trueLat: 54.6, trueLng: -3.1, radiusMetres: 500 }));
    await vault.enableEncryption(PASS);
    const own = [record(H1, { visibility: 'public', sharingStatus: 'published' }), record(H2, {})];

    const unlockedJson = await vault.exportBundle(own, { includeTelemetry: true });
    const unlocked = JSON.parse(unlockedJson);
    expect(unlocked.schema).toBe(NETWORK_EXPORT_SCHEMA);
    expect(unlocked.activities[0].telemetry.status).toBe('included');
    expect(unlocked.activities[1].telemetry.status).toBe('none');
    expect(Array.isArray(unlocked.privacyZones)).toBe(true);
    expect(unlocked.lockedItems).toEqual([]);

    vault.lock();
    const lockedJson = await vault.exportBundle(own, { includeTelemetry: true });
    const locked = JSON.parse(lockedJson);
    expect(locked.activities[0].telemetry.status).toBe('locked');
    expect(locked.lockedItems).toEqual(expect.arrayContaining([`telemetry:${H1}`, 'privacyZones']));
    expect(lockedJson).not.toContain('rawGpsTrack');

    const summaryOnly = JSON.parse(await vault.exportBundle(own, { includeTelemetry: false }));
    expect(summaryOnly.activities[0].telemetry.status).toBe('excluded');
    expect(summaryOnly.privacyZones).toEqual({ status: 'excluded' });

    for (const json of [unlockedJson, lockedJson]) {
      for (const needle of [PASS, 'saltB64', 'verifier', 'cipherB64', 'ivB64', 'iterations']) {
        expect(json).not.toContain(needle);
      }
    }
    vault.close();
  });

  it('rejects malformed scopes and zones', async () => {
    await expect(NetworkVault.open({ dnaHash: '', agentPubKey: asAgentPubKey('x') })).rejects.toThrow();
    await expect(NetworkVault.open({ dnaHash: 'a|b', agentPubKey: asAgentPubKey('x') })).rejects.toThrow();
    const vault = await NetworkVault.open(scope(), ITER);
    const bad = { ...createPrivacyZone({ label: 'x', trueLat: 1, trueLng: 1, radiusMetres: 300 }), trueLat: Number.NaN };
    await expect(vault.savePrivacyZone(bad)).rejects.toThrow('Invalid privacy zone.');
    vault.close();
  });

  it('body stats: encrypted with the vault, unreadable while locked, moved with the activity', async () => {
    const vault = await NetworkVault.open(scope(), ITER);
    await vault.putBodyStats(H1, { avgHeartRateBpm: 14299 });
    await vault.enableEncryption(PASS);
    expect(await rawRows(vault.dbName)).not.toContain('14299');
    vault.lock();
    expect(await vault.getBodyStats(H1)).toEqual({ locked: true });
    await expect(vault.putBodyStats(H2, { avgPowerWatts: 200 })).rejects.toBeInstanceOf(VaultLockedError);
    await vault.moveTelemetry(H1, H2);
    await vault.unlock(PASS);
    expect(await vault.getBodyStats(H1)).toBeNull();
    expect(await vault.getBodyStats(H2)).toEqual({ data: { avgHeartRateBpm: 14299 }, locked: false });
    await vault.deleteBodyStats(H2);
    expect(await vault.getBodyStats(H2)).toBeNull();
    vault.close();
  });

  it('opens a vault created before body stats existed without losing data', async () => {
    const s = scope();
    const name = await networkVaultDbName(s);
    const fresh = await NetworkVault.open(s, ITER);
    const old = await openDB(name);
    const meta = await old.get('meta', 'vault_meta');
    old.close();
    fresh.close();
    await deleteDB(name);
    const v1 = await openDB(name, 1, {
      upgrade(db) {
        db.createObjectStore('meta', { keyPath: 'id' });
        db.createObjectStore('telemetry', { keyPath: 'originalActionHash' });
        db.createObjectStore('zones', { keyPath: 'id' });
        db.createObjectStore('redirects', { keyPath: 'from' });
      },
    });
    await v1.put('meta', meta);
    await v1.put('telemetry', { originalActionHash: H1, data: telemetry(), privacyZoneApplied: true, maskedPointCount: 5, storedAt: 1 });
    v1.close();
    const vault = await NetworkVault.open(s, ITER);
    expect((await vault.getTelemetry(H1))?.data?.rawGpsTrack).toHaveLength(2);
    await vault.putBodyStats(H1, { avgCadenceRpm: 80 });
    expect((await vault.getBodyStats(H1))?.data).toEqual({ avgCadenceRpm: 80 });
    vault.close();
  });
});
