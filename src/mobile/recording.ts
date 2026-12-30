/** Turns a phone recording into the same shape as an imported file, so both are saved alike. */
import { calculateElevationGainMetres, calculateTrackDistanceMetres } from '../domain/analytics';
import { summariseImport, type ParsedImportActivity } from '../domain/importers/common';
import type { ActivityType, GPSPoint } from '../domain/types';
import type { RecordedPoint, RecordingStatus } from './native';

export const RECORDING_NAME = 'Recorded with TrailMesh';

/** Splits at every pause, so nothing is measured or drawn across one. */
export function splitSegments(points: readonly RecordedPoint[]): GPSPoint[][] {
  const segments = new Map<number, GPSPoint[]>();
  for (const { segment, ...point } of points) {
    const list = segments.get(segment);
    if (list) list.push(point);
    else segments.set(segment, [point]);
  }
  return [...segments.values()];
}

export interface LiveStats {
  distanceMetres: number;
  elevationGainMetres: number;
}

export function liveStats(segments: readonly GPSPoint[][]): LiveStats {
  return {
    distanceMetres: segments.reduce((sum, s) => sum + calculateTrackDistanceMetres(s), 0),
    elevationGainMetres: calculateElevationGainMetres(segments.flat()),
  };
}

function defaultTitle(startedAt: number, label: string): string {
  const hour = new Date(startedAt).getHours();
  const part = hour < 5 ? 'Night' : hour < 12 ? 'Morning' : hour < 17 ? 'Afternoon' : hour < 21 ? 'Evening' : 'Night';
  return `${part} ${label.toLowerCase()}`;
}

/** Throws an `ImportError` when the recording is too short to have a duration. */
export function recordingToActivity(
  points: readonly RecordedPoint[],
  status: Pick<RecordingStatus, 'startedAt' | 'recordedMs'>,
  activityType: ActivityType,
  typeLabel: string,
): ParsedImportActivity {
  const startedAt = status.startedAt ?? points[0]?.time ?? Date.now();
  return summariseImport({
    segments: splitSegments(points),
    totals: { startedAt, timerSec: status.recordedMs / 1000 },
    title: defaultTitle(startedAt, typeLabel),
    activityType,
    // Shared with the activity, so it does not name the phone's make or model.
    sourceDevice: 'TrailMesh phone app',
    originalFileName: RECORDING_NAME,
    originalFileFormat: 'Recorded',
  });
}
