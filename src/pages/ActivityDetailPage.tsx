import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ChevronDown,
  Cpu,
  Eye,
  EyeOff,
  Globe,
  Heart,
  Info,
  ListOrdered,
  Lock,
  Map as MapIcon,
  MessageSquare,
  Pencil,
  Send,
  Shield,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  computeSplits,
  computeTrackSeries,
  formatDateTime,
  formatDistance,
  formatDuration,
  formatDurationClock,
  formatElevation,
  formatPace,
  formatPaceOrSpeed,
  formatRelativeDate,
  formatSpeed,
  getActivityTypeLabel,
  getCadenceUnit,
  getVisibilityLabel,
  isPaceSport,
} from '../domain/analytics';
import {
  ALL_VISIBILITIES,
  type ActivityEntry,
  type ActivityVisibility,
  type AthleteProfileEntry,
  type CommentRecord,
  type HolochainRecord,
  type KudosLink,
  type PrivateActivityData,
} from '../domain/types';
import { useApp } from '../repositories/AppContext';
import { getEntrySyncStatus } from '../components/syncStatus';
import { useRequestGuard } from '../components/useRequestGuard';
import { DeletionRetentionNotice } from '../components/DeletionRetentionNotice';
import { PublishConfirmDialog, type VisibilityDialogKind } from '../components/PublishConfirmDialog';
import { sharesBodyStatsAlready } from '../privacy/bodyStats';
import { requiredVisibilityDialog, restrictedOutcome, showsContent, wasPublishedPublicly } from '../components/visibilityDialog';
import { userSafeMessage } from '../holochain/errors';
import { ActivityZonesPanel } from '../components/ActivityZonesPanel';
import { ActivityRouteMap } from '../components/ActivityRouteMap';
import { AthleteActionsMenu } from '../components/AthleteActionsMenu';
import { AthleteAvatar } from '../components/AthleteAvatar';
import { HolochainDisconnectedState } from '../components/HolochainDisconnectedState';
import { RoutePolylineSvg } from '../components/RoutePolylineSvg';
import { SportIcon } from '../components/SportIcon';

type DetailTab = 'overview' | 'analysis' | 'splits' | 'privacy';

function computeCleanDomain(
  values: number[],
  pad: number,
  roundStep: number,
  minFloor?: number,
): [number, number] | ['auto', 'auto'] {
  if (values.length === 0) return ['auto', 'auto'];
  let minVal = Infinity;
  let maxVal = -Infinity;
  for (const v of values) {
    if (v < minVal) minVal = v;
    if (v > maxVal) maxVal = v;
  }
  const lowRaw = Math.floor((minVal - pad) / roundStep) * roundStep;
  const highRaw = Math.ceil((maxVal + pad) / roundStep) * roundStep;
  const low = minFloor !== undefined ? Math.max(minFloor, lowRaw) : lowRaw;
  const high = Math.max(low + roundStep, highRaw);
  return [Number(low.toFixed(2)), Number(high.toFixed(2))];
}

