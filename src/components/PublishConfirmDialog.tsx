import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Globe, Loader2, Lock, Users } from 'lucide-react';
import type { ActivityEntry, PrivateActivityData } from '../domain/types';
import { userSafeMessage } from '../holochain/errors';
import type { PublicationPreview } from '../repositories/HolochainFitnessRepository';
import { pickBodyStats } from '../privacy/bodyStats';
import { useApp } from '../repositories/AppContext';

export type VisibilityDialogKind = 'publish' | 'share' | 'unpublish' | 'unshare';

const COPY = {
  publish: { title: 'Publish this activity publicly?', confirm: 'Publish publicly', icon: Globe },
  share: { title: 'Share this activity with your followers?', confirm: 'Share with followers', icon: Users },
  unpublish: { title: 'Withdraw this published activity?', confirm: 'Make non-public', icon: Lock },
  unshare: { title: 'Stop sharing this activity?', confirm: 'Stop sharing', icon: Lock },
} as const;

interface PublishConfirmDialogProps {
  open: boolean;
  kind: VisibilityDialogKind;
  /** The activity exactly as it will be saved (merged with any edits). */
  entry: ActivityEntry | null;
  privateData?: PrivateActivityData;
  busy?: boolean;
  /** The activity being changed is public now ('share' then also withdraws it). */
  wasPublished?: boolean;
  /** True only when the same audience already sees its body stats. */
  initialShareBodyStats?: boolean;
  /** Receives the athlete's choice about sharing body stats. */
  onConfirm: (shareBodyStats: boolean) => void;
  onCancel: () => void;
}

/**
 * Network Mode only. 'publish': explicit confirmation of exactly what the sanitised public
 * summary will contain (computed by Agent 4's `buildPublicationPayload` via the repository).
 * 'share': the same for the encrypted copy approved followers receive. 'unpublish'/'unshare':
 * warning that withdrawing an activity cannot erase copies others already have.
 */
