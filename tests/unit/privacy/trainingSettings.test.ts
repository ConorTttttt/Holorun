/** Training settings stay in the device-local vault, encrypted whenever the vault is. */
import { IDBFactory } from 'fake-indexeddb';
import { openDB } from 'idb';
import { beforeEach, describe, expect, it } from 'vitest';
import { asActionHash, asAgentPubKey } from '../../../src/domain/types';
import { NetworkVault, VaultLockedError } from '../../../src/privacy/NetworkVault';
import { assertSafeOutgoingPayload } from '../../../src/privacy/outgoingGuard';
import { LocalFitnessRepository } from '../../../src/repositories/LocalFitnessRepository';

const PASS = 'correct horse battery staple';
const SETTINGS = { maxHeartRateBpm: 191, restingHeartRateBpm: 47, thresholdPowerWatts: 263 };
const SCOPE = { dnaHash: 'uhC0k-dna-test', agentPubKey: asAgentPubKey('uhCAk-training') };
const ITER = { pbkdf2Iterations: 100_000 };

async function rawMeta(dbName: string): Promise<string> {
  const db = await openDB(dbName);
  const rows = await db.getAll('meta');
  db.close();
  return JSON.stringify(rows);
}

beforeEach(() => {
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
});

describe('NetworkVault training settings', () => {
  it('round-trips, encrypts with the vault, locks, and survives a passphrase change', async () => {
    const vault = await NetworkVault.open(SCOPE, ITER);
    expect(await vault.getTrainingSettings()).toEqual({ settings: {}, locked: false });
    await vault.saveTrainingSettings(SETTINGS);
    expect(await rawMeta(vault.dbName)).toContain('thresholdPowerWatts');

    await vault.enableEncryption(PASS);
    expect(await rawMeta(vault.dbName)).not.toContain('thresholdPowerWatts');
    expect(await vault.getTrainingSettings()).toEqual({ settings: SETTINGS, locked: false });

    vault.lock();
    expect(await vault.getTrainingSettings()).toEqual({ settings: {}, locked: true });
    await expect(vault.saveTrainingSettings(SETTINGS)).rejects.toThrow(VaultLockedError);
    const lockedExport = await vault.exportBundle([], { includeTelemetry: true });
    expect(JSON.parse(lockedExport).trainingSettings).toEqual({ status: 'locked' });

    await vault.unlock(PASS);
    await vault.enableEncryption(`${PASS} two`);
    vault.lock();
    await vault.unlock(`${PASS} two`);
    expect((await vault.getTrainingSettings()).settings).toEqual(SETTINGS);
    await vault.saveTrainingSettings({ maxHeartRateBpm: 188 });
    expect(await rawMeta(vault.dbName)).not.toContain('maxHeartRateBpm');
    expect((await vault.getTrainingSettings()).settings).toEqual({ maxHeartRateBpm: 188 });
    vault.close();
  });

  it('a second tab that has not unlocked cannot overwrite the encryption config', async () => {
    const a = await NetworkVault.open(SCOPE, ITER);
    const b = await NetworkVault.open(SCOPE, ITER);
    await a.enableEncryption(PASS);
    await expect(b.saveTrainingSettings(SETTINGS)).rejects.toThrow(VaultLockedError);
    a.lock();
    await a.unlock(PASS);
    a.close();
    b.close();
  });

  it('is excluded from an export without telemetry', async () => {
    const vault = await NetworkVault.open(SCOPE, ITER);
    await vault.saveTrainingSettings(SETTINGS);
    expect(await vault.exportBundle([], { includeTelemetry: false })).not.toContain('thresholdPowerWatts');
    vault.close();
  });
});

describe('Local Demo training settings', () => {
  it('round-trips, encrypts with the vault and reports locked', async () => {
    const repo = new LocalFitnessRepository();
    await repo.saveTrainingSettings(SETTINGS);
    await repo.enableVaultEncryption(PASS);
    expect(await rawMeta('trailmesh_local_v1')).not.toContain('thresholdPowerWatts');
    expect(await repo.getTrainingSettings()).toEqual({ settings: SETTINGS, locked: false });
    await repo.lockVault();
    expect(await repo.getTrainingSettings()).toEqual({ settings: {}, locked: true });
    await expect(repo.saveTrainingSettings(SETTINGS)).rejects.toThrow(VaultLockedError);

    const [own] = await repo.listActivities({ author: await repo.getCurrentAgent() });
    expect(await repo.getPrivateActivityData(own.meta.originalActionHash)).toEqual({ locked: true });
    await repo.unlockVault(PASS);
    const row = await repo.getPrivateActivityData(own.meta.originalActionHash);
    expect(row.data?.rawGpsTrack.length).toBeGreaterThan(1);
    expect(await repo.getPrivateActivityData(asActionHash('missing'))).toEqual({ locked: false });
  });
});

it('the outgoing guard refuses training settings in any payload', () => {
  for (const payload of [{ trainingSettings: {} }, { profile: { max_heart_rate_bpm: 190 } }, { thresholdPowerWatts: 250 }]) {
    expect(() => assertSafeOutgoingPayload('profiles.upsert_profile', payload)).toThrow('Refused to send');
  }
});
