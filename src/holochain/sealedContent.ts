/**
 * What goes inside a sealed record (docs/PRIVATE_SHARING.md): UTF-8 JSON of an already
 * sanitised activity summary or a profile.
 *
 * Reading is strict. No peer can validate encrypted content, so everything a follower opens is
 * untrusted: it is rebuilt field by field with the same bounds as the trailmesh integrity zome,
 * and anything outside them makes the whole record unreadable (`null`).
 */
import { ALL_ACTIVITY_TYPES } from '../domain/types';
import { LIMITS, type WireActivitySummary, type WireActivityType, type WireAthleteProfile } from './contract';

const VERSION = 1;
/** Same values as `types.rs` in the trailmesh integrity zome (checked by a unit test). */
export const SEALED_BOUNDS = {
  MAX_TITLE_BYTES: 120,
  MAX_DESCRIPTION_BYTES: 2_000,
  MAX_SOURCE_DEVICE_BYTES: 80,
  MAX_DISPLAY_NAME_BYTES: 64,
  MAX_BIO_BYTES: 500,
  MAX_LOCATION_BYTES: 80,
  MAX_AVATAR_URL_BYTES: 512,
} as const;
const MAX_DISTANCE_METRES = 2_000_000;
const MAX_DURATION_SEC = 14 * 24 * 60 * 60;
const MAX_ELEVATION_METRES = 100_000;
const MAX_SPEED_MPS = 200;

type Json = Record<string, unknown>;

const encoder = new TextEncoder();
const sports = new Set<unknown>(ALL_ACTIVITY_TYPES);

export type SealedContent =
  | { type: 'activity'; summary: WireActivitySummary }
  | { type: 'profile'; profile: WireAthleteProfile };

export function encodeSealedContent(content: SealedContent): Uint8Array {
  return encoder.encode(JSON.stringify({ version: VERSION, ...content }));
}

class Invalid extends Error {}

function text(v: unknown, maxBytes: number, { required = false, multiline = false } = {}): string {
  if (typeof v !== 'string' || encoder.encode(v).length > maxBytes) throw new Invalid();
  if (required && !v.trim()) throw new Invalid();
  if (!multiline && /[\r\n]/.test(v)) throw new Invalid();
  return v;
}
function num(v: unknown, max: number, min = 0): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Invalid();
  return v;
}
function bool(v: unknown): boolean {
  if (typeof v !== 'boolean') throw new Invalid();
  return v;
}
function list(v: unknown, max: number): unknown[] {
  if (!Array.isArray(v) || v.length > max) throw new Invalid();
  return v;
}
function sport(v: unknown): WireActivityType {
  if (!sports.has(v)) throw new Invalid();
  return v as WireActivityType;
}
const orNull = <T>(v: unknown, read: (x: unknown) => T): T | null => (v === null ? null : read(v));

function object(v: unknown): Json {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Invalid();
  return v as Json;
}

function open(bytes: Uint8Array, type: SealedContent['type']): Json {
  const json = object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  if (json.version !== VERSION || json.type !== type) throw new Invalid();
  return json;
}

function orUnreadable<T>(read: () => T): T | null {
  try {
    return read();
  } catch {
    return null; // Never surface or log content that failed the checks.
  }
}

function readRoute(v: unknown): WireActivitySummary['route'] {
  if (v === null) return null;
  let total = 0;
  const segments = list(object(v).segments, LIMITS.routeMaxSegments).map((seg) => {
    const points = list(seg, LIMITS.routeMaxPointsTotal).map((p): [number, number] => {
      const pair = list(p, 2);
      return [num(pair[0], 180, -180), num(pair[1], 90, -90)];
    });
    total += points.length;
    if (points.length < 2 || total > LIMITS.routeMaxPointsTotal) throw new Invalid();
    return points;
  });
  return { segments };
}

export function decodeSealedActivity(bytes: Uint8Array): WireActivitySummary | null {
  return orUnreadable(() => {
    const s = object(open(bytes, 'activity').summary);
    const hideMap = bool(s.hide_map);
    const hideBiometrics = bool(s.hide_biometrics);
    const biometric = (v: unknown, max: number) => (hideBiometrics ? null : orNull(v, (x) => num(x, max)));
    return {
      title: text(s.title, SEALED_BOUNDS.MAX_TITLE_BYTES, { required: true }),
      description: text(s.description, SEALED_BOUNDS.MAX_DESCRIPTION_BYTES, { multiline: true }),
      activity_type: sport(s.activity_type),
      started_at: num(s.started_at, Number.MAX_SAFE_INTEGER),
      distance_metres: num(s.distance_metres, MAX_DISTANCE_METRES),
      moving_time_sec: num(s.moving_time_sec, MAX_DURATION_SEC),
      elapsed_time_sec: num(s.elapsed_time_sec, MAX_DURATION_SEC),
      elevation_gain_metres: num(s.elevation_gain_metres, MAX_ELEVATION_METRES),
      avg_speed_mps: num(s.avg_speed_mps, MAX_SPEED_MPS),
      max_speed_mps: num(s.max_speed_mps, MAX_SPEED_MPS),
      avg_heart_rate_bpm: biometric(s.avg_heart_rate_bpm, 260),
      avg_power_watts: biometric(s.avg_power_watts, 3_000),
      avg_cadence_rpm: biometric(s.avg_cadence_rpm, 300),
      route: hideMap ? null : readRoute(s.route),
      elevation_profile: list(s.elevation_profile, LIMITS.elevationMaxSamples).map((e) =>
        num(e, MAX_ELEVATION_METRES, -MAX_ELEVATION_METRES),
      ),
      source_device: orNull(s.source_device, (v) => text(v, SEALED_BOUNDS.MAX_SOURCE_DEVICE_BYTES)),
      edited_totals: bool(s.edited_totals),
      hide_biometrics: hideBiometrics,
      hide_map: hideMap,
    };
  });
}

export function decodeSealedProfile(bytes: Uint8Array): WireAthleteProfile | null {
  return orUnreadable(() => {
    const p = object(open(bytes, 'profile').profile);
    return {
      display_name: text(p.display_name, SEALED_BOUNDS.MAX_DISPLAY_NAME_BYTES, { required: true }),
      bio: text(p.bio, SEALED_BOUNDS.MAX_BIO_BYTES, { multiline: true }),
      location: orNull(p.location, (v) => text(v, SEALED_BOUNDS.MAX_LOCATION_BYTES)),
      avatar_url: orNull(p.avatar_url, (v) => {
        const url = text(v, SEALED_BOUNDS.MAX_AVATAR_URL_BYTES);
        if (!/^https:\/\/[^\s\p{Cc}]+$/u.test(url)) throw new Invalid();
        return url;
      }),
      favourite_sports: [...new Set(list(p.favourite_sports, ALL_ACTIVITY_TYPES.length).map(sport))],
    };
  });
}
