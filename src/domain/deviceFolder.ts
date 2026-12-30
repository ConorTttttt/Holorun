/**
 * Watches one folder the user picked (a watch or bike computer's activity folder) through the
 * File System Access API and hands new activity files to an importer. Read-only.
 *
 * Privacy: the directory handle and the record of handled files live in device-local IndexedDB
 * only. File and folder names are never logged and never passed on except to the importer, which
 * keeps them out of activity entries.
 *
 * No React here. Handle, storage, importer, lock and visibility are injected for unit tests.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

// ---------------------------------------------------------------- handles ---

type PermissionOptions = { mode: 'read' };

export interface DeviceFileHandle {
  readonly kind: 'file';
  readonly name: string;
  getFile(): Promise<File>;
}

export interface DeviceDirectoryHandle {
  readonly kind: 'directory';
  readonly name: string;
  values(): AsyncIterable<DeviceFileHandle | DeviceDirectoryHandle>;
  queryPermission?(options: PermissionOptions): Promise<PermissionState>;
  requestPermission?(options: PermissionOptions): Promise<PermissionState>;
}

type DirectoryPicker = (options: { id: string; mode: 'read' }) => Promise<DeviceDirectoryHandle>;

function directoryPicker(): DirectoryPicker | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;
}

/** False in Firefox, Safari and any insecure context. */
export function isFolderAccessSupported(): boolean {
  return typeof directoryPicker() === 'function';
}

/** Opens the browser's folder picker. Resolves null when the user cancels. */
export async function pickDeviceFolder(): Promise<DeviceDirectoryHandle | null> {
  const picker = directoryPicker();
  if (!picker) return null;
  try {
    return await picker.call(window, { id: 'trailmesh-device', mode: 'read' });
  } catch (err) {
    if (errorName(err) === 'AbortError') return null;
    throw err;
  }
}

function errorName(err: unknown): string {
  return typeof err === 'object' && err !== null && 'name' in err ? String(err.name) : '';
}

// ------------------------------------------------------------------- scan ---

export const DEVICE_FOLDER_LIMITS = {
  /** Folder levels searched below the picked one. */
  maxDepth: 3,
  maxFiles: 10_000,
  /** Every directory entry visited, including files that are not activities. */
  maxEntries: 50_000,
  maxFileBytes: 50 * 1024 * 1024,
} as const;

const ACTIVITY_FILE = /\.(fit|gpx|tcx)$/i;
/** Garmin system folders whose .fit files are not recorded activities. */
const NON_ACTIVITY_FOLDERS = new Set([
  'courses', 'goals', 'hrvstatus', 'locations', 'metrics', 'monitor', 'newfiles', 'records',
  'schedule', 'segments', 'settings', 'sleep', 'sports', 'totals', 'workouts',
]);

export interface ScannedFile {
  /** Path relative to the picked folder. */
  path: string;
  size: number;
  modified: number;
  handle: DeviceFileHandle;
}

export class TooManyFilesError extends Error {
  constructor() {
    super('The folder contains too many files.');
    this.name = 'TooManyFilesError';
  }
}

/**
 * Lists activity files. `known` lets the caller skip re-reading size and date for files it has
 * already settled, so a routine poll is only a directory listing.
 * Throws when the picked folder itself cannot be read (e.g. the device is unplugged).
 */
