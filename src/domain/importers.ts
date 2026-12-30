import { ImportError, type ParsedImportActivity, cadenceIsInSteps, defined } from './importers/common';
import { parseFitArrayBuffer } from './importers/fit';
import { parseGpxString } from './importers/gpx';
import { parseTcxString } from './importers/tcx';
import type {
  ActivityEntry,
  DemoHubMetadata,
  GPSPoint,
  HolochainRecord,
  PrivateActivityData,
} from './types';

export type { DetectedSensorStreams, ParsedImportActivity } from './importers/common';
export { parseFitArrayBuffer, parseGpxString, parseTcxString };

/** About a day and a half of per-second GPX/TCX with sensors; FIT is far smaller. */
export const MAX_IMPORT_FILE_BYTES = 50 * 1024 * 1024;

/**
 * Parses a `.gpx`, `.fit` or `.tcx` file entirely on this device. Every error message is plain
 * text for the user and never contains data from the file.
 */
export async function parseActivityFile(file: File): Promise<ParsedImportActivity> {
  const extension = file.name.toLowerCase().match(/\.(gpx|fit|tcx)$/)?.[1];
  if (!extension) {
    throw new ImportError('Unsupported file format. Please select a .gpx, .fit or .tcx activity file.');
  }
  if (file.size > MAX_IMPORT_FILE_BYTES) {
    throw new ImportError('This file is too large to import. The limit is 50 MB.');
  }
  try {
    if (extension === 'fit') return parseFitArrayBuffer(await file.arrayBuffer(), file.name);
    const text = await file.text();
    return extension === 'tcx' ? parseTcxString(text, file.name) : parseGpxString(text, file.name);
  } catch (err) {
    if (err instanceof ImportError) throw err;
    throw new ImportError('This activity file could not be read.');
  }
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Generates a valid GPX 1.1 file from a stored TrailMesh activity and its raw track.
 */
export function exportActivityToGpx(
  record: HolochainRecord<ActivityEntry>,
  privateData?: PrivateActivityData,
): string {
  const { entry } = record;
  const trackPoints: GPSPoint[] =
    privateData && privateData.rawGpsTrack.length >= 2
      ? privateData.rawGpsTrack
      : (entry.publicRoutePoints ?? []).map(([lng, lat], idx, arr) => ({
          lat,
          lng,
          time:
            entry.startedAt +
            Math.round((idx / Math.max(1, arr.length - 1)) * entry.movingTimeSec * 1000),
        }));

  // Other apps read GPX running cadence as one-footed; the app keeps steps per minute.
  const cadenceDivisor = cadenceIsInSteps(
    entry.activityType,
    defined(trackPoints.map((pt) => pt.cadence)),
  )
    ? 2
    : 1;

  const creator = escapeXml(entry.sourceDevice || 'TrailMesh');
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<gpx version="1.1" creator="${creator}" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">`,
    '  <metadata>',
    `    <name>${escapeXml(entry.title)}</name>`,
    `    <time>${new Date(entry.startedAt).toISOString()}</time>`,
    '  </metadata>',
    '  <trk>',
    `    <name>${escapeXml(entry.title)}</name>`,
    `    <type>${escapeXml(entry.activityType)}</type>`,
  ];

  if (entry.description) {
    lines.push(`    <desc>${escapeXml(entry.description)}</desc>`);
  }

  lines.push('    <trkseg>');

  for (const pt of trackPoints) {
    lines.push(`      <trkpt lat="${pt.lat.toFixed(6)}" lon="${pt.lng.toFixed(6)}">`);
    if (typeof pt.ele === 'number') {
      lines.push(`        <ele>${pt.ele.toFixed(1)}</ele>`);
    }
    lines.push(`        <time>${new Date(pt.time).toISOString()}</time>`);

    if (
      typeof pt.hr === 'number' ||
      typeof pt.cadence === 'number' ||
      typeof pt.power === 'number'
    ) {
      lines.push('        <extensions>');
      lines.push('          <gpxtpx:TrackPointExtension>');
      if (typeof pt.hr === 'number') {
        lines.push(`            <gpxtpx:hr>${Math.round(pt.hr)}</gpxtpx:hr>`);
      }
      if (typeof pt.cadence === 'number') {
        lines.push(`            <gpxtpx:cad>${Math.round(pt.cadence / cadenceDivisor)}</gpxtpx:cad>`);
      }
      if (typeof pt.power === 'number') {
        lines.push(`            <gpxtpx:power>${Math.round(pt.power)}</gpxtpx:power>`);
      }
      lines.push('          </gpxtpx:TrackPointExtension>');
      lines.push('        </extensions>');
    }

    lines.push('      </trkpt>');
  }

  lines.push('    </trkseg>');
  lines.push('  </trk>');
  lines.push('</gpx>');
  return lines.join('\n');
}

