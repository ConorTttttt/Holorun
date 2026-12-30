import React, { useEffect, useState } from 'react';
import { AlertTriangle, Download } from 'lucide-react';
import { userSafeMessage } from '../holochain/errors';
import {
  MIN_BACKUP_PASSWORD_LENGTH,
  PROTECTED_BACKUP_EXTENSION,
  protectBackup,
} from '../privacy/backupFile';
import { useApp } from '../repositories/AppContext';
import type { FitnessRepository } from '../repositories/FitnessRepository';

interface SaveBackupDialogProps {
  repository: FitnessRepository;
  onClose: () => void;
}

function download(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const INPUT_CLASS =
  'w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-3.5 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9] focus:border-[#2DD4BF] focus:outline-none';
const LABEL_CLASS = 'block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1';

/** Mount while open. */
export function SaveBackupDialog({ repository, onClose }: SaveBackupDialogProps) {
  const { showToast } = useApp();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** While locked, the backup would be missing private data. */
  const [vaultLocked, setVaultLocked] = useState(false);

  useEffect(() => {
    let current = true;
    repository
      .getVaultSummary()
      .then((s) => current && setVaultLocked(!s.vaultUnlocked))
      .catch(() => undefined); // Saving reports the same failure.
    return () => {
      current = false;
    };
  }, [repository]);

  const save = async (withPassword: boolean) => {
    setError(null);
    if (withPassword && password.length < MIN_BACKUP_PASSWORD_LENGTH) {
      setError(`Choose a password of at least ${MIN_BACKUP_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (withPassword && password !== confirm) {
      setError('The passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      const json = await repository.exportLocalActivitiesJson();
      const blob = withPassword
        ? await protectBackup(json, password)
        : new Blob([json], { type: 'application/json' });
      const date = new Date().toISOString().slice(0, 10);
      download(blob, `trailmesh-backup-${date}${withPassword ? PROTECTED_BACKUP_EXTENSION : '.json'}`);
      showToast(withPassword ? 'Backup saved with a password.' : 'Backup saved without a password.');
      onClose();
    } catch (err) {
      setError(userSafeMessage(err, 'Unable to save the backup.'));
      setBusy(false);
    }
  };

  const handleSubmit = (ev: React.FormEvent) => {
    ev.preventDefault();
    void save(true);
  };

  return (
    <div
      className="fixed inset-0 z-[80] m-0 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="save-backup-title"
      data-testid="save-backup-dialog"
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-6 space-y-4 shadow-xl"
      >
        <div className="flex items-start gap-3">
          <div className="rounded-xl p-2.5 shrink-0 bg-[#2DD4BF]/10 text-[#0F766E] dark:text-[#2DD4BF]">
            <Download className="h-5 w-5" aria-hidden="true" />
          </div>
          <h2 id="save-backup-title" className="pt-2 text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            Save a backup
          </h2>
        </div>
        <p className="text-sm text-[#475569] dark:text-[#94A3B8]">
          A backup can show where you live, your heart rate and who you have blocked. With a password, nobody can read
          the file without it.
        </p>
        {vaultLocked && (
          <p
            data-testid="save-backup-locked"
            className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300"
          >
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-px" aria-hidden="true" />
            <span>
              Your vault is locked, so this backup will be missing your full GPS routes and other private data. Unlock
              it first for a complete backup.
            </span>
          </p>
        )}
        {error && (
          <div
            role="alert"
            className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300"
          >
            {error}
          </div>
        )}
        <div>
          <label htmlFor="backup-password" className={LABEL_CLASS}>
            Backup password (at least {MIN_BACKUP_PASSWORD_LENGTH} characters)
          </label>
          <input
            id="backup-password"
            type="password"
            autoComplete="new-password"
            autoFocus
            value={password}
            onChange={(ev) => setPassword(ev.target.value)}
            className={INPUT_CLASS}
          />
        </div>
        <div>
          <label htmlFor="backup-password-confirm" className={LABEL_CLASS}>
            Repeat password
          </label>
          <input
            id="backup-password-confirm"
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(ev) => setConfirm(ev.target.value)}
            className={INPUT_CLASS}
          />
          <p className="mt-1.5 text-xs text-[#64748B] dark:text-[#94A3B8]">
            A forgotten password cannot be reset, and the backup cannot be opened without it.
          </p>
        </div>
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-xl px-4 py-2 text-sm font-medium text-[#475569] dark:text-[#94A3B8] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void save(false)}
            disabled={busy}
            className="rounded-xl border border-[#CBD5E1] dark:border-[#25313D] px-4 py-2 text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9] disabled:opacity-50 cursor-pointer"
          >
            Save without password
          </button>
          <button
            type="submit"
            disabled={busy}
            className="rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] disabled:opacity-50 px-4 py-2 text-sm font-semibold text-[#0B1015] cursor-pointer"
          >
            {busy ? 'Saving…' : 'Save with password'}
          </button>
        </div>
      </form>
    </div>
  );
}
