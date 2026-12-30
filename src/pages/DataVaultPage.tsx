import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  Download,
  Eye,
  FileDown,
  HardDrive,
  History,
  KeyRound,
  Lock,
  LockOpen,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  formatDateTime,
  formatDistance,
  formatDuration,
  formatElevation,
  getActivityTypeLabel,
  getVisibilityLabel,
} from '../domain/analytics';
import { exportActivityToGpx } from '../domain/importers';
import {
  ALL_VISIBILITIES,
  type ActionHashB64,
  type ActivityEntry,
  type ActivityVisibility,
  type HolochainRecord,
  type PrivateTelemetryStatus,
  type VaultSummary,
} from '../domain/types';
import { useApp } from '../repositories/AppContext';
import { getEntrySyncStatus } from '../components/syncStatus';
import { useRequestGuard } from '../components/useRequestGuard';
import { PublishConfirmDialog, type VisibilityDialogKind } from '../components/PublishConfirmDialog';
import { sharesBodyStatsAlready } from '../privacy/bodyStats';
import { requiredVisibilityDialog, restrictedOutcome, showsContent, wasPublishedPublicly } from '../components/visibilityDialog';
import { userSafeMessage } from '../holochain/errors';
import { HolochainDisconnectedState } from '../components/HolochainDisconnectedState';
import { PrivacyZonesManager } from '../components/PrivacyZonesManager';
import { RestoreBackupDialog } from '../components/RestoreBackupDialog';
import { RoutePolylineSvg } from '../components/RoutePolylineSvg';
import { SportIcon } from '../components/SportIcon';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function getTelemetryStatusMeta(status: PrivateTelemetryStatus): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'encrypted':
      return {
        label: 'Encrypted',
        className: 'text-[#0F766E] dark:text-[#2DD4BF] font-semibold',
      };
    case 'locked':
      return {
        label: 'Locked',
        className: 'text-amber-600 dark:text-amber-400 font-semibold',
      };
    case 'stored':
      return {
        label: 'Stored locally',
        className: 'text-[#0F172A] dark:text-[#F1F5F9] font-medium',
      };
    case 'none':
      return {
        label: 'None',
        className: 'text-[#64748B] dark:text-[#94A3B8]',
      };
  }
}

