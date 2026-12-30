import type {
  DeviceDirectoryHandle,
  DeviceFileHandle,
  DeviceFolderConnection,
  DeviceFolderStore,
  RunExclusive,
} from '../../../src/domain/deviceFolder';
import { IndexedDbDeviceFolderStore } from '../../../src/domain/deviceFolder';

interface Entry {
  content: string;
  modified: number;
  size?: number;
  unreadable?: boolean;
}

/** In-memory device. `plugged = false` makes every handle throw as Chromium does. */
export class FakeDevice {
  plugged = true;
  permission: PermissionState = 'granted';
  files = new Map<string, Entry>();
  statCalls = 0;
  readonly requestedModes: string[] = [];

  write(path: string, content: string, extra: Partial<Entry> = {}): void {
    this.files.set(path, { content, modified: 1_000, ...extra });
  }

  root(name = 'Activity'): DeviceDirectoryHandle {
    return {
      ...this.directory(name, ''),
      queryPermission: async ({ mode }) => {
        this.requestedModes.push(mode);
        return this.permission;
      },
      requestPermission: async ({ mode }) => {
        this.requestedModes.push(mode);
        this.permission = 'granted';
        return this.permission;
      },
    };
  }

  private assertPlugged(): void {
    if (!this.plugged) throw new DOMException('gone', 'NotFoundError');
  }

  private directory(name: string, prefix: string): DeviceDirectoryHandle {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const device = this;
    return {
      kind: 'directory',
      name,
      async *values() {
        device.assertPlugged();
        const folders = new Set<string>();
        for (const path of [...device.files.keys()]) {
          if (!path.startsWith(prefix)) continue;
          const [head, ...rest] = path.slice(prefix.length).split('/');
          if (rest.length === 0) yield device.file(head, path);
          else if (!folders.has(head)) {
            folders.add(head);
            yield device.directory(head, `${prefix}${head}/`);
          }
        }
      },
    };
  }

  private file(name: string, path: string): DeviceFileHandle {
    return {
      kind: 'file',
      name,
      getFile: async () => {
        this.assertPlugged();
        this.statCalls += 1;
        const entry = this.files.get(path);
        if (!entry) throw new DOMException('gone', 'NotFoundError');
        const file = new File([entry.content], name, { lastModified: entry.modified });
        if (entry.size !== undefined) Object.defineProperty(file, 'size', { value: entry.size });
        if (entry.unreadable) {
          file.arrayBuffer = async () => {
            throw new DOMException('bad sector', 'NotReadableError');
          };
        }
        return file;
      },
    };
  }
}

/** The real IndexedDB store; only the handle (not cloneable when faked) is kept in memory. */
export class TestStore extends IndexedDbDeviceFolderStore implements DeviceFolderStore {
  private readonly handles = new Map<string, DeviceDirectoryHandle>();

  override async putConnection(connection: DeviceFolderConnection): Promise<void> {
    this.handles.set(connection.id, connection.handle);
    const { kind, name } = connection.handle;
    await super.putConnection({ ...connection, handle: { kind, name } as DeviceDirectoryHandle });
  }

  override async getConnection(scope: string): Promise<DeviceFolderConnection | undefined> {
    const connection = await super.getConnection(scope);
    const handle = connection && this.handles.get(connection.id);
    return connection && handle ? { ...connection, handle } : undefined;
  }
}

/** Same semantics as Web Locks, shared by several watchers ("tabs"). */
export function sharedLock(): RunExclusive {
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

export class FakeVisibility {
  visible = true;
  private listeners = new Set<() => void>();
  isVisible = () => this.visible;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  set(visible: boolean): void {
    this.visible = visible;
    for (const listener of this.listeners) listener();
  }
  get listenerCount(): number {
    return this.listeners.size;
  }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function gpx(startIso: string, options: { name?: string; points?: number; time?: boolean } = {}): string {
  const { name, points = 20, time = true } = options;
  const start = Date.parse(startIso);
  const pts = Array.from({ length: points }, (_, i) => {
    const at = time ? `<time>${new Date(start + i * 30_000).toISOString()}</time>` : '';
    return `<trkpt lat="${(54.6 + i * 0.001).toFixed(6)}" lon="-3.134700"><ele>${100 + i}</ele>${at}</trkpt>`;
  });
  return `<?xml version="1.0"?><gpx version="1.1" creator="Test Watch"><trk>${
    name ? `<name>${name}</name>` : ''
  }<type>running</type><trkseg>${pts.join('')}</trkseg></trk></gpx>`;
}
