/**
 * Publication sanitiser (owner: Agent 4; docs/SECURITY_MODEL.md §Publication).
 *
 * Pure function that turns a domain `ActivityEntry` (+ optional local raw track and the
 * CURRENT privacy zones) into exactly the fields the zome's `ActivitySummary` accepts.
 * Sensitive fields are REMOVED, not hidden. Use it for every create/update — public AND
 * private — so the same limits and masking apply, and call it again whenever zones or
 * sharing switches change: masking is re-derived from the zones passed on every call.
 *
 * The output is camelCase (domain-shaped); `src/holochain/` maps it to the snake_case wire
 * format 1:1 (`startedAt` ms → `started_at` µs).
 */
import { computeElevationSparkline } from '../domain/analytics';
import {
  maskPublicSegments,
  maskRouteToSegments,
  ROUTE_MAX_POINTS_TOTAL,
  ROUTE_MAX_SEGMENTS,
  type SegmentMaskResult,
} from '../domain/privacyZones';
import type { ActivityEntry, ActivityType, GPSPoint, PrivacyZone } from '../domain/types';

/** Mirrors `dnas/.../trailmesh_integrity/src/types.rs` limits. */
export const PUBLICATION_LIMITS = {
  maxTitleBytes: 120,
  maxDescriptionBytes: 2_000,
  maxSourceDeviceBytes: 80,
  maxRouteSegments: ROUTE_MAX_SEGMENTS,
  maxRoutePointsTotal: ROUTE_MAX_POINTS_TOTAL,
  minPointsPerSegment: 2,
  maxElevationSamples: 128,
  maxDistanceMetres: 2_000_000,
  maxDurationSec: 60 * 60 * 24 * 14,
  maxElevationMetres: 100_000,
  maxSpeedMps: 200,
  maxHeartRateBpm: 260,
  maxPowerWatts: 3_000,
  maxCadenceRpm: 300,
} as const;

/** Number of elevation samples derived for the public sparkline (≤ maxElevationSamples). */
export const PUBLIC_ELEVATION_SAMPLES = 48;

const ACTIVITY_TYPES: readonly ActivityType[] = [
  'running',
  'road_cycling',
  'mountain_biking',
  'gravel_cycling',
  'walking',
  'hiking',
  'swimming',
  'indoor_cycling',
  'other',
];

export interface PublicRouteDto {
  segments: Array<Array<[number, number]>>;
}

/** Exactly the zome `ActivitySummary` fields (camelCase; `Option<T>` → `T | null`). */
export interface SanitisedSummary {
  title: string;
  description: string;
  activityType: ActivityType;
  /** Milliseconds since the Unix epoch (wire: microseconds). */
  startedAt: number;
  distanceMetres: number;
  movingTimeSec: number;
  elapsedTimeSec: number;
  elevationGainMetres: number;
  avgSpeedMps: number;
  maxSpeedMps: number;
  avgHeartRateBpm: number | null;
  avgPowerWatts: number | null;
  avgCadenceRpm: number | null;
  route: PublicRouteDto | null;
  elevationProfile: number[];
  sourceDevice: string | null;
  editedTotals: boolean;
  hideBiometrics: boolean;
  hideMap: boolean;
}

export type RouteSource = 'raw_track' | 'existing_route' | 'none' | 'hidden';

export interface PublicationReport {
  /** Raw (or previously public) points removed by privacy zones. */
  maskedPointCount: number;
  /** Route fragments dropped (zone-edge slivers, single points, over the segment limit). */
  segmentsRemoved: number;
  /** Entry fields that were present but are NOT in the output (removed, not hidden). */
  strippedFields: string[];
  /** Text fields shortened to the byte limits. */
  truncatedFields: string[];
  privacyZoneApplied: boolean;
  routeSource: RouteSource;
  /** Number of enabled zones that were applied. */
  zonesConsidered: number;
}

export interface PublicationOptions {
  /** Local raw track from the vault (preferred source for route + elevation profile). */
  rawTrack?: readonly GPSPoint[];
  /** CURRENT privacy zones (pass all; disabled ones are ignored). Required. */
  zones: readonly PrivacyZone[];
}

export class PublicationSanitiserError extends Error {
  readonly code = 'INVALID_INPUT' as const;
  readonly field: string;
  constructor(field: string, reason: string) {
    // Field name and reason only — never the value.
    super(`Activity summary field "${field}" is invalid: ${reason}.`);
    this.name = 'PublicationSanitiserError';
    this.field = field;
  }
}

/** Fields of `ActivityEntry` that map into the summary (everything else is stripped). */
const SUMMARY_SOURCE_FIELDS = new Set<string>([
  'title',
  'description',
  'activityType',
  'startedAt',
  'distanceMetres',
  'movingTimeSec',
  'elapsedTimeSec',
  'elevationGainMetres',
  'avgSpeedMps',
  'maxSpeedMps',
  'avgHeartRateBpm',
  'avgPowerWatts',
  'avgCadenceRpm',
  'publicRouteSegments',
  'publicRoutePoints',
  'elevationProfile',
  'sourceDevice',
  'editedTotals',
  'hideBiometrics',
  'hideMap',
]);

