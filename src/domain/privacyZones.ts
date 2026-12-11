import { haversineDistanceMetres, simplifyRouteToPublicPolyline } from './analytics';
import type { GPSPoint, PrivacyZone } from './types';

const METRES_PER_DEG_LAT = 111_320;

function metresPerDegLng(lat: number): number {
  return Math.max(20_000, METRES_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180));
}

/**
 * Computes a randomised offset centre shifted in a random bearing by 20%–55%
 * of the privacy zone radius so the true location is never the geometric centre
 * of the cropped route.
 */
export function computeRandomisedMaskedCenter(
  trueLat: number,
  trueLng: number,
  radiusMetres: number,
  rand: () => number = Math.random,
): { maskedCenterLat: number; maskedCenterLng: number } {
  const clampedRadius = Math.max(200, Math.min(2000, radiusMetres));
  const bearing = rand() * Math.PI * 2;
  const shiftFraction = 0.2 + rand() * 0.35; // 20% to 55% of radius
  const shiftMetres = clampedRadius * shiftFraction;

  const dLat = (Math.sin(bearing) * shiftMetres) / METRES_PER_DEG_LAT;
  const dLng = (Math.cos(bearing) * shiftMetres) / metresPerDegLng(trueLat);

  return {
    maskedCenterLat: Number((trueLat + dLat).toFixed(6)),
    maskedCenterLng: Number((trueLng + dLng).toFixed(6)),
  };
}

export function createPrivacyZone(params: {
  id?: string;
  label: string;
  trueLat: number;
  trueLng: number;
  radiusMetres: number;
  enabled?: boolean;
  rand?: () => number;
}): PrivacyZone {
  const radiusMetres = Math.round(Math.max(200, Math.min(2000, params.radiusMetres)));
  const { maskedCenterLat, maskedCenterLng } = computeRandomisedMaskedCenter(
    params.trueLat,
    params.trueLng,
    radiusMetres,
    params.rand,
  );

  return {
    id: params.id ?? `pz_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    label: params.label.trim() || 'Privacy Zone',
    trueLat: Number(params.trueLat.toFixed(6)),
    trueLng: Number(params.trueLng.toFixed(6)),
    maskedCenterLat,
    maskedCenterLng,
    radiusMetres,
    enabled: params.enabled ?? true,
    createdAt: Date.now(),
  };
}

export function rerandomisePrivacyZone(
  zone: PrivacyZone,
  rand: () => number = Math.random,
): PrivacyZone {
  const { maskedCenterLat, maskedCenterLng } = computeRandomisedMaskedCenter(
    zone.trueLat,
    zone.trueLng,
    zone.radiusMetres,
    rand,
  );
  return {
    ...zone,
    maskedCenterLat,
    maskedCenterLng,
  };
}

export function isPointInsidePrivacyZone(
  lat: number,
  lng: number,
  zone: PrivacyZone,
): boolean {
  if (!zone.enabled) return false;
  const dist = haversineDistanceMetres(lat, lng, zone.maskedCenterLat, zone.maskedCenterLng);
  return dist <= zone.radiusMetres;
}

export interface PrivacyMaskResult {
  publicRoutePoints: Array<[number, number]>;
  maskedPointCount: number;
  privacyZoneApplied: boolean;
}

/**
 * Strips all GPS points falling inside any enabled PrivacyZone circle
 * (using its randomised masked centre) before simplifying into `publicRoutePoints`.
 * Never mutates `rawTrack`.
 */
export function applyPrivacyZones(
  rawTrack: readonly GPSPoint[],
  zones: readonly PrivacyZone[],
  maxPoints = 96,
): PrivacyMaskResult {
  if (rawTrack.length === 0) {
    return { publicRoutePoints: [], maskedPointCount: 0, privacyZoneApplied: false };
  }

  const activeZones = zones.filter((z) => z.enabled);
  if (activeZones.length === 0) {
    return {
      publicRoutePoints: simplifyRouteToPublicPolyline(rawTrack, maxPoints, false),
      maskedPointCount: 0,
      privacyZoneApplied: false,
    };
  }

  const remaining: GPSPoint[] = [];
  let maskedPointCount = 0;

  for (const pt of rawTrack) {
    const inside = activeZones.some((zone) => isPointInsidePrivacyZone(pt.lat, pt.lng, zone));
    if (inside) {
      maskedPointCount += 1;
    } else {
      remaining.push(pt);
    }
  }

  const publicRoutePoints = simplifyRouteToPublicPolyline(remaining, maxPoints, false);

  return {
    publicRoutePoints,
    maskedPointCount,
    privacyZoneApplied: maskedPointCount > 0,
  };
}

/**
 * Generates a closed GeoJSON ring of [lng, lat] coordinates representing a circle on Earth.
 */
export function generateCirclePolygonCoords(
  centerLat: number,
  centerLng: number,
  radiusMetres: number,
  segments = 48,
): Array<[number, number]> {
  const mPerDegLng = metresPerDegLng(centerLat);
  const ring: Array<[number, number]> = [];
  for (let i = 0; i <= segments; i += 1) {
    const angle = (i / segments) * Math.PI * 2;
    const lat = centerLat + (Math.sin(angle) * radiusMetres) / METRES_PER_DEG_LAT;
    const lng = centerLng + (Math.cos(angle) * radiusMetres) / mPerDegLng;
    ring.push([Number(lng.toFixed(6)), Number(lat.toFixed(6))]);
  }
  return ring;
}
