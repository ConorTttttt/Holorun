import {
  ImportError,
  type ParsedImportActivity,
  type Sample,
  normaliseSportType,
  sensorFields,
  summariseImport,
  titleFromFileName,
  validPosition,
} from './common';
import { type XmlNode, childText, childrenNamed, descendant, parseXml, toNumber, toTimeMs } from './xml';

/** `time` stays undefined when the file has none; it is never made up. */
type RawPoint = Partial<Sample>;

function readTrackPoint(node: XmlNode<RawPoint>): RawPoint {
  const sensor = (...names: string[]) => toNumber(descendant(node, names)?.text);
  return {
    time: toTimeMs(childText(node, 'time')),
    ...validPosition(toNumber(node.attrs.lat), toNumber(node.attrs.lon)),
    ...sensorFields({
      ele: toNumber(childText(node, 'ele')),
      hr: sensor('hr', 'heartrate'),
      cadence: sensor('cad', 'cadence', 'runcadence'),
      power: sensor('power', 'watts', 'powerinwatts'),
    }),
  };
}

export function parseGpxString(xmlText: string, fileName: string): ParsedImportActivity {
  if (!xmlText.trim()) throw new ImportError('The selected GPX file is empty.');

  let pointCount = 0;
  const root = parseXml<RawPoint>(xmlText, (node) => {
    if (node.name !== 'trkpt') return;
    pointCount += 1;
    node.data = readTrackPoint(node);
    node.children = [];
  });
  if (root.name !== 'gpx') throw new ImportError('This file is not a GPX activity file.');
  if (pointCount === 0) {
    throw new ImportError(
      'This GPX file has no recorded track. It may be a planned route or a list of waypoints.',
    );
  }

  const tracks = childrenNamed(root, 'trk');
  let timedCount = 0;
  const segments = tracks.flatMap((trk) =>
    childrenNamed(trk, 'trkseg').map((seg) => {
      const samples: Sample[] = [];
      for (const { data } of childrenNamed(seg, 'trkpt')) {
        if (data?.time !== undefined) samples.push({ ...data, time: data.time });
      }
      timedCount += samples.length;
      return samples;
    }),
  );
  // A few points without a time are skipped; without times on most, this is not a recording.
  if (timedCount < 2 || timedCount < pointCount / 2) {
    throw new ImportError(
      'This GPX file has no recorded times, so it looks like a planned route. Please export the recorded activity instead.',
    );
  }
  const usable = segments.flat();
  if (
    usable.filter((s) => s.lat !== undefined).length < 2 &&
    !usable.some((s) => s.hr !== undefined || s.power !== undefined || s.cadence !== undefined)
  ) {
    throw new ImportError('This GPX file does not contain enough valid GPS track points.');
  }

  // Only the track's own fields: <metadata> also holds the author's name and link types.
  const metadata = childrenNamed(root, 'metadata')[0];
  const fromTracks = (name: string) => tracks.map((t) => childText(t, name)).find(Boolean);

  return summariseImport({
    segments,
    totals: {},
    title: fromTracks('name') ?? childText(metadata, 'name') ?? titleFromFileName(fileName),
    description: fromTracks('desc') ?? childText(metadata, 'desc'),
    activityType: normaliseSportType(fromTracks('type')),
    sourceDevice: root.attrs.creator,
    originalFileName: fileName,
    originalFileFormat: 'GPX',
  });
}
