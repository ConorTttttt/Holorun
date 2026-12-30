import { describe, expect, it } from 'vitest';
import {
  exportActivityToGpx,
  generateSampleGpxContent,
  parseActivityFile,
} from '../../../src/domain/importers';
import type { ActivityEntry, HolochainRecord } from '../../../src/domain/types';
import { BASE_LAT, BASE_LNG, START, gpx, iso, latAt, textFile, trkpt } from './fixtures';

const parse = (content: string, name = 'morning_run.gpx') => parseActivityFile(textFile(name, content));
const track = (points: string, fields = '') => `<trk>${fields}<trkseg>${points}</trkseg></trk>`;
const tenPoints = (inner = '') =>
  Array.from({ length: 10 }, (_, i) => trkpt(i * 10, i * 30, inner)).join('');

describe('GPX: brand quirks (synthetic files)', () => {
  const garminExt = (p: string) =>
    `<extensions><${p}:TrackPointExtension><${p}:hr>150</${p}:hr><${p}:cad>86</${p}:cad></${p}:TrackPointExtension></extensions>`;
  const brands: Array<{ brand: string; creator: string; inner: string; power?: number }> = [
    { brand: 'Garmin Connect', creator: 'Garmin Connect', inner: garminExt('ns3') },
    {
      brand: 'Wahoo',
      creator: 'Wahoo ELEMNT',
      inner: garminExt('gpxtpx').replace('<extensions>', '<extensions><power>210</power>'),
      power: 210,
    },
    { brand: 'Coros', creator: 'COROS PACE 3', inner: garminExt('gpxtpx') },
    {
      brand: 'Suunto',
      creator: 'Suunto app',
      inner:
        '<extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>150</gpxtpx:hr><gpxtpx:cad>86</gpxtpx:cad></gpxtpx:TrackPointExtension><gpxpx:PowerExtension><gpxpx:PowerInWatts>210</gpxpx:PowerInWatts></gpxpx:PowerExtension></extensions>',
      power: 210,
    },
    {
      brand: 'Polar',
      creator: 'Polar Flow',
      inner: '<extensions><gpxdata:hr>150</gpxdata:hr><gpxdata:cadence>86</gpxdata:cadence></extensions>',
    },
  ];

  it.each(brands)('$brand', async ({ creator, inner, power }) => {
    const result = await parse(
      gpx(track(tenPoints(inner), '<type>running</type>'), `creator='${creator}'`),
    );
    expect(result).toMatchObject({
      sourceDevice: creator,
      activityType: 'running',
      startedAt: START,
      distanceMetres: 270,
      movingTimeSec: 90,
      elapsedTimeSec: 90,
      avgHeartRateBpm: 150,
      avgCadenceRpm: 172, // 86 one-footed = 172 steps/min
      originalFileFormat: 'GPX',
    });
    expect(result.avgPowerWatts).toBe(power);
    expect(result.rawGpsTrack).toHaveLength(10);
  });

  it('reads files whose core elements carry a namespace prefix', async () => {
    const plain = gpx(track(tenPoints(), '<type>cycling</type>'));
    const prefixed = plain.replace(/<(\/?)(gpx|trk|trkseg|trkpt|ele|time|type)\b/g, '<$1g:$2');
    expect(await parse(prefixed)).toMatchObject({ distanceMetres: 270, activityType: 'road_cycling' });
  });
});

