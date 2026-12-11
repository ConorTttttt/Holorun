import { Decoder, Stream } from '@garmin/fitsdk';
import {
  calculateElapsedTimeSec,
  calculateElevationGainMetres,
  calculateMovingTimeSec,
  calculateSpeedStats,
  calculateTrackDistanceMetres,
} from './analytics';
import type {
  ActivityEntry,
  ActivityType,
  DemoHubMetadata,
  GPSPoint,
  HolochainRecord,
  PrivateActivityData,
} from './types';

const SEMICIRCLES_TO_DEGREES = 180 / Math.pow(2, 31);

export interface DetectedSensorStreams {
  gps: boolean;
  elevation: boolean;
  heartRate: boolean;
  power: boolean;
  cadence: boolean;
}

export interface ParsedImportActivity {
  title: string;
  description: string;
  activityType: ActivityType;
  startedAt: number;
  rawGpsTrack: GPSPoint[];
  distanceMetres: number;
  movingTimeSec: number;
  elapsedTimeSec: number;
  elevationGainMetres: number;
  avgSpeedMps: number;
  maxSpeedMps: number;
  avgHeartRateBpm?: number;
  avgPowerWatts?: number;
  avgCadenceRpm?: number;
  sourceDevice?: string;
  originalFileName: string;
  originalFileFormat: 'GPX' | 'FIT';
  detectedStreams: DetectedSensorStreams;
}

function normaliseSportType(rawSport?: string, rawSubSport?: string): ActivityType {
  const sport = `${rawSport ?? ''} ${rawSubSport ?? ''}`.toLowerCase().trim();
  if (!sport) return 'other';
  if (sport.includes('gravel')) return 'gravel_cycling';
  if (sport.includes('mountain') || sport.includes('mtb')) return 'mountain_biking';
  if (sport.includes('indoor') && (sport.includes('cycl') || sport.includes('bik') || sport.includes('virtual'))) {
    return 'indoor_cycling';
  }
  if (sport.includes('cycl') || sport.includes('bik') || sport.includes('ride') || sport.includes('road')) {
    return 'road_cycling';
  }
  if (sport.includes('run') || sport.includes('jog') || sport.includes('trail')) return 'running';
  if (sport.includes('hik') || sport.includes('mountaineer')) return 'hiking';
  if (sport.includes('walk')) return 'walking';
  if (sport.includes('swim')) return 'swimming';
  return 'other';
}

function formatFitDeviceName(
  manufacturer?: unknown,
  garminProduct?: unknown,
  product?: unknown,
  productName?: unknown,
): string | undefined {
  if (typeof productName === 'string' && productName.trim()) {
    return productName.trim();
  }

  const mfgRaw = typeof manufacturer === 'string' ? manufacturer.trim() : '';
  const prodRaw =
    typeof garminProduct === 'string'
      ? garminProduct.trim()
      : typeof product === 'string'
        ? product.trim()
        : '';

  const prettify = (val: string) =>
    val
      .replace(/_/g, ' ')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/\b\w/g, (ch) => ch.toUpperCase())
      .replace(/\bFr\b/g, 'Forerunner')
      .replace(/\bElemnt\b/i, 'ELEMNT')
      .replace(/\bGps\b/i, 'GPS')
      .trim();

  const prettyMfg = mfgRaw && mfgRaw.toLowerCase() !== 'development' ? prettify(mfgRaw) : '';
  const prettyProd = prodRaw ? prettify(prodRaw) : '';

  if (prettyMfg && prettyProd) {
    if (prettyProd.toLowerCase().startsWith(prettyMfg.toLowerCase())) {
      return prettyProd;
    }
    return `${prettyMfg} ${prettyProd}`;
  }
  if (prettyProd) return prettyProd;
  if (prettyMfg) return prettyMfg;
  return undefined;
}