export async function scanDeviceFolder(
  root: DeviceDirectoryHandle,
  known: (path: string) => { size: number; modified: number } | undefined = () => undefined,
  limits: { maxDepth: number; maxFiles: number; maxEntries: number } = DEVICE_FOLDER_LIMITS,
): Promise<ScannedFile[]> {
  const found: ScannedFile[] = [];
  let visited = 0;

  const visit = async (dir: DeviceDirectoryHandle, prefix: string, depth: number): Promise<void> => {
    const files: DeviceFileHandle[] = [];
    const folders: DeviceDirectoryHandle[] = [];
    for await (const child of dir.values()) {
      visited += 1;
      if (visited > limits.maxEntries) throw new TooManyFilesError();
      if (child.name.startsWith('.')) continue; // includes macOS "._name.fit" side files
      if (child.kind === 'directory') folders.push(child);
      else if (ACTIVITY_FILE.test(child.name)) files.push(child);
    }

    for (const handle of files) {
      if (found.length >= limits.maxFiles) throw new TooManyFilesError();
      const path = prefix + handle.name;
      let stat = known(path);
      if (!stat) {
        try {
          const file = await handle.getFile();
          stat = { size: file.size, modified: file.lastModified };
        } catch {
          continue; // removed or unreadable right now; the next scan tries again
        }
      }
      found.push({ path, size: stat.size, modified: stat.modified, handle });
    }

    if (depth >= limits.maxDepth) return;
    for (const folder of activityFolders(folders)) {
      try {
        await visit(folder, `${prefix}${folder.name}/`, depth + 1);
      } catch (err) {
        if (err instanceof TooManyFilesError) throw err;
        // One unreadable subfolder does not hide the rest.
      }
    }
  };

  await visit(root, '', 0);
  // Skipped files and subfolders above may really be a device pulled out mid-scan.
  await probe(root);
  found.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return found;
}

/** Someone who picks the whole device should still get only its activity folder. */
function activityFolders(folders: DeviceDirectoryHandle[]): DeviceDirectoryHandle[] {
  const activity = folders.filter((f) => /^activit(y|ies)$/i.test(f.name));
  if (activity.length > 0) return activity;
  const garmin = folders.filter((f) => f.name.toLowerCase() === 'garmin');
  if (garmin.length > 0) return garmin;
  return folders.filter((f) => !NON_ACTIVITY_FOLDERS.has(f.name.toLowerCase()));
}

/** Throws when the folder can no longer be read. */
async function probe(root: DeviceDirectoryHandle): Promise<void> {
  for await (const _entry of root.values()) break;
}

// ---------------------------------------------------------------- storage ---

export interface DeviceFolderConnection {
  /** Dataset the folder feeds (backend mode and identity); one folder per dataset. */
  scope: string;
  id: string;
  handle: DeviceDirectoryHandle;
  /** `pending` until the user has said what to do with the files already there. */
  baseline: 'pending' | 'done';
  autoImport: boolean;
}

export type HandledStatus = 'imported' | 'duplicate' | 'baseline' | 'ignored';

export interface HandledFile {
  path: string;
  size: number;
  status: HandledStatus;
}

export interface DeviceFolderStore {
  getConnection(scope: string): Promise<DeviceFolderConnection | undefined>;
  /** Replaces any previous connection of the scope, including its handled-file record. */
  putConnection(connection: DeviceFolderConnection): Promise<void>;
  /** No-op when the connection has been replaced or removed meanwhile. */
  updateConnection(
    scope: string,
    id: string,
    patch: Partial<Pick<DeviceFolderConnection, 'baseline' | 'autoImport'>>,
  ): Promise<void>;
  deleteConnection(scope: string): Promise<void>;
  listHandled(connectionId: string): Promise<HandledFile[]>;
  markHandled(connection: DeviceFolderConnection, files: HandledFile[]): Promise<void>;
}

interface DeviceFolderDB extends DBSchema {
  connections: { key: string; value: DeviceFolderConnection };
  handled: {
    key: [string, string];
    value: HandledFile & { connectionId: string };
    indexes: { byConnection: string };
  };
}

export const DEVICE_FOLDER_DB = 'trailmesh_device_folder_v1';

/** Device-local store. Nothing in it is ever exported or published. */
export class IndexedDbDeviceFolderStore implements DeviceFolderStore {
  private dbPromise: Promise<IDBPDatabase<DeviceFolderDB>> | null = null;

