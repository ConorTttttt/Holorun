import React, { useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, FolderOpen, FileUp, Info, Lock, Usb } from 'lucide-react';
import {
  isFolderAccessSupported,
  pickDeviceFolder,
  type DeviceFolderState,
  type DeviceFolderWatcher,
  type FileProblem,
  type FolderAccess,
  type ImportSummary,
} from '../domain/deviceFolder';
import { useApp } from '../repositories/AppContext';
import { useDeviceFolder, useDeviceFolderState } from '../repositories/DeviceFolderContext';

const PRIMARY_BUTTON =
  'inline-flex items-center gap-1.5 rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] disabled:opacity-60 px-3.5 py-2 text-xs font-semibold text-[#0B1015] transition-colors cursor-pointer';
const SECONDARY_BUTTON =
  'inline-flex items-center gap-1.5 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] hover:border-[#2DD4BF] disabled:opacity-60 px-3.5 py-2 text-xs font-medium text-[#0F172A] dark:text-[#F1F5F9] transition-colors cursor-pointer';
const LINK_BUTTON =
  'text-xs font-medium text-[#D94E1F] dark:text-[#FF8559] hover:underline disabled:opacity-60 cursor-pointer';
const MUTED = 'text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed';
const STRONG = 'font-semibold text-[#0F172A] dark:text-[#F1F5F9]';
const WARNING =
  'rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-3 text-xs text-amber-700 dark:text-amber-300 leading-relaxed';

const ACCESS_LABEL: Record<FolderAccess, string> = {
  checking: 'Checking',
  ok: 'Connected',
  unplugged: 'Not plugged in',
  prompt: 'Needs permission',
  denied: 'Access blocked',
  too_many_files: 'Too many files',
};

const PROBLEM_LABEL: Record<FileProblem, string> = {
  too_large: 'Larger than 50 MB.',
  unreadable: 'This file could not be read.',
  rejected: 'It contains values TrailMesh does not accept.',
  save_failed: 'The activity could not be saved.',
};

const MAX_LISTED = 5;
const count = (n: number, one: string, many: string) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;
const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

export function DeviceFolderPanel() {
  const watcher = useDeviceFolder();
  return (
    <div
      data-testid="device-folder-panel"
      className="rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-4 space-y-3"
    >
      <div className="flex items-center gap-2 text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
        <Usb className="h-4 w-4 text-[#FF6B35] shrink-0" aria-hidden="true" />
        Import from a watch or bike computer
      </div>
      {watcher ? (
        <ConnectedDataset watcher={watcher} />
      ) : (
        <p className={MUTED}>
          Connect to your local conductor in Settings first. There is nowhere to save activities until then.
        </p>
      )}
    </div>
  );
}

function ConnectedDataset({ watcher }: { watcher: DeviceFolderWatcher }) {
  const state = useDeviceFolderState(watcher);
  const { closeImportModal, navigate } = useApp();
  const supported = isFolderAccessSupported();
  const [actionError, setActionError] = useState<string | null>(null);

  const run = (action: () => Promise<void>, failure: string) => {
    setActionError(null);
    void action().catch(() => setActionError(failure));
  };
  const chooseFolder = () =>
    run(async () => {
      const handle = await pickDeviceFolder();
      if (handle) await watcher.connect(handle);
    }, 'The browser could not open that folder. Try choosing the activity folder itself.');

  return (
    <>
      {!supported && (
        <div className={WARNING}>
          This browser cannot watch a folder. Firefox and Safari do not offer it; Chrome and Edge on a
          computer do. Here you can plug in the device and select its activity files yourself.
        </div>
      )}
      {supported && !state.connected && (
        <>
          <p className={MUTED}>
            Plug the device in and choose its activity folder once, for example{' '}
            <code className="font-mono">GARMIN/Activity</code>. While TrailMesh is open it then notices
            when the folder is there and has new files. TrailMesh only reads it.
          </p>
          <button
            type="button"
            disabled={state.loading || state.importing !== null}
            onClick={chooseFolder}
            className={PRIMARY_BUTTON}
          >
            <FolderOpen className="h-4 w-4" aria-hidden="true" />
            {state.loading ? 'Looking at the folder...' : 'Choose Device Folder'}
          </button>
        </>
      )}
      {supported && state.connected && (
        <FolderDetails watcher={watcher} state={state} run={run} onChooseFolder={chooseFolder} />
      )}

      {state.importing && (
        <div role="status" className={`flex flex-wrap items-center justify-between gap-2 ${MUTED}`}>
          <span className="tabular-nums">
            Importing as private: {state.importing.done} of {state.importing.total}
          </span>
          <button
            type="button"
            onClick={() => run(() => watcher.stopImport(), 'Automatic import could not be switched off.')}
            className={LINK_BUTTON}
          >
            {state.autoImport ? 'Stop and switch off automatic import' : 'Stop'}
          </button>
        </div>
      )}
      {state.vaultLocked && (
        <div role="alert" className={`flex flex-wrap items-center justify-between gap-2 ${WARNING}`}>
          <span className="inline-flex items-center gap-2">
            <Lock className="h-4 w-4 shrink-0" aria-hidden="true" />
            Your Data Vault is locked, so nothing more was imported. The files stay listed as new.
          </span>
          <button
            type="button"
            onClick={() => {
              closeImportModal();
              navigate('vault');
            }}
            className="rounded-lg bg-[#FF6B35] px-2.5 py-1 text-xs font-semibold text-[#0B1015] cursor-pointer"
          >
            Unlock in Data Vault
          </button>
        </div>
      )}
      {state.lastImport && !state.importing && <ImportResult summary={state.lastImport} />}
      {actionError && (
        <p role="alert" className="text-xs text-red-700 dark:text-red-300">
          {actionError}
        </p>
      )}

      <SelectFiles watcher={watcher} disabled={state.importing !== null} primary={!supported} />
    </>
  );
}