function summariseImportedTrack(params: {
  rawGpsTrack: GPSPoint[];
  title: string;
  description: string;
  activityType: ActivityType;
  fallbackStartedAt?: number;
  fallbackDistanceMetres?: number;
  fallbackMovingTimeSec?: number;
  fallbackElapsedTimeSec?: number;
  fallbackElevationGainMetres?: number;
  sourceDevice?: string;
  originalFileName: string;
  originalFileFormat: 'GPX' | 'FIT';
}): ParsedImportActivity {
  const { rawGpsTrack } = params;

  const hasGps = rawGpsTrack.length >= 2;
  const hasElevation = rawGpsTrack.some((p) => typeof p.ele === 'number');
  const hrValues = rawGpsTrack
    .map((p) => p.hr)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
  const powerValues = rawGpsTrack
    .map((p) => p.power)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0);
  const cadenceValues = rawGpsTrack
    .map((p) => p.cadence)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);

  const computedDistance = hasGps ? Math.round(calculateTrackDistanceMetres(rawGpsTrack)) : 0;
  const distanceMetres =
    computedDistance > 0 ? computedDistance : Math.round(params.fallbackDistanceMetres ?? 0);

  const computedMoving = hasGps ? calculateMovingTimeSec(rawGpsTrack, 0.5) : 0;
  const computedElapsed = hasGps ? calculateElapsedTimeSec(rawGpsTrack) : 0;

  const movingTimeSec =
    computedMoving > 0
      ? computedMoving
      : Math.max(1, Math.round(params.fallbackMovingTimeSec ?? computedElapsed ?? 0));
  const elapsedTimeSec =
    computedElapsed > 0
      ? Math.max(movingTimeSec, computedElapsed)
      : Math.max(movingTimeSec, Math.round(params.fallbackElapsedTimeSec ?? movingTimeSec));

  const elevationGainMetres = hasElevation
    ? calculateElevationGainMetres(rawGpsTrack, 3.5)
    : Math.round(params.fallbackElevationGainMetres ?? 0);

  const speedStats = hasGps
    ? calculateSpeedStats(rawGpsTrack)
    : {
        avgSpeedMps: movingTimeSec > 0 ? Number((distanceMetres / movingTimeSec).toFixed(2)) : 0,
        maxSpeedMps: movingTimeSec > 0 ? Number((distanceMetres / movingTimeSec).toFixed(2)) : 0,
      };

  const startedAt =
    rawGpsTrack.length > 0
      ? rawGpsTrack[0].time
      : params.fallbackStartedAt ?? Date.now();

  return {
    title: params.title.trim() || params.originalFileName.replace(/\.(gpx|fit)$/i, ''),
    description: params.description.trim(),
    activityType: params.activityType,
    startedAt,
    rawGpsTrack,
    distanceMetres,
    movingTimeSec,
    elapsedTimeSec,
    elevationGainMetres,
    avgSpeedMps: speedStats.avgSpeedMps,
    maxSpeedMps: speedStats.maxSpeedMps,
    avgHeartRateBpm:
      hrValues.length > 0
        ? Math.round(hrValues.reduce((s, v) => s + v, 0) / hrValues.length)
        : undefined,
    avgPowerWatts:
      powerValues.length > 0
        ? Math.round(powerValues.reduce((s, v) => s + v, 0) / powerValues.length)
        : undefined,
    avgCadenceRpm:
      cadenceValues.length > 0
        ? Math.round(cadenceValues.reduce((s, v) => s + v, 0) / cadenceValues.length)
        : undefined,
    sourceDevice: params.sourceDevice?.trim() || undefined,
    originalFileName: params.originalFileName,
    originalFileFormat: params.originalFileFormat,
    detectedStreams: {
      gps: hasGps,
      elevation: hasElevation,
      heartRate: hrValues.length > 0,
      power: powerValues.length > 0,
      cadence: cadenceValues.length > 0,
    },
  };
}

function getChildNumberByLocalName(parent: Element, localNames: readonly string[]): number | undefined {
  const allDescendants = parent.getElementsByTagName('*');
  for (let i = 0; i < allDescendants.length; i += 1) {
    const el = allDescendants[i];
    const local = (el.localName || el.tagName.split(':').pop() || '').toLowerCase();
    if (localNames.includes(local)) {
      const num = Number(el.textContent?.trim());
      if (Number.isFinite(num)) return num;
    }
  }
  return undefined;
}

