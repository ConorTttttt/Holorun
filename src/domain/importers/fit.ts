import { Decoder, Stream } from '@garmin/fitsdk';
import {
  ImportError,
  type ParsedImportActivity,
  type Sample,
  combineSports,
  defined,
  maxOf,
  normaliseSportType,
  sensorFields,
  summariseImport,
  sumDefined,
  titleFromFileName,
  validPosition,
  weightedAverage,
} from './common';

const SEMICIRCLES_TO_DEGREES = 180 / Math.pow(2, 31);

type Mesg = Record<string, unknown>;

const DAMAGED =
  'This FIT file is damaged or incomplete. Please copy or download it again from your device or app.';

const NON_ACTIVITY_FILES: Record<string, string> = {
  course: 'a planned course',
  workout: 'a planned workout',
  settings: 'a settings file',
  device: 'a device information file',
  sport: 'a sport settings file',
  monitoringA: 'a daily activity log',
  monitoringB: 'a daily activity log',
  monitoringDaily: 'a daily activity log',
  segment: 'a segment',
};

const BRANDS: Record<string, string> = {
  garmin: 'Garmin',
  wahooFitness: 'Wahoo',
  corosByte: 'COROS',
  coros: 'COROS',
  suunto: 'Suunto',
  polarElectro: 'Polar',
};

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const positive = (v: unknown) => {
  const n = num(v);
  return n !== undefined && n > 0 ? n : undefined;
};
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const timeMs = (v: unknown) => (v instanceof Date && v.getTime() > 0 ? v.getTime() : undefined);

function prettify(value: string): string {
  return value
    .replace(/_/g, ' ')
    .replace(/^fr(?=\d)/i, 'Forerunner ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([a-z]{2})(\d)/g, '$1 $2')
    .replace(/(\d)([A-Z])/g, '$1 $2')
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase())
    .trim();
}

/**
 * The recording device is described by file_id and by the device_info whose index is `creator`.
 * Other device_info messages are paired sensors, so they are never used as the source.
 */
function sourceDeviceName(fileId: Mesg | undefined, deviceInfos: Mesg[]): string | undefined {
  const creator = deviceInfos.find((d) => d.deviceIndex === 'creator' || d.deviceIndex === 0);
  const sameMaker =
    !fileId?.manufacturer || !creator?.manufacturer || fileId.manufacturer === creator.manufacturer;
  const device: Mesg = sameMaker ? { ...creator, ...fileId } : { ...fileId };

  const maker = str(device.manufacturer);
  const brand = !maker || maker === 'development' ? undefined : (BRANDS[maker] ?? prettify(maker));
  const garminProduct = str(device.garminProduct);
  const product = str(device.productName) ?? (garminProduct && prettify(garminProduct));
  if (!product) return brand;
  if (!brand || product.toLowerCase().startsWith(brand.toLowerCase())) return product;
  return `${brand} ${product}`;
}

function decode(buffer: ArrayBuffer) {
  const decoder = new Decoder(Stream.fromArrayBuffer(buffer));
  if (!decoder.isFIT()) throw new ImportError('This file is not a FIT activity file.');
  // Covers both truncation and corruption. Importing the readable part would silently
  // under-report the activity.
  if (!decoder.checkIntegrity()) throw new ImportError(DAMAGED);

  const read = (mergeHeartRates: boolean) =>
    new Decoder(Stream.fromArrayBuffer(buffer)).read({ mergeHeartRates });
  let result = read(true);
  // Separate chest-strap (hr) messages can fail to merge although the file itself is fine.
  if (result.errors.length > 0) result = read(false);

  const problem = result.errors[0]?.message ?? '';
  if (problem.includes('compressed timestamp')) {
    throw new ImportError(
      'This FIT file uses an older layout that is not supported yet. Please export the activity as TCX or GPX instead.',
    );
  }
  // The checksum passed, so "not a FIT file" can only be about extra bytes after the activity.
  if (problem && !problem.includes('not a FIT file')) throw new ImportError(DAMAGED);
  return result.messages;
}

/** Periods with the timer stopped, from the timer start/stop events. */
function readPauses(events: Mesg[]): Array<{ from: number; to: number }> {
  const pauses: Array<{ from: number; to: number }> = [];
  let stoppedAt: number | undefined;
  for (const event of events) {
    const at = timeMs(event.timestamp);
    if (event.event !== 'timer' || at === undefined) continue;
    if (event.eventType === 'start') {
      if (stoppedAt !== undefined && at > stoppedAt) pauses.push({ from: stoppedAt, to: at });
      stoppedAt = undefined;
    } else if (String(event.eventType).startsWith('stop')) {
      stoppedAt ??= at;
    }
  }
  return pauses;
}

