import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Download,
  FileUp,
  Globe,
  Lock,
  Shield,
  Sparkles,
  Upload,
  Users,
  X,
} from 'lucide-react';
import {
  computeElevationSparkline,
  formatDistance,
  formatDuration,
  formatElevation,
  formatPaceOrSpeed,
  getActivityTypeLabel,
  simplifyRouteToPublicPolyline,
} from '../domain/analytics';
import {
  generateSampleGpxContent,
  parseActivityFile,
  parseGpxString,
  type ParsedImportActivity,
} from '../domain/importers';
import { maskRouteToSegments } from '../domain/privacyZones';
import {
  ALL_ACTIVITY_TYPES,
  ALL_VISIBILITIES,
  type ActivityEntry,
  type ActivityType,
  type ActivityVisibility,
  type GPSPoint,
  type PrivacyZone,
  type PrivateActivityData,
} from '../domain/types';
import { VaultLockedError } from '../domain/vaultCrypto';
import { useApp } from '../repositories/AppContext';
import { PublishConfirmDialog } from './PublishConfirmDialog';
import { pickBodyStats } from '../privacy/bodyStats';
import { requiredVisibilityDialog } from './visibilityDialog';
import { RestrictedSharingNotice } from './RestrictedSharingNotice';
import { isTrailMeshNetworkError, userSafeMessage } from '../holochain/errors';
import { GarminSyncStatusCard } from './GarminSyncStatusCard';