/**
 * Generates a realistic downloadable sample GPX file anchored near the active hub
 * so users can immediately test drag-and-drop import (includes GPS, elevation, HR, cadence — no power).
 */
export function generateSampleGpxContent(hub?: DemoHubMetadata | null): {
  fileName: string;
  content: string;
} {
  const baseLat = hub?.lat ?? 54.6013;
  const baseLng = hub?.lng ?? -3.1347;
  const baseEle = hub?.baseElevationM ?? 95;
  const hubSlug = hub?.id ?? 'lake-district';
  const hubName = hub?.name ?? 'Lake District';

  // Multi-waypoint realistic out-and-back foothill path
  const offsets: Array<[number, number, number]> = [
    [0.0, 0.0, 0],
    [0.0022, 0.0041, 14],
    [0.0051, 0.0085, 36],
    [0.0089, 0.0112, 68],
    [0.0132, 0.0148, 112],
    [0.0168, 0.0195, 165],
    [0.0205, 0.0218, 214],
    [0.0242, 0.0182, 248],
    [0.0215, 0.0124, 210],
    [0.0172, 0.0081, 152],
    [0.0124, 0.0049, 98],
    [0.0074, 0.0022, 54],
    [0.0031, 0.0008, 19],
    [0.0003, -0.0002, 2],
  ];

  const startMs = Date.now() - 2 * 3_600_000;
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Garmin Forerunner 965" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">',
    '  <metadata>',
    `    <name>${escapeXml(`${hubName} Ridge Trail Run`)}</name>`,
    `    <time>${new Date(startMs).toISOString()}</time>`,
    '  </metadata>',
    '  <trk>',
    `    <name>${escapeXml(`${hubName} Ridge Trail Run`)}</name>`,
    '    <type>running</type>',
    '    <desc>Sample GPX track with elevation, heart rate, and running cadence streams (no power sensor).</desc>',
    '    <trkseg>',
  ];

  let elapsedSec = 0;
  let stepIndex = 0;

  for (let seg = 0; seg < offsets.length - 1; seg += 1) {
    const [aLat, aLng, aEle] = offsets[seg];
    const [bLat, bLng, bEle] = offsets[seg + 1];
    const subSteps = 6;
    for (let s = 0; s < subSteps; s += 1) {
      if (seg > 0 && s === 0) continue;
      const t = s / subSteps;
      const lat = baseLat + aLat + (bLat - aLat) * t;
      const lng = baseLng + aLng + (bLng - aLng) * t;
      const ele = baseEle + aEle + (bEle - aEle) * t + Math.sin(stepIndex * 0.6) * 1.1;
      const climbSlope = bEle - aEle;
      const hr = Math.round(142 + Math.max(-8, Math.min(24, climbSlope * 0.4)) + Math.sin(stepIndex * 0.4) * 4);
      const cad = Math.round(170 - Math.max(-4, Math.min(8, climbSlope * 0.1)) + Math.cos(stepIndex * 0.5) * 2);

      lines.push(`      <trkpt lat="${lat.toFixed(6)}" lon="${lng.toFixed(6)}">`);
      lines.push(`        <ele>${ele.toFixed(1)}</ele>`);
      lines.push(`        <time>${new Date(startMs + elapsedSec * 1000).toISOString()}</time>`);
      lines.push('        <extensions>');
      lines.push('          <gpxtpx:TrackPointExtension>');
      lines.push(`            <gpxtpx:hr>${hr}</gpxtpx:hr>`);
      lines.push(`            <gpxtpx:cad>${cad}</gpxtpx:cad>`);
      lines.push('          </gpxtpx:TrackPointExtension>');
      lines.push('        </extensions>');
      lines.push('      </trkpt>');

      elapsedSec += climbSlope > 15 ? 42 : 31;
      stepIndex += 1;
    }
  }

  lines.push('    </trkseg>');
  lines.push('  </trk>');
  lines.push('</gpx>');

  return {
    fileName: `trailmesh-sample-${hubSlug}.gpx`,
    content: lines.join('\n'),
  };
}