  private db(): Promise<IDBPDatabase<DeviceFolderDB>> {
    this.dbPromise ??= openDB<DeviceFolderDB>(DEVICE_FOLDER_DB, 1, {
      upgrade(db) {
        db.createObjectStore('connections', { keyPath: 'scope' });
        const handled = db.createObjectStore('handled', { keyPath: ['connectionId', 'path'] });
        handled.createIndex('byConnection', 'connectionId');
      },
    }).catch((err: unknown) => {
      this.dbPromise = null;
      throw err;
    });
    return this.dbPromise;
  }

  async getConnection(scope: string): Promise<DeviceFolderConnection | undefined> {
    return (await this.db()).get('connections', scope);
  }

  async putConnection(connection: DeviceFolderConnection): Promise<void> {
    await this.deleteConnection(connection.scope);
    await (await this.db()).put('connections', connection);
  }

  async updateConnection(
    scope: string,
    id: string,
    patch: Partial<Pick<DeviceFolderConnection, 'baseline' | 'autoImport'>>,
  ): Promise<void> {
    const tx = (await this.db()).transaction('connections', 'readwrite');
    const current = await tx.store.get(scope);
    if (current?.id === id) await tx.store.put({ ...current, ...patch });
    await tx.done;
  }

  async deleteConnection(scope: string): Promise<void> {
    const tx = (await this.db()).transaction(['connections', 'handled'], 'readwrite');
    const current = await tx.objectStore('connections').get(scope);
    if (current) {
      const keys = await tx.objectStore('handled').index('byConnection').getAllKeys(current.id);
      for (const key of keys) await tx.objectStore('handled').delete(key);
      await tx.objectStore('connections').delete(scope);
    }
    await tx.done;
  }

  async listHandled(connectionId: string): Promise<HandledFile[]> {
    return (await this.db()).getAllFromIndex('handled', 'byConnection', connectionId);
  }

  async markHandled(connection: DeviceFolderConnection, files: HandledFile[]): Promise<void> {
    const tx = (await this.db()).transaction(['connections', 'handled'], 'readwrite');
    const current = await tx.objectStore('connections').get(connection.scope);
    if (current?.id === connection.id) {
      for (const { path, size, status } of files) {
        await tx.objectStore('handled').put({ connectionId: connection.id, path, size, status });
      }
    }
    await tx.done;
  }
}

// --------------------------------------------------------------- importer ---

export type FileProblem =
  | 'too_large'
  | 'unreadable'
  | 'rejected'
  | 'save_failed';

export type FileImportOutcome =
  | { status: 'imported' | 'duplicate' }
  /** This file cannot be imported; the others can. `detail` is safe to show to the user. */
  | { status: 'problem'; problem: FileProblem; detail?: string }
  /** Nothing can be saved at the moment; the file stays new. */
  | { status: 'vault_locked' | 'not_ready' };

export interface DeviceFileImporter {
  /** Called once before a batch. Anything but `ready` means nothing may be saved now. */
  startBatch(): Promise<'ready' | 'vault_locked' | 'not_ready'>;
  /** Saves one file as a private activity, or explains why not. Must not throw. */
  importFile(file: File): Promise<FileImportOutcome>;
}

// ------------------------------------------------------------ environment ---

/** Runs `fn` while holding the cross-tab lock. `try` gives up (false) if it is taken. */
export type RunExclusive = (mode: 'try' | 'wait', fn: () => Promise<void>) => Promise<boolean>;

export interface PageVisibility {
  isVisible(): boolean;
  subscribe(listener: () => void): () => void;
}

const LOCK_NAME = 'trailmesh-device-folder';

/** Web Locks shared by every tab of this origin; an in-page queue where they are missing. */
export function createRunExclusive(): RunExclusive {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (locks) {
    return (mode, fn) =>
      locks.request(LOCK_NAME, { ifAvailable: mode === 'try' }, async (lock) => {
        if (!lock) return false;
        await fn();
        return true;
      });
  }
  let tail: Promise<unknown> = Promise.resolve();
  let active = 0;
  return async (mode, fn) => {
    if (mode === 'try' && active > 0) return false;
    active += 1;
    const run = tail.then(fn);
    tail = run.catch(() => undefined);
    try {
      await run;
      return true;
    } finally {
      active -= 1;
    }
  };
}

