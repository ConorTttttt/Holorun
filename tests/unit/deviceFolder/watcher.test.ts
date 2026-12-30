/** Folder scanning, handled-file tracking and the watcher (fake handles, fake-indexeddb). */
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEVICE_FOLDER_LIMITS,
  DeviceFolderWatcher,
  scanDeviceFolder,
  TooManyFilesError,
  type DeviceFileImporter,
  type DeviceFolderNotice,
  type DeviceFolderWatcherOptions,
  type FileImportOutcome,
} from '../../../src/domain/deviceFolder';
import { FakeDevice, FakeVisibility, sharedLock, sleep, TestStore } from './fakes';

const SETTLE = 15;

class FakeImporter implements DeviceFileImporter {
  locked = false;
  imported: string[] = [];
  outcomes = new Map<string, FileImportOutcome>();
  onImport: (name: string) => void | Promise<void> = () => undefined;
  running = 0;
  maxRunning = 0;
  async startBatch() {
    return this.locked ? ('vault_locked' as const) : ('ready' as const);
  }
  async importFile(file: File): Promise<FileImportOutcome> {
    this.running += 1;
    this.maxRunning = Math.max(this.maxRunning, this.running);
    await this.onImport(file.name);
    await sleep(1);
    this.running -= 1;
    const outcome = this.outcomes.get(file.name) ?? { status: 'imported' as const };
    if (outcome.status === 'imported') this.imported.push(file.name);
    return outcome;
  }
}

let device: FakeDevice;
let importer: FakeImporter;
let store: TestStore;
let notices: DeviceFolderNotice[];
let watchers: DeviceFolderWatcher[];

function watcher(extra: Partial<DeviceFolderWatcherOptions> = {}): DeviceFolderWatcher {
  const w = new DeviceFolderWatcher({
    scope: 'demo',
    store,
    importer,
    runExclusive: sharedLock(),
    visibility: new FakeVisibility(),
    settleMs: SETTLE,
    pollMs: 30,
    onNotice: (n) => notices.push(n),
    ...extra,
  });
  watchers.push(w);
  return w;
}

/** Two checks far enough apart for an unchanged file to count as complete. */
async function settle(w: DeviceFolderWatcher): Promise<void> {
  await w.check();
  await sleep(SETTLE + 5);
  await w.check();
}

async function connectedFromNowOn(extra: Partial<DeviceFolderWatcherOptions> = {}) {
  const w = watcher(extra);
  await w.connect(device.root());
  await w.skipExisting();
  return w;
}

beforeEach(() => {
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  device = new FakeDevice();
  importer = new FakeImporter();
  store = new TestStore();
  notices = [];
  watchers = [];
});
afterEach(() => {
  for (const w of watchers) w.stop();
  vi.restoreAllMocks();
});

describe('scanDeviceFolder', () => {
  const paths = async (d: FakeDevice) => (await scanDeviceFolder(d.root())).map((f) => f.path);

  it('finds .fit, .gpx and .tcx in any case and ignores other and hidden files', async () => {
    for (const name of ['b.FIT', 'a.gpx', 'c.Tcx', 'notes.txt', '._b.FIT', 'fit']) device.write(name, 'x');
    expect(await paths(device)).toEqual(['a.gpx', 'b.FIT', 'c.Tcx']);
  });

  it('searches a bounded number of levels', async () => {
    device.write('1/2/3/in.fit', 'x');
    device.write('1/2/3/4/out.fit', 'x');
    expect(await paths(device)).toEqual(['1/2/3/in.fit']);
  });

  it('uses only the activity folder when a whole device is picked', async () => {
    device.write('GARMIN/Activity/ride.fit', 'x');
    device.write('GARMIN/Courses/course.fit', 'x');
    device.write('GARMIN/Monitor/steps.fit', 'x');
    device.write('Music/other.gpx', 'x');
    expect(await paths(device)).toEqual(['GARMIN/Activity/ride.fit']);
  });

  it('refuses a folder over the file or entry limit instead of listing part of it', async () => {
    for (let i = 0; i < 5; i += 1) device.write(`${i}.fit`, 'x');
    const known = () => undefined;
    const limits = { maxDepth: 3, maxFiles: 5, maxEntries: 100 };
    await expect(scanDeviceFolder(device.root(), known, limits)).resolves.toHaveLength(5);
    await expect(
      scanDeviceFolder(device.root(), known, { ...limits, maxFiles: 4 }),
    ).rejects.toBeInstanceOf(TooManyFilesError);
    await expect(
      scanDeviceFolder(device.root(), known, { ...limits, maxEntries: 4 }),
    ).rejects.toBeInstanceOf(TooManyFilesError);
  });

  it('throws when the device goes away', async () => {
    device.write('a.fit', 'x');
    device.plugged = false;
    await expect(paths(device)).rejects.toMatchObject({ name: 'NotFoundError' });
  });
});

