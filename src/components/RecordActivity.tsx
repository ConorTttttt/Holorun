import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Circle, MapPin, Pause, Play, Trash2, X } from 'lucide-react';
import {
  formatDistance,
  formatDurationClock,
  formatElevation,
  formatPaceOrSpeed,
  getActivityTypeLabel,
} from '../domain/analytics';
import { ImportError } from '../domain/importers/common';
import { ALL_ACTIVITY_TYPES, type ActivityType } from '../domain/types';
import { nativeErrorCode, recorder, type RecordedPoint, type RecordingStatus } from '../mobile/native';
import { liveStats, recordingToActivity, splitSegments } from '../mobile/recording';
import { useApp } from '../repositories/AppContext';
import { RoutePolylineSvg } from './RoutePolylineSvg';

const POLL_MS = 1_000;
const TYPE_STORAGE_KEY = 'trailmesh_record_type';
const OUTDOOR_TYPES = ALL_ACTIVITY_TYPES.filter((t) => t !== 'indoor_cycling');

const ERROR_TEXT: Readonly<Record<string, string>> = {
  LOCATION_DENIED:
    'TrailMesh needs precise location to record. Allow it for TrailMesh in your phone’s settings, then try again.',
  LOCATION_OFF: 'Location is turned off on this phone. Turn it on, then try again.',
};
const GENERIC_ERROR = 'The recorder did not respond. Please try again.';

function savedType(): ActivityType {
  const saved = window.localStorage.getItem(TYPE_STORAGE_KEY);
  return OUTDOOR_TYPES.find((t) => t === saved) ?? 'running';
}

/**
 * GPS recording, in the installed mobile app only. The phone keeps recording natively while this
 * page is asleep; the page only asks for the points it has not seen yet.
 */