const documentVisibility: PageVisibility = {
  isVisible: () => document.visibilityState === 'visible',
  subscribe: (listener) => {
    document.addEventListener('visibilitychange', listener);
    return () => document.removeEventListener('visibilitychange', listener);
  },
};

// ---------------------------------------------------------------- watcher ---

export type FolderAccess =
  | 'checking'
  | 'ok'
  /** Normal: the device is not plugged in (or the folder was moved). */
  | 'unplugged'
  /** The browser wants a click before it reads the folder again. */
  | 'prompt'
  | 'denied'
  | 'too_many_files';

export interface ImportSummary {
  imported: number;
  duplicates: number;
  problems: number;
  /** Set when the batch ended early. */
  stoppedBy?: 'vault_locked' | 'not_ready' | 'unplugged' | 'user';
}

export interface DeviceFolderState {
  connected: boolean;
  loading: boolean;
  /** Shown on this screen only. */
  folderName: string;
  access: FolderAccess;
  baseline: 'pending' | 'done';
  autoImport: boolean;
  /** Complete files that are neither handled nor a problem. */
  newFiles: string[];
  /** Files that appeared or changed since the previous scan and may still be copying. */
  settling: number;
  problems: Array<{ path: string; problem: FileProblem; detail?: string }>;
  vaultLocked: boolean;
  importing: { done: number; total: number } | null;
  lastImport: ImportSummary | null;
}

const EMPTY_STATE: DeviceFolderState = {
  connected: false,
  loading: true,
  folderName: '',
  access: 'checking',
  baseline: 'pending',
  autoImport: false,
  newFiles: [],
  settling: 0,
  problems: [],
  vaultLocked: false,
  importing: null,
  lastImport: null,
};

export type DeviceFolderNotice =
  | { type: 'new_files'; count: number }
  | { type: 'auto_imported'; summary: ImportSummary }
  | { type: 'vault_locked' }
  | { type: 'needs_permission' };

export interface DeviceFolderWatcherOptions {
  scope: string;
  store: DeviceFolderStore;
  importer: DeviceFileImporter;
  /** Things worth telling the user while the import dialog is closed. */
  onNotice?: (notice: DeviceFolderNotice) => void;
  runExclusive?: RunExclusive;
  visibility?: PageVisibility;
  pollMs?: number;
  /** A file must keep its size and date for this long before it is read. */
  settleMs?: number;
}

interface Observation {
  size: number;
  modified: number;
  since: number;
  settled: boolean;
  problem?: FileProblem;
  detail?: string;
}

export class DeviceFolderWatcher {
  private state: DeviceFolderState = EMPTY_STATE;
  private readonly listeners = new Set<() => void>();
  private readonly options: Required<Omit<DeviceFolderWatcherOptions, 'onNotice'>>;
  private readonly onNotice: (notice: DeviceFolderNotice) => void;

  private connection: DeviceFolderConnection | undefined;
  private observations = new Map<string, Observation>();
  private files: ScannedFile[] = [];
  private readonly announced = new Set<string>();
  /** False until a scan succeeded; the first scan after plugging in re-reads every file date. */
  private reachable = false;
  private permissionNoticeSent = false;

  private started = false;
  private stopped = false;
  private stopRequested = false;
  private checking = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribeVisibility: (() => void) | null = null;

  constructor(options: DeviceFolderWatcherOptions) {
    this.options = {
      runExclusive: createRunExclusive(),
      visibility: documentVisibility,
      pollMs: 15_000,
      settleMs: 2_000,
      ...options,
    };
    this.onNotice = options.onNotice ?? (() => undefined);
  }

  // ---- observable state (useSyncExternalStore shape) ----