describe('GPX: never invents data', () => {
  it('skips a point with a missing or empty lat/lon instead of placing it at 0,0', async () => {
    const broken = `<trkpt lat="${BASE_LAT}"><time>${iso(100)}</time></trkpt><trkpt lat="" lon=""><time>${iso(101)}</time></trkpt>`;
    const result = await parse(gpx(track(tenPoints() + broken)));
    expect(result.rawGpsTrack).toHaveLength(10);
    expect(result.distanceMetres).toBe(270);
  });

  it('skips out-of-range and exact 0,0 positions', async () => {
    const bad = [
      ['91', '10'],
      ['10', '181'],
      ['0', '0'],
      ['0.0', '-0.0'],
    ]
      .map(([lat, lon], i) => `<trkpt lat="${lat}" lon="${lon}"><time>${iso(91 + i)}</time></trkpt>`)
      .join('');
    const result = await parse(gpx(track(tenPoints() + bad)));
    expect(result.rawGpsTrack).toHaveLength(10);
    expect(result.distanceMetres).toBe(270);
  });

  it('keeps a genuine position on the equator or the prime meridian', async () => {
    const points = `<trkpt lat="0" lon="-20"><time>${iso(0)}</time></trkpt><trkpt lat="0" lon="-20.001"><time>${iso(30)}</time></trkpt>`;
    expect((await parse(gpx(track(points)))).rawGpsTrack).toHaveLength(2);
  });

  it('refuses a track with no times rather than dating it today', async () => {
    const points = [0, 1, 2, 3].map((i) => trkpt(null, i * 30)).join('');
    await expect(parse(gpx(track(points)))).rejects.toThrow(/no recorded times/);
  });

  it('drops the odd point without a time', async () => {
    const result = await parse(gpx(track(trkpt(null, 0) + tenPoints())));
    expect(result.startedAt).toBe(START);
    expect(result.rawGpsTrack).toHaveLength(10);
  });

  it('explains route-only files', async () => {
    const route = `<rte><rtept lat="${BASE_LAT}" lon="${BASE_LNG}"/></rte>`;
    await expect(parse(gpx(route))).rejects.toThrow(/planned route/);
  });

  it('treats empty sensor elements as missing, not zero', async () => {
    const points = tenPoints('<extensions><hr></hr><power/></extensions>').replace(/<ele>100<\/ele>/g, '<ele></ele>');
    const result = await parse(gpx(track(points)));
    expect(result.rawGpsTrack[0].ele).toBeUndefined();
    expect(result.avgPowerWatts).toBeUndefined();
    expect(result.detectedStreams).toEqual({
      gps: true, elevation: false, heartRate: false, power: false, cadence: false,
    });
  });

  it('reads a time without a zone as UTC', async () => {
    const zone = process.env.TZ;
    process.env.TZ = 'America/New_York';
    try {
      expect(new Date(START).getTimezoneOffset()).toBe(240); // the override is in effect
      const result = await parse(gpx(track(tenPoints().replace(/\.000Z/g, ''))));
      expect(result.startedAt).toBe(START);
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});

describe('GPX: structure', () => {
  it('does not count distance or time across a pause between segments', async () => {
    const before = [0, 1, 2].map((i) => trkpt(i * 10, i * 30)).join('');
    const after = [0, 1, 2].map((i) => trkpt(620 + i * 10, 5_000 + i * 30)).join('');
    const result = await parse(gpx(`<trk><trkseg>${before}</trkseg><trkseg>${after}</trkseg></trk>`));
    expect(result).toMatchObject({ distanceMetres: 120, movingTimeSec: 40, elapsedTimeSec: 640 });
  });

  it('takes title, description and type from the track, not from metadata or waypoints', async () => {
    const extras = `<metadata><author><name>Private Person</name></author><link href="x"><type>text/html</type></link></metadata><wpt lat="1" lon="1"><name>Home</name><desc>Door code</desc></wpt>`;
    const fields = '<name>Hill &amp; Dale <![CDATA[<loop>]]></name><type>trail_running</type>';
    const result = await parse(gpx(extras + track(tenPoints(), fields)));
    expect(result).toMatchObject({ title: 'Hill & Dale <loop>', description: '', activityType: 'running' });
    expect((await parse(gpx(extras + track(tenPoints())))).title).toBe('morning run');
  });

  it.each([
    ['road_running', 'running'],
    ['hiking trail', 'hiking'],
    ['mountaineering', 'hiking'],
    ['motorcycling', 'other'],
    ['VirtualRide', 'indoor_cycling'],
    ['mountain_biking', 'mountain_biking'],
    ['gravel_cycling', 'gravel_cycling'],
    ['open_water_swimming', 'swimming'],
  ])('maps type "%s" to %s', async (type, expected) => {
    expect((await parse(gpx(track(tenPoints(), `<type>${type}</type>`)))).activityType).toBe(expected);
  });

  it('leaves cadence alone when an exporter already wrote steps, and for cycling', async () => {
    const cad = (n: number) => `<extensions><cad>${n}</cad></extensions>`;
    const run = await parse(gpx(track(tenPoints(cad(174)), '<type>running</type>')));
    const ride = await parse(gpx(track(tenPoints(cad(88)), '<type>cycling</type>')));
    expect([run.avgCadenceRpm, ride.avgCadenceRpm]).toEqual([174, 88]);
  });
});

describe('GPX: hostile and broken files', () => {
  it('refuses entity definitions', async () => {
    const bomb = `<!DOCTYPE gpx [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;">]>${gpx(track(tenPoints(), '<name>&b;</name>'))}`;
    await expect(parse(bomb)).rejects.toThrow(/XML definitions/);
  });

  it.each([
    ['cut off', gpx(track(tenPoints())).slice(0, -60)],
    ['mismatched tags', '<gpx><trk></gpx></trk>'],
    ['nested too deeply', '<a>'.repeat(100) + '</a>'.repeat(100)],
    ['plain text', 'hello'],
  ])('rejects a file that is %s', async (_label, content) => {
    await expect(parse(content)).rejects.toThrow(/damaged or incomplete/);
  });

  it('rejects empty, oversized, foreign and unsupported files', async () => {
    await expect(parse('  ')).rejects.toThrow(/empty/);
    await expect(parse('<html><p>Sign in</p></html>')).rejects.toThrow(/not a GPX/);
    await expect(parse('x', 'notes.txt')).rejects.toThrow(/\.gpx, \.fit or \.tcx/);
    const huge = { name: 'a.gpx', size: 60 * 1024 * 1024 } as File;
    await expect(parseActivityFile(huge)).rejects.toThrow(/too large/);
  });

  it('never puts coordinates in an error', async () => {
    const files = [
      gpx(track(trkpt(0, 0))),
      gpx(track(trkpt(null, 0) + trkpt(null, 9))),
      gpx(track(tenPoints())).slice(0, -90),
      `<gpx><trk><trkseg><trkpt lat="${latAt(0)}" lon=${BASE_LNG}></trkpt></trkseg></trk></gpx>`,
    ];
    for (const content of files) {
      const error = await parse(content).then(() => null, (e: Error) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error?.message).not.toMatch(/\d+\.\d|30|15/);
    }
  });
});

describe('GPX: round trip with the app export', () => {
  it('writes one-footed cadence for other apps and reads it back as steps', async () => {
    const parsed = await parse(
      gpx(track(tenPoints('<extensions><cad>86</cad></extensions>'), '<type>running</type>')),
    );
    const record = {
      entry: { ...parsed, visibility: 'private', syncState: 'local_private' } as unknown as ActivityEntry,
    } as HolochainRecord<ActivityEntry>;
    const exported = exportActivityToGpx(record, {
      rawGpsTrack: parsed.rawGpsTrack,
      privacyZoneApplied: false,
    });
    expect(exported).toContain('<gpxtpx:cad>86</gpxtpx:cad>');
    expect(await parse(exported)).toMatchObject({ avgCadenceRpm: 172, distanceMetres: 270 });
  });

  it('still imports the built-in sample', async () => {
    const sample = generateSampleGpxContent();
    const result = await parse(sample.content, sample.fileName.replace('.gpx', '.GPX'));
    expect(result.activityType).toBe('running');
    expect(result.avgCadenceRpm).toBeGreaterThan(160);
    expect(result.avgCadenceRpm).toBeLessThan(180);
  });
});