describe('first connection', () => {
  it('counts files, imports nothing and offers no automatic import until the user chooses', async () => {
    device.write('a.fit', 'x');
    device.write('b.fit', 'x');
    const w = watcher();
    await w.connect(device.root());
    expect(w.getState()).toMatchObject({
      connected: true,
      access: 'ok',
      baseline: 'pending',
      autoImport: false,
      newFiles: ['a.fit', 'b.fit'],
    });
    // Even with the switch forced on, nothing happens before the choice.
    await w.setAutoImport(true);
    await settle(w);
    expect(importer.imported).toEqual([]);
    expect(notices).toEqual([]);
  });

  it('"only new ones" skips what was listed and later offers just the new file', async () => {
    device.write('old.fit', 'x');
    const w = await connectedFromNowOn();
    expect(w.getState()).toMatchObject({ baseline: 'done', newFiles: [] });
    device.write('new.fit', 'x');
    await settle(w);
    expect(w.getState().newFiles).toEqual(['new.fit']);
    expect(notices).toEqual([{ type: 'new_files', count: 1 }]);
    await w.check();
    expect(notices).toHaveLength(1);
    expect(importer.imported).toEqual([]);
  });

  it('"import all" imports what was found', async () => {
    device.write('a.fit', 'x');
    device.write('sub/b.gpx', 'x');
    const w = watcher();
    await w.connect(device.root());
    await w.importNew();
    expect(importer.imported).toEqual(['a.fit', 'b.gpx']);
    expect(w.getState()).toMatchObject({
      baseline: 'done',
      newFiles: [],
      lastImport: { imported: 2, duplicates: 0, problems: 0 },
    });
  });

  it('remembers choices and handled files across a reload, per dataset', async () => {
    device.write('a.fit', 'x');
    const first = await connectedFromNowOn();
    first.stop();
    const reloaded = watcher();
    await settle(reloaded);
    expect(reloaded.getState()).toMatchObject({ connected: true, baseline: 'done', newFiles: [] });
    const other = watcher({ scope: 'network|dna|agent' });
    await other.check();
    expect(other.getState()).toMatchObject({ connected: false, loading: false });
  });
});