export function RecordActivity() {
  const { unit, openRecordedActivity, isRepositoryReady, setupGuide, importModalOpen } = useApp();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<Omit<RecordingStatus, 'points'> | null>(null);
  const [points, setPoints] = useState<readonly RecordedPoint[]>([]);
  const [activityType, setActivityType] = useState<ActivityType>(savedType);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const pointsRef = useRef<readonly RecordedPoint[]>([]);
  /** Calls run one after another, so no answer adds the same points twice. */
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const run = useCallback((call: (from: number) => Promise<RecordingStatus>) => {
    const next = queue.current.then(async () => {
      const { points: fresh, ...rest } = await call(pointsRef.current.length);
      if (fresh.length > 0) {
        pointsRef.current = [...pointsRef.current, ...fresh];
        setPoints(pointsRef.current);
      }
      setStatus(rest);
      return rest;
    });
    queue.current = next.catch(() => undefined);
    return next;
  }, []);

  const state = status?.state ?? 'idle';

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') run(recorder.status).catch(() => undefined);
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    const timer = state === 'recording' ? window.setInterval(refresh, POLL_MS) : undefined;
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      window.clearInterval(timer);
    };
  }, [run, state]);

  const segments = useMemo(() => splitSegments(points), [points]);
  const stats = useMemo(() => liveStats(segments), [segments]);
  const route = useMemo(
    () => segments.map((s) => s.map((p): [number, number] => [p.lng, p.lat])),
    [segments],
  );
  const seconds = (status?.recordedMs ?? 0) / 1000;

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(
        err instanceof ImportError
          ? 'There is not enough to save yet.'
          : (ERROR_TEXT[nativeErrorCode(err) ?? ''] ?? GENERIC_ERROR),
      );
    } finally {
      setBusy(false);
    }
  };

  const discard = async () => {
    await recorder.discard();
    pointsRef.current = [];
    setPoints([]);
    setConfirmDiscard(false);
    await run(recorder.status);
  };

  const finish = async () => {
    const final = await run(recorder.stop);
    const parsed = recordingToActivity(
      pointsRef.current,
      final,
      activityType,
      getActivityTypeLabel(activityType),
    );
    // The phone keeps the recording until it has been saved.
    openRecordedActivity(parsed, () => discard().catch(() => undefined));
    setOpen(false);
  };

  const chooseType = (type: ActivityType) => {
    window.localStorage.setItem(TYPE_STORAGE_KEY, type);
    setActivityType(type);
  };

  if (setupGuide !== 'closed' || importModalOpen) return null;

  if (!open) {
    return (
      <button
        type="button"
        data-testid="record-open"
        onClick={() => setOpen(true)}
        style={{ bottom: 'calc(4.5rem + env(safe-area-inset-bottom, 0px))' }}
        className="fixed right-4 z-40 inline-flex items-center gap-2 min-h-[52px] rounded-full bg-[#FF6B35] hover:bg-[#FF7E4F] px-5 text-sm font-semibold text-[#0B1015] shadow-lg tabular-nums cursor-pointer"
      >
        <Circle className={`h-4 w-4 fill-current ${state === 'recording' ? 'animate-pulse' : ''}`} aria-hidden="true" />
        {state === 'idle' ? 'Record' : `${state === 'paused' ? 'Paused' : 'Recording'} ${formatDurationClock(seconds)}`}
      </button>
    );
  }

  const primary =
    'inline-flex flex-1 items-center justify-center gap-2 min-h-[56px] rounded-2xl px-4 text-base font-semibold cursor-pointer disabled:opacity-50';
  const secondary = `${primary} border border-[#CBD5E1] dark:border-[#25313D] text-[#0F172A] dark:text-[#F1F5F9]`;
  const accent = `${primary} bg-[#FF6B35] text-[#0B1015]`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="record-title"
      className="fixed inset-0 z-50 flex flex-col overflow-y-auto pt-safe pb-safe bg-[#F4F7FA] dark:bg-[#0B1015] text-[#0F172A] dark:text-[#F1F5F9]"
    >
      <div className="flex items-center justify-between px-4 h-14 shrink-0">
        <h2 id="record-title" className="text-base font-semibold">
          {state === 'idle' ? 'Record activity' : state === 'paused' ? 'Paused' : 'Recording'}
        </h2>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label={state === 'recording' ? 'Hide (keeps recording)' : 'Close'}
          className="h-11 w-11 inline-flex items-center justify-center rounded-lg text-[#64748B] dark:text-[#94A3B8] cursor-pointer"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="flex-1 px-4 space-y-5">
        <div className="text-center pt-4">
          <div data-testid="record-time" className="text-6xl font-bold tabular-nums tracking-tight">
            {formatDurationClock(seconds)}
          </div>
          <div className="mt-1 text-xs text-[#64748B] dark:text-[#94A3B8]">Time</div>
        </div>
        <dl className="grid grid-cols-3 gap-2 text-center tabular-nums">
          {[
            ['Distance', formatDistance(stats.distanceMetres, unit)],
            ['Average', formatPaceOrSpeed(seconds > 0 ? stats.distanceMetres / seconds : 0, activityType, unit)],
            ['Climbed', formatElevation(stats.elevationGainMetres, unit)],
          ].map(([label, value]) => (
            <div key={label}>
              <dd className="text-lg font-semibold">{value}</dd>
              <dt className="text-xs text-[#64748B] dark:text-[#94A3B8]">{label}</dt>
            </div>
          ))}
        </dl>

        {state === 'idle' ? (
          <label className="block space-y-1.5 text-sm font-medium">
            <span>Activity</span>
            <select
              value={activityType}
              onChange={(ev) => chooseType(ev.target.value as ActivityType)}
              className="w-full min-h-[48px] rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] px-3 text-base"
            >
              {OUTDOOR_TYPES.map((t) => (
                <option key={t} value={t}>
                  {getActivityTypeLabel(t)}
                </option>
              ))}
            </select>
          </label>
        ) : points.length < 2 ? (
          <p className="flex items-center justify-center gap-2 py-10 text-sm text-[#475569] dark:text-[#94A3B8]">
            <MapPin className="h-4 w-4" aria-hidden="true" />
            {state === 'paused' ? 'No GPS points recorded yet.' : 'Looking for GPS. A clear view of the sky helps.'}
          </p>
        ) : (
          <RoutePolylineSvg segments={route} height={220} label="Route so far" />
        )}

        <p className="text-xs text-[#64748B] dark:text-[#94A3B8] text-center leading-relaxed">
          {state === 'idle'
            ? 'You can lock the phone while recording. The route stays on this phone unless you choose to share it when you save.'
            : 'The route stays on this phone unless you choose to share it when you save.'}
        </p>
        {error && (
          <p role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-700 dark:text-red-300">
            {error}
          </p>
        )}
        {state === 'paused' && !isRepositoryReady && (
          <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-700 dark:text-amber-300">
            TrailMesh is still starting, so this cannot be saved yet. The recording is safe on this phone.
          </p>
        )}
      </div>

      <div className="p-4 space-y-3 shrink-0">
        {confirmDiscard ? (
          <>
            <p className="text-sm text-center">Delete this recording? This cannot be undone.</p>
            <div className="flex gap-3">
              <button type="button" className={secondary} disabled={busy} onClick={() => setConfirmDiscard(false)}>
                Keep it
              </button>
              <button
                type="button"
                data-testid="record-discard-confirm"
                className={`${primary} bg-red-600 text-white`}
                disabled={busy}
                onClick={() => void act(discard)}
              >
                Delete
              </button>
            </div>
          </>
        ) : state === 'idle' ? (
          <button type="button" data-testid="record-start" className={`w-full ${accent}`} disabled={busy} onClick={() => void act(() => run(recorder.start))}>
            <Circle className="h-5 w-5 fill-current" aria-hidden="true" />
            Start
          </button>
        ) : state === 'recording' ? (
          <button type="button" data-testid="record-pause" className={`w-full ${secondary}`} disabled={busy} onClick={() => void act(() => run(recorder.pause))}>
            <Pause className="h-5 w-5" aria-hidden="true" />
            Pause
          </button>
        ) : (
          <>
            <div className="flex gap-3">
              <button type="button" data-testid="record-resume" className={secondary} disabled={busy} onClick={() => void act(() => run(recorder.resume))}>
                <Play className="h-5 w-5" aria-hidden="true" />
                Resume
              </button>
              <button type="button" data-testid="record-finish" className={accent} disabled={busy || !isRepositoryReady} onClick={() => void act(finish)}>
                <Check className="h-5 w-5" aria-hidden="true" />
                Finish
              </button>
            </div>
            <button
              type="button"
              data-testid="record-discard"
              disabled={busy}
              onClick={() => setConfirmDiscard(true)}
              className="w-full inline-flex items-center justify-center gap-2 min-h-[44px] text-sm font-medium text-red-700 dark:text-red-400 cursor-pointer"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              Delete recording
            </button>
          </>
        )}
      </div>
    </div>
  );
}