export function DataVaultPage() {
  const {
    repository,
    backendMode,
    followerSharing,
    isRepositoryReady,
    networkStatus,
    unit,
    dataVersion,
    setupGuide,
    navigate,
    openActivityDetail,
    openImportModal,
    showToast,
  } = useApp();

  const [myActivities, setMyActivities] = useState<Array<HolochainRecord<ActivityEntry>>>([]);
  const [summary, setSummary] = useState<VaultSummary | null>(null);
  const [loading, setLoading] = useState(true);

  // Encryption controls
  const [newPassphrase, setNewPassphrase] = useState('');
  const [confirmPassphrase, setConfirmPassphrase] = useState('');
  const [unlockInput, setUnlockInput] = useState('');
  const [cryptoError, setCryptoError] = useState<string | null>(null);
  const [cryptoBusy, setCryptoBusy] = useState(false);

  // Table row confirmation, preview modal & P2P retraction notice
  const [confirmAction, setConfirmAction] = useState<{
    hash: ActionHashB64;
    kind: 'raw' | 'activity';
  } | null>(null);
  const [previewRecord, setPreviewRecord] = useState<HolochainRecord<ActivityEntry> | null>(null);
  const [retractionNotice, setRetractionNotice] = useState<string | null>(null);

  const [loadError, setLoadError] = useState<string | null>(null);
  const [pendingVisibility, setPendingVisibility] = useState<{
    record: HolochainRecord<ActivityEntry>;
    nextVis: ActivityVisibility;
    kind: VisibilityDialogKind;
  } | null>(null);
  const [visibilityBusy, setVisibilityBusy] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const beginRequest = useRequestGuard();
  const isNetwork = backendMode === 'holochain_network';

  const loadVaultData = useCallback(async () => {
    const isCurrent = beginRequest();
    if (!isRepositoryReady) {
      setMyActivities([]);
      setSummary(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const agent = await repository.getCurrentAgent();
      const [mine, vaultSummary] = await Promise.all([
        repository.listActivities({ author: agent }),
        repository.getVaultSummary(),
      ]);
      if (!isCurrent()) return;
      setMyActivities(mine);
      setSummary(vaultSummary);
    } catch (err) {
      if (isCurrent()) setLoadError(userSafeMessage(err, 'Unable to load your Personal Data Vault.'));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [beginRequest, isRepositoryReady, repository]);

  useEffect(() => {
    void loadVaultData();
  }, [loadVaultData, dataVersion]);

  const handleEnableEncryption = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setCryptoError(null);
    if (newPassphrase.trim().length < 8) {
      setCryptoError('Please choose a passphrase of at least 8 characters.');
      return;
    }
    if (newPassphrase !== confirmPassphrase) {
      setCryptoError('Passphrases do not match.');
      return;
    }

    setCryptoBusy(true);
    try {
      await repository.enableVaultEncryption(newPassphrase);
      setNewPassphrase('');
      setConfirmPassphrase('');
      showToast('Local AES-GCM 256-bit vault encryption enabled for all raw GPS tracks.');
    } catch (err) {
      setCryptoError(userSafeMessage(err, 'Unable to enable vault encryption.'));
    } finally {
      setCryptoBusy(false);
    }
  };

  const handleLockVault = async () => {
    setCryptoError(null);
    setCryptoBusy(true);
    try {
      await repository.lockVault();
      showToast('Personal Data Vault locked — encryption key cleared from memory.');
    } catch (err) {
      setCryptoError(userSafeMessage(err, 'Unable to lock vault.'));
    } finally {
      setCryptoBusy(false);
    }
  };

  const handleUnlockVault = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setCryptoError(null);
    if (!unlockInput) {
      setCryptoError('Enter your vault passphrase to unlock.');
      return;
    }
    setCryptoBusy(true);
    try {
      await repository.unlockVault(unlockInput);
      setUnlockInput('');
      showToast('Personal Data Vault unlocked for this session.');
    } catch (err) {
      setCryptoError(userSafeMessage(err, 'Invalid vault passphrase.'));
    } finally {
      setCryptoBusy(false);
    }
  };

  const handleVisibilityChange = async (
    record: HolochainRecord<ActivityEntry>,
    nextVis: ActivityVisibility,
    confirmed = false,
    shareBodyStats?: boolean,
  ) => {
    const wasShared = isNetwork
      ? record.entry.sharingStatus === 'published'
      : record.entry.visibility !== 'private';
    const dialog = requiredVisibilityDialog(backendMode, record.entry, nextVis, followerSharing?.enabled);
    if (dialog && !confirmed) {
      setPendingVisibility({ record, nextVis, kind: dialog });
      return;
    }
    try {
      const updated = await repository.updateActivity(
        record.meta.originalActionHash,
        { visibility: nextVis },
        {
          confirmPublic: nextVis === 'public' && confirmed,
          confirmFollowers: nextVis === 'followers' && confirmed,
          shareBodyStats,
        },
      );
      if (isNetwork && (nextVis === 'followers' || nextVis === 'club')) {
        showToast(`"${record.entry.title}": ${restrictedOutcome(updated.entry)}`);
        if (wasShared) {
          setRetractionNotice(
            `"${record.entry.title}" was withdrawn from public feeds. Peers that already received the public summary may keep a copy.`,
          );
        }
        return;
      }
      if (wasShared && nextVis === 'private') {
        setRetractionNotice(
          `"${record.entry.title}" is now Private and removed from Explore, Community, and Following feeds on this device. Note: on a live peer-to-peer Holochain network, previously shared summaries already replicated to peers cannot be guaranteed to be retracted everywhere.`,
        );
      }
      showToast(`Visibility for "${record.entry.title}" updated to ${getVisibilityLabel(nextVis)}.`);
    } catch (err) {
      showToast(userSafeMessage(err, 'Unable to change visibility.'));
    }
  };

  const confirmPendingVisibility = async (shareBodyStats: boolean) => {
    if (!pendingVisibility) return;
    setVisibilityBusy(true);
    try {
      await handleVisibilityChange(
        pendingVisibility.record,
        pendingVisibility.nextVis,
        true,
        showsContent(pendingVisibility.kind) ? shareBodyStats : undefined,
      );
    } finally {
      setVisibilityBusy(false);
      setPendingVisibility(null);
    }
  };

  const handleExportGpx = async (record: HolochainRecord<ActivityEntry>) => {
    const status = summary?.telemetryStatusByHash[record.meta.originalActionHash] ?? 'none';
    if (status === 'locked') {
      showToast('Unlock your Personal Data Vault first to export the full raw GPX track.');
      return;
    }
    try {
      const detail = await repository.getActivity(record.meta.originalActionHash);
      if (!detail) return;
      const gpxContent = exportActivityToGpx(detail.record, detail.privateData);
      const blob = new Blob([gpxContent], { type: 'application/gpx+xml' });
      const url = URL.createObjectURL(blob);
      const safeName = record.entry.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      const a = document.createElement('a');
      a.href = url;
      a.download = `${safeName || 'trailmesh-activity'}.gpx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast(`Exported ${safeName || 'activity'}.gpx.`);
    } catch (err) {
      showToast(userSafeMessage(err, 'Unable to export GPX file.'));
    }
  };

  const handleDeleteRawTelemetry = async (hash: ActionHashB64) => {
    try {
      await repository.deletePrivateActivityData(hash);
      setConfirmAction(null);
      showToast('Your full GPS route was deleted from local storage. Activity totals preserved.');
    } catch (err) {
      showToast(userSafeMessage(err, 'Unable to delete raw GPS track.'));
    }
  };

  const handleDeleteActivity = async (hash: ActionHashB64) => {
    try {
      await repository.deleteActivity(hash);
      setConfirmAction(null);
      showToast(
        isNetwork
          ? 'Activity deleted and withdrawn from feeds. Peers that already received it may keep a copy.'
          : 'Activity and associated data permanently removed.',
      );
    } catch (err) {
      showToast(userSafeMessage(err, 'Unable to delete activity.'));
    }
  };

  const handleExportCompleteVaultJson = async () => {
    try {
      const json = await repository.exportLocalActivitiesJson();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `trailmesh-complete-vault-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast(
        summary && !summary.vaultUnlocked
          ? 'Incomplete backup: your vault is locked, so your GPS routes are not in it. Unlock it and export again.'
          : 'Complete Personal Data Vault exported as JSON.',
      );
    } catch (err) {
      showToast(userSafeMessage(err, 'Unable to export Data Vault.'));
    }
  };

  if (!isRepositoryReady) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold tracking-tight">Personal Data Vault</h1>
        <HolochainDisconnectedState />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {restoreOpen && <RestoreBackupDialog onClose={() => setRestoreOpen(false)} />}
      <PublishConfirmDialog
        open={pendingVisibility !== null}
        kind={pendingVisibility?.kind ?? 'publish'}
        entry={pendingVisibility ? { ...pendingVisibility.record.entry, visibility: pendingVisibility.nextVis } : null}
        busy={visibilityBusy}
        wasPublished={wasPublishedPublicly(pendingVisibility?.record.entry ?? null)}
        initialShareBodyStats={
          pendingVisibility !== null &&
          sharesBodyStatsAlready(pendingVisibility.record.entry, {
            ...pendingVisibility.record.entry,
            visibility: pendingVisibility.nextVis,
          })
        }
        onConfirm={(shareBodyStats) => void confirmPendingVisibility(shareBodyStats)}
        onCancel={() => setPendingVisibility(null)}
      />
      {loadError && (
        <div className="rounded-2xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-700 dark:text-red-300">
          {loadError}
        </div>
      )}
      {/* Header & Ownership Banner */}
      <section className="rounded-2xl border border-[#2DD4BF]/35 bg-white dark:bg-[#141C24] p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2 max-w-3xl">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#0F766E] dark:text-[#2DD4BF]">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              Personal Data Vault
            </div>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#0F172A] dark:text-[#F1F5F9]">
              Your fitness data belongs to you. You decide what stays private and what others can see.
            </h1>
            <p className="text-sm text-[#64748B] dark:text-[#94A3B8] leading-relaxed">
              TrailMesh separates every activity into a lightweight shared activity summary and your private fitness data stored strictly on this device. Encrypt your full GPS routes, set randomised Privacy Zones, or export everything in open formats at any time.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={openImportModal}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] px-3.5 py-2 text-xs font-semibold text-[#0B1015] transition-colors cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              Import .GPX / .FIT / .TCX
            </button>
            <button
              type="button"
              onClick={() => void handleExportCompleteVaultJson()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] hover:border-[#2DD4BF] px-3.5 py-2 text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9] transition-colors cursor-pointer"
            >
              <Download className="h-3.5 w-3.5 text-[#2DD4BF]" aria-hidden="true" />
              Export Complete Vault (JSON)
            </button>
            <button
              type="button"
              onClick={() => setRestoreOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] hover:border-[#2DD4BF] px-3.5 py-2 text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9] transition-colors cursor-pointer"
            >
              <History className="h-3.5 w-3.5 text-[#2DD4BF]" aria-hidden="true" />
              Restore from Backup
            </button>
          </div>
        </div>
      </section>

      {/* Reconciled Vault Summary Cards: Private · Restricted · Public · Stored Raw Tracks · Local Storage */}
      <section
        aria-label="Vault storage and ownership metrics"
        className="grid grid-cols-2 lg:grid-cols-5 gap-3.5 sm:gap-4"
      >
        <div className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-4">
          <div className="text-xs text-[#64748B] dark:text-[#94A3B8]">Private</div>
          <div
            data-testid="vault-private-only"
            className="text-2xl font-bold tabular-nums text-[#0F766E] dark:text-[#2DD4BF] mt-1"
          >
            {loading || !summary ? '—' : summary.privateOnlyActivities}
          </div>
          <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1">
            Only visible to you
          </div>
        </div>

        <div className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-4">
          <div className="text-xs text-[#64748B] dark:text-[#94A3B8]">Restricted</div>
          <div
            data-testid="vault-restricted-activities"
            className="text-2xl font-bold tabular-nums text-[#0F172A] dark:text-[#F1F5F9] mt-1"
          >
            {loading || !summary ? '—' : summary.restrictedActivities}
          </div>
          <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1">
            Followers or Club only
          </div>
        </div>

        <div className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-4">
          <div className="text-xs text-[#64748B] dark:text-[#94A3B8]">Public</div>
          <div
            data-testid="vault-public-activities"
            className="text-2xl font-bold tabular-nums text-[#0F172A] dark:text-[#F1F5F9] mt-1"
          >
            {loading || !summary ? '—' : summary.publicActivities}
          </div>
          <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1">
            Demo — Marked public
          </div>
        </div>

        <div className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-4">
          <div className="text-xs text-[#64748B] dark:text-[#94A3B8]">Stored Raw Tracks</div>
          <div
            data-testid="vault-raw-tracks"
            className="text-2xl font-bold tabular-nums text-[#0F172A] dark:text-[#F1F5F9] mt-1"
          >
            {loading || !summary ? '—' : summary.storedRawTelemetryTracks}
          </div>
          <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1">
            Full private GPS routes
          </div>
        </div>

        <div className="col-span-2 lg:col-span-1 rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-4">
          <div className="text-xs text-[#64748B] dark:text-[#94A3B8]">Local Storage Used</div>
          <div className="text-2xl font-bold tabular-nums text-[#0F172A] dark:text-[#F1F5F9] mt-1">
            {loading || !summary ? '—' : formatBytes(summary.estimatedBytesUsed)}
          </div>
          <div
            data-testid="vault-total-activities"
            className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1 truncate tabular-nums"
          >
            {loading || !summary
              ? 'Loading...'
              : `${summary.totalLocalActivities} total local activities`}
          </div>
        </div>
      </section>

      {/* Local Vault Encryption (Web Crypto API) */}
      <section className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            {summary?.encryptionEnabled ? (
              summary.vaultUnlocked ? (
                <LockOpen className="h-5 w-5 text-[#2DD4BF] mt-0.5 shrink-0" aria-hidden="true" />
              ) : (
                <Lock className="h-5 w-5 text-amber-500 mt-0.5 shrink-0" aria-hidden="true" />
              )
            ) : (
              <KeyRound className="h-5 w-5 text-[#FF6B35] mt-0.5 shrink-0" aria-hidden="true" />
            )}
            <div>
              <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                Local Vault Encryption (AES-GCM 256-bit)
              </h2>
              <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5 max-w-3xl">
                Encrypt your private fitness data (full GPS routes and sensor streams) on this device with a local passphrase. Your encryption key stays in temporary browser memory and is never saved to disk.
              </p>
            </div>
          </div>

          {summary && (
            <span
              data-testid="vault-encryption-status"
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1 text-xs font-semibold whitespace-nowrap ${
                !summary.encryptionEnabled
                  ? 'border-[#CBD5E1] dark:border-[#25313D] text-[#64748B] dark:text-[#94A3B8]'
                  : summary.vaultUnlocked
                    ? 'border-[#2DD4BF]/40 bg-[#2DD4BF]/10 text-[#0F766E] dark:text-[#2DD4BF]'
                    : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
              }`}
            >
              {!summary.encryptionEnabled
                ? 'Encryption Off'
                : summary.vaultUnlocked
                  ? 'Encrypted · Unlocked'
                  : 'Encrypted · Locked'}
            </span>
          )}
        </div>

        {/* Plain-English Browser Storage & Passphrase Warning */}
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/8 px-4 py-3 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
          <AlertTriangle className="h-4 w-4 text-amber-500 mt-0.5 shrink-0" aria-hidden="true" />
          <span>
            <strong className="font-semibold">Important local-first notice:</strong> TrailMesh has no central servers and cannot reset forgotten passphrases. If you lose your vault passphrase, encrypted GPS tracks are permanently unrecoverable. Browser storage may also be cleared if you wipe site data — export regular JSON backups.
          </span>
        </div>

        {cryptoError && (
          <div
            role="alert"
            className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-700 dark:text-red-300"
          >
            {cryptoError}
          </div>
        )}

        {summary && !summary.encryptionEnabled && (
          <form
            onSubmit={handleEnableEncryption}
            className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end pt-1"
          >
            <div>
              <label
                htmlFor="vault-new-passphrase"
                className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1"
              >
                New Vault Passphrase (min. 8 characters)
              </label>
              <input
                id="vault-new-passphrase"
                type="password"
                autoComplete="new-password"
                value={newPassphrase}
                onChange={(ev) => setNewPassphrase(ev.target.value)}
                placeholder="Enter a strong passphrase"
                className="w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-3.5 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9] placeholder:text-[#94A3B8]/80 dark:placeholder:text-[#64748B] focus:border-[#2DD4BF] focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="vault-confirm-passphrase"
                className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1"
              >
                Confirm Passphrase
              </label>
              <input
                id="vault-confirm-passphrase"
                type="password"
                autoComplete="new-password"
                value={confirmPassphrase}
                onChange={(ev) => setConfirmPassphrase(ev.target.value)}
                placeholder="Re-enter passphrase"
                className="w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-3.5 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9] placeholder:text-[#94A3B8]/80 dark:placeholder:text-[#64748B] focus:border-[#2DD4BF] focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={cryptoBusy}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#2DD4BF] hover:bg-[#3CE4CE] disabled:opacity-60 px-4 py-2.5 text-xs font-semibold text-[#0B1015] transition-colors cursor-pointer"
            >
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              {cryptoBusy ? 'Encrypting Vault...' : 'Enable Vault Encryption'}
            </button>
          </form>
        )}

        {summary && summary.encryptionEnabled && summary.vaultUnlocked && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#2DD4BF]/30 bg-[#2DD4BF]/6 px-4 py-3">
            <span className="text-xs text-[#0F766E] dark:text-[#2DD4BF] font-medium">
              All raw GPS tracks are encrypted at rest on this device and currently unlocked for this session.
            </span>
            <button
              type="button"
              disabled={cryptoBusy}
              onClick={() => void handleLockVault()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#0F172A] dark:bg-[#25313D] hover:bg-[#1E293B] dark:hover:bg-[#334155] px-4 py-2 text-xs font-semibold text-white transition-colors cursor-pointer"
            >
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Lock Vault
            </button>
          </div>
        )}

        {summary && summary.encryptionEnabled && !summary.vaultUnlocked && (
          <form onSubmit={handleUnlockVault} className="flex flex-wrap items-end gap-3 pt-1">
            <div className="flex-1 min-w-[220px]">
              <label
                htmlFor="vault-unlock-passphrase"
                className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1"
              >
                Enter Passphrase to Unlock Private GPS Routes
              </label>
              <input
                id="vault-unlock-passphrase"
                type="password"
                autoComplete="current-password"
                value={unlockInput}
                onChange={(ev) => setUnlockInput(ev.target.value)}
                placeholder="Vault passphrase"
                className="w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-3.5 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9] placeholder:text-[#94A3B8]/80 dark:placeholder:text-[#64748B] focus:border-[#FF6B35] focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={cryptoBusy}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] disabled:opacity-60 px-5 py-2.5 text-xs font-semibold text-[#0B1015] transition-colors cursor-pointer"
            >
              <LockOpen className="h-3.5 w-3.5" aria-hidden="true" />
              {cryptoBusy ? 'Verifying...' : 'Unlock Vault'}
            </button>
          </form>
        )}
      </section>

      {/* Interactive Data Ownership Table */}
      <section className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] overflow-hidden">
        <div className="px-5 sm:px-6 py-4 border-b border-[#E2E8F0] dark:border-[#25313D] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              Your Activities &amp; Privacy Controls
            </h2>
            <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
              Preview what others can see, adjust visibility, export individual GPX files, or remove your full GPS route while keeping activity totals.
            </p>
          </div>
          <span className="text-xs text-[#64748B] dark:text-[#94A3B8] tabular-nums">
            {myActivities.length} {myActivities.length === 1 ? 'activity' : 'activities'}
          </span>
        </div>

        {retractionNotice && (
          <div className="mx-5 sm:mx-6 mt-4 flex items-start justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
            <div className="flex items-start gap-2">
              <ShieldAlert className="h-4 w-4 text-amber-500 mt-0.5 shrink-0" aria-hidden="true" />
              <span>{retractionNotice}</span>
            </div>
            <button
              type="button"
              onClick={() => setRetractionNotice(null)}
              className="text-xs font-semibold underline shrink-0 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E2E8F0] dark:border-[#25313D] text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
                <th className="py-3 pl-5 pr-3">Activity</th>
                <th className="py-3 px-3">Date</th>
                <th className="py-3 px-3">Your Full GPS</th>
                <th className="py-3 px-3">Privacy Zone</th>
                <th className="py-3 px-3">Sharing</th>
                <th className="py-3 pl-3 pr-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] dark:divide-[#25313D] text-sm">
              {myActivities.map((record) => {
                const { entry, meta } = record;
                const hash = meta.originalActionHash;
                const telemetryStatus: PrivateTelemetryStatus =
                  summary?.telemetryStatusByHash[hash] ?? 'none';
                const statusMeta = getTelemetryStatusMeta(telemetryStatus);
                const maskedCount = summary?.maskedPointCountByHash[hash] ?? 0;
                const pzApplied =
                  (summary?.activePrivacyZoneCount ?? 0) > 0 &&
                  Boolean(summary?.privacyZoneAppliedByHash[hash]) &&
                  maskedCount > 0;
                const syncStatus = getEntrySyncStatus(entry, backendMode);
                const confirmingRaw =
                  confirmAction?.hash === hash && confirmAction.kind === 'raw';
                const confirmingAct =
                  confirmAction?.hash === hash && confirmAction.kind === 'activity';

                return (
                  <tr
                    key={hash}
                    className="hover:bg-[#F8FAFC] dark:hover:bg-[#19232E] transition-colors"
                  >
                    <td className="py-3 pl-5 pr-3 max-w-[220px]">
                      <button
                        type="button"
                        onClick={() => openActivityDetail(hash)}
                        className="block w-full max-w-[210px] overflow-hidden text-left group cursor-pointer focus:outline-none"
                      >
                        <div
                          className="font-semibold text-[#0F172A] dark:text-[#F1F5F9] group-hover:text-[#D94E1F] dark:group-hover:text-[#FF8559] truncate"
                          title={entry.title}
                        >
                          {entry.title}
                        </div>
                        <div className="mt-0.5 inline-flex items-center gap-1 text-xs text-[#64748B] dark:text-[#94A3B8] truncate max-w-full">
                          <SportIcon type={entry.activityType} className="h-3.5 w-3.5 text-[#FF6B35] shrink-0" />
                          <span className="truncate">{getActivityTypeLabel(entry.activityType)}</span>
                        </div>
                      </button>
                    </td>

                    <td className="py-3 px-3 text-xs text-[#475569] dark:text-[#94A3B8] whitespace-nowrap tabular-nums">
                      {formatDateTime(entry.startedAt)}
                    </td>

                    <td className="py-3 px-3 text-xs whitespace-nowrap">
                      <span className={statusMeta.className}>{statusMeta.label}</span>
                    </td>

                    <td
                      data-testid="vault-row-pz-status"
                      className="py-3 px-3 text-xs whitespace-nowrap text-[#475569] dark:text-[#94A3B8] tabular-nums"
                    >
                      {telemetryStatus === 'locked' ? (
                        'Locked'
                      ) : telemetryStatus === 'none' ? (
                        '—'
                      ) : pzApplied ? (
                        <span className="text-[#0F766E] dark:text-[#2DD4BF] font-medium">
                          Masked ({maskedCount} pts)
                        </span>
                      ) : (
                        'Not masked'
                      )}
                    </td>

                    <td className="py-3 px-3 whitespace-nowrap">
                      <div className="space-y-1">
                        <select
                          aria-label={`Visibility for ${entry.title}`}
                          value={entry.visibility}
                          onChange={(ev) =>
                            void handleVisibilityChange(record, ev.target.value as ActivityVisibility)
                          }
                          className="rounded-lg border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-2 py-1 text-xs font-medium text-[#0F172A] dark:text-[#F1F5F9] focus:border-[#FF6B35] focus:outline-none cursor-pointer"
                        >
                          {ALL_VISIBILITIES.map((v) => (
                            <option key={v} value={v}>
                              {getVisibilityLabel(v)}
                            </option>
                          ))}
                        </select>
                        <div className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">
                          {syncStatus.shortLabel}
                        </div>
                      </div>
                    </td>

                    <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap">
                      {confirmingRaw ? (
                        <div className="inline-flex items-center gap-1.5">
                          <span className="text-[11px] text-amber-600 dark:text-amber-300">
                            Strip GPS?
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleDeleteRawTelemetry(hash)}
                            className="rounded-lg bg-amber-600 hover:bg-amber-700 px-2 py-1 text-xs font-semibold text-white cursor-pointer"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmAction(null)}
                            className="rounded-lg border border-[#CBD5E1] dark:border-[#25313D] px-2 py-1 text-xs cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : confirmingAct ? (
                        <div className="inline-flex items-center gap-1.5">
                          <span className="text-[11px] text-red-600 dark:text-red-400">
                            Delete all?
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleDeleteActivity(hash)}
                            className="rounded-lg bg-red-600 hover:bg-red-700 px-2 py-1 text-xs font-semibold text-white cursor-pointer"
                          >
                            Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmAction(null)}
                            className="rounded-lg border border-[#CBD5E1] dark:border-[#25313D] px-2 py-1 text-xs cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setPreviewRecord(record)}
                            title="Preview what others can see"
                            className="inline-flex items-center gap-1 rounded-lg border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] hover:border-[#FF6B35] px-2 py-1 text-xs font-medium text-[#334155] dark:text-[#CBD5E1] cursor-pointer"
                          >
                            <Eye className="h-3.5 w-3.5 text-[#FF6B35]" aria-hidden="true" />
                            Preview
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleExportGpx(record)}
                            title="Export GPX track"
                            className="inline-flex items-center gap-1 rounded-lg border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] hover:border-[#2DD4BF] px-2 py-1 text-xs font-medium text-[#334155] dark:text-[#CBD5E1] cursor-pointer"
                          >
                            <FileDown className="h-3.5 w-3.5 text-[#2DD4BF]" aria-hidden="true" />
                            GPX
                          </button>
                          {telemetryStatus !== 'none' && (
                            <button
                              type="button"
                              onClick={() => setConfirmAction({ hash, kind: 'raw' })}
                              title="Delete raw GPS track only (keep activity totals)"
                              className="rounded-lg border border-amber-500/35 bg-amber-500/5 hover:bg-amber-500/15 px-2 py-1 text-xs font-medium text-amber-700 dark:text-amber-300 cursor-pointer"
                            >
                              Strip GPS
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setConfirmAction({ hash, kind: 'activity' })}
                            aria-label={`Delete activity ${entry.title}`}
                            title="Delete entire activity"
                            className="rounded-lg p-1.5 text-[#64748B] hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Randomised Privacy Zones Manager */}
      {setupGuide === 'closed' && <PrivacyZonesManager />}

      {/* Collapsed-by-default Advanced Data Inspector */}
      <details
        data-testid="vault-advanced-inspector"
        className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] overflow-hidden group"
      >
        <summary className="flex items-center justify-between gap-3 px-5 py-4 cursor-pointer select-none list-none text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9] hover:bg-[#F8FAFC] dark:hover:bg-[#19232E]">
          <span className="inline-flex items-center gap-2">
            <HardDrive className="h-4 w-4 text-[#2DD4BF]" aria-hidden="true" />
            Advanced Data Inspector
          </span>
          <ChevronDown
            className="h-4 w-4 text-[#64748B] transition-transform group-open:rotate-180"
            aria-hidden="true"
          />
        </summary>

        <div className="px-5 pb-5 pt-3 border-t border-[#E2E8F0] dark:border-[#25313D] space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-[#475569] dark:text-[#94A3B8]">
            <div className="space-y-1.5">
              <div className="flex justify-between gap-2">
                <span>{isNetwork ? 'Vault Identity' : 'Local Store ID'}</span>
                <code className="font-mono text-[#0F172A] dark:text-[#F1F5F9] truncate max-w-[60%]">
                  {isNetwork ? (networkStatus?.agentPubKey ?? '—') : (networkStatus?.localDemoId ?? 'local-demo')}
                </code>
              </div>
              <div className="flex justify-between gap-2">
                <span>IndexedDB Schema</span>
                <code className="font-mono text-[#0F172A] dark:text-[#F1F5F9]">
                  {isNetwork ? 'trailmesh_net_vault_v1 (per identity)' : 'trailmesh_local_v1 (v2)'}
                </code>
              </div>
              <div className="flex justify-between gap-2">
                <span>Active Privacy Zones</span>
                <span className="tabular-nums font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                  {summary?.activePrivacyZoneCount ?? 0}
                </span>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between gap-2">
                <span>Estimated Footprint</span>
                <span className="tabular-nums font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                  {summary ? formatBytes(summary.estimatedBytesUsed) : '—'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span>Browser Storage Quota</span>
                <span className="tabular-nums font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                  {summary?.storageQuotaBytes ? formatBytes(summary.storageQuotaBytes) : 'Unavailable'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span>Encryption KDF</span>
                <span className="font-mono text-[#0F172A] dark:text-[#F1F5F9]">
                  PBKDF2-SHA256 (210k)
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-[#E2E8F0] dark:border-[#25313D]">
            <button
              type="button"
              onClick={() => void handleExportCompleteVaultJson()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] px-3.5 py-2 text-xs font-medium text-[#0F172A] dark:text-[#F1F5F9] hover:border-[#2DD4BF] cursor-pointer"
            >
              <Download className="h-3.5 w-3.5 text-[#2DD4BF]" aria-hidden="true" />
              Export Complete Vault (JSON)
            </button>
            <button
              type="button"
              onClick={() => navigate('settings')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] px-3.5 py-2 text-xs font-medium text-[#0F172A] dark:text-[#F1F5F9] hover:border-[#FF6B35] cursor-pointer"
            >
              <Settings className="h-3.5 w-3.5" aria-hidden="true" />
              Profile &amp; Network Settings
            </button>
          </div>
        </div>
      </details>

      {/* Inline Modal: "Preview as Another Athlete / What Others Can See" */}
      {previewRecord && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="vault-preview-title"
          onClick={() => setPreviewRecord(null)}
        >
          <div
            className="w-full max-w-lg rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] shadow-2xl overflow-hidden"
            onClick={(ev) => ev.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-[#E2E8F0] dark:border-[#25313D]">
              <div>
                <h2
                  id="vault-preview-title"
                  className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]"
                >
                  Preview as Another Athlete
                </h2>
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                  What others can see for this activity
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewRecord(null)}
                aria-label="Close preview"
                className="rounded-xl p-2 text-[#64748B] hover:bg-[#E2E8F0]/60 dark:hover:bg-[#25313D] cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {previewRecord.entry.visibility === 'private' ? (
                <div className="rounded-xl border border-[#2DD4BF]/35 bg-[#2DD4BF]/8 p-5 space-y-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#0F766E] dark:text-[#2DD4BF]">
                    <Lock className="h-4 w-4" aria-hidden="true" />
                    Only you can see this activity
                  </div>
                  <p className="text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                    &ldquo;{previewRecord.entry.title}&rdquo; is marked <strong>Private</strong> and stored locally on your device. It is completely hidden from Community, Following, and Explore.
                  </p>
                </div>
              ) : (
                <div className="rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2 text-xs text-[#64748B] dark:text-[#94A3B8]">
                    <span>{getActivityTypeLabel(previewRecord.entry.activityType)}</span>
                    <span>Audience: {getVisibilityLabel(previewRecord.entry.visibility)}</span>
                  </div>
                  <div className="text-base font-bold text-[#0F172A] dark:text-[#F1F5F9]">
                    {previewRecord.entry.title}
                  </div>
                  <div className="grid grid-cols-3 gap-3 py-2 border-y border-[#E2E8F0] dark:border-[#25313D] tabular-nums">
                    <div>
                      <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Distance</div>
                      <div className="text-sm font-bold">
                        {formatDistance(previewRecord.entry.distanceMetres, unit)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Time</div>
                      <div className="text-sm font-bold">
                        {formatDuration(previewRecord.entry.movingTimeSec)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Climb</div>
                      <div className="text-sm font-bold">
                        {formatElevation(previewRecord.entry.elevationGainMetres, unit)}
                      </div>
                    </div>
                  </div>
                  <RoutePolylineSvg
                    points={previewRecord.entry.publicRoutePoints}
                    segments={previewRecord.entry.publicRouteSegments}
                    elevationProfile={previewRecord.entry.elevationProfile}
                    hiddenByPrivacy={Boolean(previewRecord.entry.hideMap)}
                    height={116}
                  />
                  <div className="flex items-center justify-between text-xs text-[#475569] dark:text-[#94A3B8]">
                    <span>Biometric data (HR, power, cadence):</span>
                    <span className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                      {previewRecord.entry.hideBiometrics ? 'Hidden from others' : 'Visible if recorded'}
                    </span>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPreviewRecord(null)}
                  className="rounded-xl border border-[#CBD5E1] dark:border-[#25313D] px-4 py-2 text-xs font-medium text-[#475569] dark:text-[#94A3B8] cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const targetHash = previewRecord.meta.originalActionHash;
                    setPreviewRecord(null);
                    openActivityDetail(targetHash);
                  }}
                  className="rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] px-4 py-2 text-xs font-semibold text-[#0B1015] cursor-pointer"
                >
                  Open Activity Privacy Controls
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
