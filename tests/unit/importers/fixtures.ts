import { Encoder, Profile } from '@garmin/fitsdk';

/**
 * SYNTHETIC fixtures. Nothing here came from a real device or person: coordinates are invented
 * points in the open South Atlantic, and the brand variants only imitate known export quirks
 * (creator strings, namespace prefixes, element names).
 */
export const START = Date.UTC(2026, 4, 3, 6, 0, 0);
export const BASE_LAT = -30.5;
export const BASE_LNG = -15.25;
/** Metres north per degree with the app's Earth radius. */
const METRES_PER_DEGREE = (6_371_000 * Math.PI) / 180;

export const iso = (sec: number) => new Date(START + sec * 1000).toISOString();
export const latAt = (metres: number) => BASE_LAT + metres / METRES_PER_DEGREE;

export function textFile(name: string, content: string): File {
  return new File([content], name);
}

export function trkpt(sec: number | null, metres: number, inner = ''): string {
  const time = sec === null ? '' : `<time>${iso(sec)}</time>`;
  return `<trkpt lat="${latAt(metres)}" lon="${BASE_LNG}"><ele>100</ele>${time}${inner}</trkpt>`;
}

export function gpx(body: string, attrs = 'creator="Synthetic"'): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" ${attrs} xmlns="http://www.topografix.com/GPX/1/1">${body}</gpx>`;
}

export interface TcxPointSpec {
  sec: number;
  metres?: number;
  distance?: number;
  hr?: number;
  cadence?: number;
  extension?: string;
}

export function tcxPoint(p: TcxPointSpec): string {
  return [
    `<Trackpoint><Time>${iso(p.sec)}</Time>`,
    p.metres === undefined
      ? ''
      : `<Position><LatitudeDegrees>${latAt(p.metres)}</LatitudeDegrees><LongitudeDegrees>${BASE_LNG}</LongitudeDegrees></Position><AltitudeMeters>50</AltitudeMeters>`,
    p.distance === undefined ? '' : `<DistanceMeters>${p.distance}</DistanceMeters>`,
    p.hr === undefined ? '' : `<HeartRateBpm><Value>${p.hr}</Value></HeartRateBpm>`,
    p.cadence === undefined ? '' : `<Cadence>${p.cadence}</Cadence>`,
    p.extension ? `<Extensions>${p.extension}</Extensions>` : '',
    '</Trackpoint>',
  ].join('');
}

export function tcxLap(startSec: number, totals: string, tracks: TcxPointSpec[][]): string {
  return `<Lap StartTime="${iso(startSec)}">${totals}${tracks
    .map((t) => `<Track>${t.map(tcxPoint).join('')}</Track>`)
    .join('')}</Lap>`;
}

export function tcxActivity(sport: string, body: string): string {
  return `<Activity Sport="${sport}"><Id>${iso(0)}</Id>${body}</Activity>`;
}

export function tcx(activities: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2" xmlns:ns3="http://www.garmin.com/xmlschemas/ActivityExtension/v2" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><Activities>${activities}</Activities></TrainingCenterDatabase>`;
}

type Fields = Record<string, unknown>;
export const at = (sec: number) => new Date(START + sec * 1000);
export const semicircles = (deg: number) => Math.round((deg * 2 ** 31) / 180);
export const position = (metres: number) => ({
  positionLat: semicircles(latAt(metres)),
  positionLong: semicircles(BASE_LNG),
});

export type FitMesg = [keyof typeof Profile.MesgNum, Fields];

export function fitBytes(mesgs: FitMesg[]): Uint8Array {
  const encoder = new Encoder();
  for (const [name, fields] of mesgs) {
    encoder.writeMesg({ mesgNum: Profile.MesgNum[name], ...fields } as never);
  }
  return encoder.close();
}

export const GARMIN_ID: FitMesg = [
  'FILE_ID',
  { type: 'activity', manufacturer: 'garmin', product: 4315, timeCreated: at(0) },
];

export function fitFile(name: string, mesgs: FitMesg[] | Uint8Array): File {
  const bytes = mesgs instanceof Uint8Array ? mesgs : fitBytes(mesgs);
  return new File([bytes.slice().buffer as ArrayBuffer], name);
}