describe('watching', () => {
  it('imports automatically only while the switch is on', async () => {
    const w = await connectedFromNowOn();
    device.write('one.fit', 'x');
    await settle(w);
    expect(importer.imported).toEqual([]);
    await w.setAutoImport(true);
    await w.check();
    expect(importer.imported).toEqual(['one.fit']);
    expect(notices.at(-1)).toMatchObject({ type: 'auto_imported', summary: { imported: 1 } });
    await w.setAutoImport(false);
    device.write('two.fit', 'x');
    await settle(w);
    expect(importer.imported).toEqual(['one.fit']);
    expect(w.getState().newFiles).toEqual(['two.fit']);
  });

  it('waits for a file that is still being written', async () => {
    const w = await connectedFromNowOn();
    await w.setAutoImport(true);
    device.write('ride.fit', '');
    await settle(w);
    for (let i = 1; i <= 3; i += 1) {
      device.write('ride.fit', 'x'.repeat(i), { modified: 1_000 + i });
      await sleep(SETTLE + 5);
      await w.check();
      expect(importer.imported).toEqual([]);
      expect(w.getState()).toMatchObject({ settling: 1, newFiles: [] });
    }
    await sleep(SETTLE + 5);
    await w.check();
    expect(importer.imported).toEqual(['ride.fit']);
  });

  it('does not import a file that changed between the scan and the read', async () => {
    const w = await connectedFromNowOn();
    device.write('a.fit', 'x');
    device.write('b.fit', 'x');
    await settle(w);
    importer.onImport = (name) => {
      if (name === 'a.fit') device.write('b.fit', 'xx', { modified: 2_000 });
    };
    await w.importNew();
    expect(importer.imported).toEqual(['a.fit']);
    expect(w.getState().settling).toBe(1);
  });

  it('treats an unplugged device as normal and picks up new files when it returns', async () => {
    device.write('old.fit', 'x');
    const w = await connectedFromNowOn();
    device.plugged = false;
    await w.check();
    expect(w.getState()).toMatchObject({ connected: true, access: 'unplugged', newFiles: [] });
    expect(notices).toEqual([]);
    device.plugged = true;
    device.write('new.fit', 'x');
    await settle(w);
    expect(w.getState()).toMatchObject({ access: 'ok', newFiles: ['new.fit'] });
  });

  it('stops cleanly when the device is pulled out during an import', async () => {
    for (const name of ['a.fit', 'b.fit', 'c.fit']) device.write(name, 'x');
    const w = watcher();
    await w.connect(device.root());
    importer.onImport = (name) => {
      if (name === 'a.fit') device.plugged = false;
    };
    await w.importNew();
    expect(w.getState()).toMatchObject({
      access: 'unplugged',
      problems: [],
      lastImport: { imported: 1, stoppedBy: 'unplugged' },
    });
    device.plugged = true;
    importer.onImport = () => undefined;
    await settle(w);
    expect(w.getState().newFiles).toEqual(['b.fit', 'c.fit']);
  });

  it('carries on after a bad file, keeps it unhandled and does not retry it on every poll', async () => {
    device.write('a.fit', 'x');
    device.write('bad.fit', 'x');
    device.write('broken-read.fit', 'x', { unreadable: true });
    device.write('huge.fit', 'x', { size: DEVICE_FOLDER_LIMITS.maxFileBytes + 1 });
    device.write('z.fit', 'x');
    importer.outcomes.set('bad.fit', { status: 'problem', problem: 'unreadable' });
    const attempts: string[] = [];
    importer.onImport = (name) => void attempts.push(name);
    const w = watcher();
    await w.connect(device.root());
    await w.importNew();
    await w.setAutoImport(true);
    await settle(w);
    expect(importer.imported).toEqual(['a.fit', 'z.fit']);
    expect(attempts.filter((n) => n === 'bad.fit')).toHaveLength(1);
    expect(w.getState().problems).toMatchObject([
      { path: 'bad.fit', problem: 'unreadable' },
      { path: 'broken-read.fit', problem: 'unreadable' },
      { path: 'huge.fit', problem: 'too_large' },
    ]);
    const connection = (await store.getConnection('demo'))!;
    expect((await store.listHandled(connection.id)).map((h) => h.path)).toEqual(['a.fit', 'z.fit']);
    // Trying again by hand works, and so does dismissing the rest.
    importer.outcomes.clear();
    await w.importNew();
    expect(importer.imported).toContain('bad.fit');
    await w.ignoreProblems();
    expect(w.getState().problems).toEqual([]);
  });

  it('leaves files new while the vault is locked and continues after it is unlocked', async () => {
    const w = await connectedFromNowOn();
    await w.setAutoImport(true);
    importer.locked = true;
    device.write('a.fit', 'x');
    await settle(w);
    expect(w.getState()).toMatchObject({ vaultLocked: true, newFiles: ['a.fit'] });
    await w.check();
    expect(notices).toEqual([{ type: 'vault_locked' }]);
    importer.locked = false;
    w.vaultChanged();
    await vi.waitFor(() => expect(importer.imported).toEqual(['a.fit']));
    expect(w.getState().vaultLocked).toBe(false);
  });

  it('stops the batch when the vault is locked half-way', async () => {
    for (const name of ['a.fit', 'b.fit', 'c.fit']) device.write(name, 'x');
    importer.outcomes.set('b.fit', { status: 'vault_locked' });
    const w = watcher();
    await w.connect(device.root());
    await w.importNew();
    expect(importer.imported).toEqual(['a.fit']);
    expect(w.getState()).toMatchObject({ vaultLocked: true, newFiles: ['b.fit', 'c.fit'] });
  });

  it('records duplicates as handled', async () => {
    device.write('a.fit', 'x');
    importer.outcomes.set('a.fit', { status: 'duplicate' });
    const w = watcher();
    await w.connect(device.root());
    await w.importNew();
    await settle(w);
    expect(w.getState()).toMatchObject({ newFiles: [], lastImport: { imported: 0, duplicates: 1 } });
  });

  it('notices a reused file name when the device is plugged in again', async () => {
    device.write('ride.fit', 'x');
    const w = await connectedFromNowOn();
    device.plugged = false;
    await w.check();
    device.plugged = true;
    device.write('ride.fit', 'a longer, different recording');
    await settle(w);
    await w.check();
    expect(w.getState().newFiles).toEqual(['ride.fit']);
  });

  it('does not treat a shifted file date as a new file (FAT dates move with the time zone)', async () => {
    device.write('ride.fit', 'x');
    const w = await connectedFromNowOn();
    w.stop();
    device.write('ride.fit', 'x', { modified: 1_000 + 3_600_000 });
    const later = watcher();
    await settle(later);
    expect(later.getState().newFiles).toEqual([]);
  });

  it('polls cheaply: files already dealt with are not read again', async () => {
    for (let i = 0; i < 20; i += 1) device.write(`${i}.fit`, 'x');
    const w = await connectedFromNowOn();
    device.statCalls = 0;
    await w.check();
    await w.check();
    expect(device.statCalls).toBe(0);
  });
});