function FolderDetails({
  watcher,
  state,
  run,
  onChooseFolder,
}: {
  watcher: DeviceFolderWatcher;
  state: DeviceFolderState;
  run: (action: () => Promise<void>, failure: string) => void;
  onChooseFolder: () => void;
}) {
  const { access, baseline, newFiles, problems } = state;
  const busy = state.loading || state.importing !== null;
  const saveFailed = 'That could not be saved on this device. Try again.';

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className={STRONG}>{state.folderName}</span>
          <span
            data-testid="device-folder-access"
            className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
              access === 'ok'
                ? 'bg-[#2DD4BF]/15 text-[#0F766E] dark:text-[#2DD4BF]'
                : 'bg-[#E2E8F0] dark:bg-[#25313D] text-[#475569] dark:text-[#CBD5E1]'
            }`}
          >
            {ACCESS_LABEL[access]}
          </span>
        </div>
        <div className="flex items-center gap-3">
          <button type="button" disabled={busy} onClick={() => void watcher.poll()} className={LINK_BUTTON}>
            Check Now
          </button>
          <button type="button" disabled={busy} onClick={onChooseFolder} className={LINK_BUTTON}>
            Change
          </button>
          <button
            type="button"
            onClick={() => run(() => watcher.disconnect(), 'The folder could not be removed. Try again.')}
            className={LINK_BUTTON}
          >
            Forget Folder
          </button>
        </div>
      </div>

      {access === 'unplugged' && (
        <p className={MUTED}>
          Plug the device in to check for new activities. If it is plugged in, wait until it shows up as a
          drive, or choose its folder again.
        </p>
      )}
      {access === 'prompt' && (
        <div className={`flex flex-wrap items-center justify-between gap-2 ${WARNING}`}>
          <span>Your browser needs your permission again before TrailMesh can read this folder.</span>
          <button
            type="button"
            onClick={() => run(() => watcher.requestAccess(), 'The browser did not grant access.')}
            className={PRIMARY_BUTTON}
          >
            Allow Access
          </button>
        </div>
      )}
      {access === 'denied' && (
        <div className={WARNING}>
          Your browser blocked access to this folder. Allow file access for TrailMesh in the browser&apos;s
          site settings, or choose the folder again with Change.
        </div>
      )}
      {access === 'too_many_files' && (
        <div className={WARNING}>
          This folder holds too many files to check. Use Change to choose just the activity folder.
        </div>
      )}

      {access === 'ok' && baseline === 'pending' && !state.importing && (
        <div data-testid="device-folder-baseline" className="space-y-2.5">
          <p className={MUTED}>
            <strong className={STRONG}>
              {state.loading
                ? 'Counting activity files...'
                : `Found ${count(newFiles.length, 'activity file', 'activity files')}.`}
            </strong>{' '}
            Nothing has been imported yet. Choose what to do with the files already there. Imported
            activities are private, and ones you already have are skipped.
          </p>
          <div className="flex flex-wrap gap-2.5">
            {newFiles.length > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => run(() => watcher.importNew(), saveFailed)}
                className={SECONDARY_BUTTON}
              >
                {newFiles.length === 1 ? 'Import It' : `Import All ${newFiles.length.toLocaleString('en-GB')}`}
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => run(() => watcher.skipExisting(), saveFailed)}
              className={PRIMARY_BUTTON}
            >
              Only New Ones From Now On
            </button>
          </div>
        </div>
      )}

      {baseline === 'done' && (
        <>
          {access === 'ok' && !state.importing && (
            <div data-testid="device-folder-new" className="flex flex-wrap items-start justify-between gap-2.5">
              <div className={MUTED}>
                <strong className={STRONG}>
                  {newFiles.length === 0
                    ? 'No new activities.'
                    : `${count(newFiles.length, 'new activity file', 'new activity files')}`}
                </strong>
                {state.settling > 0 && ' Waiting for a file to finish copying.'}
                <FileList items={newFiles.map((path) => ({ path }))} />
              </div>
              {newFiles.length > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => run(() => watcher.importNew(), saveFailed)}
                  className={PRIMARY_BUTTON}
                >
                  Import {newFiles.length.toLocaleString('en-GB')} as Private
                </button>
              )}
            </div>
          )}
          <label className="flex items-start gap-2.5 rounded-xl border border-[#2DD4BF]/35 bg-[#2DD4BF]/6 px-3.5 py-3 cursor-pointer">
            <input
              type="checkbox"
              role="switch"
              checked={state.autoImport}
              onChange={(ev) => {
                const enabled = ev.target.checked;
                run(() => watcher.setAutoImport(enabled), saveFailed);
              }}
              className="mt-0.5 h-4 w-4 accent-[#2DD4BF]"
            />
            <span className="text-xs text-[#334155] dark:text-[#CBD5E1] leading-relaxed">
              <strong className={STRONG}>Import new activities automatically</strong>
              <span className="block text-[11px] text-[#475569] dark:text-[#94A3B8] mt-0.5">
                Works while TrailMesh is open and visible. Every activity is saved as private; you can
                share one later from its page.
              </span>
            </span>
          </label>
        </>
      )}

      {problems.length > 0 && (
        <div className={`${WARNING} space-y-1.5`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 font-semibold">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              {count(problems.length, 'file was', 'files were')} not imported
            </span>
            <span className="flex items-center gap-3">
              {baseline === 'done' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => run(() => watcher.importNew(), saveFailed)}
                  className={LINK_BUTTON}
                >
                  Try Again
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => run(() => watcher.ignoreProblems(), saveFailed)}
                className={LINK_BUTTON}
              >
                Ignore
              </button>
            </span>
          </div>
          <FileList items={problems.map((p) => ({ path: p.path, note: p.detail ?? PROBLEM_LABEL[p.problem] }))} />
        </div>
      )}
    </>
  );
}

function FileList({ items }: { items: Array<{ path: string; note?: string }> }) {
  if (items.length === 0) return null;
  // Device file names usually start with the date, so the last ones are the newest.
  const listed = items.slice(-MAX_LISTED).reverse();
  return (
    <ul className="mt-1 space-y-0.5 text-[11px]">
      {listed.map(({ path, note }) => (
        <li key={path}>
          <span className="font-mono break-all">{fileName(path)}</span>
          {note && `: ${note}`}
        </li>
      ))}
      {items.length > listed.length && (
        <li>and {(items.length - listed.length).toLocaleString('en-GB')} more</li>
      )}
    </ul>
  );
}

function ImportResult({ summary }: { summary: ImportSummary }) {
  const { imported, duplicates, problems, stoppedBy } = summary;
  const stopped =
    stoppedBy === 'unplugged'
      ? 'The device was disconnected; the rest will be offered next time.'
      : stoppedBy === 'not_ready'
        ? 'Saving is not possible at the moment; the rest were not imported.'
        : stoppedBy === 'user'
          ? 'Stopped; the rest were not imported.'
          : null;
  return (
    <div data-testid="device-folder-result" role="status" className={`${MUTED} space-y-1`}>
      <p className="flex items-start gap-2">
        {imported > 0 ? (
          <CheckCircle2 className="h-3.5 w-3.5 text-[#2DD4BF] mt-0.5 shrink-0" aria-hidden="true" />
        ) : (
          <Info className="h-3.5 w-3.5 mt-0.5 shrink-0" aria-hidden="true" />
        )}
        <span>
          Last import: {count(imported, 'activity', 'activities')} saved as private
          {problems > 0 && `, ${count(problems, 'file', 'files')} not imported`}. {stopped}
        </span>
      </p>
      {duplicates > 0 && (
        <p>
          {count(duplicates, 'file was', 'files were')} skipped as already in your activities, judging by
          start time, distance and duration. If that is wrong, import the file from the Import File tab.
        </p>
      )}
    </div>
  );
}

function SelectFiles({
  watcher,
  disabled,
  primary,
}: {
  watcher: DeviceFolderWatcher;
  disabled: boolean;
  primary: boolean;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const handleSelected = (ev: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(ev.target.files ?? []);
    ev.target.value = '';
    if (files.length > 0) void watcher.importSelected(files);
  };
  return (
    <div className="flex flex-wrap items-center gap-2.5">
      <input
        ref={inputRef}
        type="file"
        multiple
        accept=".fit,.gpx,.tcx"
        aria-label="Select activity files to import as private"
        data-testid="device-files-input"
        onChange={handleSelected}
        className="sr-only"
      />
      <button
        type="button"
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
        className={primary ? PRIMARY_BUTTON : LINK_BUTTON}
      >
        {primary && <FileUp className="h-4 w-4" aria-hidden="true" />}
        {primary ? 'Select Files to Import as Private' : 'Or select files yourself'}
      </button>
      {!primary && <span className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Imported as private straight away.</span>}
    </div>
  );
}