function formatPaceTick(decimalMin: number): string {
  if (!Number.isFinite(decimalMin) || decimalMin <= 0) return '';
  const totalSec = Math.round(decimalMin * 60);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function ActivityDetailPage() {
  const {
    repository,
    backendMode,
    followerSharing,
    isRepositoryReady,
    selectedActivityHash,
    currentAgent,
    theme,
    onlineMaps,
    setOnlineMaps,
    unit,
    dataVersion,
    navigate,
    openEditActivityModal,
    showToast,
    holochainRepository,
    localRepository,
    hiddenByAgent,
    unhideAthlete,
  } = useApp();
  const enableOnlineMaps = useCallback(() => setOnlineMaps(true), [setOnlineMaps]);

  const [record, setRecord] = useState<HolochainRecord<ActivityEntry> | null>(null);
  const [privateData, setPrivateData] = useState<PrivateActivityData | undefined>(undefined);
  const [privateDataLocked, setPrivateDataLocked] = useState(false);
  const [isDemoData, setIsDemoData] = useState(false);
  const [activePrivacyZoneCount, setActivePrivacyZoneCount] = useState(0);
  const [profilesByAgent, setProfilesByAgent] = useState<
    Map<string, HolochainRecord<AthleteProfileEntry>>
  >(new Map());
  const [kudos, setKudos] = useState<KudosLink[]>([]);
  const [comments, setComments] = useState<CommentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<DetailTab>('overview');
  const [mapViewMode, setMapViewMode] = useState<'private' | 'public'>('private');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [commentBody, setCommentBody] = useState('');
  const [submittingComment, setSubmittingComment] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const beginRequest = useRequestGuard();
  const isNetwork = backendMode === 'holochain_network';
  const [history, setHistory] = useState<Array<HolochainRecord<ActivityEntry>>>([]);
  const [pendingUpdate, setPendingUpdate] = useState<{
    patch: Partial<ActivityEntry>;
    kind: VisibilityDialogKind;
    successMessage: string;
  } | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);

  const loadDetail = useCallback(async () => {
    const isCurrent = beginRequest();
    if (!isRepositoryReady || !selectedActivityHash) {
      setRecord(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const zonesPromise = repository
        .listPrivacyZones()
        .then((zones) => zones.filter((z) => z.enabled).length)
        .catch(() => 0); // locked vault: zone count unknown, never fatal for viewing

      if (isNetwork) {
        const detail = await repository.getActivity(selectedActivityHash);
        if (!isCurrent()) return;
        if (!detail) {
          setRecord(null);
          setError(
            'This activity was not found. It may have been deleted, or your conductor has not received it from the network yet.',
          );
          return;
        }
        const hash = detail.record.meta.originalActionHash;
        const isPublished = detail.record.entry.sharingStatus === 'published';
        const [allProfiles, commentList, kudosList, versions, zoneCount] = await Promise.all([
          repository.listProfiles(),
          isPublished ? repository.listComments(hash) : Promise.resolve<CommentRecord[]>([]),
          isPublished ? holochainRepository.getKudos(hash) : Promise.resolve<KudosLink[]>([]),
          repository.getActivityHistory(hash).catch(() => [] as Array<HolochainRecord<ActivityEntry>>),
          zonesPromise,
        ]);
        if (!isCurrent()) return;
        setRecord(detail.record);
        setPrivateData(detail.privateData);
        setPrivateDataLocked(Boolean(detail.privateDataLocked));
        setIsDemoData(false);
        setComments(commentList);
        setKudos(kudosList);
        setHistory(versions);
        setActivePrivacyZoneCount(zoneCount);
        const pMap = new Map<string, HolochainRecord<AthleteProfileEntry>>();
        allProfiles.forEach((p) => pMap.set(p.meta.author, p));
        setProfilesByAgent(pMap);
        return;
      }

      const [detail, allProfiles, kudosList, commentList, zoneCount] =
        await Promise.all([
          repository.getActivity(selectedActivityHash),
          repository.listProfiles(),
          localRepository.getKudos(selectedActivityHash),
          repository.listComments(selectedActivityHash),
          zonesPromise,
        ]);
      if (!isCurrent()) return;

      if (!detail) {
        setRecord(null);
        setError('This activity could not be found in local storage.');
        return;
      }

      setRecord(detail.record);
      setPrivateData(detail.privateData);
      setPrivateDataLocked(Boolean(detail.privateDataLocked));
      setIsDemoData(Boolean(detail.isDemoData));
      setComments(commentList);
      setHistory([]);
      setActivePrivacyZoneCount(zoneCount);

      const pMap = new Map<string, HolochainRecord<AthleteProfileEntry>>();
      allProfiles.forEach((p) => pMap.set(p.meta.author, p));
      setProfilesByAgent(pMap);

      setKudos(kudosList);
    } catch (err) {
      if (isCurrent()) setError(userSafeMessage(err, 'Unable to load activity details.'));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [beginRequest, holochainRepository, isNetwork, isRepositoryReady, localRepository, repository, selectedActivityHash]);

  useEffect(() => {
    setMapViewMode('private');
    setActiveTab('overview');
    setHoveredIdx(null);
  }, [selectedActivityHash]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail, dataVersion]);

  const rawPoints = useMemo(() => privateData?.rawGpsTrack ?? [], [privateData]);
  const publicRoutePoints = record?.entry.publicRoutePoints;
  const publicRouteSegments = record?.entry.publicRouteSegments;
  const chartSeries = useMemo(() => computeTrackSeries(rawPoints, unit), [rawPoints, unit]);
  const splits = useMemo(() => computeSplits(rawPoints, unit), [rawPoints, unit]);

  const isOwner = Boolean(record && currentAgent === record.meta.author);
  const canToggleMapPrivacy =
    isOwner && rawPoints.length >= 2 && Boolean(publicRoutePoints?.length);

  // Decouple map coordinates from unrelated ActivityEntry metadata edits (visibility, hideBiometrics, etc.)
  const overviewMapCoordinates = useMemo<Array<[number, number]>>(() => {
    if (canToggleMapPrivacy && mapViewMode === 'public') {
      return publicRoutePoints ?? [];
    }
    if (rawPoints.length >= 2) {
      return rawPoints.map((p) => [p.lng, p.lat]);
    }
    return publicRoutePoints ?? [];
  }, [canToggleMapPrivacy, mapViewMode, rawPoints, publicRoutePoints]);

  // Masked public routes are drawn segment by segment (never joined across a privacy gap).
  const overviewShowsPublicRoute =
    (canToggleMapPrivacy && mapViewMode === 'public') || rawPoints.length < 2;
  const overviewMapSegments = overviewShowsPublicRoute ? publicRouteSegments : undefined;
  const analysisMapSegments = rawPoints.length < 2 ? publicRouteSegments : undefined;

  const analysisMapCoordinates = useMemo<Array<[number, number]>>(() => {
    if (rawPoints.length >= 2) {
      return rawPoints.map((p) => [p.lng, p.lat]);
    }
    return publicRoutePoints ?? [];
  }, [rawPoints, publicRoutePoints]);

  const activePoint =
    hoveredIdx !== null && chartSeries[hoveredIdx] ? chartSeries[hoveredIdx] : null;
  const highlightedCoord: [number, number] | null = activePoint
    ? [activePoint.lng, activePoint.lat]
    : null;

  const hasHrStream = useMemo(
    () => chartSeries.some((p) => typeof p.hr === 'number'),
    [chartSeries],
  );
  const hasPowerStream = useMemo(
    () => chartSeries.some((p) => typeof p.power === 'number'),
    [chartSeries],
  );
  const hasCadenceStream = useMemo(
    () => chartSeries.some((p) => typeof p.cadence === 'number'),
    [chartSeries],
  );
  const anySplitHasPauses = useMemo(() => splits.some((s) => s.hasPauses), [splits]);

  // Clean, padded, non-zero-based dynamic Y-axis domains
  const domains = useMemo(() => {
    const eleVals = chartSeries.map((p) => p.elevationDisplay);
    const paceVals = chartSeries
      .map((p) => p.paceMinPerUnit)
      .filter((v) => Number.isFinite(v) && v > 0 && v < 30);
    const speedVals = chartSeries
      .map((p) => p.speedDisplay)
      .filter((v) => Number.isFinite(v) && v >= 0);
    const hrVals = chartSeries
      .map((p) => p.hr)
      .filter((v): v is number => typeof v === 'number');
    const powerVals = chartSeries
      .map((p) => p.power)
      .filter((v): v is number => typeof v === 'number');
    const cadVals = chartSeries
      .map((p) => p.cadence)
      .filter((v): v is number => typeof v === 'number');

    return {
      elevation: computeCleanDomain(eleVals, 12, 10),
      pace: computeCleanDomain(paceVals, 0.25, 0.2, 1.5),
      speed: computeCleanDomain(speedVals, 2.5, 2, 0),
      hr: computeCleanDomain(hrVals, 6, 5, 40),
      power: computeCleanDomain(powerVals, 15, 10, 0),
      cadence: computeCleanDomain(cadVals, 5, 5, 20),
    };
  }, [chartSeries]);

  const handleChartMouseMove = (state: unknown) => {
    const s = state as { activeTooltipIndex?: number | string | null } | null;
    if (s && typeof s.activeTooltipIndex === 'number' && s.activeTooltipIndex >= 0) {
      setHoveredIdx(s.activeTooltipIndex);
    }
  };

  const handleChartMouseLeave = () => {
    setHoveredIdx(null);
  };

  // Smooth touch-and-drag scrubber across Recharts plot width on touch devices
  const handleChartTouch = useCallback(
    (ev: React.TouchEvent<HTMLDivElement>) => {
      if (chartSeries.length < 2) return;
      const touch = ev.touches[0];
      if (!touch) return;
      const rect = ev.currentTarget.getBoundingClientRect();
      // Account for Recharts left YAxis (~46px) and right margin (~10px)
      const plotLeft = rect.left + 46;
      const plotWidth = Math.max(20, rect.width - 56);
      const ratio = Math.min(1, Math.max(0, (touch.clientX - plotLeft) / plotWidth));
      const idx = Math.min(chartSeries.length - 1, Math.round(ratio * (chartSeries.length - 1)));
      setHoveredIdx(idx);
    },
    [chartSeries.length],
  );

  const applyUpdate = async (
    patch: Partial<ActivityEntry>,
    successMessage: string,
    confirmed = false,
    shareBodyStats?: boolean,
  ) => {
    if (!record) return;
    const nextVisibility = patch.visibility ?? record.entry.visibility;
    const dialog = requiredVisibilityDialog(backendMode, record.entry, nextVisibility, followerSharing?.enabled);
    if (dialog && !confirmed) {
      setPendingUpdate({ patch, kind: dialog, successMessage });
      return;
    }
    try {
      const updated = await repository.updateActivity(record.meta.originalActionHash, patch, {
        confirmPublic: nextVisibility === 'public' && confirmed,
        confirmFollowers: nextVisibility === 'followers' && confirmed,
        shareBodyStats,
      });
      setRecord(updated);
      if (isNetwork && (nextVisibility === 'followers' || nextVisibility === 'club')) {
        showToast(restrictedOutcome(updated.entry));
      } else {
        showToast(successMessage);
      }
    } catch (err) {
      showToast(userSafeMessage(err, 'Unable to update this activity.'));
    }
  };

  const confirmPendingUpdate = async (shareBodyStats: boolean) => {
    if (!pendingUpdate) return;
    setUpdateBusy(true);
    try {
      const { patch, kind, successMessage } = pendingUpdate;
      // The dialog has the final say, so describe what was actually chosen there.
      const message =
        'hideBiometrics' in patch ? biometricsMessage(!shareBodyStats) : successMessage;
      await applyUpdate(patch, message, true, showsContent(kind) ? shareBodyStats : undefined);
    } finally {
      setUpdateBusy(false);
      setPendingUpdate(null);
    }
  };

  const handleVisibilityChange = async (nextVis: ActivityVisibility) => {
    await applyUpdate(
      { visibility: nextVis },
      nextVis === 'private'
        ? isNetwork
          ? 'Visibility set to Private.'
          : 'Visibility set to Private (Stored locally).'
        : `Visibility updated to ${getVisibilityLabel(nextVis)}.`,
    );
  };

  const biometricsMessage = (hidden: boolean) =>
    hidden ? 'Biometric metrics hidden from shared views.' : 'Biometric metrics visible in shared views.';

  const handleTogglePrivacyField = async (
    field: 'hideBiometrics' | 'hideMap',
    nextValue: boolean,
  ) => {
    const message =
      field === 'hideBiometrics'
        ? biometricsMessage(nextValue)
        : nextValue
          ? 'Route map hidden from shared views (totals only).'
          : 'Shared route map enabled for non-private views.';
    await applyUpdate({ [field]: nextValue }, message);
  };

  const handleToggleKudos = async () => {
    if (!record) return;
    try {
      const updated = await repository.toggleKudos(record.meta.originalActionHash);
      setKudos(updated);
    } catch (err) {
      showToast(userSafeMessage(err, 'Unable to toggle kudos.'));
    }
  };

  const handleAddComment = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!record || !commentBody.trim()) return;
    setSubmittingComment(true);
    try {
      const added = await repository.addComment(record.meta.originalActionHash, commentBody);
      setComments((prev) => [...prev, added]);
      setCommentBody('');
      showToast('Comment added.');
    } catch (err) {
      showToast(userSafeMessage(err, 'Could not post comment.'));
    } finally {
      setSubmittingComment(false);
    }
  };

  const handleDelete = async () => {
    if (!record) return;
    try {
      await repository.deleteActivity(record.meta.originalActionHash);
      showToast(
        isNetwork
          ? 'Activity deleted and withdrawn from feeds. Peers that already received it may keep a copy.'
          : 'Activity deleted.',
      );
      navigate('activities');
    } catch (err) {
      showToast(userSafeMessage(err, 'Unable to delete activity.'));
    }
  };

  const handleDeleteComment = async (comment: CommentRecord) => {
    try {
      await repository.deleteComment(comment.meta.originalActionHash);
      setComments((prev) => prev.filter((c) => c.meta.originalActionHash !== comment.meta.originalActionHash));
      showToast(
        isNetwork
          ? 'Comment deleted. Peers that already received it may keep a copy.'
          : 'Comment deleted.',
      );
    } catch (err) {
      showToast(userSafeMessage(err, 'Unable to delete comment.'));
    }
  };

  if (!isRepositoryReady) {
    return (
      <div className="space-y-6">
        <button
          type="button"
          onClick={() => navigate('home')}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Feed
        </button>
        <HolochainDisconnectedState />
      </div>
    );
  }

  if (loading && !record) {
    return (
      <div className="space-y-5 animate-pulse">
        <div className="h-8 w-48 rounded-lg bg-[#E2E8F0] dark:bg-[#25313D]" />
        <div className="h-[360px] rounded-2xl bg-[#E2E8F0] dark:bg-[#141C24]" />
        <div className="h-48 rounded-2xl bg-[#E2E8F0] dark:bg-[#141C24]" />
      </div>
    );
  }

  if (error || !record) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={() => navigate('home')}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Feed
        </button>
        <div className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-8 text-center">
          <h1 className="text-lg font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            Activity Unavailable
          </h1>
          <p className="text-sm text-[#64748B] dark:text-[#94A3B8] mt-1">
            {error ?? 'Select an activity from your feed or history to inspect it.'}
          </p>
        </div>
      </div>
    );
  }

  const { entry, meta } = record;
  const hiddenAuthor = hiddenByAgent.get(meta.author);
  if (hiddenAuthor?.level === 'blocked') {
    const blockedName = hiddenAuthor.displayName ?? 'this athlete';
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={() => navigate('home')}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to Feed
        </button>
        <div
          data-testid="blocked-activity"
          className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-8 text-center"
        >
          <h1 className="text-lg font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            You blocked {blockedName}
          </h1>
          <p className="text-sm text-[#64748B] dark:text-[#94A3B8] mt-1">
            Their activities are hidden on this device.
          </p>
          <button
            type="button"
            onClick={() => void unhideAthlete(meta.author, blockedName)}
            className="mt-4 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] px-4 py-2 text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9] hover:border-[#FF6B35] cursor-pointer"
          >
            Unblock
          </button>
        </div>
      </div>
    );
  }
  const authorProfile = profilesByAgent.get(meta.author) ?? null;
  const authorName = authorProfile?.entry.displayName ?? 'TrailMesh Athlete';
  const hasGivenKudos = Boolean(currentAgent && kudos.some((k) => k.author === currentAgent));
  const socialAvailable = !isNetwork || entry.sharingStatus === 'published';
  const paceMode = isPaceSport(entry.activityType);
  const cadenceUnit = getCadenceUnit(entry.activityType);
  const syncStatus = getEntrySyncStatus(entry, backendMode);
  const distUnit = unit === 'metric' ? 'km' : 'mi';
  const eleUnit = unit === 'metric' ? 'm' : 'ft';
  const speedUnit = unit === 'metric' ? 'km/h' : 'mph';

  const gridStroke = theme === 'dark' ? '#25313D' : '#E2E8F0';
  const axisTick = theme === 'dark' ? '#94A3B8' : '#64748B';
  const tooltipBg = theme === 'dark' ? '#0B1015' : '#FFFFFF';
  const tooltipBorder = theme === 'dark' ? '#25313D' : '#CBD5E1';

  const hiddenPointsCount = privateData?.maskedPointCount ?? 0;
  const isActuallyMasked =
    activePrivacyZoneCount > 0 && Boolean(privateData?.privacyZoneApplied) && hiddenPointsCount > 0;

  // Before an activity is shared there is nothing to hide: it is hidden by default on publishing.
  const isShared = isNetwork
    ? entry.visibility === 'public' || entry.sharingStatus === 'shared_followers'
    : entry.visibility !== 'private';
  const canDisplayBiometrics = isOwner || !entry.hideBiometrics;
  const showOverviewMapHiddenNotice =
    (isOwner && mapViewMode === 'public' && Boolean(entry.hideMap)) ||
    (!isOwner && Boolean(entry.hideMap));

  const tabs: Array<{ id: DetailTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'overview', label: 'Overview', icon: MapIcon },
    { id: 'analysis', label: 'Analysis', icon: Activity },
    { id: 'splits', label: 'Splits', icon: ListOrdered },
    { id: 'privacy', label: 'Privacy', icon: Shield },
  ];

  return (
    <div className="space-y-5">
      <PublishConfirmDialog
        open={pendingUpdate !== null}
        kind={pendingUpdate?.kind ?? 'publish'}
        entry={pendingUpdate ? { ...entry, ...pendingUpdate.patch } : null}
        busy={updateBusy}
        wasPublished={wasPublishedPublicly(entry)}
        initialShareBodyStats={
          pendingUpdate !== null && sharesBodyStatsAlready(entry, { ...entry, ...pendingUpdate.patch })
        }
        onConfirm={(shareBodyStats) => void confirmPendingUpdate(shareBodyStats)}
        onCancel={() => setPendingUpdate(null)}
      />
      {/* Top Breadcrumb & Owner Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => navigate('home')}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to Feed
        </button>

        {isOwner && (
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-2 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] px-3 py-1.5 text-xs font-medium text-[#475569] dark:text-[#94A3B8]">
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="sr-only">Activity visibility</span>
              <select
                value={entry.visibility}
                data-testid="activity-visibility-select"
                onChange={(ev) => void handleVisibilityChange(ev.target.value as ActivityVisibility)}
                className="bg-transparent text-[#0F172A] dark:text-[#F1F5F9] focus:outline-none cursor-pointer"
              >
                {ALL_VISIBILITIES.map((v) => (
                  <option key={v} value={v} className="bg-white dark:bg-[#141C24]">
                    {getVisibilityLabel(v)}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              onClick={() => openEditActivityModal(record)}
              data-testid="activity-edit"
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] hover:border-[#FF6B35] px-3 py-1.5 text-xs font-medium text-[#0F172A] dark:text-[#F1F5F9] cursor-pointer"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              Edit
            </button>

            {confirmDelete ? (
              <div className="inline-flex flex-wrap items-center gap-1.5">
                {isNetwork && <DeletionRetentionNotice className="basis-full" />}
                <button
                  type="button"
                  data-testid="activity-delete-confirm"
                  onClick={() => void handleDelete()}
                  className="rounded-xl bg-red-600 hover:bg-red-700 px-3 py-1.5 text-xs font-semibold text-white cursor-pointer"
                >
                  Confirm Delete
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="rounded-xl border border-[#CBD5E1] dark:border-[#25313D] px-3 py-1.5 text-xs font-medium cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                data-testid="activity-delete"
                className="inline-flex items-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/5 hover:bg-red-500/15 px-3 py-1.5 text-xs font-medium text-red-600 dark:text-red-400 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Delete
              </button>
            )}
          </div>
        )}
      </div>

      {/* Activity Title & Summary Card */}
      <section className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <AthleteAvatar name={authorName} avatarUrl={authorProfile?.entry.avatarUrl} size="md" />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap text-xs text-[#64748B] dark:text-[#94A3B8]">
                <span className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">{authorName}</span>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 font-medium text-[#334155] dark:text-[#CBD5E1]">
                  <SportIcon type={entry.activityType} className="h-3.5 w-3.5 text-[#FF6B35]" />
                  {getActivityTypeLabel(entry.activityType)}
                </span>
                <span aria-hidden="true">·</span>
                <time dateTime={new Date(entry.startedAt).toISOString()}>
                  {formatDateTime(entry.startedAt)}
                </time>
                {isDemoData && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Demo Data</span>
                  </>
                )}
                {hiddenAuthor && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Muted</span>
                  </>
                )}
                <AthleteActionsMenu agent={meta.author} name={authorName} />
              </div>
              <h1 className="mt-1.5 text-xl sm:text-3xl font-bold tracking-tight text-[#0F172A] dark:text-[#F1F5F9] break-words">
                {entry.title}
              </h1>
              {entry.description && (
                <p className="mt-2 text-sm text-[#475569] dark:text-[#94A3B8] max-w-3xl leading-relaxed">
                  {entry.description}
                </p>
              )}
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                {entry.sourceDevice && (
                  <div
                    data-testid="activity-source-device"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-2.5 py-1 text-[11px] font-medium text-[#475569] dark:text-[#94A3B8]"
                  >
                    <Cpu className="h-3.5 w-3.5 text-[#2DD4BF]" aria-hidden="true" />
                    <span>Recorded with {entry.sourceDevice}</span>
                  </div>
                )}
                {entry.editedTotals && (
                  <span
                    data-testid="edited-totals-badge"
                    title="Headline totals were manually edited; your original recorded GPS track remains intact in your local vault."
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-[11px] font-medium text-amber-700 dark:text-amber-300"
                  >
                    <Pencil className="h-3 w-3" aria-hidden="true" />
                    Edited totals
                  </span>
                )}
              </div>
            </div>
          </div>

          <span
            data-testid="detail-sync-status"
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
              syncStatus.isPrivate
                ? 'border-[#2DD4BF]/35 bg-[#2DD4BF]/10 text-[#0F766E] dark:text-[#2DD4BF]'
                : 'border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] text-[#475569] dark:text-[#94A3B8]'
            }`}
          >
            {syncStatus.isPrivate ? (
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Globe className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {syncStatus.label}
          </span>
        </div>

        {/* Core Metrics Header */}
        <div className="mt-5 pt-5 border-t border-[#E2E8F0] dark:border-[#25313D] grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
          <div>
            <div className="text-xs text-[#64748B] dark:text-[#94A3B8]">Distance</div>
            <div className="text-lg sm:text-xl font-bold tabular-nums mt-0.5">
              {formatDistance(entry.distanceMetres, unit)}
            </div>
          </div>
          <div>
            <div className="text-xs text-[#64748B] dark:text-[#94A3B8]">Moving Time</div>
            <div className="text-lg sm:text-xl font-bold tabular-nums mt-0.5">
              {formatDuration(entry.movingTimeSec)}
            </div>
          </div>
          <div>
            <div className="text-xs text-[#64748B] dark:text-[#94A3B8]">Elapsed Time</div>
            <div className="text-lg sm:text-xl font-bold tabular-nums mt-0.5">
              {formatDuration(entry.elapsedTimeSec)}
            </div>
          </div>
          <div>
            <div className="text-xs text-[#64748B] dark:text-[#94A3B8]">Elevation Gain</div>
            <div className="text-lg sm:text-xl font-bold tabular-nums mt-0.5">
              {formatElevation(entry.elevationGainMetres, unit)}
            </div>
          </div>
          <div>
            <div className="text-xs text-[#64748B] dark:text-[#94A3B8]">
              {paceMode ? 'Avg Pace' : 'Avg Speed'}
            </div>
            <div className="text-lg sm:text-xl font-bold tabular-nums mt-0.5">
              {formatPaceOrSpeed(entry.avgSpeedMps, entry.activityType, unit)}
            </div>
          </div>
          <div>
            <div className="text-xs text-[#64748B] dark:text-[#94A3B8]">
              {paceMode ? 'Best Pace' : 'Max Speed'}
            </div>
            <div className="text-lg sm:text-xl font-bold tabular-nums mt-0.5">
              {formatPaceOrSpeed(entry.maxSpeedMps, entry.activityType, unit)}
            </div>
          </div>
        </div>
      </section>

      {/* Locked Vault Notice */}
      {privateDataLocked && (
        <div className="rounded-2xl border border-[#2DD4BF]/35 bg-[#2DD4BF]/8 p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <Lock className="h-5 w-5 text-[#2DD4BF] mt-0.5 shrink-0" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                Your Private Fitness Data Is Locked
              </h2>
              <p className="text-xs text-[#475569] dark:text-[#94A3B8] mt-0.5 max-w-2xl">
                Your Personal Data Vault is encrypted and locked. Only the shared route summary is displayed until you unlock the vault with your local passphrase.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigate('vault')}
            className="rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] px-4 py-2 text-xs font-semibold text-[#0B1015] cursor-pointer whitespace-nowrap"
          >
            Unlock in Data Vault
          </button>
        </div>
      )}

      {/* Clean 4-Tab Bar: Overview · Analysis · Splits · Privacy */}
      <div
        role="tablist"
        aria-label="Activity detail sections"
        className="grid grid-cols-4 gap-1 rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-1"
      >
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              role="tab"
              type="button"
              aria-selected={active}
              data-testid={`detail-tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-2 sm:px-3 py-2.5 text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
                active
                  ? 'bg-[#FF6B35] text-[#0B1015]'
                  : 'text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] hover:bg-[#F8FAFC] dark:hover:bg-[#1A2430]'
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="truncate">{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: OVERVIEW */}
      {activeTab === 'overview' && (
        <div className="space-y-6">
          <div className="space-y-3">
            {canToggleMapPrivacy && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div
                  role="group"
                  aria-label="Route privacy view"
                  className="inline-flex rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-1 text-xs font-medium"
                >
                  <button
                    type="button"
                    onClick={() => setMapViewMode('private')}
                    aria-pressed={mapViewMode === 'private'}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition-colors cursor-pointer ${
                      mapViewMode === 'private'
                        ? 'bg-[#2DD4BF]/15 text-[#0F766E] dark:text-[#2DD4BF] font-semibold'
                        : 'text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9]'
                    }`}
                  >
                    <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                    Your full GPS route
                  </button>
                  <button
                    type="button"
                    onClick={() => setMapViewMode('public')}
                    aria-pressed={mapViewMode === 'public'}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition-colors cursor-pointer ${
                      mapViewMode === 'public'
                        ? 'bg-[#FF6B35]/15 text-[#D94E1F] dark:text-[#FF8559] font-semibold'
                        : 'text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9]'
                    }`}
                  >
                    <Globe className="h-3.5 w-3.5" aria-hidden="true" />
                    What others can see
                  </button>
                </div>

                <div className="text-xs text-[#64748B] dark:text-[#94A3B8] tabular-nums">
                  {mapViewMode === 'public' ? (
                    entry.hideMap ? (
                      <span className="text-[#0F766E] dark:text-[#2DD4BF] font-medium">
                        Map hidden from shared views (totals only)
                      </span>
                    ) : isActuallyMasked ? (
                      <span className="text-[#0F766E] dark:text-[#2DD4BF] font-medium">
                        Privacy Zone Masked · {hiddenPointsCount} GPS points hidden
                      </span>
                    ) : (
                      <span>
                        Shared route ({entry.publicRoutePoints?.length ?? 0} simplified points)
                      </span>
                    )
                  ) : (
                    <span>
                      Full local GPS route ({rawPoints.length.toLocaleString('en-GB')} points)
                    </span>
                  )}
                </div>
              </div>
            )}

            {showOverviewMapHiddenNotice ? (
              <div className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0E151C] h-[280px] flex flex-col items-center justify-center text-center px-6">
                <EyeOff className="h-7 w-7 text-[#2DD4BF] mb-2" aria-hidden="true" />
                <p className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                  Map Hidden — Totals Only
                </p>
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-1 max-w-sm">
                  {isOwner
                    ? 'Others will see your distance, time, and climb without a route map. Switch to "Your full GPS route" to view your local track.'
                    : 'The athlete chose to share activity totals without displaying the GPS route map.'}
                </p>
              </div>
            ) : (
              <ActivityRouteMap
                coordinates={overviewMapCoordinates}
                segments={overviewMapSegments}
                theme={theme}
                onlineMaps={onlineMaps}
                onEnableOnlineMaps={enableOnlineMaps}
                viewLabel={
                  canToggleMapPrivacy
                    ? mapViewMode === 'public'
                      ? 'Shared route'
                      : 'Your full GPS route'
                    : undefined
                }
              />
            )}
          </div>

          {/* Optional Sensor Summary Cards */}
          {canDisplayBiometrics &&
            (entry.avgHeartRateBpm !== undefined ||
              entry.avgPowerWatts !== undefined ||
              entry.avgCadenceRpm !== undefined) && (
              <section className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5">
                <div className="flex items-center justify-between gap-2 mb-3">
                  <h2 className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    Recorded Sensor Averages
                  </h2>
                  {isOwner && entry.hideBiometrics && (
                    <span className="text-[11px] font-medium text-[#0F766E] dark:text-[#2DD4BF]">
                      Hidden from others
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  {entry.avgHeartRateBpm !== undefined && (
                    <div className="rounded-xl bg-[#F8FAFC] dark:bg-[#0B1015] border border-[#E2E8F0] dark:border-[#25313D] px-4 py-3">
                      <div className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                        Average Heart Rate
                      </div>
                      <div className="text-lg font-bold text-[#0F172A] dark:text-[#F1F5F9] tabular-nums mt-0.5">
                        {entry.avgHeartRateBpm} bpm
                      </div>
                    </div>
                  )}
                  {entry.avgPowerWatts !== undefined && (
                    <div className="rounded-xl bg-[#F8FAFC] dark:bg-[#0B1015] border border-[#E2E8F0] dark:border-[#25313D] px-4 py-3">
                      <div className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                        Average Power
                      </div>
                      <div className="text-lg font-bold text-[#0F172A] dark:text-[#F1F5F9] tabular-nums mt-0.5">
                        {entry.avgPowerWatts} W
                      </div>
                    </div>
                  )}
                  {entry.avgCadenceRpm !== undefined && (
                    <div className="rounded-xl bg-[#F8FAFC] dark:bg-[#0B1015] border border-[#E2E8F0] dark:border-[#25313D] px-4 py-3">
                      <div className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                        Average Cadence
                      </div>
                      <div className="text-lg font-bold text-[#0F172A] dark:text-[#F1F5F9] tabular-nums mt-0.5">
                        {entry.avgCadenceRpm} {cadenceUnit}
                      </div>
                    </div>
                  )}
                </div>
              </section>
            )}

          {/* Kudos & Comments Section */}
          <section className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 sm:p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => void handleToggleKudos()}
                  disabled={!socialAvailable}
                  data-testid="kudos-button"
                  aria-pressed={hasGivenKudos}
                  className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2 text-sm font-medium tabular-nums transition-colors cursor-pointer ${
                    hasGivenKudos
                      ? 'border-[#FF6B35]/50 bg-[#FF6B35]/12 text-[#D94E1F] dark:text-[#FF8559]'
                      : 'border-[#CBD5E1] dark:border-[#25313D] text-[#334155] dark:text-[#CBD5E1] hover:border-[#FF6B35]/50'
                  }`}
                >
                  <Heart
                    className={`h-4 w-4 ${hasGivenKudos ? 'fill-[#FF6B35] text-[#FF6B35]' : ''}`}
                    aria-hidden="true"
                  />
                  <span>{hasGivenKudos ? 'Kudos Given' : 'Give Kudos'}</span>
                  <span>({kudos.length})</span>
                </button>

                <span className="inline-flex items-center gap-1.5 text-sm text-[#64748B] dark:text-[#94A3B8] tabular-nums">
                  <MessageSquare className="h-4 w-4" aria-hidden="true" />
                  {comments.length} {comments.length === 1 ? 'comment' : 'comments'}
                </span>
              </div>
            </div>

            {!socialAvailable && (
              <p className="text-xs text-[#64748B] dark:text-[#94A3B8]" data-testid="social-unavailable">
                Kudos and comments are only available on published (public) activities. This
                activity is private on your source chain.
              </p>
            )}

            {comments.length > 0 && (
              <ul className="space-y-3" data-testid="comment-list">
                {comments.map((comment) => {
                  const p = profilesByAgent.get(comment.meta.author);
                  const name = p?.entry.displayName ?? 'Athlete';
                  return (
                    <li key={comment.meta.originalActionHash} data-testid="comment-item" className="flex items-start gap-3">
                      <AthleteAvatar name={name} avatarUrl={p?.entry.avatarUrl} size="sm" />
                      <div className="flex-1 rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-4 py-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                            {name}
                          </span>
                          <span className="inline-flex items-center gap-2 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                            {formatRelativeDate(comment.meta.createdAt)}
                            {comment.meta.author === currentAgent && (
                              <button
                                type="button"
                                data-testid="comment-delete"
                                onClick={() => void handleDeleteComment(comment)}
                                title={
                                  isNetwork
                                    ? 'Delete your comment (peers that already received it may keep a copy)'
                                    : 'Delete your comment'
                                }
                                aria-label="Delete your comment"
                                className="text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                              >
                                Delete
                              </button>
                            )}
                            <AthleteActionsMenu agent={comment.meta.author} name={name} />
                          </span>
                        </div>
                        <p className="mt-1 text-sm text-[#334155] dark:text-[#CBD5E1] leading-relaxed">
                          {comment.entry.body}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            {socialAvailable && (
            <form onSubmit={handleAddComment} data-testid="comment-form" className="flex items-center gap-2.5">
              <input
                type="text"
                value={commentBody}
                onChange={(ev) => setCommentBody(ev.target.value)}
                placeholder="Add a comment about this activity..."
                aria-label="Add a comment"
                className="flex-1 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-4 py-2.5 text-sm text-[#0F172A] dark:text-[#F1F5F9] placeholder:text-[#94A3B8]/80 dark:placeholder:text-[#64748B] focus:border-[#FF6B35] focus:outline-none"
              />
              <button
                type="submit"
                disabled={submittingComment || !commentBody.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] disabled:opacity-50 px-4 py-2.5 text-sm font-semibold text-[#0B1015] transition-colors cursor-pointer"
              >
                <Send className="h-4 w-4" aria-hidden="true" />
                Post
              </button>
            </form>
            )}
          </section>

          {isNetwork && history.length > 1 && (
            <section
              data-testid="activity-history"
              className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 sm:p-6 space-y-3"
            >
              <h2 className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                Version history ({history.length})
              </h2>
              <ol className="space-y-1.5 text-xs text-[#475569] dark:text-[#94A3B8]">
                {history.map((v, idx) => (
                  <li key={v.meta.actionHash} className="flex flex-wrap justify-between gap-2">
                    <span>
                      {idx === 0 ? 'Created' : `Revision ${idx}`} · {v.entry.title} ·{' '}
                      {getVisibilityLabel(v.entry.visibility)}
                    </span>
                    <time dateTime={new Date(v.meta.updatedAt ?? v.meta.createdAt).toISOString()}>
                      {new Date(idx === 0 ? v.meta.createdAt : (v.meta.updatedAt ?? v.meta.createdAt)).toLocaleString()}
                    </time>
                  </li>
                ))}
              </ol>
              <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                Earlier versions of a published activity remain in the network&apos;s history.
              </p>
            </section>
          )}
        </div>
      )}

      {/* TAB 2: ANALYSIS (Synchronised Map + Touch/Hover Telemetry Charts) */}
      {activeTab === 'analysis' && (
        <div className="space-y-5">
          {chartSeries.length < 2 ? (
            <section className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-8 text-center">
              <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                No Detailed Telemetry Stream Available
              </h2>
              <p className="text-sm text-[#64748B] dark:text-[#94A3B8] mt-1 max-w-md mx-auto">
                {privateDataLocked
                  ? 'Unlock your Personal Data Vault to analyse elevation, pace, and sensor streams.'
                  : 'Charts require a recorded GPS track (.GPX, .FIT or .TCX import). Manual metric-only entries display headline totals only.'}
              </p>
            </section>
          ) : (
            <>
              <ActivityRouteMap
                coordinates={analysisMapCoordinates}
                segments={analysisMapSegments}
                theme={theme}
                onlineMaps={onlineMaps}
                onEnableOnlineMaps={enableOnlineMaps}
                highlightedCoord={highlightedCoord}
                heightClass="h-[220px] sm:h-[260px]"
                viewLabel="Synced with charts"
              />

              <section className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 sm:p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base sm:text-lg font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                      Route Telemetry &amp; Performance
                    </h2>
                    <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                      Touch and drag or hover across charts to inspect the route.
                    </p>
                  </div>

                  {/* Live Synchronised Readout */}
                  <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-3.5 py-2">
                    {activePoint ? (
                      <>
                        <span className="font-semibold text-[#0F766E] dark:text-[#2DD4BF]">
                          {activePoint.distanceDisplay.toFixed(2)} {distUnit}
                        </span>
                        <span>
                          Ele: <strong>{activePoint.elevationDisplay} {eleUnit}</strong>
                        </span>
                        <span>
                          {paceMode ? 'Pace' : 'Speed'}:{' '}
                          <strong>
                            {paceMode
                              ? formatPace(activePoint.speedMps, unit)
                              : formatSpeed(activePoint.speedMps, unit)}
                          </strong>
                        </span>
                        {canDisplayBiometrics && typeof activePoint.hr === 'number' && (
                          <span>
                            HR: <strong>{activePoint.hr} bpm</strong>
                          </span>
                        )}
                        {canDisplayBiometrics && typeof activePoint.power === 'number' && (
                          <span>
                            Power: <strong>{activePoint.power} W</strong>
                          </span>
                        )}
                        {canDisplayBiometrics && typeof activePoint.cadence === 'number' && (
                          <span>
                            Cadence:{' '}
                            <strong>
                              {activePoint.cadence} {cadenceUnit}
                            </strong>
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="text-[#64748B] dark:text-[#94A3B8]">
                        Touch or hover a chart to see live point metrics
                      </span>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  {/* Elevation Profile */}
                  <div>
                    <div className="text-xs font-semibold text-[#334155] dark:text-[#CBD5E1] mb-2">
                      Elevation ({eleUnit})
                    </div>
                    <div
                      className="h-48 w-full touch-pan-y select-none"
                      onTouchStart={handleChartTouch}
                      onTouchMove={handleChartTouch}
                    >
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart
                          data={chartSeries}
                          syncId="trailmesh-activity"
                          onMouseMove={handleChartMouseMove}
                          onMouseLeave={handleChartMouseLeave}
                        >
                          <defs>
                            <linearGradient id="eleFill" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="5%" stopColor="#2DD4BF" stopOpacity={0.35} />
                              <stop offset="95%" stopColor="#2DD4BF" stopOpacity={0.02} />
                            </linearGradient>
                          </defs>
                          <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} vertical={false} />
                          <XAxis
                            dataKey="distanceDisplay"
                            tick={{ fontSize: 11, fill: axisTick }}
                            tickFormatter={(v) => `${v}${distUnit}`}
                            minTickGap={28}
                          />
                          <YAxis
                            tick={{ fontSize: 11, fill: axisTick }}
                            width={46}
                            domain={domains.elevation}
                          />
                          <Tooltip
                            contentStyle={{
                              backgroundColor: tooltipBg,
                              borderColor: tooltipBorder,
                              borderRadius: '10px',
                              fontSize: '12px',
                            }}
                            formatter={(val) => [`${val} ${eleUnit}`, 'Elevation']}
                            labelFormatter={(label) => `${label} ${distUnit}`}
                          />
                          <Area
                            type="monotone"
                            dataKey="elevationDisplay"
                            stroke="#2DD4BF"
                            strokeWidth={2}
                            fill="url(#eleFill)"
                            isAnimationActive={false}
                          />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  {/* Speed / Pace Chart (Pace uses reversed Y-axis with padded dynamic domain) */}
                  <div>
                    <div className="text-xs font-semibold text-[#334155] dark:text-[#CBD5E1] mb-2">
                      {paceMode ? `Pace (min/${distUnit} · faster higher)` : `Speed (${speedUnit})`}
                    </div>
                    <div
                      className="h-48 w-full touch-pan-y select-none"
                      onTouchStart={handleChartTouch}
                      onTouchMove={handleChartTouch}
                    >
                      <ResponsiveContainer width="100%" height="100%">
                        <LineChart
                          data={chartSeries}
                          syncId="trailmesh-activity"
                          onMouseMove={handleChartMouseMove}
                          onMouseLeave={handleChartMouseLeave}
                        >
                          <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} vertical={false} />
                          <XAxis
                            dataKey="distanceDisplay"
                            tick={{ fontSize: 11, fill: axisTick }}
                            tickFormatter={(v) => `${v}${distUnit}`}
                            minTickGap={28}
                          />
                          <YAxis
                            tick={{ fontSize: 11, fill: axisTick }}
                            width={46}
                            reversed={paceMode}
                            domain={paceMode ? domains.pace : domains.speed}
                            tickFormatter={paceMode ? (v) => formatPaceTick(Number(v)) : undefined}
                          />
                          <Tooltip
                            contentStyle={{
                              backgroundColor: tooltipBg,
                              borderColor: tooltipBorder,
                              borderRadius: '10px',
                              fontSize: '12px',
                            }}
                            formatter={(val) => [
                              paceMode
                                ? `${formatPaceTick(Number(val))} /${distUnit}`
                                : `${val} ${speedUnit}`,
                              paceMode ? 'Pace' : 'Speed',
                            ]}
                            labelFormatter={(label) => `${label} ${distUnit}`}
                          />
                          <Line
                            type="monotone"
                            dataKey={paceMode ? 'paceMinPerUnit' : 'speedDisplay'}
                            stroke="#FF6B35"
                            strokeWidth={2}
                            dot={false}
                            isAnimationActive={false}
                          />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  {/* Heart Rate Chart */}
                  {canDisplayBiometrics && hasHrStream && (
                    <div>
                      <div className="text-xs font-semibold text-[#334155] dark:text-[#CBD5E1] mb-2">
                        Heart Rate (bpm)
                      </div>
                      <div
                        className="h-44 w-full touch-pan-y select-none"
                        onTouchStart={handleChartTouch}
                        onTouchMove={handleChartTouch}
                      >
                        <ResponsiveContainer width="100%" height="100%">
                          <LineChart
                            data={chartSeries}
                            syncId="trailmesh-activity"
                            onMouseMove={handleChartMouseMove}
                            onMouseLeave={handleChartMouseLeave}
                          >
                            <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} vertical={false} />
                            <XAxis
                              dataKey="distanceDisplay"
                              tick={{ fontSize: 11, fill: axisTick }}
                              tickFormatter={(v) => `${v}${distUnit}`}
                              minTickGap={28}
                            />
                            <YAxis
                              tick={{ fontSize: 11, fill: axisTick }}
                              width={46}
                              domain={domains.hr}
                            />
                            <Tooltip
                              contentStyle={{
                                backgroundColor: tooltipBg,
                                borderColor: tooltipBorder,
                                borderRadius: '10px',
                                fontSize: '12px',
                              }}
                              formatter={(val) => [`${val} bpm`, 'Heart Rate']}
                              labelFormatter={(label) => `${label} ${distUnit}`}
                            />
                            <Line
                              type="monotone"
                              dataKey="hr"
                              stroke="#F43F5E"
                              strokeWidth={2}
                              dot={false}
                              isAnimationActive={false}
                            />
                          </LineChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  )}

                  {/* Power Output Chart */}
                  {canDisplayBiometrics && hasPowerStream && (
                    <div>
                      <div className="text-xs font-semibold text-[#334155] dark:text-[#CBD5E1] mb-2">
                        Power Output (W)
                      </div>
                      <div
                        className="h-44 w-full touch-pan-y select-none"
                        onTouchStart={handleChartTouch}
                        onTouchMove={handleChartTouch}
                      >
                        <ResponsiveContainer width="100%" height="100%">
                          <LineChart
                            data={chartSeries}
                            syncId="trailmesh-activity"
                            onMouseMove={handleChartMouseMove}
                            onMouseLeave={handleChartMouseLeave}
                          >
                            <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} vertical={false} />
                            <XAxis
                              dataKey="distanceDisplay"
                              tick={{ fontSize: 11, fill: axisTick }}
                              tickFormatter={(v) => `${v}${distUnit}`}
                              minTickGap={28}
                            />
                            <YAxis
                              tick={{ fontSize: 11, fill: axisTick }}
                              width={46}
                              domain={domains.power}
                            />
                            <Tooltip
                              contentStyle={{
                                backgroundColor: tooltipBg,
                                borderColor: tooltipBorder,
                                borderRadius: '10px',
                                fontSize: '12px',
                              }}
                              formatter={(val) => [`${val} W`, 'Power']}
                              labelFormatter={(label) => `${label} ${distUnit}`}
                            />
                            <Line
                              type="monotone"
                              dataKey="power"
                              stroke="#38BDF8"
                              strokeWidth={2}
                              dot={false}
                              isAnimationActive={false}
                            />
                          </LineChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  )}

                  {/* Cadence Chart */}
                  {canDisplayBiometrics && hasCadenceStream && (
                    <div>
                      <div className="text-xs font-semibold text-[#334155] dark:text-[#CBD5E1] mb-2">
                        Cadence ({cadenceUnit})
                      </div>
                      <div
                        className="h-44 w-full touch-pan-y select-none"
                        onTouchStart={handleChartTouch}
                        onTouchMove={handleChartTouch}
                      >
                        <ResponsiveContainer width="100%" height="100%">
                          <LineChart
                            data={chartSeries}
                            syncId="trailmesh-activity"
                            onMouseMove={handleChartMouseMove}
                            onMouseLeave={handleChartMouseLeave}
                          >
                            <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} vertical={false} />
                            <XAxis
                              dataKey="distanceDisplay"
                              tick={{ fontSize: 11, fill: axisTick }}
                              tickFormatter={(v) => `${v}${distUnit}`}
                              minTickGap={28}
                            />
                            <YAxis
                              tick={{ fontSize: 11, fill: axisTick }}
                              width={46}
                              domain={domains.cadence}
                            />
                            <Tooltip
                              contentStyle={{
                                backgroundColor: tooltipBg,
                                borderColor: tooltipBorder,
                                borderRadius: '10px',
                                fontSize: '12px',
                              }}
                              formatter={(val) => [`${val} ${cadenceUnit}`, 'Cadence']}
                              labelFormatter={(label) => `${label} ${distUnit}`}
                            />
                            <Line
                              type="monotone"
                              dataKey="cadence"
                              stroke="#A78BFA"
                              strokeWidth={2}
                              dot={false}
                              isAnimationActive={false}
                            />
                          </LineChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  )}
                </div>
              </section>

              {isOwner && <ActivityZonesPanel entry={record.entry} points={rawPoints} />}
            </>
          )}
        </div>
      )}

      {/* TAB 3: SPLITS */}
      {activeTab === 'splits' && (
        <section className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] overflow-hidden">
          <div className="px-5 py-4 border-b border-[#E2E8F0] dark:border-[#25313D] flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                {unit === 'metric' ? 'Kilometre Splits' : 'Mile Splits'}
              </h2>
              <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                Interpolated at exact {unit === 'metric' ? '1.00 km' : '1.00 mi'} boundaries using moving time so pace and split duration match accurately.
              </p>
            </div>
          </div>

          {entry.editedTotals && (
            <div className="mx-5 mt-4 flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200">
              <Info className="h-4 w-4 text-amber-500 mt-0.5 shrink-0" aria-hidden="true" />
              <span>
                Headline totals were manually edited. The splits below reflect your untouched original recorded GPS timestamps.
              </span>
            </div>
          )}

          {splits.length === 0 ? (
            <p className="p-6 text-sm text-[#64748B] dark:text-[#94A3B8]">
              {privateDataLocked
                ? 'Unlock your Personal Data Vault to inspect per-split telemetry.'
                : 'Splits require recorded GPS timestamps and are unavailable for manual metric-only entries.'}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-[#E2E8F0] dark:border-[#25313D] text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
                    <th className="py-3 px-4">{unit === 'metric' ? 'Km' : 'Mi'}</th>
                    <th className="py-3 px-4 text-right">{paceMode ? 'Pace' : 'Speed'}</th>
                    <th className="py-3 px-4 text-right">Moving Time</th>
                    {anySplitHasPauses && (
                      <th className="py-3 px-4 text-right">Elapsed</th>
                    )}
                    <th className="py-3 px-4 text-right">Elev Δ</th>
                    {canDisplayBiometrics && hasHrStream && (
                      <th className="py-3 px-4 text-right">Avg HR</th>
                    )}
                    {canDisplayBiometrics && hasPowerStream && (
                      <th className="py-3 px-4 text-right">Power</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0] dark:divide-[#25313D] tabular-nums">
                  {splits.map((s) => {
                    const netEle = s.elevationGainMetres - s.elevationLossMetres;
                    return (
                      <tr
                        key={s.splitNumber}
                        className="hover:bg-[#F8FAFC] dark:hover:bg-[#19232E]"
                      >
                        <td className="py-2.5 px-4 font-semibold whitespace-nowrap">
                          {s.splitNumber}
                          {s.isPartial && (
                            <span className="ml-1.5 text-[11px] font-normal text-[#64748B] dark:text-[#94A3B8]">
                              ({formatDistance(s.distanceMetres, unit)})
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          {formatPaceOrSpeed(s.avgSpeedMps, entry.activityType, unit)}
                        </td>
                        <td className="py-2.5 px-4 text-right text-[#475569] dark:text-[#94A3B8] whitespace-nowrap">
                          {formatDurationClock(s.movingTimeSec)}
                        </td>
                        {anySplitHasPauses && (
                          <td className="py-2.5 px-4 text-right text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap">
                            {s.hasPauses ? formatDurationClock(s.elapsedTimeSec) : '—'}
                          </td>
                        )}
                        <td
                          className={`py-2.5 px-4 text-right whitespace-nowrap ${
                            netEle > 0
                              ? 'text-[#D94E1F] dark:text-[#FF8559]'
                              : netEle < 0
                                ? 'text-[#0F766E] dark:text-[#2DD4BF]'
                                : 'text-[#64748B]'
                          }`}
                        >
                          {netEle > 0 ? '+' : netEle < 0 ? '-' : ''}
                          {formatElevation(Math.abs(netEle), unit)}
                        </td>
                        {canDisplayBiometrics && hasHrStream && (
                          <td className="py-2.5 px-4 text-right text-[#475569] dark:text-[#94A3B8] whitespace-nowrap">
                            {s.avgHeartRateBpm ? `${s.avgHeartRateBpm} bpm` : '—'}
                          </td>
                        )}
                        {canDisplayBiometrics && hasPowerStream && (
                          <td className="py-2.5 px-4 text-right text-[#475569] dark:text-[#94A3B8] whitespace-nowrap">
                            {s.avgPowerWatts ? `${s.avgPowerWatts} W` : '—'}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* TAB 4: PRIVACY (Granular Controls + "Preview as Another Athlete" + Collapsed Inspector) */}
      {activeTab === 'privacy' && (
        <div className="space-y-6">
          {/* Granular Per-Activity Sharing Controls (Owner Only) */}
          {isOwner && (
            <section className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 sm:p-6 space-y-4">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-[#2DD4BF]" aria-hidden="true" />
                <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                  Sharing &amp; Privacy Controls
                </h2>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-4 space-y-2">
                  <label
                    htmlFor="privacy-tab-visibility"
                    className="block text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]"
                  >
                    Who can see this activity
                  </label>
                  <select
                    id="privacy-tab-visibility"
                    value={entry.visibility}
                    onChange={(ev) =>
                      void handleVisibilityChange(ev.target.value as ActivityVisibility)
                    }
                    className="w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] px-3 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9] focus:border-[#FF6B35] focus:outline-none cursor-pointer"
                  >
                    {ALL_VISIBILITIES.map((v) => (
                      <option key={v} value={v}>
                        {getVisibilityLabel(v)}
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                    Private activities stay strictly on this device and never appear in Explore or Community feeds.
                  </p>
                </div>

                <label className="flex items-start justify-between gap-3 rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-4 cursor-pointer">
                  <div>
                    <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                      Hide biometric data
                    </div>
                    <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1 leading-relaxed">
                      {isShared
                        ? 'Omit heart rate, power, and cadence from shared views while keeping them in your private vault.'
                        : isNetwork
                          ? 'Hidden by default when you share. You can choose to include them in the step where you confirm.'
                          : 'Hidden by default when you share this activity. You can change it here afterwards.'}
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    data-testid="toggle-hide-biometrics"
                    checked={!isShared || Boolean(entry.hideBiometrics)}
                    disabled={!isShared}
                    onChange={(ev) =>
                      void handleTogglePrivacyField('hideBiometrics', ev.target.checked)
                    }
                    className="mt-0.5 h-4 w-4 rounded accent-[#2DD4BF] shrink-0"
                  />
                </label>

                <label className="flex items-start justify-between gap-3 rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-4 cursor-pointer">
                  <div>
                    <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                      Hide map completely (totals only)
                    </div>
                    <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1 leading-relaxed">
                      Share distance, time, and climb without showing any map preview or route geometry.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    data-testid="toggle-hide-map"
                    checked={Boolean(entry.hideMap)}
                    onChange={(ev) => void handleTogglePrivacyField('hideMap', ev.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded accent-[#2DD4BF] shrink-0"
                  />
                </label>
              </div>
            </section>
          )}

          {/* Side-by-Side: "Preview as Another Athlete" vs "Your Private Fitness Data" */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Live Preview: What others can see */}
            <section
              data-testid="preview-other-athlete"
              className="lg:col-span-7 rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 sm:p-6 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Eye className="h-4 w-4 text-[#FF6B35]" aria-hidden="true" />
                  <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    Preview as Another Athlete
                  </h2>
                </div>
                <span className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
                  What others can see
                </span>
              </div>

              {entry.visibility === 'private' ? (
                <div className="rounded-xl border border-[#2DD4BF]/35 bg-[#2DD4BF]/8 p-5 space-y-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#0F766E] dark:text-[#2DD4BF]">
                    <Lock className="h-4 w-4" aria-hidden="true" />
                    Only you can see this activity
                  </div>
                  <p className="text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                    This activity is marked <strong>Private</strong> and stored locally on your device. Other athletes cannot see its title, totals, metrics, or route in Community, Following, or Explore.
                  </p>
                </div>
              ) : (
                <div className="rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-4 space-y-3.5">
                  <div className="flex items-center justify-between gap-2 text-xs text-[#64748B] dark:text-[#94A3B8]">
                    <span className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                      {authorName} · {getActivityTypeLabel(entry.activityType)}
                    </span>
                    <span>Shared with: {getVisibilityLabel(entry.visibility)}</span>
                  </div>

                  <div className="text-base font-bold text-[#0F172A] dark:text-[#F1F5F9]">
                    {entry.title}
                  </div>

                  <div className="grid grid-cols-3 gap-3 py-2 border-y border-[#E2E8F0] dark:border-[#25313D] tabular-nums">
                    <div>
                      <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Distance</div>
                      <div className="text-sm font-bold">
                        {formatDistance(entry.distanceMetres, unit)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                        Moving Time
                      </div>
                      <div className="text-sm font-bold">
                        {formatDuration(entry.movingTimeSec)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Climb</div>
                      <div className="text-sm font-bold">
                        {formatElevation(entry.elevationGainMetres, unit)}
                      </div>
                    </div>
                  </div>

                  {/* Shared Route Preview */}
                  <div>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[#64748B] dark:text-[#94A3B8] mb-1.5">
                      <span>Shared route</span>
                      <span>
                        {entry.hideMap
                          ? 'Hidden — totals only'
                          : isActuallyMasked
                            ? `Privacy Zone Masked (${hiddenPointsCount} pts removed)`
                            : (entry.publicRoutePoints?.length ?? 0) >= 2
                              ? 'Simplified route shown'
                              : 'No GPS route'}
                      </span>
                    </div>
                    <RoutePolylineSvg
                      points={entry.publicRoutePoints}
                      segments={entry.publicRouteSegments}
                      elevationProfile={entry.elevationProfile}
                      hiddenByPrivacy={Boolean(entry.hideMap)}
                      height={116}
                    />
                  </div>

                  {/* Biometrics Shared State */}
                  <div className="text-xs text-[#475569] dark:text-[#94A3B8] flex items-center justify-between gap-2 pt-1">
                    <span>Biometric metrics (HR, power, cadence):</span>
                    <span
                      data-testid="preview-biometrics-status"
                      className={
                        entry.hideBiometrics
                          ? 'font-semibold text-[#0F766E] dark:text-[#2DD4BF]'
                          : 'font-medium text-[#0F172A] dark:text-[#F1F5F9]'
                      }
                    >
                      {entry.hideBiometrics
                        ? 'Hidden from others'
                        : entry.avgHeartRateBpm !== undefined ||
                            entry.avgPowerWatts !== undefined ||
                            entry.avgCadenceRpm !== undefined
                          ? 'Included in shared view'
                          : 'None recorded'}
                    </span>
                  </div>
                </div>
              )}
            </section>

            {/* Your Private Fitness Data */}
            <section className="lg:col-span-5 rounded-2xl border border-[#2DD4BF]/30 bg-white dark:bg-[#141C24] p-5 sm:p-6 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Lock className="h-4 w-4 text-[#2DD4BF]" aria-hidden="true" />
                  <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    Your Private Fitness Data
                  </h2>
                </div>
                <span className="text-xs font-medium text-[#0F766E] dark:text-[#2DD4BF]">
                  On this device only
                </span>
              </div>

              <dl className="text-xs space-y-2.5 text-[#475569] dark:text-[#94A3B8]">
                <div className="flex justify-between gap-2">
                  <dt>Your full GPS route</dt>
                  <dd className="tabular-nums font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    {privateDataLocked
                      ? 'Encrypted (Vault Locked)'
                      : rawPoints.length > 0
                        ? `${rawPoints.length.toLocaleString('en-GB')} GPS points`
                        : 'No raw GPS track'}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt>Privacy Zone masking</dt>
                  <dd className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    {privateDataLocked
                      ? 'Locked'
                      : isActuallyMasked
                        ? `Masked (${hiddenPointsCount} pts stripped)`
                        : activePrivacyZoneCount === 0
                          ? 'No active Privacy Zones'
                          : 'Not triggered by active zones'}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt>Sharing status</dt>
                  <dd className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    {syncStatus.label}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt>Recorded source</dt>
                  <dd className="font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                    {entry.sourceDevice ?? 'Manual Entry'}
                  </dd>
                </div>
              </dl>

              <p className="text-xs text-[#64748B] dark:text-[#94A3B8] leading-relaxed pt-2 border-t border-[#E2E8F0] dark:border-[#25313D]">
                Your raw GPS coordinates and detailed sensor samples remain inside your browser&apos;s local vault and are never sent to a cloud server.
              </p>
            </section>
          </div>

          {/* Collapsed-by-default Advanced Data Inspector */}
          <details
            data-testid="advanced-data-inspector"
            className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] overflow-hidden group"
          >
            <summary className="flex items-center justify-between gap-3 px-5 py-4 cursor-pointer select-none list-none text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9] hover:bg-[#F8FAFC] dark:hover:bg-[#19232E]">
              <span className="inline-flex items-center gap-2">
                <Shield className="h-4 w-4 text-[#64748B] dark:text-[#94A3B8]" aria-hidden="true" />
                Advanced Data Inspector
              </span>
              <ChevronDown
                className="h-4 w-4 text-[#64748B] transition-transform group-open:rotate-180"
                aria-hidden="true"
              />
            </summary>

            <div className="px-5 pb-5 pt-2 border-t border-[#E2E8F0] dark:border-[#25313D] grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <dl className="space-y-2 text-[#475569] dark:text-[#94A3B8]">
                <div className="flex justify-between gap-3">
                  <dt>Action Hash</dt>
                  <dd
                    className="font-mono text-[11px] text-[#0F172A] dark:text-[#F1F5F9] truncate max-w-[220px]"
                    title={meta.originalActionHash}
                  >
                    {meta.originalActionHash}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>Entry Hash</dt>
                  <dd
                    className="font-mono text-[11px] text-[#0F172A] dark:text-[#F1F5F9] truncate max-w-[220px]"
                    title={meta.entryHash}
                  >
                    {meta.entryHash}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>Author Key</dt>
                  <dd
                    className="font-mono text-[11px] text-[#0F172A] dark:text-[#F1F5F9] truncate max-w-[220px]"
                    title={meta.author}
                  >
                    {meta.author}
                  </dd>
                </div>
              </dl>

              <dl className="space-y-2 text-[#475569] dark:text-[#94A3B8]">
                <div className="flex justify-between gap-3">
                  <dt>Shared Route Vertices</dt>
                  <dd className="tabular-nums font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                    {entry.publicRoutePoints?.length ?? 0}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>Source File Format</dt>
                  <dd className="font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                    {privateDataLocked
                      ? 'Locked'
                      : (privateData?.originalFileFormat ?? 'Manual entry')}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>Internal Sync Flag</dt>
                  <dd className="font-mono text-[11px] text-[#0F172A] dark:text-[#F1F5F9]">
                    {entry.syncState}
                  </dd>
                </div>
              </dl>
            </div>
          </details>
        </div>
      )}
    </div>
  );
}