function truncateUtf8(value: string, maxBytes: number): { text: string; truncated: boolean } {
  const enc = new TextEncoder();
  if (enc.encode(value).length <= maxBytes) return { text: value, truncated: false };
  let out = '';
  let used = 0;
  for (const ch of value) {
    const n = enc.encode(ch).length;
    if (used + n > maxBytes) break;
    out += ch;
    used += n;
  }
  return { text: out, truncated: true };
}

function requireNumber(field: string, value: unknown, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new PublicationSanitiserError(field, 'must be a finite number');
  }
  if (value < 0) throw new PublicationSanitiserError(field, 'must not be negative');
  if (value > max) throw new PublicationSanitiserError(field, 'exceeds the allowed maximum');
  return value;
}

function optionalNumber(field: string, value: unknown, max: number): number | null {
  if (value === undefined || value === null) return null;
  return requireNumber(field, value, max);
}

function cleanText(field: string, value: unknown, maxBytes: number, truncated: string[]): string {
  if (typeof value !== 'string') throw new PublicationSanitiserError(field, 'must be text');
  // Strip control characters except tab/newline.
  // eslint-disable-next-line no-control-regex
  const stripped = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  const { text, truncated: t } = truncateUtf8(stripped, maxBytes);
  if (t) truncated.push(field);
  return text;
}

function existingSegments(entry: ActivityEntry): Array<Array<[number, number]>> | null {
  if (Array.isArray(entry.publicRouteSegments) && entry.publicRouteSegments.length > 0) {
    return entry.publicRouteSegments;
  }
  if (Array.isArray(entry.publicRoutePoints) && entry.publicRoutePoints.length > 0) {
    return [entry.publicRoutePoints];
  }
  return null;
}

function sanitiseElevationList(values: readonly unknown[]): number[] {
  const finite = values.filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= PUBLICATION_LIMITS.maxElevationMetres,
  );
  const max = PUBLICATION_LIMITS.maxElevationSamples;
  let sampled = finite;
  if (finite.length > max) {
    sampled = [];
    const step = (finite.length - 1) / (max - 1);
    for (let i = 0; i < max; i += 1) sampled.push(finite[Math.min(finite.length - 1, Math.round(i * step))]);
  }
  return sampled.map((v) => Math.round(v));
}

/**
 * Builds the sanitised summary + a report of what was removed.
 *
 * Route source precedence: `rawTrack` (re-masked with current zones) → the entry's existing
 * public segments (re-masked with current zones) → none.
 *
 * Elevation profile: derived ONLY from retained (unmasked) raw points. Without a raw track,
 * an existing profile is kept only if the current zones removed nothing from the existing
 * route; otherwise it is omitted, because its samples cannot be attributed to positions and
 * could describe the masked section.
 */