function getFirstTextByLocalName(doc: Document, localName: string): string | undefined {
  const all = doc.getElementsByTagName('*');
  for (let i = 0; i < all.length; i += 1) {
    const el = all[i];
    const local = (el.localName || el.tagName.split(':').pop() || '').toLowerCase();
    if (local === localName && el.textContent?.trim()) {
      return el.textContent.trim();
    }
  }
  return undefined;
}

/**
 * Pure fallback XML parser used only when DOMParser is absent (e.g. headless Node unit checks).
 */
function parseGpxWithoutDomParser(xmlText: string, fileName: string): ParsedImportActivity {
  const creatorMatch = xmlText.match(/<gpx[^>]*creator=["']([^"']+)["']/i);
  const nameMatch = xmlText.match(/<trk>[\s\S]*?<name>([^<]+)<\/name>/i) ?? xmlText.match(/<name>([^<]+)<\/name>/i);
  const descMatch = xmlText.match(/<desc>([^<]+)<\/desc>/i);
  const typeMatch = xmlText.match(/<type>([^<]+)<\/type>/i);

  const trkptRegex = /<trkpt\b([^>]*)>([\s\S]*?)<\/trkpt>/gi;
  const points: GPSPoint[] = [];
  let fallbackTime = Date.now();

  let match: RegExpExecArray | null = trkptRegex.exec(xmlText);
  while (match !== null) {
    const attrs = match[1];
    const body = match[2];
    const latMatch = attrs.match(/lat=["']([^"']+)["']/i);
    const lonMatch = attrs.match(/lon=["']([^"']+)["']/i);
    if (latMatch && lonMatch) {
      const lat = Number(latMatch[1]);
      const lng = Number(lonMatch[1]);
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        const eleMatch = body.match(/<ele>([^<]+)<\/ele>/i);
        const timeMatch = body.match(/<time>([^<]+)<\/time>/i);
        const hrMatch = body.match(/<(?:[\w-]+:)?hr>([^<]+)<\/(?:[\w-]+:)?hr>/i);
        const cadMatch = body.match(/<(?:[\w-]+:)?cad(?:ence)?>([^<]+)<\/(?:[\w-]+:)?cad(?:ence)?>/i);
        const pwrMatch = body.match(
          /<(?:[\w-]+:)?(?:power|watts|powerinwatts)>([^<]+)<\/(?:[\w-]+:)?(?:power|watts|powerinwatts)>/i,
        );

        const parsedTime = timeMatch ? Date.parse(timeMatch[1].trim()) : NaN;
        const time = Number.isFinite(parsedTime) ? parsedTime : fallbackTime;
        fallbackTime = time + 1000;

        const pt: GPSPoint = { lat, lng, time };
        if (eleMatch && Number.isFinite(Number(eleMatch[1]))) pt.ele = Number(eleMatch[1]);
        if (hrMatch && Number.isFinite(Number(hrMatch[1]))) pt.hr = Math.round(Number(hrMatch[1]));
        if (cadMatch && Number.isFinite(Number(cadMatch[1]))) pt.cadence = Math.round(Number(cadMatch[1]));
        if (pwrMatch && Number.isFinite(Number(pwrMatch[1]))) pt.power = Math.round(Number(pwrMatch[1]));
        points.push(pt);
      }
    }
    match = trkptRegex.exec(xmlText);
  }

  if (points.length < 2) {
    throw new Error('This GPX file does not contain enough valid GPS track points.');
  }

  return summariseImportedTrack({
    rawGpsTrack: points,
    title: nameMatch?.[1] ?? fileName.replace(/\.gpx$/i, ''),
    description: descMatch?.[1] ?? '',
    activityType: normaliseSportType(typeMatch?.[1]),
    sourceDevice: creatorMatch?.[1],
    originalFileName: fileName,
    originalFileFormat: 'GPX',
  });
}

/**
 * Parses a `.gpx` XML file completely client-side using DOMParser.
 * Extracts coordinates, elevation, timestamps, Garmin TrackPointExtension HR/cadence/power,
 * and `<gpx creator="...">` device attribution without fabricating missing sensors.
 */