export function PublishConfirmDialog({
  open,
  kind,
  entry,
  privateData,
  busy = false,
  wasPublished = false,
  initialShareBodyStats = false,
  onConfirm,
  onCancel,
}: PublishConfirmDialogProps) {
  const { holochainRepository } = useApp();
  const showsContent = kind === 'publish' || kind === 'share';
  const { title, confirm, icon: Icon } = COPY[kind];
  const [preview, setPreview] = useState<PublicationPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // Hidden unless the athlete ticks the box; reset every time the dialog opens.
  const [shareBodyStats, setShareBodyStats] = useState(false);
  useEffect(() => {
    if (open) setShareBodyStats(initialShareBodyStats);
  }, [open, initialShareBodyStats]);
  const previewEntry = entry ? { ...entry, hideBiometrics: !shareBodyStats } : null;
  // Callers often pass a freshly merged object each render: key the preview on content.
  const entryKey = previewEntry ? JSON.stringify(previewEntry) : '';
  const entryRef = useRef(previewEntry);
  entryRef.current = previewEntry;

  useEffect(() => {
    const entry = entryRef.current;
    if (!open || !showsContent || !entry) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setPreviewError(null);
    holochainRepository
      .previewPublication(entry, privateData)
      .then((p) => {
        if (!cancelled) setPreview(p);
      })
      .catch((err) => {
        if (!cancelled) {
          setPreview(null);
          setPreviewError(userSafeMessage(err, 'Unable to prepare the publication preview.'));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, showsContent, entryKey, privateData, holochainRepository]);

  if (!open || !entry) return null;

  const s = preview?.summary;
  const r = preview?.report;
  const routeIncluded = Boolean(s?.route && s.route.segments.length > 0);
  const biometricsIncluded = Boolean(
    s && (s.avgHeartRateBpm !== null || s.avgPowerWatts !== null || s.avgCadenceRpm !== null),
  );

  const hasBodyStats = pickBodyStats(entry) !== null;

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="publish-confirm-title"
      data-testid={`${kind}-confirm-dialog`}
    >
      <div className="w-full max-w-lg rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-6 space-y-4 shadow-xl">
        <div className="flex items-start gap-3">
          <div
            className={`rounded-xl p-2.5 shrink-0 ${
              showsContent
                ? 'bg-[#FF6B35]/10 text-[#FF6B35]'
                : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
            }`}
          >
            <Icon className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h2 id="publish-confirm-title" className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              {title}
            </h2>
            <p className="mt-1 text-sm text-[#475569] dark:text-[#94A3B8]">
              “{entry.title}”
            </p>
          </div>
        </div>

        {showsContent ? (
          <div className="space-y-3 text-sm">
            <p className="text-[#475569] dark:text-[#94A3B8]">
              {kind === 'publish'
                ? 'A sanitised summary becomes a public entry on the TrailMesh network. Any peer can read and keep a copy. Raw GPS, per-sample sensor data and original files are never published.'
                : 'An encrypted copy of a sanitised summary goes on the network. Only followers you approve can open it, including people you approve later. Others can tell that you shared something and when, but not what. Raw GPS, per-sample sensor data and original files are never sent.'}
            </p>
            {hasBodyStats && (
              <label className="flex items-start gap-3 rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-3 py-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  data-testid="publish-share-body-stats"
                  checked={shareBodyStats}
                  disabled={busy}
                  onChange={(ev) => setShareBodyStats(ev.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded accent-[#FF6B35] shrink-0"
                />
                <span>
                  <span className="block text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    Share average heart rate, power and cadence
                  </span>
                  <span className="block text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                    Hidden unless you tick this. You can still see them on this device.
                  </span>
                </span>
              </label>
            )}
            {loading ? (
              <div className="flex items-center gap-2 text-xs text-[#64748B]">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Preparing preview…
              </div>
            ) : previewError ? (
              <div
                data-testid="publish-preview-error"
                className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300"
              >
                {previewError}
              </div>
            ) : s && r ? (
              <ul data-testid="publish-preview" className="rounded-xl border border-[#E2E8F0] dark:border-[#25313D] divide-y divide-[#E2E8F0] dark:divide-[#25313D] text-xs">
                <li className="flex justify-between gap-3 px-3 py-2">
                  <span>Route map</span>
                  <span className="font-medium" data-testid="publish-preview-map">
                    {s.hideMap ? 'Hidden (totals only)' : routeIncluded ? `Shared (${s.route?.segments.length} segment${s.route?.segments.length === 1 ? '' : 's'})` : 'None'}
                  </span>
                </li>
                <li className="flex justify-between gap-3 px-3 py-2">
                  <span>Privacy-zone masking</span>
                  <span className="font-medium" data-testid="publish-preview-masked">
                    {s.hideMap || !routeIncluded
                      ? 'Not applicable'
                      : r.privacyZoneApplied
                        ? `Yes — ${r.maskedPointCount} point${r.maskedPointCount === 1 ? '' : 's'} removed`
                        : `No (${r.zonesConsidered} active zone${r.zonesConsidered === 1 ? '' : 's'} checked)`}
                  </span>
                </li>
                <li className="flex justify-between gap-3 px-3 py-2">
                  <span>Heart rate / power / cadence averages</span>
                  <span className="font-medium" data-testid="publish-preview-biometrics">
                    {biometricsIncluded ? 'Included' : hasBodyStats ? 'Hidden' : 'Not included'}
                  </span>
                </li>
                <li className="flex justify-between gap-3 px-3 py-2">
                  <span>Elevation profile</span>
                  <span className="font-medium">{s.elevationProfile.length > 0 ? `${s.elevationProfile.length} samples` : 'Not included'}</span>
                </li>
                <li className="flex justify-between gap-3 px-3 py-2">
                  <span>Title, description, sport, start time, totals</span>
                  <span className="font-medium">Included</span>
                </li>
                {s.sourceDevice && (
                  <li className="flex justify-between gap-3 px-3 py-2">
                    <span>Device name</span>
                    <span className="font-medium">{s.sourceDevice}</span>
                  </li>
                )}
              </ul>
            ) : null}
            <p className="flex items-start gap-1.5 text-[11px] text-amber-700 dark:text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-px" aria-hidden="true" />
              {kind === 'publish'
                ? 'Deleting or making it private later withdraws it from feeds but cannot erase copies other peers already received.'
                : `Withdrawing it later, or removing a follower, cannot take back what followers could already open.${
                    wasPublished
                      ? ' The public version will be withdrawn, but copies other peers already received cannot be erased.'
                      : ''
                  }`}
            </p>
          </div>
        ) : (
          <div className="space-y-2 text-sm text-[#475569] dark:text-[#94A3B8]" data-testid="unpublish-warning">
            <p>
              {kind === 'unpublish'
                ? 'The public record will be deleted and its discovery links withdrawn; a new private record replaces it (kudos and comments stay with the old public record).'
                : 'The encrypted copy will be withdrawn, so your followers no longer see it in their feed.'}
            </p>
            <p className="flex items-start gap-1.5 text-[11px] text-amber-700 dark:text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-px" aria-hidden="true" />
              This withdraws it from feeds but cannot erase copies {kind === 'unpublish' ? 'other peers' : 'followers'}
              already received.
            </p>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded-xl border border-[#CBD5E1] dark:border-[#25313D] px-4 py-2 text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid={`${kind}-confirm-button`}
            onClick={() => onConfirm(shareBodyStats)}
            disabled={busy || (showsContent && (loading || !preview))}
            className="rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] disabled:opacity-50 px-4 py-2 text-sm font-semibold text-[#0B1015] cursor-pointer"
          >
            {busy ? 'Saving…' : confirm}
          </button>
        </div>
      </div>
    </div>
  );
}