function readSample(record: Mesg): Sample | undefined {
  const time = timeMs(record.timestamp);
  if (time === undefined) return undefined;
  const degrees = (v: unknown) => {
    const semicircles = num(v);
    return semicircles === undefined
      ? undefined
      : Number((semicircles * SEMICIRCLES_TO_DEGREES).toFixed(6));
  };
  const cadence = num(record.cadence);
  return {
    time,
    ...validPosition(degrees(record.positionLat), degrees(record.positionLong)),
    ...sensorFields({
      ele: num(record.enhancedAltitude) ?? num(record.altitude),
      hr: num(record.heartRate),
      power: num(record.power),
      cadence: cadence === undefined ? undefined : cadence + (num(record.fractionalCadence) ?? 0),
    }),
  };
}

export function parseFitArrayBuffer(buffer: ArrayBuffer, fileName: string): ParsedImportActivity {
  if (buffer.byteLength === 0) throw new ImportError('The selected FIT file is empty.');

  const messages = decode(buffer);
  const list = (mesgs: unknown) => (mesgs ?? []) as Mesg[];
  const fileId = list(messages.fileIdMesgs)[0];
  const sessions = list(messages.sessionMesgs);
  const records = list(messages.recordMesgs);

  const fileType = fileId?.type;
  if (fileType !== undefined && fileType !== null && fileType !== 'activity') {
    const kind = NON_ACTIVITY_FILES[String(fileType)] ?? 'another kind of FIT file';
    throw new ImportError(`This is ${kind}, not a recorded activity.`);
  }
  if (sessions.length === 0 && records.length === 0) {
    throw new ImportError('This FIT file does not contain a recorded activity.');
  }

  const samples = defined(records.map(readSample)).sort((a, b) => a.time - b.time);
  const pauses = readPauses(list(messages.eventMesgs));
  const segments: Sample[][] = [];
  let pauseIndex = 0;
  for (const sample of samples) {
    const current = segments[segments.length - 1];
    const previous = current?.[current.length - 1];
    while (previous && pauses[pauseIndex] && pauses[pauseIndex].to <= previous.time) pauseIndex += 1;
    const pause = pauses[pauseIndex];
    if (previous && !(pause && pause.from < sample.time && pause.to <= sample.time)) {
      current.push(sample);
    } else {
      segments.push([sample]);
    }
  }

  // A triathlon has one session per leg plus the transitions between them.
  const legs = sessions.filter((s) => s.sport !== 'transition');
  const { activityType, mixed } = combineSports(
    (legs.length > 0 ? legs : sessions).map((s) => normaliseSportType(str(s.sport), str(s.subSport))),
  );
  const total = (key: string) => sumDefined(sessions.map((s) => positive(s[key])));
  const averageOf = (value: (session: Mesg) => number | undefined) =>
    weightedAverage(sessions.map((s) => ({ value: value(s), weight: num(s.totalTimerTime) })));

  return summariseImport({
    segments,
    totals: {
      startedAt: defined(sessions.map((s) => timeMs(s.startTime)))[0],
      distanceMetres: total('totalDistance') ?? positive(maxOf(records.map((r) => num(r.distance)))),
      timerSec: total('totalTimerTime'),
      elapsedSec: total('totalElapsedTime'),
      ascentMetres: total('totalAscent'),
      maxSpeedMps: maxOf(sessions.map((s) => num(s.enhancedMaxSpeed) ?? num(s.maxSpeed))),
      avgHeartRateBpm: averageOf((s) => num(s.avgHeartRate)),
      avgPowerWatts: averageOf((s) => num(s.avgPower)),
      avgCadenceRpm: averageOf((s) => {
        const cadence = positive(s.avgCadence);
        return cadence && cadence + (num(s.avgFractionalCadence) ?? 0);
      }),
    },
    title: titleFromFileName(fileName),
    activityType,
    mixedSports: mixed,
    sourceDevice: sourceDeviceName(fileId, list(messages.deviceInfoMesgs)),
    originalFileName: fileName,
    originalFileFormat: 'FIT',
  });
}