export function parseGpxString(xmlText: string, fileName: string): ParsedImportActivity {
  if (!xmlText.trim()) {
    throw new Error('The selected GPX file is empty.');
  }

  if (typeof DOMParser === 'undefined') {
    return parseGpxWithoutDomParser(xmlText, fileName);
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  const parseErr = doc.getElementsByTagName('parsererror');
  if (parseErr.length > 0) {
    throw new Error('Unable to parse GPX XML. Please check that the file is a valid .gpx export.');
  }

  const gpxRoot = doc.documentElement;
  const creator = gpxRoot?.getAttribute('creator')?.trim() || undefined;
  const title = getFirstTextByLocalName(doc, 'name') ?? fileName.replace(/\.gpx$/i, '');
  const description = getFirstTextByLocalName(doc, 'desc') ?? '';
  const typeText = getFirstTextByLocalName(doc, 'type');

  const trkpts = doc.getElementsByTagName('trkpt');
  const points: GPSPoint[] = [];
  let syntheticTime = Date.now();

  for (let i = 0; i < trkpts.length; i += 1) {
    const ptEl = trkpts[i];
    const lat = Number(ptEl.getAttribute('lat'));
    const lng = Number(ptEl.getAttribute('lon'));
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

    const ele = getChildNumberByLocalName(ptEl, ['ele']);
    let timeMs = NaN;
    const timeEls = ptEl.getElementsByTagName('time');
    if (timeEls.length > 0 && timeEls[0].textContent) {
      timeMs = Date.parse(timeEls[0].textContent.trim());
    }
    const time = Number.isFinite(timeMs) ? timeMs : syntheticTime;
    syntheticTime = time + 1000;

    const hr = getChildNumberByLocalName(ptEl, ['hr', 'heartrate']);
    const cadence = getChildNumberByLocalName(ptEl, ['cad', 'cadence', 'runcadence']);
    const power = getChildNumberByLocalName(ptEl, ['power', 'watts', 'powerinwatts']);

    const point: GPSPoint = { lat, lng, time };
    if (ele !== undefined) point.ele = Number(ele.toFixed(1));
    if (hr !== undefined && hr > 0) point.hr = Math.round(hr);
    if (cadence !== undefined && cadence > 0) point.cadence = Math.round(cadence);
    if (power !== undefined && power >= 0) point.power = Math.round(power);

    points.push(point);
  }

  if (points.length < 2) {
    throw new Error('No valid track points (<trkpt>) were found in this GPX file.');
  }

  return summariseImportedTrack({
    rawGpsTrack: points,
    title,
    description,
    activityType: normaliseSportType(typeText),
    sourceDevice: creator,
    originalFileName: fileName,
    originalFileFormat: 'GPX',
  });
}

/**
 * Parses a binary `.fit` file completely client-side using `@garmin/fitsdk`.
 * Converts FIT semicircles to WGS84 degrees and preserves exact sensor presence.
 */
export function parseFitArrayBuffer(
  buffer: ArrayBuffer,
  fileName: string,
): ParsedImportActivity {
  if (buffer.byteLength === 0) {
    throw new Error('The selected FIT file is empty.');
  }

  const stream = Stream.fromArrayBuffer(buffer);
  const decoder = new Decoder(stream);
  if (!decoder.isFIT()) {
    throw new Error('This file does not appear to be a valid binary FIT activity file.');
  }

  const { messages, errors } = decoder.read({
    expandSubFields: true,
    expandComponents: true,
    applyScaleAndOffset: true,
    convertTypesToStrings: true,
    convertDateTimesToDates: true,
    mergeHeartRates: true,
  });

  if (errors.length > 0 && (!messages.recordMesgs || messages.recordMesgs.length === 0)) {
    throw new Error(`Could not decode FIT file: ${errors[0].message}`);
  }

  const fileId = messages.fileIdMesgs?.[0] as Record<string, unknown> | undefined;
  const deviceInfo = messages.deviceInfoMesgs?.[0] as Record<string, unknown> | undefined;
  const session = messages.sessionMesgs?.[0] as Record<string, unknown> | undefined;
  const records = (messages.recordMesgs ?? []) as Array<Record<string, unknown>>;

  const sourceDevice =
    formatFitDeviceName(
      fileId?.manufacturer ?? deviceInfo?.manufacturer,
      fileId?.garminProduct ?? deviceInfo?.garminProduct,
      fileId?.product ?? deviceInfo?.product,
      fileId?.productName ?? deviceInfo?.productName,
    );

  const activityType = normaliseSportType(
    typeof session?.sport === 'string' ? session.sport : undefined,
    typeof session?.subSport === 'string' ? session.subSport : undefined,
  );

  const rawGpsTrack: GPSPoint[] = [];
  let fallbackTimeMs =
    session?.startTime instanceof Date ? session.startTime.getTime() : Date.now();

  for (const rec of records) {
    const posLat = rec.positionLat;
    const posLng = rec.positionLong;
    if (typeof posLat !== 'number' || typeof posLng !== 'number') continue;

    // Semicircles are large 32-bit integers; convert accurately to WGS84 degrees
    const lat = Math.abs(posLat) > 180 ? posLat * SEMICIRCLES_TO_DEGREES : posLat;
    const lng = Math.abs(posLng) > 180 ? posLng * SEMICIRCLES_TO_DEGREES : posLng;
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      continue;
    }

    const ts =
      rec.timestamp instanceof Date
        ? rec.timestamp.getTime()
        : typeof rec.timestamp === 'number'
          ? rec.timestamp
          : fallbackTimeMs;
    fallbackTimeMs = ts + 1000;

    const pt: GPSPoint = {
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
      time: ts,
    };

    const eleVal =
      typeof rec.enhancedAltitude === 'number'
        ? rec.enhancedAltitude
        : typeof rec.altitude === 'number'
          ? rec.altitude
          : undefined;
    if (eleVal !== undefined && Number.isFinite(eleVal)) {
      pt.ele = Number(eleVal.toFixed(1));
    }

    if (typeof rec.heartRate === 'number' && rec.heartRate > 0) {
      pt.hr = Math.round(rec.heartRate);
    }

    if (typeof rec.power === 'number' && rec.power >= 0) {
      pt.power = Math.round(rec.power);
    }

    if (typeof rec.cadence === 'number' && rec.cadence > 0) {
      // Running cadence in FIT is often recorded as single-foot strides/min; preserve positive integer
      pt.cadence = Math.round(rec.cadence);
    }

    rawGpsTrack.push(pt);
  }

  const sessionDist = typeof session?.totalDistance === 'number' ? session.totalDistance : undefined;
  const sessionMoving =
    typeof session?.totalTimerTime === 'number' ? session.totalTimerTime : undefined;
  const sessionElapsed =
    typeof session?.totalElapsedTime === 'number' ? session.totalElapsedTime : undefined;
  const sessionAscent = typeof session?.totalAscent === 'number' ? session.totalAscent : undefined;

  if (rawGpsTrack.length < 2 && !sessionDist) {
    throw new Error('This FIT file contains neither GPS track records nor session totals.');
  }

  const baseName = fileName.replace(/\.fit$/i, '').replace(/[_-]+/g, ' ').trim();
  const title = baseName || `${activityType.replace(/_/g, ' ')} Session`;

  return summariseImportedTrack({
    rawGpsTrack,
    title,
    description: '',
    activityType,
    fallbackStartedAt:
      session?.startTime instanceof Date ? session.startTime.getTime() : Date.now(),
    fallbackDistanceMetres: sessionDist,
    fallbackMovingTimeSec: sessionMoving,
    fallbackElapsedTimeSec: sessionElapsed,
    fallbackElevationGainMetres: sessionAscent,
    sourceDevice,
    originalFileName: fileName,
    originalFileFormat: 'FIT',
  });
}

export async function parseActivityFile(file: File): Promise<ParsedImportActivity> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.gpx')) {
    const text = await file.text();
    return parseGpxString(text, file.name);
  }
  if (lower.endsWith('.fit')) {
    const buffer = await file.arrayBuffer();
    return parseFitArrayBuffer(buffer, file.name);
  }
  throw new Error('Unsupported file format. Please select a .gpx or .fit activity file.');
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
        lines.push(`            <gpxtpx:cad>${Math.round(pt.cadence)}</gpxtpx:cad>`);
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
