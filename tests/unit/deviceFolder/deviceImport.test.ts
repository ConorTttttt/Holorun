/** Saving device files through the repositories: privacy, vault lock and duplicates. */
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedImportActivity } from '../../../src/domain/importers';
import type { ActivityEntry } from '../../../src/domain/types';
import { TrailMeshNetworkError } from '../../../src/holochain/errors';
import { createDeviceImporter, isSameRecording } from '../../../src/repositories/deviceImport';
import { LocalFitnessRepository } from '../../../src/repositories/LocalFitnessRepository';
import { gpx } from './fakes';

const NAME = 'SECRET-FILE-NAME-77.gpx';
const PASS = 'correct horse battery staple';
let repo: LocalFitnessRepository;

const mine = async () => repo.listActivities({ author: await repo.getCurrentAgent() });
const importer = async (parse?: (file: File) => Promise<ParsedImportActivity>) =>
  createDeviceImporter(repo, await repo.getCurrentAgent(), parse);

const indoor = async (): Promise<ParsedImportActivity> => ({
  title: '',
  description: '',
  activityType: 'indoor_cycling',
  startedAt: Date.UTC(2026, 10, 3, 7),
  rawGpsTrack: [],
  distanceMetres: 20_000,
  movingTimeSec: 3_600,
  elapsedTimeSec: 3_600,
  elevationGainMetres: 0,
  avgSpeedMps: 5.5,
  maxSpeedMps: 9,
  originalFileName: 'x.fit',
  originalFileFormat: 'FIT',
  detectedStreams: { gps: false, elevation: false, heartRate: false, power: false, cadence: false },
});

beforeEach(() => {
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  repo = new LocalFitnessRepository();
});