export function buildPublicationPayload(
  entry: ActivityEntry,
  opts: PublicationOptions,
): { summary: SanitisedSummary; report: PublicationReport } {
  if (!opts || !Array.isArray(opts.zones)) {
    // Fail closed: callers must always pass the current zones (possibly []).
    throw new PublicationSanitiserError('zones', 'current privacy zones are required');
  }
  const zones = opts.zones;
  const zonesConsidered = zones.filter((z) => z.enabled).length;
  const truncatedFields: string[] = [];
  const strippedFields: string[] = [];

  for (const key of Object.keys(entry)) {
    const value = (entry as unknown as Record<string, unknown>)[key];
    if (value === undefined) continue;
    if (!SUMMARY_SOURCE_FIELDS.has(key)) strippedFields.push(key);
  }

  if (!ACTIVITY_TYPES.includes(entry.activityType)) {
    throw new PublicationSanitiserError('activityType', 'unknown activity type');
  }
  if (typeof entry.startedAt !== 'number' || !Number.isFinite(entry.startedAt)) {
    throw new PublicationSanitiserError('startedAt', 'must be a finite timestamp');
  }

  const L = PUBLICATION_LIMITS;
  const hideMap = entry.hideMap === true;
  // Public: hidden unless sharing was explicitly chosen (`false`). Otherwise the summary is
  // owner-only, so the owner's numbers are kept unless hiding was explicitly requested.
  const hideBiometrics =
    entry.visibility === 'public' ? entry.hideBiometrics !== false : entry.hideBiometrics === true;

  let avgHeartRateBpm = optionalNumber('avgHeartRateBpm', entry.avgHeartRateBpm, L.maxHeartRateBpm);
  let avgPowerWatts = optionalNumber('avgPowerWatts', entry.avgPowerWatts, L.maxPowerWatts);
  let avgCadenceRpm = optionalNumber('avgCadenceRpm', entry.avgCadenceRpm, L.maxCadenceRpm);
  if (hideBiometrics) {
    if (avgHeartRateBpm !== null) strippedFields.push('avgHeartRateBpm');
    if (avgPowerWatts !== null) strippedFields.push('avgPowerWatts');
    if (avgCadenceRpm !== null) strippedFields.push('avgCadenceRpm');
    avgHeartRateBpm = null;
    avgPowerWatts = null;
    avgCadenceRpm = null;
  }

  let route: PublicRouteDto | null = null;
  let elevationProfile: number[] = [];
  let routeSource: RouteSource = 'none';
  let maskedPointCount = 0;
  let segmentsRemoved = 0;
  let privacyZoneApplied = false;

  const existing = existingSegments(entry);
  const hasRaw = Array.isArray(opts.rawTrack) && opts.rawTrack.length >= 2;

  if (hideMap) {
    routeSource = 'hidden';
    if (existing || hasRaw) strippedFields.push('route');
    if ((entry.elevationProfile?.length ?? 0) > 0 || hasRaw) strippedFields.push('elevationProfile');
  } else if (hasRaw) {
    const masked: SegmentMaskResult = maskRouteToSegments(opts.rawTrack as readonly GPSPoint[], zones);
    routeSource = 'raw_track';
    maskedPointCount = masked.maskedPointCount;
    segmentsRemoved = masked.segmentsRemoved;
    privacyZoneApplied = masked.privacyZoneApplied;
    route = masked.segments.length > 0 ? { segments: masked.segments } : null;
    elevationProfile = sanitiseElevationList(
      computeElevationSparkline(masked.retainedPoints, PUBLIC_ELEVATION_SAMPLES),
    );
    // Any profile already on the entry is replaced by one derived from retained points.
  } else if (existing) {
    const masked = maskPublicSegments(existing, zones);
    routeSource = 'existing_route';
    maskedPointCount = masked.maskedPointCount;
    segmentsRemoved = masked.segmentsRemoved;
    privacyZoneApplied = masked.privacyZoneApplied;
    route = masked.segments.length > 0 ? { segments: masked.segments } : null;
    const profile = Array.isArray(entry.elevationProfile) ? entry.elevationProfile : [];
    if (profile.length > 0) {
      if (privacyZoneApplied) {
        strippedFields.push('elevationProfile');
      } else {
        elevationProfile = sanitiseElevationList(profile);
      }
    }
  } else if (Array.isArray(entry.elevationProfile) && entry.elevationProfile.length > 0) {
    // No route at all (manual entry): a bare elevation profile reveals no position.
    elevationProfile = sanitiseElevationList(entry.elevationProfile);
  }

  if (route === null && !hideMap && routeSource !== 'none' && !strippedFields.includes('route')) {
    // Every point was masked or dropped.
    strippedFields.push('route');
  }

  const sourceDevice =
    entry.sourceDevice === undefined || entry.sourceDevice === null || entry.sourceDevice.trim() === ''
      ? null
      : cleanText('sourceDevice', entry.sourceDevice, L.maxSourceDeviceBytes, truncatedFields);

  const title = cleanText('title', entry.title, L.maxTitleBytes, truncatedFields);
  if (title.trim() === '') throw new PublicationSanitiserError('title', 'must not be empty');

  const summary: SanitisedSummary = {
    title,
    description: cleanText('description', entry.description ?? '', L.maxDescriptionBytes, truncatedFields),
    activityType: entry.activityType,
    startedAt: Math.floor(entry.startedAt),
    distanceMetres: requireNumber('distanceMetres', entry.distanceMetres, L.maxDistanceMetres),
    movingTimeSec: requireNumber('movingTimeSec', entry.movingTimeSec, L.maxDurationSec),
    elapsedTimeSec: requireNumber('elapsedTimeSec', entry.elapsedTimeSec, L.maxDurationSec),
    elevationGainMetres: requireNumber('elevationGainMetres', entry.elevationGainMetres, L.maxElevationMetres),
    avgSpeedMps: requireNumber('avgSpeedMps', entry.avgSpeedMps, L.maxSpeedMps),
    maxSpeedMps: requireNumber('maxSpeedMps', entry.maxSpeedMps, L.maxSpeedMps),
    avgHeartRateBpm,
    avgPowerWatts,
    avgCadenceRpm,
    route,
    elevationProfile,
    sourceDevice,
    editedTotals: entry.editedTotals === true,
    hideBiometrics,
    hideMap,
  };

  return {
    summary,
    report: {
      maskedPointCount,
      segmentsRemoved,
      strippedFields: Array.from(new Set(strippedFields)),
      truncatedFields,
      privacyZoneApplied,
      routeSource,
      zonesConsidered,
    },
  };
}
