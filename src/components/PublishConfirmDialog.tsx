import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Globe, Loader2, Lock } from 'lucide-react';
import type { ActivityEntry, PrivateActivityData } from '../domain/types';
import { userSafeMessage } from '../holochain/errors';
import type { PublicationPreview } from '../repositories/HolochainFitnessRepository';
import { useApp } from '../repositories/AppContext';

export type VisibilityDialogKind = 'publish' | 'unpublish';

interface PublishConfirmDialogProps {
  open: boolean;
  kind: VisibilityDialogKind;
  /** The activity exactly as it will be saved (merged with any edits). */
  entry: ActivityEntry | null;
  privateData?: PrivateActivityData;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Network Mode only. 'publish': explicit confirmation of exactly what the sanitised public
 * summary will contain (computed by Agent 4's `buildPublicationPayload` via the repository).
 * 'unpublish': warning that withdrawing a published activity cannot erase replicated copies.
 */
export function PublishConfirmDialog({
  open,
  kind,
  entry,
  privateData,
  busy = false,
  onConfirm,
  onCancel,
}: PublishConfirmDialogProps) {
  const { holochainRepository } = useApp();
  const [preview, setPreview] = useState<PublicationPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // Callers often pass a freshly merged object each render: key the preview on content.
  const entryKey = useMemo(() => (entry ? JSON.stringify(entry) : ''), [entry]);
  const entryRef = useRef(entry);
  entryRef.current = entry;

  useEffect(() => {
    const entry = entryRef.current;
    if (!open || kind !== 'publish' || !entry) {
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
  }, [open, kind, entryKey, privateData, holochainRepository]);

  if (!open || !entry) return null;

  const s = preview?.summary;
  const r = preview?.report;
  const routeIncluded = Boolean(s?.route && s.route.segments.length > 0);
  const biometricsIncluded = Boolean(
    s && (s.avgHeartRateBpm !== null || s.avgPowerWatts !== null || s.avgCadenceRpm !== null),
  );

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="publish-confirm-title"
      data-testid={kind === 'publish' ? 'publish-confirm-dialog' : 'unpublish-confirm-dialog'}
    >
      <div className="w-full max-w-lg rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-6 space-y-4 shadow-xl">
        <div className="flex items-start gap-3">
          <div
            className={`rounded-xl p-2.5 shrink-0 ${
              kind === 'publish'
                ? 'bg-[#FF6B35]/10 text-[#FF6B35]'
                : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
            }`}
          >
            {kind === 'publish' ? <Globe className="h-5 w-5" aria-hidden="true" /> : <Lock className="h-5 w-5" aria-hidden="true" />}
          </div>
          <div>
            <h2 id="publish-confirm-title" className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              {kind === 'publish' ? 'Publish this activity publicly?' : 'Withdraw this published activity?'}
            </h2>
            <p className="mt-1 text-sm text-[#475569] dark:text-[#94A3B8]">
              “{entry.title}”
            </p>
          </div>
        </div>

        {kind === 'publish' ? (
          <div className="space-y-3 text-sm">
            <p className="text-[#475569] dark:text-[#94A3B8]">
              A sanitised summary becomes a public entry on the TrailMesh network. Any peer can
              read and keep a copy. Raw GPS, per-sample sensor data and original files are never
              published.
            </p>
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
                    {biometricsIncluded ? 'Included' : 'Not included'}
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
              Deleting or making it private later withdraws it from feeds but cannot erase copies
              other peers already received.
            </p>
          </div>
        ) : (
          <div className="space-y-2 text-sm text-[#475569] dark:text-[#94A3B8]" data-testid="unpublish-warning">
            <p>
              The public record will be deleted and its discovery links withdrawn; a new private
              record replaces it (kudos and comments stay with the old public record).
            </p>
            <p className="flex items-start gap-1.5 text-[11px] text-amber-700 dark:text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-px" aria-hidden="true" />
              This withdraws it from feeds but cannot erase copies other peers already received.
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
            data-testid={kind === 'publish' ? 'publish-confirm-button' : 'unpublish-confirm-button'}
            onClick={onConfirm}
            disabled={busy || (kind === 'publish' && (loading || !preview))}
            className="rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] disabled:opacity-50 px-4 py-2 text-sm font-semibold text-[#0B1015] cursor-pointer"
          >
            {busy ? 'Saving…' : kind === 'publish' ? 'Publish publicly' : 'Make non-public'}
          </button>
        </div>
      </div>
    </div>
  );
}