  getState = (): DeviceFolderState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private setState(patch: Partial<DeviceFolderState>): void {
    if (this.stopped) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  // ---- lifecycle ----

  start(): void {
    if (this.started) return;
    this.started = true;
    this.unsubscribeVisibility = this.options.visibility.subscribe(() => void this.poll());
    void this.poll();
  }

  /** Stops polling. A file being saved finishes and is recorded; no further file is started. */
  stop(): void {
    this.stopped = true;
    this.clearTimer();
    this.unsubscribeVisibility?.();
    this.listeners.clear();
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Checks now, then keeps polling while the page is visible. */
  async poll(): Promise<void> {
    this.clearTimer();
    if (this.stopped || !this.options.visibility.isVisible()) return; // resumes when visible
    await this.check();
    if (this.stopped || !this.started) return;
    this.clearTimer();
    const now = Date.now();
    const fresh = [...this.observations.values()].some(
      (o) => !o.settled && o.size > 0 && now - o.since < this.options.settleMs * 2,
    );
    this.timer = setTimeout(
      () => void this.poll(),
      fresh ? this.options.settleMs : this.options.pollMs,
    );
  }

  /** One background check. Skipped while this or another tab is already busy. */
  async check(): Promise<void> {
    if (this.stopped || this.checking) return;
    this.checking = true;
    try {
      const ran = await this.options.runExclusive('try', async () => {
        await this.refresh();
        await this.importAutomatically();
      });
      if (!ran && this.state.loading) await this.showConnection(); // another tab is busy
    } catch {
      this.setState({ loading: false });
    } finally {
      this.checking = false;
    }
  }

  /** Call when the vault may have been unlocked: files that were waiting are tried again. */
  vaultChanged(): void {
    if (!this.state.vaultLocked) return;
    this.setState({ vaultLocked: false });
    void this.poll();
  }

  // ---- user actions ----

  /** Remembers the folder and counts what is in it. Imports nothing. */
  async connect(handle: DeviceDirectoryHandle): Promise<void> {
    this.stopRequested = true;
    await this.options.runExclusive('wait', async () => {
      if (this.stopped) return;
      await this.options.store.putConnection({
        scope: this.options.scope,
        id: crypto.randomUUID(),
        handle,
        baseline: 'pending',
        autoImport: false,
      });
      this.forget();
      this.setState({ ...EMPTY_STATE, loading: true });
      await this.settledRefresh();
    });
  }

  async disconnect(): Promise<void> {
    this.stopRequested = true;
    await this.options.runExclusive('wait', async () => {
      await this.options.store.deleteConnection(this.options.scope);
      this.forget();
      this.connection = undefined;
      this.setState({ ...EMPTY_STATE, loading: false });
    });
  }

  /** Must be called straight from a click: browsers ignore the request otherwise. */
  async requestAccess(): Promise<void> {
    const handle = this.connection?.handle;
    if (!handle?.requestPermission) return;
    let result: PermissionState = 'prompt';
    try {
      result = await handle.requestPermission({ mode: 'read' });
    } catch {
      // Left as `prompt`: the button stays available.
    }
    if (result === 'granted') await this.poll();
    else this.setState({ access: result });
  }

  /** First connection: treat exactly the files listed on screen as already dealt with. */
  async skipExisting(): Promise<void> {
    const listed = this.files.filter((f) => this.observations.get(f.path)?.settled);
    await this.options.runExclusive('wait', async () => {
      const connection = await this.loadConnection();
      if (!connection || connection.baseline === 'done') return;
      await this.options.store.markHandled(
        connection,
        listed.map(({ path, size }) => ({ path, size, status: 'baseline' })),
      );
      await this.options.store.updateConnection(connection.scope, connection.id, { baseline: 'done' });
      await this.refresh();
    });
  }

  /** Imports everything currently listed as new (also the "import them all" baseline choice). */
  async importNew(): Promise<void> {
    await this.options.runExclusive('wait', async () => {
      const connection = await this.loadConnection();
      if (!connection) return;
      if (connection.baseline === 'pending') {
        await this.options.store.updateConnection(connection.scope, connection.id, { baseline: 'done' });
      }
      for (const observation of this.observations.values()) {
        if (observation.problem !== 'too_large') observation.problem = undefined; // try again
      }
      if (await this.refresh()) await this.importPending('manual');
    });
  }

  /** Without folder access: imports the files the user selected. Works without a connection. */
  async importSelected(selected: readonly File[]): Promise<void> {
    await this.options.runExclusive('wait', async () => {
      const summary: ImportSummary = { imported: 0, duplicates: 0, problems: 0 };
      this.stopRequested = false;
      this.setState({ importing: { done: 0, total: selected.length }, lastImport: null });
      const ready = await this.options.importer.startBatch();
      if (ready !== 'ready') summary.stoppedBy = ready;
      for (let i = 0; i < selected.length && !summary.stoppedBy; i += 1) {
        if (this.stopped || this.stopRequested) {
          summary.stoppedBy = 'user';
          break;
        }
        const file = selected[i];
        const usable = ACTIVITY_FILE.test(file.name) && file.size <= DEVICE_FOLDER_LIMITS.maxFileBytes;
        const outcome: FileImportOutcome = usable
          ? await this.options.importer.importFile(file)
          : { status: 'problem', problem: 'unreadable' };
        if (outcome.status === 'imported') summary.imported += 1;
        else if (outcome.status === 'duplicate') summary.duplicates += 1;
        else if (outcome.status === 'problem') summary.problems += 1;
        else summary.stoppedBy = outcome.status;
        this.setState({ importing: { done: i + 1, total: selected.length } });
      }
      this.setState({
        importing: null,
        lastImport: summary,
        vaultLocked: summary.stoppedBy === 'vault_locked',
      });
    });
  }

  async setAutoImport(autoImport: boolean): Promise<void> {
    if (!this.connection) return;
    const { scope, id } = this.connection;
    this.setState({ autoImport }); // the switch responds at once
    try {
      await this.options.store.updateConnection(scope, id, { autoImport });
    } catch (err) {
      this.setState({ autoImport: !autoImport });
      throw err;
    }
    this.setState({ autoImport }); // a check may have read the old value meanwhile
    if (autoImport) await this.poll();
  }

  /**
   * Stops after the file being saved; the rest stay new. Also switches automatic import off,
   * which would otherwise carry on at the next check.
   */
  async stopImport(): Promise<void> {
    this.stopRequested = true;
    if (this.state.autoImport) await this.setAutoImport(false);
  }

  async ignoreProblems(): Promise<void> {
    await this.options.runExclusive('wait', async () => {
      const connection = await this.loadConnection();
      if (!connection) return;
      const files = this.files.filter((f) => this.observations.get(f.path)?.problem);
      await this.options.store.markHandled(
        connection,
        files.map(({ path, size }) => ({ path, size, status: 'ignored' })),
      );
      await this.refresh();
    });
  }

  // ---- internals (the caller holds the lock) ----

  private forget(): void {
    this.observations.clear();
    this.files = [];
    this.announced.clear();
    this.reachable = false;
    this.permissionNoticeSent = false;
    this.stopRequested = false;
  }

  private async loadConnection(): Promise<DeviceFolderConnection | undefined> {
    const connection = await this.options.store.getConnection(this.options.scope);
    if (connection?.id !== this.connection?.id) this.forget(); // replaced in another tab
    this.connection = connection;
    return connection;
  }

  private async settledRefresh(): Promise<void> {
    if (!(await this.refresh()) || this.state.settling === 0) return;
    this.setState({ loading: true });
    // A timer can fire a millisecond early by the wall clock, and the files would then still
    // count as being written: "skip existing" would miss them and announce them as new later.
    await new Promise((resolve) => setTimeout(resolve, this.options.settleMs + 2));
    await this.refresh();
  }

  private async showConnection(): Promise<void> {
    const connection = await this.loadConnection();
    if (!connection) return this.setState({ loading: false });
    const { handle, baseline, autoImport } = connection;
    this.setState({ connected: true, loading: false, folderName: handle.name, baseline, autoImport });
  }

  private setUnavailable(access: FolderAccess): false {
    this.reachable = false;
    this.observations.clear();
    this.files = [];
    this.setState({ loading: false, access, newFiles: [], settling: 0, problems: [] });
    if (access === 'prompt' && this.state.autoImport && !this.permissionNoticeSent) {
      this.permissionNoticeSent = true;
      this.onNotice({ type: 'needs_permission' });
    }
    return false;
  }

  /** Lists the folder and updates the state. Returns false when it cannot be read. */
  private async refresh(): Promise<boolean> {
    const connection = await this.loadConnection();
    if (this.stopped) return false;
    if (!connection) {
      const { lastImport, vaultLocked } = this.state;
      this.setState({ ...EMPTY_STATE, loading: false, lastImport, vaultLocked });
      return false;
    }
    const { handle, baseline, autoImport } = connection;
    this.setState({ connected: true, folderName: handle.name, baseline, autoImport });

    const permission = await this.permission(handle);
    if (permission !== 'granted') return this.setUnavailable(permission);

    const handled = new Map(
      (await this.options.store.listHandled(connection.id)).map((h) => [h.path, h]),
    );
    const firstLook = !this.reachable;
    let scanned: ScannedFile[];
    try {
      scanned = await scanDeviceFolder(handle, (path) => {
        const seen = this.observations.get(path);
        if (seen) return seen.settled ? seen : undefined;
        const done = handled.get(path);
        // Devices rarely reuse a name; re-reading once per plug-in is enough to notice.
        return done && !firstLook ? { size: done.size, modified: 0 } : undefined;
      });
    } catch (err) {
      if (this.stopped) return false;
      if (err instanceof TooManyFilesError) return this.setUnavailable('too_many_files');
      if (['NotAllowedError', 'SecurityError'].includes(errorName(err))) {
        return this.setUnavailable('prompt');
      }
      return this.setUnavailable('unplugged');
    }
    if (this.stopped) return false;
    this.reachable = true;
    this.observe(scanned.filter((f) => handled.get(f.path)?.size !== f.size));
    this.publishFiles();
    this.setState({ loading: false, access: 'ok' });
    return true;
  }

  private async permission(handle: DeviceDirectoryHandle): Promise<PermissionState> {
    if (!handle.queryPermission) return 'granted';
    try {
      return await handle.queryPermission({ mode: 'read' });
    } catch {
      return 'prompt';
    }
  }

  /** Compares unhandled files with the previous scan to find those that stopped changing. */
  private observe(files: ScannedFile[]): void {
    const now = Date.now();
    const next = new Map<string, Observation>();
    for (const file of files) {
      const before = this.observations.get(file.path);
      if (before && before.size === file.size && before.modified === file.modified) {
        // An empty file is a copy that has not started yet.
        before.settled ||= file.size > 0 && now - before.since >= this.options.settleMs;
        if (before.settled && file.size > DEVICE_FOLDER_LIMITS.maxFileBytes) before.problem = 'too_large';
        next.set(file.path, before);
      } else {
        next.set(file.path, { size: file.size, modified: file.modified, since: now, settled: false });
      }
    }
    this.observations = next;
    this.files = files;
  }

  private pendingFiles(): ScannedFile[] {
    return this.files.filter((f) => {
      const seen = this.observations.get(f.path);
      return seen?.settled && !seen.problem;
    });
  }

  private publishFiles(): void {
    const newFiles = this.pendingFiles().map((f) => f.path);
    const problems: DeviceFolderState['problems'] = [];
    let settling = 0;
    for (const [path, seen] of this.observations) {
      if (seen.problem) problems.push({ path, problem: seen.problem, detail: seen.detail });
      else if (!seen.settled) settling += 1;
    }
    this.setState({ newFiles, problems, settling });

    if (this.state.baseline === 'pending' || this.state.autoImport || this.state.importing) return;
    if (newFiles.some((path) => !this.announced.has(path))) {
      for (const path of newFiles) this.announced.add(path);
      this.onNotice({ type: 'new_files', count: newFiles.length });
    }
  }

  private async importAutomatically(): Promise<void> {
    const { access, baseline, autoImport, vaultLocked } = this.state;
    if (this.stopped || access !== 'ok' || baseline !== 'done' || !autoImport || vaultLocked) return;
    if (this.pendingFiles().length > 0) await this.importPending('auto');
  }

  private async importPending(mode: 'auto' | 'manual'): Promise<void> {
    const connection = this.connection;
    const files = this.pendingFiles();
    if (!connection || files.length === 0) return;

    const summary: ImportSummary = { imported: 0, duplicates: 0, problems: 0 };
    this.stopRequested = false;
    for (const file of files) this.announced.add(file.path); // no "new files" notice for these
    this.setState({ importing: { done: 0, total: files.length }, lastImport: null, vaultLocked: false });
    try {
      const ready = await this.options.importer.startBatch();
      if (ready !== 'ready') summary.stoppedBy = ready;

      for (let i = 0; i < files.length && !summary.stoppedBy; i += 1) {
        // Re-read so that switching off or disconnecting works from another tab too.
        const current = await this.options.store.getConnection(connection.scope);
        if (
          this.stopped ||
          this.stopRequested ||
          current?.id !== connection.id ||
          (mode === 'auto' && !current.autoImport)
        ) {
          summary.stoppedBy = 'user';
          break;
        }
        await this.importOne(connection, files[i], summary);
        if (!summary.stoppedBy) this.setState({ importing: { done: i + 1, total: files.length } });
      }
    } catch {
      summary.stoppedBy = 'not_ready';
    }

    if (summary.stoppedBy === 'unplugged') this.setUnavailable('unplugged');
    else this.publishFiles();
    this.setState({
      importing: null,
      lastImport: summary,
      vaultLocked: summary.stoppedBy === 'vault_locked',
    });
    if (this.stopped || mode === 'manual') return;
    if (summary.imported > 0) this.onNotice({ type: 'auto_imported', summary });
    if (summary.stoppedBy === 'vault_locked') this.onNotice({ type: 'vault_locked' });
  }

  private async importOne(
    connection: DeviceFolderConnection,
    scanned: ScannedFile,
    summary: ImportSummary,
  ): Promise<void> {
    const seen = this.observations.get(scanned.path);
    if (!seen) return;

    let copy: File;
    try {
      const file = await scanned.handle.getFile();
      if (file.size !== seen.size || (seen.modified > 0 && file.lastModified !== seen.modified)) {
        // Changed since the scan: still being written. Look again later.
        this.observations.set(scanned.path, {
          size: file.size,
          modified: file.lastModified,
          since: Date.now(),
          settled: false,
        });
        return;
      }
      // Copy into memory first, so parsing never depends on the device staying connected.
      copy = new File([await file.arrayBuffer()], file.name);
    } catch {
      try {
        await probe(connection.handle);
      } catch {
        summary.stoppedBy = 'unplugged';
        return;
      }
      seen.problem = 'unreadable';
      summary.problems += 1;
      return;
    }

    const outcome = await this.options.importer.importFile(copy);
    if (outcome.status === 'problem') {
      seen.problem = outcome.problem;
      seen.detail = outcome.detail;
      summary.problems += 1;
      return;
    }
    if (outcome.status === 'vault_locked' || outcome.status === 'not_ready') {
      summary.stoppedBy = outcome.status;
      return;
    }
    if (outcome.status === 'imported') summary.imported += 1;
    else summary.duplicates += 1;
    // Recorded only now that the activity is saved (or was already there).
    await this.options.store.markHandled(connection, [
      { path: scanned.path, size: scanned.size, status: outcome.status },
    ]);
    this.files = this.files.filter((f) => f.path !== scanned.path);
    this.observations.delete(scanned.path);
  }
}
