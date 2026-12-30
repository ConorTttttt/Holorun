import React, { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import {
  DeviceFolderWatcher,
  IndexedDbDeviceFolderStore,
  type DeviceFolderNotice,
  type DeviceFolderState,
} from '../domain/deviceFolder';
import { useApp } from './AppContext';
import { createDeviceImporter } from './deviceImport';

const DeviceFolderContext = createContext<DeviceFolderWatcher | null>(null);

const store = new IndexedDbDeviceFolderStore();

const activities = (n: number) => `${n} new ${n === 1 ? 'activity' : 'activities'}`;

function noticeText(notice: DeviceFolderNotice): string {
  switch (notice.type) {
    case 'new_files':
      return `${activities(notice.count)} in your device folder. Open Import, then Device Sync.`;
    case 'auto_imported':
      return `Imported ${activities(notice.summary.imported)} from your device folder as private.`;
    case 'vault_locked':
      return 'New activities are waiting. Unlock your Data Vault to import them.';
    case 'needs_permission':
      return 'Automatic import is paused. Open Import, then Device Sync, to allow access to the folder.';
  }
}

/** Keeps the device folder watched while the app is open, whichever page or dialog is showing. */
export function DeviceFolderProvider({ children }: { children: React.ReactNode }) {
  const { repository, backendMode, isRepositoryReady, currentAgent, networkStatus, showToast } = useApp();
  const dnaHash = networkStatus?.dnaHash;

  // One folder record per dataset, so Local Demo Mode and each network identity stay separate.
  const scope =
    !isRepositoryReady || !currentAgent
      ? null
      : backendMode === 'local_demo'
        ? `local_demo|${currentAgent}`
        : dnaHash
          ? `network|${dnaHash}|${currentAgent}`
          : null;

  const [watcher, setWatcher] = useState<DeviceFolderWatcher | null>(null);

  useEffect(() => {
    if (!scope || !currentAgent) return;
    const next = new DeviceFolderWatcher({
      scope,
      store,
      importer: createDeviceImporter(repository, currentAgent),
      onNotice: (notice) => showToast(noticeText(notice)),
    });
    next.start();
    setWatcher(next);
    const unsubscribe = repository.subscribe((event) => {
      if (event.type === 'vault_changed') next.vaultChanged();
    });
    return () => {
      unsubscribe();
      next.stop();
      setWatcher(null);
    };
  }, [scope, currentAgent, repository, showToast]);

  return <DeviceFolderContext.Provider value={watcher}>{children}</DeviceFolderContext.Provider>;
}

/** Null while no dataset is available (Network Mode without a connection). */
export function useDeviceFolder(): DeviceFolderWatcher | null {
  return useContext(DeviceFolderContext);
}

export function useDeviceFolderState(watcher: DeviceFolderWatcher): DeviceFolderState {
  return useSyncExternalStore(watcher.subscribe, watcher.getState);
}