function ImportRoutePreviewSvg({
  rawTrack,
  publicSegments,
}: {
  rawTrack: GPSPoint[];
  /** Masked public route; each segment is drawn separately (never joined across a gap). */
  publicSegments: Array<Array<[number, number]>>;
}) {
  const layout = useMemo(() => {
    if (rawTrack.length < 2) return null;
    const width = 460;
    const height = 160;
    const pad = 16;

    let minLng = Infinity;
    let maxLng = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;

    for (const pt of rawTrack) {
      if (pt.lng < minLng) minLng = pt.lng;
      if (pt.lng > maxLng) maxLng = pt.lng;
      if (pt.lat < minLat) minLat = pt.lat;
      if (pt.lat > maxLat) maxLat = pt.lat;
    }

    const spanLng = Math.max(maxLng - minLng, 0.0005);
    const spanLat = Math.max(maxLat - minLat, 0.0005);
    const scale = Math.min((width - pad * 2) / spanLng, (height - pad * 2) / spanLat);
    const offsetX = (width - spanLng * scale) / 2;
    const offsetY = (height - spanLat * scale) / 2;

    const project = (lng: number, lat: number): [number, number] => [
      Number((offsetX + (lng - minLng) * scale).toFixed(1)),
      Number((height - offsetY - (lat - minLat) * scale).toFixed(1)),
    ];

    const rawProjected = rawTrack.map((pt) => project(pt.lng, pt.lat));
    const segmentsProjected = publicSegments
      .filter((seg) => seg.length >= 2)
      .map((seg) => seg.map(([lng, lat]) => project(lng, lat)));
    const firstSeg = segmentsProjected[0];
    const lastSeg = segmentsProjected[segmentsProjected.length - 1];

    return {
      width,
      height,
      rawPath: rawProjected.map(([x, y]) => `${x},${y}`).join(' '),
      publicPaths: segmentsProjected.map((seg) => seg.map(([x, y]) => `${x},${y}`).join(' ')),
      rawStart: rawProjected[0],
      publicStart: firstSeg ? firstSeg[0] : null,
      publicEnd: lastSeg ? lastSeg[lastSeg.length - 1] : null,
    };
  }, [rawTrack, publicSegments]);

  if (!layout) {
    return (
      <div className="h-[150px] rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] flex items-center justify-center text-xs text-[#64748B] dark:text-[#94A3B8]">
        Indoor / metric-only file (no GPS coordinates recorded)
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-3">
      <svg
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        className="w-full h-[145px]"
        role="img"
        aria-label="Imported route preview showing raw track and privacy-masked shared route"
      >
        {/* Full raw track (masked ends appear dashed in muted teal/slate) */}
        <polyline
          fill="none"
          stroke="#64748B"
          strokeWidth="2.2"
          strokeDasharray="4 4"
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity={0.7}
          points={layout.rawPath}
        />
        {/* Shareable public polyline */}
        {layout.publicPaths.map((path, idx) => (
          <polyline
            key={idx}
            fill="none"
            stroke="#FF6B35"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={path}
          />
        ))}
        <circle cx={layout.rawStart[0]} cy={layout.rawStart[1]} r="4" fill="#64748B" />
        {layout.publicStart && (
          <circle cx={layout.publicStart[0]} cy={layout.publicStart[1]} r="4.5" fill="#2DD4BF" />
        )}
        {layout.publicEnd && (
          <circle cx={layout.publicEnd[0]} cy={layout.publicEnd[1]} r="4.5" fill="#FF6B35" />
        )}
      </svg>
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-4 border-t-2 border-[#FF6B35]" />
            Shared route
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-4 border-t-2 border-dashed border-[#64748B]" />
            Hidden by Privacy Zone / private route
          </span>
        </div>
        <span className="tabular-nums">{rawTrack.length.toLocaleString('en-GB')} raw GPS points</span>
      </div>
    </div>
  );
}

export function ImportActivityModal() {
  const {
    importModalOpen,
    closeImportModal,
    repository,
    backendMode,
    isRepositoryReady,
    unit,
    activeDemoHub,
    openActivityDetail,
    navigate,
    showToast,
  } = useApp();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [activeTab, setActiveTab] = useState<'file' | 'device'>('file');
  const [isDragging, setIsDragging] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsed, setParsed] = useState<ParsedImportActivity | null>(null);

  const [privacyZones, setPrivacyZones] = useState<PrivacyZone[]>([]);
  const [applyZones, setApplyZones] = useState(true);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [activityType, setActivityType] = useState<ActivityType>('running');
  const [visibility, setVisibility] = useState<ActivityVisibility>('private');

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [vaultIsLocked, setVaultIsLocked] = useState(false);
  const [zonesUnavailable, setZonesUnavailable] = useState(false);
  const [pendingSave, setPendingSave] = useState<{
    entry: ActivityEntry;
    privateData?: PrivateActivityData;
  } | null>(null);
  const isNetwork = backendMode === 'holochain_network';

  useEffect(() => {
    if (!importModalOpen) return;
    setActiveTab('file');
    setParseError(null);
    setSaveError(null);
    setVaultIsLocked(false);
    setParsed(null);
    setApplyZones(true);

    setZonesUnavailable(false);
    setPendingSave(null);

    if (isRepositoryReady) {
      void repository
        .listPrivacyZones()
        .then((zones) => setPrivacyZones(zones))
        .catch(() => {
          // Locked vault: zones unknown. The repository fails closed for public routes.
          setPrivacyZones([]);
          setZonesUnavailable(true);
        });
    } else {
      setPrivacyZones([]);
    }
  }, [importModalOpen, isRepositoryReady, repository]);

  const applyParsedResult = (result: ParsedImportActivity) => {
    setParsed(result);
    setTitle(result.title);
    setDescription(result.description);
    setActivityType(result.activityType);
    // Private by default for all imported activities
    setVisibility('private');
    setParseError(null);
    setSaveError(null);
    setVaultIsLocked(false);
  };

  const handleFileSelected = async (file: File | undefined) => {
    if (!file) return;
    setParsing(true);
    setParseError(null);
    try {
      const result = await parseActivityFile(file);
      applyParsedResult(result);
    } catch (err) {
      setParsed(null);
      setParseError(err instanceof Error ? err.message : 'Unable to parse activity file.');
    } finally {
      setParsing(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleDownloadSampleGpx = () => {
    const sample = generateSampleGpxContent(activeDemoHub);
    const blob = new Blob([sample.content], { type: 'application/gpx+xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = sample.fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(`Downloaded ${sample.fileName} — drag and drop it to test import.`);
  };

  const handleLoadSampleIntoPreview = () => {
    try {
      const sample = generateSampleGpxContent(activeDemoHub);
      const result = parseGpxString(sample.content, sample.fileName);
      applyParsedResult(result);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Unable to load sample GPX.');
    }
  };

  const enabledZones = useMemo(
    () => privacyZones.filter((z) => z.enabled),
    [privacyZones],
  );

  const maskPreview = useMemo(() => {
    if (!parsed || parsed.rawGpsTrack.length < 2) {
      return {
        publicRoutePoints: [] as Array<[number, number]>,
        publicRouteSegments: [] as Array<Array<[number, number]>>,
        maskedPointCount: 0,
        privacyZoneApplied: false,
        retainedPoints: [] as GPSPoint[],
      };
    }
    if ((applyZones || isNetwork) && enabledZones.length > 0) {
      const masked = maskRouteToSegments(parsed.rawGpsTrack, enabledZones, { maxTotalPoints: 96 });
      // Legacy single polyline = longest segment only, so it never bridges a masked gap.
      let longest: Array<[number, number]> = [];
      for (const seg of masked.segments) {
        if (seg.length > longest.length) longest = seg;
      }
      return {
        publicRoutePoints: longest,
        publicRouteSegments: masked.segments,
        maskedPointCount: masked.maskedPointCount,
        privacyZoneApplied: masked.privacyZoneApplied,
        // Retained (unmasked) points only: derive public fields such as the sparkline from these.
        retainedPoints: masked.retainedPoints,
      };
    }
    const simplified = simplifyRouteToPublicPolyline(parsed.rawGpsTrack, 96, false);
    return {
      publicRoutePoints: simplified,
      publicRouteSegments: simplified.length >= 2 ? [simplified] : [],
      maskedPointCount: 0,
      privacyZoneApplied: false,
      retainedPoints: parsed.rawGpsTrack,
    };
  }, [parsed, applyZones, isNetwork, enabledZones]);

  const handleSaveImport = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!parsed) return;
    if (!title.trim()) {
      setSaveError('Please provide a title for this imported activity.');
      return;
    }

    setSaving(true);
    setSaveError(null);
    setVaultIsLocked(false);

    try {
      const isPrivate = visibility === 'private';
      const publicRoutePoints =
        parsed.rawGpsTrack.length >= 2 && maskPreview.publicRoutePoints.length >= 2
          ? maskPreview.publicRoutePoints
          : undefined;

      // Security review L2: the public sparkline comes from retained (masked) points only.
      const elevationProfile =
        maskPreview.retainedPoints.length >= 2
          ? computeElevationSparkline(maskPreview.retainedPoints, 24)
          : undefined;
      const publicRouteSegments =
        publicRoutePoints && maskPreview.publicRouteSegments.length > 0
          ? maskPreview.publicRouteSegments
          : undefined;

      const entry: ActivityEntry = {
        title: title.trim(),
        description: description.trim(),
        activityType,
        startedAt: parsed.startedAt,
        distanceMetres: parsed.distanceMetres,
        movingTimeSec: parsed.movingTimeSec,
        elapsedTimeSec: parsed.elapsedTimeSec,
        elevationGainMetres: parsed.elevationGainMetres,
        avgSpeedMps: parsed.avgSpeedMps,
        maxSpeedMps: parsed.maxSpeedMps,
        avgHeartRateBpm: parsed.avgHeartRateBpm,
        avgPowerWatts: parsed.avgPowerWatts,
        avgCadenceRpm: parsed.avgCadenceRpm,
        sourceDevice: parsed.sourceDevice,
        visibility,
        publicRoutePoints,
        publicRouteSegments,
        elevationProfile: elevationProfile && elevationProfile.length >= 2 ? elevationProfile : undefined,
        syncState: isPrivate ? 'local_private' : 'published_dht',
      };

      const privateData: PrivateActivityData | undefined =
        parsed.rawGpsTrack.length > 0
          ? {
              rawGpsTrack: parsed.rawGpsTrack,
              originalFileName: parsed.originalFileName,
              originalFileFormat: parsed.originalFileFormat,
              privacyZoneApplied: maskPreview.maskedPointCount > 0,
              maskedPointCount: maskPreview.maskedPointCount,
            }
          : undefined;

      if (requiredVisibilityDialog(backendMode, null, visibility)) {
        setPendingSave({ entry, privateData });
        return;
      }
      await commitImport(entry, privateData, false);
    } catch (err) {
      handleSaveError(err);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveError = (err: unknown) => {
    if (err instanceof VaultLockedError || (isTrailMeshNetworkError(err) && err.code === 'VAULT_LOCKED')) {
      setVaultIsLocked(true);
      setSaveError(userSafeMessage(err, 'Your Personal Data Vault is locked.'));
    } else {
      setSaveError(userSafeMessage(err, 'Unable to save imported activity.'));
    }
  };

  const commitImport = async (
    entry: ActivityEntry,
    privateData: PrivateActivityData | undefined,
    confirmed: boolean,
    shareBodyStats?: boolean,
  ) => {
    const created = await repository.createActivity(entry, privateData, {
      confirmPublic: confirmed && entry.visibility === 'public',
      shareBodyStats,
    });
    if (isNetwork) {
      showToast(
        entry.visibility === 'public'
          ? `Imported ${parsed?.originalFileName ?? 'activity'}: sanitised summary published; raw track kept in your vault.`
          : entry.visibility === 'private'
            ? `Imported ${parsed?.originalFileName ?? 'activity'} as a private activity.`
            : 'Restricted sharing is not available yet — imported as a private activity.',
      );
    } else {
      showToast(`Imported ${parsed?.originalFileName ?? 'activity'} into your local vault.`);
    }
    closeImportModal();
    openActivityDetail(created.meta.originalActionHash);
  };

  const confirmPendingImport = async (shareBodyStats: boolean) => {
    if (!pendingSave) return;
    setSaving(true);
    setSaveError(null);
    try {
      await commitImport(pendingSave.entry, pendingSave.privateData, true, shareBodyStats);
    } catch (err) {
      handleSaveError(err);
    } finally {
      setPendingSave(null);
      setSaving(false);
    }
  };

  if (!importModalOpen) return null;

  const sensorBadges = parsed
    ? [
        { label: 'GPS Track', present: parsed.detectedStreams.gps },
        { label: 'Elevation', present: parsed.detectedStreams.elevation },
        { label: 'Heart Rate', present: parsed.detectedStreams.heartRate },
        { label: 'Power', present: parsed.detectedStreams.power },
        { label: 'Cadence', present: parsed.detectedStreams.cadence },
      ]
    : [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-modal-title"
    >
      <PublishConfirmDialog
        open={pendingSave !== null}
        kind="publish"
        entry={pendingSave?.entry ?? null}
        privateData={pendingSave?.privateData}
        busy={saving}
        onConfirm={(shareBodyStats) => void confirmPendingImport(shareBodyStats)}
        onCancel={() => setPendingSave(null)}
      />
      <div className="w-full max-w-2xl rounded-2xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] shadow-2xl my-auto overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#E2E8F0] dark:border-[#25313D] px-6 py-4">
          <div>
            <h2
              id="import-modal-title"
              className="text-lg font-semibold text-[#0F172A] dark:text-[#F1F5F9]"
            >
              Import Activity
            </h2>
            <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
              100% client-side .GPX &amp; .FIT parsing — your raw telemetry never leaves this device.
            </p>
          </div>
          <button
            type="button"
            onClick={closeImportModal}
            aria-label="Close import modal"
            className="rounded-lg p-2 text-[#64748B] dark:text-[#94A3B8] hover:bg-[#F1F5F9] dark:hover:bg-[#1E2A36] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] transition-colors cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-1 border-b border-[#E2E8F0] dark:border-[#25313D] px-6 pt-2 bg-[#F8FAFC] dark:bg-[#10171F]">
          <button
            type="button"
            onClick={() => setActiveTab('file')}
            className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
              activeTab === 'file'
                ? 'border-[#FF6B35] text-[#D94E1F] dark:text-[#FF8559]'
                : 'border-transparent text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9]'
            }`}
          >
            Import File (.GPX / .FIT)
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('device')}
            className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
              activeTab === 'device'
                ? 'border-[#FF6B35] text-[#D94E1F] dark:text-[#FF8559]'
                : 'border-transparent text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9]'
            }`}
          >
            Device Sync
          </button>
        </div>

        <div className="p-6 max-h-[78vh] overflow-y-auto space-y-5">
          {activeTab === 'device' ? (
            <GarminSyncStatusCard
              compact
              onSwitchToFileImport={() => setActiveTab('file')}
            />
          ) : (
            <>
              {isNetwork && !isRepositoryReady && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-700 dark:text-amber-300">
                  Holochain Network Mode is not connected to your local conductor. You can inspect files here, but saving requires a live connection (Settings → Reconnect) or Local Demo Mode.
                </div>
              )}
              {isNetwork && zonesUnavailable && (
                <div
                  data-testid="import-zones-locked"
                  className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-700 dark:text-amber-300"
                >
                  Your vault is locked, so privacy zones cannot be read. Unlock the Data Vault before
                  publishing a route publicly (or hide the map).
                </div>
              )}

              {parseError && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-700 dark:text-red-300"
                >
                  {parseError}
                </div>
              )}

              {!parsed ? (
                <div className="space-y-4">
                  {/* Drag-and-Drop Dropzone */}
                  <div
                    onDragOver={(ev) => {
                      ev.preventDefault();
                      setIsDragging(true);
                    }}
                    onDragLeave={() => setIsDragging(false)}
                    onDrop={(ev) => {
                      ev.preventDefault();
                      setIsDragging(false);
                      const file = ev.dataTransfer.files?.[0];
                      void handleFileSelected(file);
                    }}
                    className={`rounded-2xl border-2 border-dashed p-8 text-center transition-colors ${
                      isDragging
                        ? 'border-[#FF6B35] bg-[#FF6B35]/8'
                        : 'border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015]'
                    }`}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".gpx,.fit"
                      aria-label="Choose GPX or FIT file"
                      data-testid="import-file-input"
                      onChange={(ev) => void handleFileSelected(ev.target.files?.[0])}
                      className="sr-only"
                    />
                    <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#FF6B35]/12 text-[#FF6B35]">
                      <Upload className="h-6 w-6" aria-hidden="true" />
                    </div>
                    <h3 className="mt-3 text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                      {parsing ? 'Parsing activity file locally...' : 'Drop a .GPX or .FIT file here'}
                    </h3>
                    <p className="mt-1 text-xs text-[#64748B] dark:text-[#94A3B8] max-w-md mx-auto">
                      Supports Garmin <code className="font-mono">.FIT</code> binaries and GPX 1.1 files with Garmin TrackPointExtension heart rate, cadence, and power streams.
                    </p>
                    <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
                      <button
                        type="button"
                        disabled={parsing}
                        onClick={() => fileInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] px-4 py-2 text-xs font-semibold text-[#0B1015] transition-colors cursor-pointer"
                      >
                        <FileUp className="h-4 w-4" aria-hidden="true" />
                        Browse Files
                      </button>
                      <button
                        type="button"
                        onClick={handleDownloadSampleGpx}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] hover:border-[#2DD4BF] px-3.5 py-2 text-xs font-medium text-[#0F172A] dark:text-[#F1F5F9] transition-colors cursor-pointer"
                      >
                        <Download className="h-3.5 w-3.5 text-[#2DD4BF]" aria-hidden="true" />
                        Download Sample GPX
                      </button>
                      <button
                        type="button"
                        onClick={handleLoadSampleIntoPreview}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] hover:border-[#FF6B35] px-3.5 py-2 text-xs font-medium text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] transition-colors cursor-pointer"
                      >
                        <Sparkles className="h-3.5 w-3.5 text-[#FF6B35]" aria-hidden="true" />
                        Try Sample Preview
                      </button>
                    </div>
                  </div>

                  <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8] text-center">
                    TrailMesh never fabricates missing sensor data. Only streams genuinely present in your file are recorded and displayed.
                  </p>
                </div>
              ) : (
                <form onSubmit={handleSaveImport} className="space-y-5">
                  {/* File Header & Replace File */}
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-4 py-2.5 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                        {parsed.originalFileName}
                      </span>
                      <span className="rounded-md bg-[#2DD4BF]/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-[#0F766E] dark:text-[#2DD4BF]">
                        {parsed.originalFileFormat}
                      </span>
                      {parsed.sourceDevice && (
                        <span className="inline-flex items-center gap-1 text-[#475569] dark:text-[#94A3B8]">
                          <Cpu className="h-3.5 w-3.5 text-[#FF6B35]" aria-hidden="true" />
                          {parsed.sourceDevice}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setParsed(null)}
                      className="text-xs font-medium text-[#D94E1F] dark:text-[#FF8559] hover:underline cursor-pointer"
                    >
                      Choose Another File
                    </button>
                  </div>

                  {/* Route Preview */}
                  <ImportRoutePreviewSvg
                    rawTrack={parsed.rawGpsTrack}
                    publicSegments={maskPreview.publicRouteSegments}
                  />

                  {/* Parsed Metrics & Detected Sensors */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-3.5 tabular-nums">
                    <div>
                      <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Distance</div>
                      <div className="text-sm font-bold text-[#0F172A] dark:text-[#F1F5F9]">
                        {formatDistance(parsed.distanceMetres, unit)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Moving Time</div>
                      <div className="text-sm font-bold text-[#0F172A] dark:text-[#F1F5F9]">
                        {formatDuration(parsed.movingTimeSec)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Elevation Gain</div>
                      <div className="text-sm font-bold text-[#0F172A] dark:text-[#F1F5F9]">
                        {parsed.detectedStreams.elevation
                          ? formatElevation(parsed.elevationGainMetres, unit)
                          : 'Not recorded'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Avg Pace / Speed</div>
                      <div className="text-sm font-bold text-[#0F172A] dark:text-[#F1F5F9]">
                        {formatPaceOrSpeed(parsed.avgSpeedMps, activityType, unit)}
                      </div>
                    </div>
                  </div>

                  {/* Sensor Presence Row */}
                  <div>
                    <div className="text-[11px] font-medium text-[#64748B] dark:text-[#94A3B8] mb-1.5">
                      Detected Sensor Streams
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {sensorBadges.map((s) => (
                        <span
                          key={s.label}
                          className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium ${
                            s.present
                              ? 'border-[#2DD4BF]/40 bg-[#2DD4BF]/10 text-[#0F766E] dark:text-[#2DD4BF]'
                              : 'border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] text-[#94A3B8]'
                          }`}
                        >
                          {s.present && <CheckCircle2 className="h-3 w-3" aria-hidden="true" />}
                          {s.label}
                          {!s.present && ' (absent)'}
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Editable Metadata */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div className="sm:col-span-2">
                      <label
                        htmlFor="import-title"
                        className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1"
                      >
                        Activity Title *
                      </label>
                      <input
                        id="import-title"
                        type="text"
                        value={title}
                        onChange={(ev) => setTitle(ev.target.value)}
                        className="w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-3.5 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9] focus:border-[#FF6B35] focus:outline-none"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="import-sport"
                        className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1"
                      >
                        Sport
                      </label>
                      <select
                        id="import-sport"
                        value={activityType}
                        onChange={(ev) => setActivityType(ev.target.value as ActivityType)}
                        className="w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-3.5 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9] focus:border-[#FF6B35] focus:outline-none"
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
                        htmlFor="import-visibility"
                        className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1"
                      >
                        Visibility
                      </label>
                      <select
                        id="import-visibility"
                        value={visibility}
                        onChange={(ev) => setVisibility(ev.target.value as ActivityVisibility)}
                        className="w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-3.5 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9] focus:border-[#FF6B35] focus:outline-none"
                      >
                        {ALL_VISIBILITIES.map((v) => (
                          <option key={v} value={v}>
                            {v.charAt(0).toUpperCase() + v.slice(1)}
                          </option>
                        ))}
                      </select>
                      <RestrictedSharingNotice visibility={visibility} backendMode={backendMode} />
                    </div>

                    <div className="sm:col-span-2">
                      <label
                        htmlFor="import-description"
                        className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1"
                      >
                        Description / Notes
                      </label>
                      <textarea
                        id="import-description"
                        rows={2}
                        value={description}
                        onChange={(ev) => setDescription(ev.target.value)}
                        placeholder="Optional session notes..."
                        className="w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-3.5 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9] focus:border-[#FF6B35] focus:outline-none"
                      />
                    </div>
                  </div>

                  {/* Privacy Zone Toggle */}
                  <label className="flex items-start gap-2.5 rounded-xl border border-[#2DD4BF]/35 bg-[#2DD4BF]/6 px-3.5 py-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={applyZones || isNetwork}
                      disabled={isNetwork}
                      onChange={(ev) => setApplyZones(ev.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-[#2DD4BF]"
                    />
                    <span className="text-xs text-[#334155] dark:text-[#CBD5E1] leading-relaxed">
                      <strong className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                        Apply Active Privacy Zones to Shared Route
                      </strong>
                      <span className="block text-[11px] text-[#475569] dark:text-[#94A3B8] mt-0.5">
                        {isNetwork && enabledZones.length > 0
                          ? `Always applied in Network Mode: ${maskPreview.maskedPointCount} point(s) inside your ${enabledZones.length} active Privacy Zone(s) are removed from any published route.`
                          : enabledZones.length === 0
                          ? 'No active Privacy Zones configured yet (manage zones in Data Vault or Settings).'
                          : applyZones
                            ? maskPreview.maskedPointCount > 0
                              ? `${maskPreview.maskedPointCount} raw GPS points inside your ${enabledZones.length} active randomised Privacy Zone(s) will be stripped from the shared route.`
                              : `${enabledZones.length} active Privacy Zone(s) checked — this track falls outside their exclusion circles.`
                            : 'Privacy Zone masking disabled for this import.'}
                      </span>
                    </span>
                  </label>

                  {/* Two-Column What Stays Private vs What Others Can See */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div className="rounded-xl border border-[#2DD4BF]/35 bg-[#2DD4BF]/5 p-3.5 space-y-1.5">
                      <div className="flex items-center gap-1.5 font-semibold text-[#0F766E] dark:text-[#2DD4BF]">
                        <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                        Your Private Fitness Data (Local Only)
                      </div>
                      <ul className="space-y-1 text-[11px] text-[#475569] dark:text-[#94A3B8]">
                        <li>• Your full GPS route ({parsed.rawGpsTrack.length.toLocaleString('en-GB')} points)</li>
                        <li>• Exact start and finish coordinates</li>
                        <li>• Per-second HR, power, cadence &amp; elevation streams</li>
                        <li>• Original filename ({parsed.originalFileName})</li>
                      </ul>
                    </div>

                    <div className="rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-3.5 space-y-1.5">
                      <div className="flex items-center gap-1.5 font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                        {visibility === 'private' ? (
                          <Shield className="h-3.5 w-3.5 text-[#2DD4BF]" aria-hidden="true" />
                        ) : visibility === 'followers' || visibility === 'club' ? (
                          <Users className="h-3.5 w-3.5 text-[#FF6B35]" aria-hidden="true" />
                        ) : (
                          <Globe className="h-3.5 w-3.5 text-[#FF6B35]" aria-hidden="true" />
                        )}
                        {visibility === 'private'
                          ? 'What Others Can See (Nothing — Stored Locally)'
                          : `Shared Activity (${visibility})`}
                      </div>
                      <ul className="space-y-1 text-[11px] text-[#475569] dark:text-[#94A3B8]">
                        {visibility === 'private' ? (
                          <>
                            <li>• Hidden from peers, Explore, and community feeds</li>
                            <li>• Stored exclusively on your device</li>
                          </>
                        ) : (
                          <>
                            <li>• Title, sport, notes &amp; headline totals</li>
                            <li>
                              • Shared route (
                              {maskPreview.publicRouteSegments.reduce((n, seg) => n + seg.length, 0)} points
                              {maskPreview.publicRouteSegments.length > 1
                                ? ` in ${maskPreview.publicRouteSegments.length} separate segments`
                                : ''}
                              {maskPreview.maskedPointCount > 0
                                ? `, ${maskPreview.maskedPointCount} pts hidden by Privacy Zones`
                                : ''}
                              )
                            </li>
                            {pickBodyStats(parsed) && (
                              <li>
                                {isNetwork
                                  ? '• Average HR, power & cadence: only if you choose to when publishing'
                                  : '• Average HR, power & cadence stay hidden unless you share them later'}
                              </li>
                            )}
                            {parsed.sourceDevice && <li>• Device: {parsed.sourceDevice}</li>}
                          </>
                        )}
                      </ul>
                    </div>
                  </div>

                  {saveError && (
                    <div
                      role="alert"
                      className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-700 dark:text-red-300 flex flex-wrap items-center justify-between gap-2"
                    >
                      <span className="inline-flex items-center gap-2">
                        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                        {saveError}
                      </span>
                      {vaultIsLocked && (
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
                      )}
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-3 pt-2 border-t border-[#E2E8F0] dark:border-[#25313D]">
                    <button
                      type="button"
                      onClick={closeImportModal}
                      className="rounded-xl border border-[#CBD5E1] dark:border-[#25313D] px-4 py-2 text-sm font-medium text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={saving}
                      className="rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] disabled:opacity-60 px-5 py-2 text-sm font-semibold text-[#0B1015] transition-colors cursor-pointer"
                    >
                      {saving ? 'Saving to Vault...' : 'Save Imported Activity'}
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
