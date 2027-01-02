/** Planned workouts stay in the device-local vault, encrypted whenever the vault is. */
import { IDBFactory } from 'fake-indexeddb';
import { openDB } from 'idb';
import { beforeEach, describe, expect, it } from 'vitest';
import { asAgentPubKey, type PlannedWorkout } from '../../../src/domain/types';
import { NetworkVault, VaultLockedError } from '../../../src/privacy/NetworkVault';
import { assertSafeOutgoingPayload } from '../../../src/privacy/outgoingGuard';
import { parseBackup } from '../../../src/privacy/backup';
import { LocalFitnessRepository } from '../../../src/repositories/LocalFitnessRepository';

const PASS = 'correct horse battery staple';
const SCOPE = { dnaHash: 'uhC0k-dna-test', agentPubKey: asAgentPubKey('uhCAk-plans') };
const ITER = { pbkdf2Iterations: 100_000 };
const NOTE = 'easy loop past the lake';
const plan = (id: string): PlannedWorkout => ({
  id,
  activityType: 'running',
  date: '2027-01-05',
  repeat: { everyWeeks: 1, weekdays: [1] },
  note: NOTE,
});

async function rawMeta(dbName: string): Promise<string> {
  const db = await openDB(dbName);
  const rows = await db.getAll('meta');
  db.close();
  return JSON.stringify(rows);
}

beforeEach(() => {
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
});

describe('NetworkVault planned workouts', () => {
  it('round-trips, encrypts with the vault, locks, and survives a passphrase change', async () => {
    const vault = await NetworkVault.open(SCOPE, ITER);
    expect(await vault.getPlannedWorkouts()).toEqual({ plans: [], locked: false });
    await vault.changePlannedWorkouts({ put: [plan('a')] });
    expect(await rawMeta(vault.dbName)).toContain(NOTE);

    await vault.enableEncryption(PASS);
    await vault.changePlannedWorkouts({ put: [plan('b')] });
    expect(await rawMeta(vault.dbName)).not.toContain(NOTE);

    vault.lock();
    expect(await vault.getPlannedWorkouts()).toEqual({ plans: [], locked: true });
    await expect(vault.changePlannedWorkouts({ remove: ['a'] })).rejects.toThrow(VaultLockedError);
    const locked = JSON.parse(await vault.exportBundle([], { includeTelemetry: true }));
    expect(locked.plannedWorkouts).toEqual({ status: 'locked' });
    expect(locked.lockedItems).toContain('plannedWorkouts');

    await vault.unlock(PASS);
    await vault.enableEncryption(`${PASS} two`);
    vault.lock();
    await vault.unlock(`${PASS} two`);
    await vault.changePlannedWorkouts({ remove: ['a'] });
    expect((await vault.getPlannedWorkouts()).plans).toEqual([plan('b')]);
    expect(await vault.exportBundle([], { includeTelemetry: false })).not.toContain(NOTE);
    vault.close();
  });

  it('keeps plans added at the same time in two tabs', async () => {
    const a = await NetworkVault.open(SCOPE, ITER);
    const b = await NetworkVault.open(SCOPE, ITER);
    await Promise.all([a.changePlannedWorkouts({ put: [plan('a')] }), b.changePlannedWorkouts({ put: [plan('b')] })]);
    expect((await a.getPlannedWorkouts()).plans.map((p) => p.id).sort()).toEqual(['a', 'b']);
    await a.enableEncryption(PASS);
    await expect(b.changePlannedWorkouts({ put: [plan('c')] })).rejects.toThrow(VaultLockedError);
    a.close();
    b.close();
  });
});

describe('Local Demo planned workouts', () => {
  it('round-trips, encrypts with the vault, reports locked and is part of a backup', async () => {
    const repo = new LocalFitnessRepository();
    await repo.changePlannedWorkouts({ put: [plan('a')] });
    await repo.enableVaultEncryption(PASS);
    await repo.changePlannedWorkouts({ put: [plan('b')] });
    expect(await rawMeta('trailmesh_local_v1')).not.toContain(NOTE);
    expect(parseBackup(await repo.exportLocalActivitiesJson(), 'local_demo').plannedWorkouts).toEqual([plan('a'), plan('b')]);

    await repo.lockVault();
    expect(await repo.getPlannedWorkouts()).toEqual({ plans: [], locked: true });
    await expect(repo.changePlannedWorkouts({ remove: ['a'] })).rejects.toThrow(VaultLockedError);
    expect(parseBackup(await repo.exportLocalActivitiesJson(), 'local_demo')).toMatchObject({
      plannedWorkouts: [],
      settingsDamaged: false,
    });
  });

  it('leaves out damaged plans from a backup and says so', async () => {
    const repo = new LocalFitnessRepository();
    const file = JSON.parse(await repo.exportLocalActivitiesJson());
    file.plannedWorkouts = [plan('ok'), { ...plan('bad'), date: 'someday' }];
    expect(parseBackup(JSON.stringify(file), 'local_demo')).toMatchObject({
      plannedWorkouts: [plan('ok')],
      settingsDamaged: true,
    });
  });
});

it('the outgoing guard refuses planned workouts in any payload', () => {
  for (const payload of [{ plannedWorkouts: [] }, { profile: { planned_workout: {} } }, { x: { skippedDates: [] } }]) {
    expect(() => assertSafeOutgoingPayload('profiles.upsert_profile', payload)).toThrow('Refused to send');
  }
});