describe('permission', () => {
  it('only ever asks for read access and reports prompt and denied', async () => {
    const w = await connectedFromNowOn();
    await w.setAutoImport(true);
    device.permission = 'prompt';
    await w.check();
    await w.check();
    expect(w.getState().access).toBe('prompt');
    expect(notices).toEqual([{ type: 'needs_permission' }]);
    device.permission = 'denied';
    await w.check();
    expect(w.getState().access).toBe('denied');
    await w.requestAccess();
    expect(w.getState().access).toBe('ok');
    expect(new Set(device.requestedModes)).toEqual(new Set(['read']));
  });
});

describe('concurrency and lifecycle', () => {
  it('two tabs never scan or import at the same time and import each file once', async () => {
    const lock = sharedLock();
    const a = await connectedFromNowOn({ runExclusive: lock });
    await a.setAutoImport(true);
    const b = watcher({ runExclusive: lock });
    await b.check();
    for (let i = 0; i < 5; i += 1) device.write(`${i}.fit`, 'x');
    for (let i = 0; i < 6; i += 1) {
      await Promise.all([a.check(), b.check()]);
      await sleep(SETTLE);
      await Promise.all([b.check(), a.check()]);
    }
    expect([...importer.imported].sort()).toEqual(['0.fit', '1.fit', '2.fit', '3.fit', '4.fit']);
    expect(importer.maxRunning).toBe(1);
  });

  it('polls only while visible and stops for good on stop()', async () => {
    const visibility = new FakeVisibility();
    visibility.visible = false;
    const w = await connectedFromNowOn({ visibility });
    await w.setAutoImport(true);
    w.start();
    device.write('a.fit', 'x');
    await sleep(120);
    expect(importer.imported).toEqual([]);
    visibility.set(true);
    await vi.waitFor(() => expect(importer.imported).toEqual(['a.fit']));
    w.stop();
    expect(visibility.listenerCount).toBe(0);
    device.write('b.fit', 'x');
    await sleep(120);
    expect(importer.imported).toEqual(['a.fit']);
  });

  it('stop() during an import records the saved file and starts no other', async () => {
    device.write('a.fit', 'x');
    device.write('b.fit', 'x');
    const w = watcher();
    await w.connect(device.root());
    importer.onImport = () => w.stop();
    await w.importNew();
    expect(importer.imported).toEqual(['a.fit']);
    const connection = (await store.getConnection('demo'))!;
    expect((await store.listHandled(connection.id)).map((h) => h.path)).toEqual(['a.fit']);
  });

  it('stopping an automatic import also switches it off', async () => {
    const w = await connectedFromNowOn();
    device.write('a.fit', 'x');
    device.write('b.fit', 'x');
    await settle(w);
    await store.updateConnection('demo', (await store.getConnection('demo'))!.id, { autoImport: true });
    importer.onImport = () => w.stopImport();
    await w.check();
    await w.check();
    expect(importer.imported).toEqual(['a.fit']);
    expect(w.getState()).toMatchObject({ autoImport: false, newFiles: ['b.fit'] });
  });

  it('forgetting the folder deletes the handle and the file record', async () => {
    device.write('a.fit', 'x');
    const w = await connectedFromNowOn();
    const id = (await store.getConnection('demo'))!.id;
    expect(await store.listHandled(id)).toHaveLength(1);
    await w.disconnect();
    expect(await store.getConnection('demo')).toBeUndefined();
    expect(await store.listHandled(id)).toEqual([]);
    expect(w.getState().connected).toBe(false);
  });

  it('never logs', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    device.write('secret-name.fit', 'x', { unreadable: true });
    const w = watcher();
    await w.connect(device.root());
    await w.importNew();
    device.plugged = false;
    await w.check();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});

describe('selected files (browsers without folder access)', () => {
  it('imports supported files and reports the others', async () => {
    const w = watcher();
    importer.outcomes.set('dup.gpx', { status: 'duplicate' });
    await w.importSelected([new File(['x'], 'a.fit'), new File(['x'], 'dup.gpx'), new File(['x'], 'b.txt')]);
    await w.check();
    expect(importer.imported).toEqual(['a.fit']);
    expect(w.getState().lastImport).toEqual({ imported: 1, duplicates: 1, problems: 1 });
  });
});
