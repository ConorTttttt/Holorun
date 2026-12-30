import React, { useEffect, useState } from 'react';
import { Lock, Globe, Users, Shield, X } from 'lucide-react';
import {
  FEET_PER_METRE,
  METRES_PER_KM,
  METRES_PER_MILE,
  computeElevationSparkline,
  getActivityTypeLabel,
  getCadenceUnit,
  isCyclingSport,
} from '../domain/analytics';
import {
  ALL_ACTIVITY_TYPES,
  ALL_VISIBILITIES,
  type ActivityEntry,
  type ActivityType,
  type ActivityVisibility,
  type PrivateActivityData,
} from '../domain/types';
import { generateSyntheticTrack, INTERNATIONAL_OUTDOOR_HUBS } from '../data/seed';
import { maskRouteToSegments } from '../domain/privacyZones';
import { useApp } from '../repositories/AppContext';
import { getEntrySyncStatus } from './syncStatus';
import { PublishConfirmDialog, type VisibilityDialogKind } from './PublishConfirmDialog';
import { sharesBodyStatsAlready } from '../privacy/bodyStats';
import { requiredVisibilityDialog, restrictedOutcome, showsContent, wasPublishedPublicly } from './visibilityDialog';
import { RestrictedSharingNotice } from './RestrictedSharingNotice';
import { userSafeMessage } from '../holochain/errors';