describe('createDeviceImporter (Local Demo Mode)', () => {
  it('saves private, without shareable route fields or the file name in the entry', async () => {
    const create = vi.spyOn(repo, 'createActivity');
    const device = await importer();
    expect(await device.startBatch()).toBe('ready');
    const outcome = await device.importFile(new File([gpx('2026-11-02T07:00:00Z')], NAME));
    expect(outcome).toEqual({ status: 'imported' });

    const [entry, privateData, options] = create.mock.calls[0];
    expect(entry).toMatchObject({ visibility: 'private', syncState: 'local_private', activityType: 'running' });
    expect(entry.title).toMatch(/2 Nov 2026/);
    expect(entry.publicRoutePoints).toBeUndefined();
    expect(entry.publicRouteSegments).toBeUndefined();
    expect(entry.elevationProfile).toBeUndefined();
    expect(options?.confirmPublic).not.toBe(true);
    expect(JSON.stringify(entry)).not.toContain('SECRET');
    expect(privateData).toMatchObject({ originalFileName: NAME, originalFileFormat: 'GPX' });
    expect(privateData?.rawGpsTrack).toHaveLength(20);
  });

  it('keeps a title recorded inside the file', async () => {
    const device = await importer();
    await device.startBatch();
    await device.importFile(new File([gpx('2026-11-02T07:00:00Z', { name: 'Hill reps' })], NAME));
    expect((await mine()).some((r) => r.entry.title === 'Hill reps')).toBe(true);
  });

  it('skips an activity already there, including one imported earlier in the same batch', async () => {
    const device = await importer();
    await device.startBatch();
    const file = () => new File([gpx('2026-11-02T07:00:00Z')], NAME);
    expect(await device.importFile(file())).toEqual({ status: 'imported' });
    expect(await device.importFile(file())).toEqual({ status: 'duplicate' });
    const again = await importer();
    await again.startBatch();
    expect(await again.importFile(file())).toEqual({ status: 'duplicate' });
  });

  it('creates nothing while the vault is locked, with or without GPS', async () => {
    await repo.getCurrentAgent();
    const withGps = await importer();
    const withoutGps = await importer(indoor);
    await withGps.startBatch();
    await withoutGps.startBatch();
    await repo.enableVaultEncryption(PASS);
    await repo.lockVault();
    const before = (await mine()).length;
    expect(await (await importer()).startBatch()).toBe('vault_locked');
    // Locked after the batch had started:
    expect(await withGps.importFile(new File([gpx('2026-11-02T07:00:00Z')], NAME))).toEqual({
      status: 'vault_locked',
    });
    expect(await withoutGps.importFile(new File(['x'], 'x.fit'))).toEqual({ status: 'vault_locked' });
    expect(await mine()).toHaveLength(before);
    await repo.unlockVault(PASS);
    expect(await withoutGps.importFile(new File(['x'], 'x.fit'))).toEqual({ status: 'imported' });
  });

  it('reports unreadable files and planned routes without failing', async () => {
    const device = await importer();
    await device.startBatch();
    const planned = gpx('2026-11-02T07:00:00Z', { time: false });
    for (const content of ['not gpx', planned]) {
      const outcome = await device.importFile(new File([content], NAME));
      expect(outcome).toMatchObject({ status: 'problem', problem: 'unreadable' });
      expect(JSON.stringify(outcome)).not.toContain('SECRET');
    }
  });

  it('separates failures of one file from failures that stop the batch', async () => {
    const device = await importer();
    await device.startBatch();
    const create = vi.spyOn(repo, 'createActivity');
    const file = () => new File([gpx('2026-11-02T07:00:00Z')], NAME);
    for (const [code, expected] of [
      ['VAULT_LOCKED', { status: 'vault_locked' }],
      ['CONNECTION_LOST', { status: 'not_ready' }],
      ['INVALID_INPUT', { status: 'problem', problem: 'rejected' }],
      ['CONDUCTOR_ERROR', { status: 'problem', problem: 'save_failed' }],
    ] as const) {
      create.mockRejectedValueOnce(new TrailMeshNetworkError(code));
      expect(await device.importFile(file())).toEqual(expected);
    }
  });

  it('saves nothing after the identity changed', async () => {
    const device = await importer();
    await device.startBatch();
    await repo.resetDemoData();
    const before = (await mine()).length;
    expect(await device.importFile(new File([gpx('2026-11-02T07:00:00Z')], NAME))).toEqual({
      status: 'not_ready',
    });
    expect(await mine()).toHaveLength(before);
  });
});

describe('isSameRecording', () => {
  const base: Pick<ActivityEntry, 'startedAt' | 'distanceMetres' | 'elapsedTimeSec' | 'sourceDevice'> = {
    startedAt: Date.UTC(2026, 10, 2, 7),
    distanceMetres: 10_000,
    elapsedTimeSec: 3_600,
    sourceDevice: 'Garmin Edge 540',
  };
  const cases: Array<[string, Partial<typeof base>, Partial<typeof base>, boolean]> = [
    ['identical', {}, {}, true],
    ['another format of the same outing', {}, { startedAt: base.startedAt + 20_000, distanceMetres: 10_150, elapsedTimeSec: 3_580 }, true],
    ['totals corrected after importing', { distanceMetres: 12_500 }, {}, true],
    ['hand-typed entry at the same minute, other totals', { sourceDevice: 'Manual Entry', distanceMetres: 5_000 }, {}, false],
    ['close start, different distance', {}, { startedAt: base.startedAt + 20_000, distanceMetres: 9_000 }, false],
    ['close start, different duration', {}, { startedAt: base.startedAt + 20_000, elapsedTimeSec: 3_000 }, false],
    ['same route and time the next day', {}, { startedAt: base.startedAt + 86_400_000 }, false],
    ['two short laps two minutes apart', { distanceMetres: 400, elapsedTimeSec: 90 }, { startedAt: base.startedAt + 120_000, distanceMetres: 400, elapsedTimeSec: 90 }, false],
  ];
  it.each(cases)('%s', (_name, existing, candidate, expected) => {
    expect(isSameRecording({ ...base, ...existing }, { ...base, ...candidate })).toBe(expected);
  });
});
