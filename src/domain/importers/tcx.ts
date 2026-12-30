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
import {
  type XmlNode,
  child,
  childText,
  childrenNamed,
  descendant,
  parseXml,
  toNumber,
  toTimeMs,
} from './xml';

interface TcxPoint {
  sample: Partial<Sample>;
  distanceMetres?: number;
  speedMps?: number;
}
type Node = XmlNode<TcxPoint>;

const positive = (v: number | undefined) => (v !== undefined && v > 0 ? v : undefined);

function readTrackpoint(node: Node): TcxPoint {
  const num = (...path: string[]) => toNumber(childText(node, ...path));
  const extension = child(node, 'extensions');
  const ext = (...names: string[]) => toNumber(descendant(extension, names)?.text);
  return {
    sample: {
      time: toTimeMs(childText(node, 'time')),
      ...validPosition(num('position', 'latitudedegrees'), num('position', 'longitudedegrees')),
      ...sensorFields({
        ele: num('altitudemeters'),
        hr: num('heartratebpm', 'value'),
        cadence: positive(ext('runcadence')) ?? num('cadence'),
        power: ext('watts'),
      }),
    },
    distanceMetres: num('distancemeters'),
    speedMps: ext('speed'),
  };
}

/** The activities that make up one workout, or an error that says what the file is instead. */
function findActivities(root: Node): Node[] {
  const container = child(root, 'activities');
  const single = childrenNamed(container, 'activity');
  const multisport = childrenNamed(container, 'multisportsession');
  if (single.length + multisport.length > 1) {
    throw new ImportError(
      'This TCX file contains several activities. Please export and import them one at a time.',
    );
  }
  if (single.length === 1) return single;
  const legs = multisport.flatMap((session) =>
    session.children
      .filter((c) => c.name === 'firstsport' || c.name === 'nextsport')
      .flatMap((c) => childrenNamed(c, 'activity')),
  );
  if (legs.length > 0) return legs;
  throw new ImportError(
    child(root, 'courses') || child(root, 'workouts')
      ? 'This TCX file is a planned course or workout, not a recorded activity.'
      : 'This TCX file does not contain an activity.',
  );
}

export function parseTcxString(xmlText: string, fileName: string): ParsedImportActivity {
  if (!xmlText.trim()) throw new ImportError('The selected TCX file is empty.');

  const root = parseXml<TcxPoint>(xmlText, (node) => {
    if (node.name !== 'trackpoint') return;
    node.data = readTrackpoint(node);
    node.children = [];
  });
  if (root.name !== 'trainingcenterdatabase') {
    throw new ImportError('This file is not a TCX activity file.');
  }

  const activities = findActivities(root);
  const laps = activities.flatMap((a) => childrenNamed(a, 'lap'));
  // A new <Track> marks a pause; back-to-back laps are joined again in summariseImport.
  const tracks = laps.map((lap) =>
    childrenNamed(lap, 'track').map((t) => defined(childrenNamed(t, 'trackpoint').map((p) => p.data))),
  );
  const segments = tracks.flat().map((points) => {
    const samples: Sample[] = [];
    for (const { sample } of points) {
      if (sample.time !== undefined) samples.push({ ...sample, time: sample.time });
    }
    return samples;
  });
  const points = tracks.flat(2);
  if (segments.flat().length < points.length / 2) {
    throw new ImportError('This TCX file has no recorded times, so it cannot be imported as an activity.');
  }

  const lapTotals = laps.map((lap) => {
    const num = (...path: string[]) => toNumber(childText(lap, ...path));
    const extension = child(lap, 'extensions');
    const ext = (name: string) => toNumber(descendant(extension, [name])?.text);
    return {
      distance: positive(num('distancemeters')),
      timer: positive(num('totaltimeseconds')),
      maxSpeed: positive(num('maximumspeed')),
      hr: num('averageheartratebpm', 'value'),
      cadence: positive(ext('avgruncadence')) ?? num('cadence'),
      power: ext('avgwatts'),
    };
  });
  const averageOf = (key: 'hr' | 'cadence' | 'power') =>
    weightedAverage(lapTotals.map((l) => ({ value: l[key], weight: l.timer })));

  const { activityType, mixed } = combineSports(
    activities.map((a) => normaliseSportType(a.attrs.sport)),
  );
  const notes = activities.map((a) => childText(a, 'notes')).find(Boolean);

  return summariseImport({
    segments,
    totals: {
      startedAt: toTimeMs(laps[0]?.attrs.starttime) ?? toTimeMs(childText(activities[0], 'id')),
      distanceMetres:
        sumDefined(lapTotals.map((l) => l.distance)) ??
        // DistanceMeters on a point is cumulative.
        positive(maxOf(points.map((p) => p.distanceMetres))),
      timerSec: sumDefined(lapTotals.map((l) => l.timer)),
      maxSpeedMps: maxOf([...lapTotals.map((l) => l.maxSpeed), maxOf(points.map((p) => p.speedMps))]),
      avgHeartRateBpm: averageOf('hr'),
      avgPowerWatts: averageOf('power'),
      avgCadenceRpm: averageOf('cadence'),
    },
    title: titleFromFileName(fileName),
    description: notes,
    activityType,
    mixedSports: mixed,
    sourceDevice: activities.map((a) => childText(a, 'creator', 'name')).find(Boolean),
    originalFileName: fileName,
    originalFileFormat: 'TCX',
  });
}
