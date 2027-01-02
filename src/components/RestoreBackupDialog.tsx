import React, { useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, History, Loader2 } from 'lucide-react';
import { formatDateTime } from '../domain/analytics';
import { userSafeMessage } from '../holochain/errors';
import { BackupError, MAX_BACKUP_BYTES, parseBackup, type ParsedBackup } from '../privacy/backup';
import { isProtectedBackup, openProtectedBackup, PROTECTED_BACKUP_EXTENSION } from '../privacy/backupFile';
import type { RestorePreview, RestoreResult } from '../privacy/restore';
import { useApp } from '../repositories/AppContext';

type Step =
  | { kind: 'choose' }
  | { kind: 'reading' }
  | { kind: 'password'; file: File }
  | { kind: 'review'; backup: ParsedBackup; preview: RestorePreview }
  | { kind: 'restoring'; done: number; total: number }
  | { kind: 'finished'; result: RestoreResult };

function count(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

function Row({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <li className="flex justify-between gap-3 px-3 py-2">
      <span>{label}</span>
      <span className="font-medium text-right tabular-nums" data-testid={testId}>
        {value}
      </span>
    </li>
  );
}

const LIST_CLASS =
  'rounded-xl border border-[#E2E8F0] dark:border-[#25313D] divide-y divide-[#E2E8F0] dark:divide-[#25313D] text-xs';

/** Mount while open. Nothing is written until the athlete confirms the review step. */
export function RestoreBackupDialog({ onClose }: { onClose: () => void }) {
  const { repository, backendMode, currentAgent, currentProfile, followerSharing } = useApp();
  const [step, setStep] = useState<Step>({ kind: 'choose' });
  const [error, setError] = useState<string | null>(null);
  const [restoreProfile, setRestoreProfile] = useState(false);
  const [password, setPassword] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const isNetwork = backendMode === 'holochain_network';
  const busy = step.kind === 'reading' || step.kind === 'restoring';

  const handleFile = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    setError(null);
    setRestoreProfile(false);
    setPassword('');
    setStep({ kind: 'reading' });
    try {
      if (file.size > MAX_BACKUP_BYTES) throw new BackupError('too_large');
      if (await isProtectedBackup(file)) setStep({ kind: 'password', file });
      else await review(await file.text());
    } catch (err) {
      setError(userSafeMessage(err, 'This backup could not be read.'));
      setStep({ kind: 'choose' });
    }
  };

  const review = async (json: string) => {
    const backup = parseBackup(json, backendMode);
    setStep({ kind: 'review', backup, preview: await repository.previewRestore(backup) });
  };

  const handlePassword = async (ev: React.FormEvent, file: File) => {
    ev.preventDefault();
    setError(null);
    setStep({ kind: 'reading' });
    try {
      await review(await openProtectedBackup(file, password));
      setPassword('');
    } catch (err) {
      setError(userSafeMessage(err, 'This backup could not be read.'));
      const retry = err instanceof BackupError && err.reason === 'wrong_password';
      setStep(retry ? { kind: 'password', file } : { kind: 'choose' });
    }
  };

  const handleRestore = async (backup: ParsedBackup) => {
    setError(null);
    setStep({ kind: 'restoring', done: 0, total: 0 });
    try {
      const result = await repository.restoreBackup(backup, {
        restoreProfile,
        onProgress: (done, total) => setStep({ kind: 'restoring', done, total }),
      });
      setStep({ kind: 'finished', result });
    } catch (err) {
      setError(
        `The restore stopped early. ${userSafeMessage(err, 'Something went wrong.')} Choose the same file again to continue; anything already restored is skipped.`,
      );
      setStep({ kind: 'choose' });
    }
  };

  const renderReview = (backup: ParsedBackup, preview: RestorePreview) => {
    const lockedTracks = backup.activities.filter((a) => a.telemetryLocked).length;
    const publicCount = backup.activities.filter((a) => a.wasPublic).length;
    const otherIdentity = isNetwork && backup.sourceAgent !== undefined && backup.sourceAgent !== currentAgent;
    const nothingToAdd =
      preview.newActivities +
        preview.detailsToPutBack +
        preview.newZones +
        preview.newHiddenAthletes +
        preview.newPlannedWorkouts ===
        0 && !preview.addsTrainingSettings;
    const notes: string[] = [];
    if (backup.zonesLocked || lockedTracks > 0) {
      notes.push(
        `The vault was locked when this backup was made, so it is missing ${[
          lockedTracks > 0 ? count(lockedTracks, 'full GPS route') : '',
          backup.zonesLocked ? 'your privacy zones' : '',
        ]
          .filter(Boolean)
          .join(' and ')}. If you still have the old device, unlock its vault and export again.`,
      );
    }
    if (backup.unreadableCount > 0) {
      notes.push(`${count(backup.unreadableCount, 'activity', 'activities')} in this file could not be read and will be left out.`);
    }
    if (backup.sampleCount > 0) {
      notes.push(`${count(backup.sampleCount, 'sample activity', 'sample activities')} from Local Demo will be left out.`);
    }
    if (backup.settingsDamaged) {
      notes.push('Some training settings, planned workouts or muted and blocked athletes in this file could not be read and will be left out.');
    }
    if (otherIdentity) {
      notes.push(
        'This backup comes from a different TrailMesh identity. Kudos, comments, followers and clubs stay with that identity' +
          (publicCount > 0
            ? ', and activities it published stay public under it. They cannot be withdrawn from here.'
            : '.'),
      );
    }

    return (
      <div className="space-y-3">
        <ul className={LIST_CLASS} data-testid="restore-preview">
          {backup.exportedAt !== undefined && <Row label="Backup made" value={formatDateTime(backup.exportedAt)} />}
          <Row label="Activities to add" value={preview.newActivities.toLocaleString()} testId="restore-new-activities" />
          <Row label="Already on this device" value={preview.alreadyHere.toLocaleString()} testId="restore-already-here" />
          {preview.detailsToPutBack > 0 && (
            <Row label="Of those, missing private data to put back" value={preview.detailsToPutBack.toLocaleString()} />
          )}
          <Row label="Privacy zones to add" value={preview.newZones.toLocaleString()} testId="restore-new-zones" />
          {backup.plannedWorkouts.length > 0 && (
            <Row
              label="Planned workouts to add"
              value={preview.newPlannedWorkouts.toLocaleString()}
              testId="restore-new-plans"
            />
          )}
          {backup.hiddenAthletes.length > 0 && (
            <Row
              label="Muted or blocked athletes to add"
              value={preview.newHiddenAthletes.toLocaleString()}
              testId="restore-new-hidden"
            />
          )}
          {backup.trainingSettings && (
            <Row
              label="Training settings"
              value={preview.addsTrainingSettings ? 'Will be added' : 'Keeping the ones here'}
              testId="restore-training"
            />
          )}
        </ul>
        <p className="text-sm text-[#475569] dark:text-[#94A3B8]">
          Activities are restored as <strong>private</strong>, including any that were public. You can publish them
          again one at a time. Activities already on this device are not changed.
        </p>
        {backup.profile && (
          <label className="flex items-start gap-2.5 rounded-xl border border-[#E2E8F0] dark:border-[#25313D] px-3 py-2.5 text-xs text-[#475569] dark:text-[#94A3B8] cursor-pointer">
            <input
              type="checkbox"
              checked={restoreProfile}
              onChange={(ev) => setRestoreProfile(ev.target.checked)}
              data-testid="restore-profile-checkbox"
              className="mt-0.5 accent-[#FF6B35]"
            />
            <span>
              <span className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                Also restore my profile, units and weekly goals
              </span>
              <span className="block mt-0.5">
                {currentProfile ? 'This replaces the profile you have here. ' : ''}
                {isNetwork && followerSharing?.privateProfile
                  ? 'Your profile is private, so only your name becomes public. The rest goes encrypted to followers you approve. Units and goals stay private.'
                  : isNetwork
                  ? 'Your name, bio, location, picture link and favourite sports become public on the network, and other people may keep copies. Units and goals stay private.'
                  : ''}
              </span>
            </span>
          </label>
        )}
        {notes.map((note) => (
          <p key={note} className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-px" aria-hidden="true" />
            <span>{note}</span>
          </p>
        ))}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className={SECONDARY_BUTTON}>
            Cancel
          </button>
          <button
            type="button"
            data-testid="restore-confirm-button"
            disabled={nothingToAdd && !restoreProfile}
            onClick={() => void handleRestore(backup)}
            className={PRIMARY_BUTTON}
          >
            {nothingToAdd && !restoreProfile ? 'Nothing to restore' : 'Restore'}
          </button>
        </div>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-[80] m-0 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="restore-title"
      data-testid="restore-dialog"
    >
      <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-6 space-y-4 shadow-xl">
        <div className="flex items-start gap-3">
          <div className="rounded-xl p-2.5 shrink-0 bg-[#2DD4BF]/10 text-[#0F766E] dark:text-[#2DD4BF]">
            <History className="h-5 w-5" aria-hidden="true" />
          </div>
          <h2 id="restore-title" className="pt-2 text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            Restore from backup
          </h2>
        </div>

        {error && (
          <div
            role="alert"
            data-testid="restore-error"
            className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300"
          >
            {error}
          </div>
        )}

        {step.kind === 'choose' && (
          <div className="space-y-4">
            <p className="text-sm text-[#475569] dark:text-[#94A3B8]">
              Choose a file made with “Save Backup”. You will see what it contains before anything is
              saved. The file is read on this device and is not uploaded.
            </p>
            <input
              ref={fileInput}
              type="file"
              accept={`.json,application/json,${PROTECTED_BACKUP_EXTENSION}`}
              aria-label="Backup file"
              data-testid="restore-file-input"
              onChange={(ev) => void handleFile(ev)}
              className="sr-only"
              tabIndex={-1}
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={onClose} className={SECONDARY_BUTTON}>
                Cancel
              </button>
              <button type="button" onClick={() => fileInput.current?.click()} className={PRIMARY_BUTTON}>
                Choose backup file
              </button>
            </div>
          </div>
        )}

        {step.kind === 'password' && (
          <form onSubmit={(ev) => void handlePassword(ev, step.file)} className="space-y-4">
            <div>
              <label
                htmlFor="restore-password"
                className="block text-sm text-[#475569] dark:text-[#94A3B8] mb-1.5"
              >
                This backup has a password. Enter it to continue.
              </label>
              <input
                id="restore-password"
                type="password"
                autoComplete="off"
                autoFocus
                value={password}
                onChange={(ev) => setPassword(ev.target.value)}
                className="w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-3.5 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9] focus:border-[#2DD4BF] focus:outline-none"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={onClose} className={SECONDARY_BUTTON}>
                Cancel
              </button>
              <button type="submit" disabled={password === ''} className={PRIMARY_BUTTON}>
                Open backup
              </button>
            </div>
          </form>
        )}

        {busy && (
          <div role="status" className="space-y-2 text-sm text-[#475569] dark:text-[#94A3B8]">
            <div className="flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              {step.kind === 'restoring'
                ? `Restoring ${step.done.toLocaleString()} of ${step.total.toLocaleString()}…`
                : 'Reading backup…'}
            </div>
            {step.kind === 'restoring' && <p className="text-xs">Keep this page open until it finishes.</p>}
          </div>
        )}

        {step.kind === 'review' && renderReview(step.backup, step.preview)}

        {step.kind === 'finished' && (
          <div className="space-y-3" data-testid="restore-finished">
            <p className="flex items-center gap-2 text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9]">
              <CheckCircle2 className="h-4 w-4 text-[#2DD4BF]" aria-hidden="true" />
              Restore finished
            </p>
            <ul className={LIST_CLASS}>
              <Row label="Activities added" value={step.result.activitiesAdded.toLocaleString()} testId="restore-added" />
              <Row label="Already on this device" value={step.result.alreadyHere.toLocaleString()} />
              {step.result.detailsPutBack > 0 && (
                <Row label="Of those, private data put back" value={step.result.detailsPutBack.toLocaleString()} />
              )}
              <Row label="Privacy zones added" value={step.result.zonesAdded.toLocaleString()} />
              {step.result.plannedWorkoutsAdded > 0 && (
                <Row label="Planned workouts added" value={step.result.plannedWorkoutsAdded.toLocaleString()} />
              )}
              {step.result.hiddenAthletesAdded > 0 && (
                <Row label="Muted or blocked athletes added" value={step.result.hiddenAthletesAdded.toLocaleString()} />
              )}
              {step.result.trainingSettingsRestored && <Row label="Training settings" value="Restored" />}
              {step.result.profileRestored && <Row label="Profile, units and goals" value="Restored" />}
            </ul>
            {step.result.failedTitles.length > 0 && (
              <p className="text-xs text-amber-700 dark:text-amber-300">
                {count(step.result.failedTitles.length, 'activity', 'activities')} could not be restored:{' '}
                {step.result.failedTitles.slice(0, 5).join(', ')}
                {step.result.failedTitles.length > 5 ? ' and others' : ''}.
              </p>
            )}
            {step.result.stillFollowers.length > 0 && (
              <p role="alert" className="text-xs text-amber-700 dark:text-amber-300" data-testid="restore-still-followers">
                Blocked, but may still see what you share with followers: {step.result.stillFollowers.join(', ')}. To
                retry, remove them from your followers in Settings.
              </p>
            )}
            {step.result.stillFollowing.length > 0 && (
              <p className="text-xs text-amber-700 dark:text-amber-300">
                Blocked, but you may still follow: {step.result.stillFollowing.join(', ')}. To retry, unblock and block
                them again.
              </p>
            )}
            <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
              A backup can show where you live. Keep the file somewhere safe, especially if it has no password.
            </p>
            <div className="flex justify-end">
              <button type="button" onClick={onClose} className={PRIMARY_BUTTON}>
                Done
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const PRIMARY_BUTTON =
  'rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] disabled:opacity-50 px-4 py-2 text-sm font-semibold text-[#0B1015] cursor-pointer disabled:cursor-default';
const SECONDARY_BUTTON =
  'rounded-xl border border-[#CBD5E1] dark:border-[#25313D] px-4 py-2 text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9] cursor-pointer';
