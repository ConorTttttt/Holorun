/**
 * Turns a parsed activity file into the shareable `ActivityEntry` and the device-local
 * `PrivateActivityData`. Shared by the import dialog and the device-folder import so both
 * apply the same masking and field mapping.
 */
import { computeElevationSparkline, simplifyRouteToPublicPolyline } from './analytics';
import type { ParsedImportActivity } from './importers';
import { maskRouteToSegments } from './privacyZones';
import type {
  ActivityEntry,
  ActivityType,
  ActivityVisibility,
  GPSPoint,
  PrivacyZone,
  PrivateActivityData,
} from './types';

export interface ImportRouteMask {
  publicRoutePoints: Array<[number, number]>;
  publicRouteSegments: Array<Array<[number, number]>>;
  maskedPointCount: number;
  privacyZoneApplied: boolean;
  /** Retained (unmasked) points only: derive public fields such as the sparkline from these. */
  retainedPoints: GPSPoint[];
}

export function maskImportedRoute(
  parsed: ParsedImportActivity | null,
  enabledZones: readonly PrivacyZone[],
  applyZones: boolean,
): ImportRouteMask {
  if (!parsed || parsed.rawGpsTrack.length < 2) {
    return {
      publicRoutePoints: [],
      publicRouteSegments: [],
      maskedPointCount: 0,
      privacyZoneApplied: false,
      retainedPoints: [],
    };
  }
  if (applyZones && enabledZones.length > 0) {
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
}

export interface ImportedActivityFields {
  title: string;
  description: string;
  activityType: ActivityType;
  visibility: ActivityVisibility;
}

export function buildImportedActivity(
  parsed: ParsedImportActivity,
  mask: ImportRouteMask,
  fields: ImportedActivityFields,
  options: {
    /** false: leave the shareable route and elevation fields off the entry altogether. */
    includeSharedRoute: boolean;
  },
): { entry: ActivityEntry; privateData?: PrivateActivityData } {
  const { includeSharedRoute } = options;
  const publicRoutePoints =
    includeSharedRoute && parsed.rawGpsTrack.length >= 2 && mask.publicRoutePoints.length >= 2
      ? mask.publicRoutePoints
      : undefined;
  // Security review L2: the public sparkline comes from retained (masked) points only.
  const elevationProfile =
    includeSharedRoute && mask.retainedPoints.length >= 2
      ? computeElevationSparkline(mask.retainedPoints, 24)
      : undefined;
  const publicRouteSegments =
    publicRoutePoints && mask.publicRouteSegments.length > 0 ? mask.publicRouteSegments : undefined;

  const entry: ActivityEntry = {
    title: fields.title.trim(),
    description: fields.description.trim(),
    activityType: fields.activityType,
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
    visibility: fields.visibility,
    publicRoutePoints,
    publicRouteSegments,
    elevationProfile: elevationProfile && elevationProfile.length >= 2 ? elevationProfile : undefined,
    syncState: fields.visibility === 'private' ? 'local_private' : 'published_dht',
  };

  const privateData: PrivateActivityData | undefined =
    parsed.rawGpsTrack.length > 0
      ? {
          rawGpsTrack: parsed.rawGpsTrack,
          originalFileName: parsed.originalFileName,
          originalFileFormat: parsed.originalFileFormat,
          privacyZoneApplied: mask.maskedPointCount > 0,
          maskedPointCount: mask.maskedPointCount,
        }
      : undefined;

  return { entry, privateData };
}