function toLocalDateTimeInput(timestampMs: number): string {
  const d = new Date(timestampMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function ActivityFormModal() {
  const {
    activityModalOpen,
    editingActivity,
    closeActivityModal,
    repository,
    unit,
    activeDemoHub,
    showToast,
    backendMode,
    followerSharing,
    developerMode,
    isRepositoryReady,
  } = useApp();

  const [title, setTitle] = useState('');
  const [activityType, setActivityType] = useState<ActivityType>('running');
  const [startedAtInput, setStartedAtInput] = useState('');
  const [distanceInput, setDistanceInput] = useState('');
  const [hoursInput, setHoursInput] = useState('');
  const [minutesInput, setMinutesInput] = useState('');
  const [secondsInput, setSecondsInput] = useState('');
  const [elevationInput, setElevationInput] = useState('');
  const [avgHrInput, setAvgHrInput] = useState('');
  const [avgPowerInput, setAvgPowerInput] = useState('');
  const [avgCadenceInput, setAvgCadenceInput] = useState('');
  const [visibility, setVisibility] = useState<ActivityVisibility>('private');
  const [description, setDescription] = useState('');
  const [attachDemoGps, setAttachDemoGps] = useState(false);

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pendingSave, setPendingSave] = useState<{
    kind: VisibilityDialogKind;
    entry: ActivityEntry;
    privateData?: PrivateActivityData;
    initialShareBodyStats?: boolean;
    run: (confirmed: boolean, shareBodyStats?: boolean) => Promise<void>;
  } | null>(null);

  useEffect(() => {
    if (!activityModalOpen) return;
    setErrors({});
    setSubmitError(null);
    setPendingSave(null);

    if (editingActivity) {
      const e = editingActivity.entry;
      setTitle(e.title);
      setActivityType(e.activityType);
      setStartedAtInput(toLocalDateTimeInput(e.startedAt));
      const distVal =
        unit === 'metric'
          ? e.distanceMetres / METRES_PER_KM
          : e.distanceMetres / METRES_PER_MILE;
      setDistanceInput(distVal.toFixed(2));
      const h = Math.floor(e.movingTimeSec / 3600);
      const m = Math.floor((e.movingTimeSec % 3600) / 60);
      const s = e.movingTimeSec % 60;
      setHoursInput(String(h));
      setMinutesInput(String(m));
      setSecondsInput(String(s));
      const eleVal =
        unit === 'metric'
          ? Math.round(e.elevationGainMetres)
          : Math.round(e.elevationGainMetres * FEET_PER_METRE);
      setElevationInput(String(eleVal));
      setAvgHrInput(e.avgHeartRateBpm ? String(e.avgHeartRateBpm) : '');
      setAvgPowerInput(e.avgPowerWatts ? String(e.avgPowerWatts) : '');
      setAvgCadenceInput(e.avgCadenceRpm ? String(e.avgCadenceRpm) : '');
      setVisibility(e.visibility);
      setDescription(e.description);
      setAttachDemoGps(false);
    } else {
      setTitle('');
      setActivityType('running');
      setStartedAtInput(toLocalDateTimeInput(Date.now()));
      setDistanceInput('');
      setHoursInput('');
      setMinutesInput('');
      setSecondsInput('');
      setElevationInput('');
      setAvgHrInput('');
      setAvgPowerInput('');
      setAvgCadenceInput('');
      // Private by default for all newly logged activities
      setVisibility('private');
      setDescription('');
      setAttachDemoGps(false);
    }
  }, [activityModalOpen, editingActivity, unit]);

  if (!activityModalOpen) return null;

  const showPowerField = isCyclingSport(activityType) || activityType === 'other';
  const cadenceUnit = getCadenceUnit(activityType);
  const followerSharingOn = followerSharing?.enabled ?? false;
  const willShare = visibility === 'followers' && followerSharingOn;
  const syncPreview = getEntrySyncStatus(
    { visibility, sharingStatus: willShare ? 'shared_followers' : undefined },
    backendMode,
  );

  const validate = (): boolean => {
    const nextErrors: Record<string, string> = {};
    if (!title.trim()) {
      nextErrors.title = 'Please enter a title for this activity.';
    }

    const parsedDist = Number(distanceInput);
    if (!distanceInput.trim() || !Number.isFinite(parsedDist) || parsedDist <= 0) {
      nextErrors.distance = `Enter a valid distance greater than 0 ${unit === 'metric' ? 'km' : 'mi'}.`;
    }

    const h = Number(hoursInput || 0);
    const m = Number(minutesInput || 0);
    const s = Number(secondsInput || 0);
    const totalSec = h * 3600 + m * 60 + s;
    if (
      !Number.isFinite(h) ||
      !Number.isFinite(m) ||
      !Number.isFinite(s) ||
      h < 0 ||
      m < 0 ||
      s < 0 ||
      totalSec <= 0
    ) {
      nextErrors.duration = 'Enter a moving duration greater than 0 seconds.';
    }

    const parsedEle = Number(elevationInput || 0);
    if (!Number.isFinite(parsedEle) || parsedEle < 0) {
      nextErrors.elevation = 'Elevation gain cannot be negative.';
    }

    if (avgHrInput.trim()) {
      const hr = Number(avgHrInput);
      if (!Number.isFinite(hr) || hr < 35 || hr > 230) {
        nextErrors.hr = 'Heart rate must be between 35 and 230 bpm.';
      }
    }

    if (showPowerField && avgPowerInput.trim()) {
      const pwr = Number(avgPowerInput);
      if (!Number.isFinite(pwr) || pwr < 10 || pwr > 2000) {
        nextErrors.power = 'Power must be between 10 and 2000 W.';
      }
    }

    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    if (!validate()) return;

    setIsSubmitting(true);
    try {
      const distanceMetres = Math.round(
        Number(distanceInput) * (unit === 'metric' ? METRES_PER_KM : METRES_PER_MILE),
      );
      const movingTimeSec = Math.round(
        Number(hoursInput || 0) * 3600 + Number(minutesInput || 0) * 60 + Number(secondsInput || 0),
      );
      const elevationGainMetres = Math.round(
        unit === 'metric'
          ? Number(elevationInput || 0)
          : Number(elevationInput || 0) / FEET_PER_METRE,
      );
      const startedAt = startedAtInput ? new Date(startedAtInput).getTime() : Date.now();
      const avgSpeedMps = Number((distanceMetres / movingTimeSec).toFixed(2));
      const maxSpeedMps = Number((avgSpeedMps * 1.28).toFixed(2));

      const avgHeartRateBpm = avgHrInput.trim() ? Math.round(Number(avgHrInput)) : undefined;
      const avgPowerWatts =
        showPowerField && avgPowerInput.trim() ? Math.round(Number(avgPowerInput)) : undefined;
      const avgCadenceRpm = avgCadenceInput.trim() ? Math.round(Number(avgCadenceInput)) : undefined;

      if (editingActivity) {
        const prev = editingActivity.entry;
        const hasRecordedGps =
          Boolean(prev.publicRoutePoints && prev.publicRoutePoints.length >= 2) ||
          (prev.sourceDevice !== undefined && prev.sourceDevice !== 'Manual Entry');
        const totalsChanged =
          prev.activityType !== activityType ||
          Math.abs(prev.distanceMetres - distanceMetres) > 15 ||
          Math.abs(prev.movingTimeSec - movingTimeSec) > 2;

        // Preserve PrivateActivityData untouched; flag editedTotals when headline stats diverge from GPS
        const hash = editingActivity.meta.originalActionHash;
        const patch: Partial<ActivityEntry> = {
          title: title.trim(),
          description: description.trim(),
          activityType,
          startedAt,
          distanceMetres,
          movingTimeSec,
          elapsedTimeSec: Math.max(prev.elapsedTimeSec, movingTimeSec),
          elevationGainMetres,
          avgSpeedMps,
          maxSpeedMps: Math.max(prev.maxSpeedMps, avgSpeedMps),
          avgHeartRateBpm,
          avgPowerWatts,
          avgCadenceRpm,
          visibility,
          editedTotals: prev.editedTotals || (hasRecordedGps && totalsChanged) || undefined,
        };
        const run = async (confirmed: boolean, shareBodyStats?: boolean) => {
          const saved = await repository.updateActivity(hash, patch, {
            confirmPublic: confirmed && visibility === 'public',
            confirmFollowers: confirmed && visibility === 'followers',
            shareBodyStats,
          });
          showToast(savedMessage(saved.entry, true));
        };
        const dialog = requiredVisibilityDialog(backendMode, prev, visibility, followerSharingOn);
        if (dialog) {
          setPendingSave({
            kind: dialog,
            entry: { ...prev, ...patch },
            initialShareBodyStats: sharesBodyStatsAlready(prev, { ...prev, visibility }),
            run,
          });
          return;
        }
        await run(false);
      } else {
        let publicRoutePoints: Array<[number, number]> | undefined;
        let publicRouteSegments: Array<Array<[number, number]>> | undefined;
        let elevationProfile: number[] | undefined;
        let privateData: PrivateActivityData | undefined;

        if (developerMode && attachDemoGps) {
          const matchingHub =
            INTERNATIONAL_OUTDOOR_HUBS.find((h) => h.id === activeDemoHub?.id) ??
            INTERNATIONAL_OUTDOOR_HUBS[0];
          const activeZones = await repository.listPrivacyZones();
          const synth = generateSyntheticTrack({
            hub: matchingHub,
            activityType,
            targetDistanceKm: Math.max(1, distanceMetres / 1000),
            startedAt,
            includeHeartRate: Boolean(avgHeartRateBpm),
            includePower: Boolean(avgPowerWatts),
            includeCadence: Boolean(avgCadenceRpm),
            privacyZones: activeZones,
            applyZonesToPublic: visibility !== 'private',
            rand: Math.random,
          });
          // Masked segments + retained points: the public route never bridges a privacy gap
          // and the sparkline never reflects masked samples (security review L1/L2).
          const enabledZones =
            visibility !== 'private' ? activeZones.filter((z) => z.enabled) : [];
          const masked = maskRouteToSegments(synth.rawGpsTrack, enabledZones, {
            maxTotalPoints: 96,
          });
          publicRoutePoints = synth.publicRoutePoints;
          publicRouteSegments = masked.segments.length > 0 ? masked.segments : undefined;
          elevationProfile = computeElevationSparkline(masked.retainedPoints, 24);
          privateData = {
            rawGpsTrack: synth.rawGpsTrack,
            originalFileName: `manual_route_${matchingHub.id}.gpx`,
            originalFileFormat: 'GPX',
            privacyZoneApplied: synth.maskedPointCount > 0,
            maskedPointCount: synth.maskedPointCount,
          };
        }

        const entry: ActivityEntry = {
          title: title.trim(),
          description: description.trim(),
          activityType,
          startedAt,
          distanceMetres,
          movingTimeSec,
          elapsedTimeSec: movingTimeSec,
          elevationGainMetres,
          avgSpeedMps,
          maxSpeedMps,
          avgHeartRateBpm,
          avgPowerWatts,
          avgCadenceRpm,
          sourceDevice: 'Manual Entry',
          visibility,
          publicRoutePoints,
          publicRouteSegments,
          elevationProfile,
          syncState: visibility === 'private' ? 'local_private' : 'published_dht',
        };

        const run = async (confirmed: boolean, shareBodyStats?: boolean) => {
          const saved = await repository.createActivity(entry, privateData, {
            confirmPublic: confirmed && visibility === 'public',
            confirmFollowers: confirmed && visibility === 'followers',
            shareBodyStats,
          });
          showToast(savedMessage(saved.entry, false));
        };
        const dialog = requiredVisibilityDialog(backendMode, null, visibility, followerSharingOn);
        if (dialog) {
          setPendingSave({ kind: dialog, entry, privateData, run });
          return;
        }
        await run(false);
      }

      closeActivityModal();
    } catch (err) {
      setSubmitError(userSafeMessage(err, 'Could not save activity.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const savedMessage = (saved: ActivityEntry, isUpdate: boolean): string => {
    const vis = saved.visibility;
    if (backendMode === 'holochain_network') {
      if (vis === 'public') return isUpdate ? 'Public activity updated on the network.' : 'Activity published to the network.';
      if (vis === 'followers' || vis === 'club') {
        return restrictedOutcome(saved);
      }
      return isUpdate ? 'Private activity updated.' : 'Private activity saved to your source chain.';
    }
    if (isUpdate) return 'Activity updated in local storage.';
    return vis === 'private' ? 'Private activity saved locally.' : 'Activity logged and saved locally.';
  };

  const confirmPendingSave = async (shareBodyStats: boolean) => {
    if (!pendingSave) return;
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      await pendingSave.run(true, showsContent(pendingSave.kind) ? shareBodyStats : undefined);
      setPendingSave(null);
      closeActivityModal();
    } catch (err) {
      setPendingSave(null);
      setSubmitError(userSafeMessage(err, 'Could not save activity.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const visibilityOptions: Array<{
    value: ActivityVisibility;
    label: string;
    icon: React.ReactNode;
  }> = [
    {
      value: 'private',
      label: 'Private',
      icon: <Lock className="h-3.5 w-3.5" aria-hidden="true" />,
    },
    {
      value: 'followers',
      label: 'Followers',
      icon: <Users className="h-3.5 w-3.5" aria-hidden="true" />,
    },
    {
      value: 'club',
      label: 'Club',
      icon: <Shield className="h-3.5 w-3.5" aria-hidden="true" />,
    },
    {
      value: 'public',
      label: 'Public',
      icon: <Globe className="h-3.5 w-3.5" aria-hidden="true" />,
    },
  ];

  const inputBase =
    'w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-3.5 py-2.5 text-sm text-[#0F172A] dark:text-[#F1F5F9] placeholder:text-[#94A3B8]/55 dark:placeholder:text-[#64748B]/75 focus:border-[#FF6B35] focus:outline-none';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/65 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="activity-modal-title"
    >
      <PublishConfirmDialog
        open={pendingSave !== null}
        kind={pendingSave?.kind ?? 'publish'}
        entry={pendingSave?.entry ?? null}
        privateData={pendingSave?.privateData}
        busy={isSubmitting}
        wasPublished={wasPublishedPublicly(editingActivity?.entry ?? null)}
        initialShareBodyStats={pendingSave?.initialShareBodyStats}
        onConfirm={(shareBodyStats) => void confirmPendingSave(shareBodyStats)}
        onCancel={() => setPendingSave(null)}
      />
      {/* Full-screen sheet on mobile with sticky header & sticky Save footer */}
      <div className="w-full sm:max-w-xl h-[100dvh] sm:h-auto sm:max-h-[90vh] flex flex-col rounded-none sm:rounded-2xl border-0 sm:border sm:border-[#CBD5E1] sm:dark:border-[#25313D] bg-white dark:bg-[#141C24] shadow-2xl overflow-hidden">
        {/* Sticky Header */}
        <div className="shrink-0 pt-safe flex items-center justify-between border-b border-[#E2E8F0] dark:border-[#25313D] px-4 sm:px-6 py-3.5 sm:py-4">
          <div>
            <h2
              id="activity-modal-title"
              className="text-base sm:text-lg font-semibold text-[#0F172A] dark:text-[#F1F5F9]"
            >
              {editingActivity ? 'Edit Activity' : 'Log Manual Activity'}
            </h2>
            <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
              {editingActivity
                ? 'Original GPS telemetry in your private vault remains untouched.'
                : 'Private by default — stored locally on your device.'}
            </p>
          </div>
          <button
            type="button"
            onClick={closeActivityModal}
            aria-label="Close modal"
            className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg text-[#64748B] dark:text-[#94A3B8] hover:bg-[#F1F5F9] dark:hover:bg-[#1E2A36] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] transition-colors cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 flex flex-col min-h-0" noValidate>
          {/* Scrollable Body */}
          <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 sm:py-5 space-y-5">
            {backendMode === 'holochain_network' && !isRepositoryReady && (
              <div
                data-testid="activity-form-disconnected"
                className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-700 dark:text-amber-300"
              >
                Holochain Network Mode is not connected to your local conductor. Saving will fail
                until the connection is restored (Settings → Reconnect).
              </div>
            )}

            {submitError && (
              <div
                role="alert"
                className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-700 dark:text-red-300"
              >
                {submitError}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label
                  htmlFor="activity-title"
                  className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1.5"
                >
                  Activity Title *
                </label>
                <input
                  id="activity-title"
                  type="text"
                  value={title}
                  onChange={(ev) => setTitle(ev.target.value)}
                  placeholder="e.g. Morning Valley Tempo Run"
                  className={inputBase}
                />
                {errors.title && (
                  <p className="mt-1 text-xs text-red-600 dark:text-red-400">{errors.title}</p>
                )}
              </div>

              <div>
                <label
                  htmlFor="activity-type"
                  className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1.5"
                >
                  Sport
                </label>
                <select
                  id="activity-type"
                  value={activityType}
                  onChange={(ev) => setActivityType(ev.target.value as ActivityType)}
                  className={inputBase}
                >
                  {ALL_ACTIVITY_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {getActivityTypeLabel(t)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="activity-started"
                  className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1.5"
                >
                  Date &amp; Time
                </label>
                <input
                  id="activity-started"
                  type="datetime-local"
                  value={startedAtInput}
                  onChange={(ev) => setStartedAtInput(ev.target.value)}
                  className={`${inputBase} tabular-nums`}
                />
              </div>

              <div>
                <label
                  htmlFor="activity-distance"
                  className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1.5"
                >
                  Distance ({unit === 'metric' ? 'kilometres' : 'miles'}) *
                </label>
                <input
                  id="activity-distance"
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min="0"
                  value={distanceInput}
                  onChange={(ev) => setDistanceInput(ev.target.value)}
                  placeholder={unit === 'metric' ? 'e.g. 10.5' : 'e.g. 6.5'}
                  className={`${inputBase} tabular-nums`}
                />
                {errors.distance && (
                  <p className="mt-1 text-xs text-red-600 dark:text-red-400">{errors.distance}</p>
                )}
              </div>

              <div>
                <label
                  htmlFor="activity-elevation"
                  className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1.5"
                >
                  Elevation Gain ({unit === 'metric' ? 'metres' : 'feet'})
                </label>
                <input
                  id="activity-elevation"
                  type="number"
                  inputMode="numeric"
                  step="1"
                  min="0"
                  value={elevationInput}
                  onChange={(ev) => setElevationInput(ev.target.value)}
                  placeholder="Optional"
                  className={`${inputBase} tabular-nums`}
                />
                {errors.elevation && (
                  <p className="mt-1 text-xs text-red-600 dark:text-red-400">{errors.elevation}</p>
                )}
              </div>
            </div>

            {/* Moving Duration */}
            <div>
              <span className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1.5">
                Moving Time *
              </span>
              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label htmlFor="duration-hours" className="block text-[11px] text-[#64748B] dark:text-[#94A3B8] mb-1">
                    Hours
                  </label>
                  <input
                    id="duration-hours"
                    type="number"
                    inputMode="numeric"
                    min="0"
                    value={hoursInput}
                    onChange={(ev) => setHoursInput(ev.target.value)}
                    placeholder="0"
                    className={`${inputBase} px-3 py-2 tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor="duration-minutes" className="block text-[11px] text-[#64748B] dark:text-[#94A3B8] mb-1">
                    Minutes
                  </label>
                  <input
                    id="duration-minutes"
                    type="number"
                    inputMode="numeric"
                    min="0"
                    max="59"
                    value={minutesInput}
                    onChange={(ev) => setMinutesInput(ev.target.value)}
                    placeholder="45"
                    className={`${inputBase} px-3 py-2 tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor="duration-seconds" className="block text-[11px] text-[#64748B] dark:text-[#94A3B8] mb-1">
                    Seconds
                  </label>
                  <input
                    id="duration-seconds"
                    type="number"
                    inputMode="numeric"
                    min="0"
                    max="59"
                    value={secondsInput}
                    onChange={(ev) => setSecondsInput(ev.target.value)}
                    placeholder="0"
                    className={`${inputBase} px-3 py-2 tabular-nums`}
                  />
                </div>
              </div>
              {errors.duration && (
                <p className="mt-1 text-xs text-red-600 dark:text-red-400">{errors.duration}</p>
              )}
            </div>

            {/* Sport-Specific Optional Sensor Streams */}
            <div className={`grid gap-3 ${showPowerField ? 'grid-cols-3' : 'grid-cols-2'}`}>
              <div>
                <label htmlFor="activity-hr" className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1.5">
                  Avg HR (bpm)
                </label>
                <input
                  id="activity-hr"
                  type="number"
                  inputMode="numeric"
                  value={avgHrInput}
                  onChange={(ev) => setAvgHrInput(ev.target.value)}
                  placeholder="Optional"
                  className={`${inputBase} px-3 py-2 tabular-nums`}
                />
                {errors.hr && <p className="mt-1 text-[11px] text-red-600 dark:text-red-400">{errors.hr}</p>}
              </div>

              {showPowerField && (
                <div>
                  <label htmlFor="activity-power" className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1.5">
                    Avg Power (W)
                  </label>
                  <input
                    id="activity-power"
                    type="number"
                    inputMode="numeric"
                    value={avgPowerInput}
                    onChange={(ev) => setAvgPowerInput(ev.target.value)}
                    placeholder="Optional"
                    className={`${inputBase} px-3 py-2 tabular-nums`}
                  />
                  {errors.power && (
                    <p className="mt-1 text-[11px] text-red-600 dark:text-red-400">{errors.power}</p>
                  )}
                </div>
              )}

              <div>
                <label htmlFor="activity-cadence" className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1.5">
                  Cadence ({cadenceUnit})
                </label>
                <input
                  id="activity-cadence"
                  type="number"
                  inputMode="numeric"
                  value={avgCadenceInput}
                  onChange={(ev) => setAvgCadenceInput(ev.target.value)}
                  placeholder="Optional"
                  className={`${inputBase} px-3 py-2 tabular-nums`}
                />
              </div>
            </div>

            {/* Visibility */}
            <div>
              <span className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-2">
                Privacy &amp; Visibility
              </span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {visibilityOptions
                  .filter((opt) => ALL_VISIBILITIES.includes(opt.value))
                  .map((opt) => {
                    const active = visibility === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setVisibility(opt.value)}
                        data-testid={`visibility-option-${opt.value}`}
                        aria-pressed={active}
                        className={`min-h-[40px] flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${
                          active
                            ? 'border-[#FF6B35] bg-[#FF6B35]/12 text-[#D94E1F] dark:text-[#FF8559]'
                            : 'border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9]'
                        }`}
                      >
                        {opt.icon}
                        {opt.label}
                      </button>
                    );
                  })}
              </div>
              <p className="mt-1.5 text-xs text-[#64748B] dark:text-[#94A3B8]">
                Status: <strong className="font-medium text-[#0F172A] dark:text-[#F1F5F9]">{syncPreview.label}</strong>
                {backendMode === 'holochain_network'
                  ? visibility === 'public'
                    ? ' — a sanitised summary is published; raw GPS and sensor samples stay on this device.'
                    : willShare
                      ? ' — a sanitised summary is shared; raw GPS and sensor samples stay on this device.'
                      : ' — stored as a private entry on your source chain; nothing is shared.'
                  : visibility === 'private'
                    ? ' — stays exclusively on your device.'
                    : ' — summary can be viewed in feeds while your private fitness data stays local.'}
              </p>
              <RestrictedSharingNotice
                visibility={visibility}
                backendMode={backendMode}
                wasPublished={editingActivity?.entry.sharingStatus === 'published'}
                followerSharingOn={followerSharingOn}
              />
            </div>

            {/* Developer Mode Only: Optional Simulated GPS Track */}
            {!editingActivity && developerMode && (
              <label className="flex items-start gap-2.5 rounded-xl border border-[#2DD4BF]/35 bg-[#2DD4BF]/6 px-3.5 py-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={attachDemoGps}
                  onChange={(ev) => setAttachDemoGps(ev.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[#FF6B35]"
                />
                <span className="text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                  <strong className="font-semibold text-[#0F766E] dark:text-[#2DD4BF]">
                    Developer option:
                  </strong>{' '}
                  Generate a simulated local GPS track near{' '}
                  <strong className="font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                    {activeDemoHub?.name ?? 'your demo hub'}
                  </strong>{' '}
                  for map &amp; chart testing.
                </span>
              </label>
            )}

            <div>
              <label
                htmlFor="activity-description"
                className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1.5"
              >
                Notes
              </label>
              <textarea
                id="activity-description"
                rows={3}
                value={description}
                onChange={(ev) => setDescription(ev.target.value)}
                placeholder="How did the session feel? Trail conditions, kit notes, splits..."
                className={`${inputBase} resize-y`}
              />
            </div>
          </div>

          {/* Sticky Bottom Save Bar */}
          <div className="shrink-0 pb-safe border-t border-[#E2E8F0] dark:border-[#25313D] bg-white/95 dark:bg-[#141C24]/95 backdrop-blur-sm px-4 sm:px-6 py-3.5 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={closeActivityModal}
              className="min-h-[44px] rounded-xl border border-[#CBD5E1] dark:border-[#25313D] px-4 py-2.5 text-sm font-medium text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="min-h-[44px] flex-1 sm:flex-none rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] disabled:opacity-60 px-6 py-2.5 text-sm font-semibold text-[#0B1015] transition-colors cursor-pointer"
            >
              {isSubmitting
                ? 'Saving...'
                : editingActivity
                  ? 'Save Changes'
                  : 'Save Activity'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
