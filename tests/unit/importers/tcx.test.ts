import { describe, expect, it } from 'vitest';
import { parseActivityFile } from '../../../src/domain/importers';
import { START, tcx, tcxActivity, tcxLap, textFile } from './fixtures';

const parse = (content: string, name = 'lunch_session.tcx') => parseActivityFile(textFile(name, content));
const totals = (sec: number, metres: number, extra = '') =>
  `<TotalTimeSeconds>${sec}</TotalTimeSeconds><DistanceMeters>${metres}</DistanceMeters>${extra}`;
const steady = (fromSec: number, fromMetres: number, extra = {}) =>
  Array.from({ length: 6 }, (_, i) => ({
    sec: fromSec + i * 10,
    metres: fromMetres + i * 30,
    distance: fromMetres + i * 30,
    ...extra,
  }));

describe('TCX (synthetic files)', () => {
  it('joins back-to-back laps and reads sensors, notes and creator', async () => {
    const extension = '<ns3:TPX><ns3:Speed>3.0</ns3:Speed><ns3:RunCadence>85</ns3:RunCadence><ns3:Watts>240</ns3:Watts></ns3:TPX>';
    const result = await parse(
      tcx(
        tcxActivity(
          'Running',
          tcxLap(0, totals(60, 180), [steady(0, 0, { hr: 140, extension })]) +
            tcxLap(60, totals(50, 150), [steady(60, 180, { hr: 160, extension })]) +
            '<Notes>Easy &amp; flat</Notes><Creator xsi:type="Device_t"><Name>Garmin Forerunner 965</Name><UnitId>123456</UnitId></Creator>',
        ),
      ),
      'Lunch_Session.TCX',
    );
    expect(result).toMatchObject({
      title: 'Lunch Session',
      description: 'Easy & flat',
      activityType: 'running',
      startedAt: START,
      distanceMetres: 330,
      movingTimeSec: 110,
      elapsedTimeSec: 110,
      avgHeartRateBpm: 150,
      avgPowerWatts: 240,
      avgCadenceRpm: 170,
      sourceDevice: 'Garmin Forerunner 965',
      originalFileFormat: 'TCX',
    });
    expect(JSON.stringify(result)).not.toContain('123456');
  });

  it('treats a second track in a lap as a pause', async () => {
    const result = await parse(
      tcx(tcxActivity('Biking', tcxLap(0, totals(100, 300), [steady(0, 0), steady(650, 4_000)]))),
    );
    expect(result).toMatchObject({
      activityType: 'road_cycling', distanceMetres: 300, movingTimeSec: 100, elapsedTimeSec: 700,
    });
  });

  it('imports an indoor ride whose points have no position', async () => {
    const points = [0, 10, 20, 30].map((sec) => ({
      sec, distance: sec * 8, hr: 130 + sec, cadence: 90, extension: '<x:TPX><x:Watts>200</x:Watts></x:TPX>',
    }));
    const result = await parse(
      tcx(tcxActivity('Biking', tcxLap(0, totals(30, 240, '<MaximumSpeed>9.5</MaximumSpeed>'), [points]))),
    );
    expect(result).toMatchObject({
      rawGpsTrack: [], distanceMetres: 240, movingTimeSec: 30, avgSpeedMps: 8, maxSpeedMps: 9.5,
      avgHeartRateBpm: 145, avgPowerWatts: 200, avgCadenceRpm: 90,
      detectedStreams: { gps: false, elevation: false, heartRate: true, power: true, cadence: true },
    });
  });

  it('falls back to lap totals when there are no trackpoints, weighting averages by lap time', async () => {
    const hr = (n: number) => `<AverageHeartRateBpm><Value>${n}</Value></AverageHeartRateBpm>`;
    const result = await parse(
      tcx(tcxActivity('Other', tcxLap(0, totals(300, 0, hr(100)), []) + tcxLap(300, totals(100, 0, hr(140)), []))),
    );
    expect(result).toMatchObject({
      startedAt: START, movingTimeSec: 400, distanceMetres: 0, avgHeartRateBpm: 110, activityType: 'other',
    });
  });

  it('uses the device distance when GPS only caught a stray fix (treadmill)', async () => {
    const points = steady(0, 0).map((p, i) => ({ ...p, metres: i % 2, distance: i * 30 }));
    const result = await parse(tcx(tcxActivity('Running', tcxLap(0, totals(50, 150), [points]))));
    expect(result).toMatchObject({ distanceMetres: 150, movingTimeSec: 50, avgSpeedMps: 3 });
  });

  it('merges a multisport session as "other" without mixing cadence units', async () => {
    const body = `<MultiSportSession><Id>x</Id><FirstSport>${tcxActivity('Biking', tcxLap(0, totals(50, 150), [steady(0, 0, { cadence: 90 })]))}</FirstSport><NextSport>${tcxActivity('Running', tcxLap(60, totals(50, 150), [steady(60, 180, { cadence: 85 })]))}</NextSport></MultiSportSession>`;
    const result = await parse(tcx(body));
    expect(result.activityType).toBe('other');
    expect(result.avgCadenceRpm).toBeUndefined();
    expect(result.rawGpsTrack).toHaveLength(12);
  });

  it('tolerates leading blanks before the XML declaration', async () => {
    const content = tcx(tcxActivity('Running', tcxLap(0, totals(50, 150), [steady(0, 0)])));
    expect((await parse(`\uFEFF         ${content}`)).distanceMetres).toBe(150);
  });

  it('explains files that are not one recorded activity', async () => {
    const one = tcxActivity('Running', tcxLap(0, totals(50, 150), [steady(0, 0)]));
    await expect(parse(tcx(one + one))).rejects.toThrow(/several activities/);
    await expect(
      parse('<TrainingCenterDatabase><Courses><Course/></Courses></TrainingCenterDatabase>'),
    ).rejects.toThrow(/planned course/);
    await expect(parse('<gpx></gpx>')).rejects.toThrow(/not a TCX/);
    await expect(parse(tcx(tcxActivity('Running', tcxLap(0, '', []))))).rejects.toThrow(/how long/);
    await expect(parse(`<!DOCTYPE x>${tcx(one)}`)).rejects.toThrow(/XML definitions/);
  });
});
