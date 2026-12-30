import { CrcCalculator } from '@garmin/fitsdk';
import { describe, expect, it, vi } from 'vitest';
import { parseActivityFile } from '../../../src/domain/importers';
import { type FitMesg, GARMIN_ID, START, at, fitBytes, fitFile, position, semicircles } from './fixtures';

const parse = (mesgs: FitMesg[] | Uint8Array, name = 'evening_run.fit') =>
  parseActivityFile(fitFile(name, mesgs));
const session = (sec: number, metres: number, extra = {}): FitMesg => [
  'SESSION',
  {
    timestamp: at(sec), startTime: at(0), sport: 'running', subSport: 'generic',
    totalTimerTime: sec, totalElapsedTime: sec, totalDistance: metres, ...extra,
  },
];
const record = (sec: number, extra = {}): FitMesg => ['RECORD', { timestamp: at(sec), ...extra }];
const run = (fromSec: number, fromMetres: number, extra = {}): FitMesg[] =>
  Array.from({ length: 6 }, (_, i) =>
    record(fromSec + i * 10, { ...position(fromMetres + i * 30), ...extra }),
  );
const timer = (sec: number, eventType: string): FitMesg => [
  'EVENT', { timestamp: at(sec), event: 'timer', eventType },
];

describe('FIT (synthetic files)', () => {
  it('imports an outdoor run and reports cadence in steps', async () => {
    const result = await parse([
      GARMIN_ID,
      ...run(0, 0, { heartRate: 150, cadence: 85, fractionalCadence: 0.5, power: 250, enhancedAltitude: 120 }),
      session(50, 150),
    ], 'evening_run.FIT');
    expect(result).toMatchObject({
      title: 'evening run', activityType: 'running', startedAt: START, distanceMetres: 150,
      movingTimeSec: 50, avgHeartRateBpm: 150, avgCadenceRpm: 171, avgPowerWatts: 250,
      sourceDevice: 'Garmin Forerunner 965', originalFileFormat: 'FIT',
    });
    expect(result.rawGpsTrack[0]).toMatchObject({ ele: 120, cadence: 171 });
  });

  it('keeps heart rate, power and cadence of an indoor ride', async () => {
    const records = [0, 10, 20].map((sec) => record(sec, { heartRate: 120 + sec, power: 200, cadence: 90 }));
    const result = await parse([
      GARMIN_ID, ...records,
      session(20, 180, { sport: 'cycling', subSport: 'indoorCycling', enhancedMaxSpeed: 10 }),
    ]);
    expect(result).toMatchObject({
      activityType: 'indoor_cycling', rawGpsTrack: [], distanceMetres: 180, movingTimeSec: 20,
      avgHeartRateBpm: 130, avgPowerWatts: 200, avgCadenceRpm: 90, maxSpeedMps: 10,
      detectedStreams: { gps: false, heartRate: true, power: true, cadence: true },
    });
  });

  it('uses session averages when there are no records, and accepts sessions without distance', async () => {
    const result = await parse([
      GARMIN_ID,
      session(1800, 0, { sport: 'training', subSport: 'strengthTraining', avgHeartRate: 118 }),
    ]);
    expect(result).toMatchObject({
      activityType: 'other', distanceMetres: 0, movingTimeSec: 1800, avgHeartRateBpm: 118, startedAt: START,
    });
  });

  it('does not count distance or time across a timer pause', async () => {
    const result = await parse([
      GARMIN_ID, timer(0, 'start'), ...run(0, 0), timer(51, 'stopAll'), timer(650, 'start'),
      ...run(650, 4_000), timer(700, 'stopAll'), session(700, 300, { totalTimerTime: 101 }),
    ]);
    expect(result).toMatchObject({ distanceMetres: 300, movingTimeSec: 100, elapsedTimeSec: 700 });
  });

  it('combines a triathlon instead of calling it all a swim', async () => {
    const leg = (sport: string, start: number, metres: number): FitMesg => [
      'SESSION',
      { timestamp: at(start + 50), startTime: at(start), sport, totalTimerTime: 50, totalElapsedTime: 50, totalDistance: metres },
    ];
    const result = await parse([
      GARMIN_ID,
      ...[0, 50, 60, 110, 120, 170].map((sec) => record(sec, { cadence: 80, heartRate: 140 })),
      leg('swimming', 0, 40), leg('transition', 50, 5), leg('cycling', 60, 400), leg('running', 120, 150),
    ]);
    expect(result).toMatchObject({ activityType: 'other', distanceMetres: 595, movingTimeSec: 200, avgHeartRateBpm: 140 });
    expect(result.avgCadenceRpm).toBeUndefined();
  });

  it('ignores 0,0 fixes and reads positions within metres of the equator as semicircles', async () => {
    const points = [0, 1, 2].map((i) =>
      record(20 + i * 10, { positionLat: 100, positionLong: semicircles(-20) + i * 3_000 }),
    );
    const result = await parse([
      GARMIN_ID, record(0, { positionLat: 0, positionLong: 0 }), ...points, session(40, 56),
    ]);
    expect(result.rawGpsTrack).toHaveLength(3);
    expect(Math.abs(result.rawGpsTrack[0].lat)).toBeLessThan(0.001);
    expect(result.distanceMetres).toBeLessThan(100);
  });

  it.each([
    ['course', /planned course/],
    ['settings', /settings file/],
    ['monitoringB', /daily activity log/],
    ['goals', /another kind/],
  ])('refuses a %s file', async (type, message) => {
    const id: FitMesg = ['FILE_ID', { type, manufacturer: 'garmin', product: 1 }];
    await expect(parse([id, ...run(0, 0)])).rejects.toThrow(message);
  });

  it('refuses truncated or corrupted files instead of importing part of them', async () => {
    const bytes = fitBytes([GARMIN_ID, ...run(0, 0), ...run(60, 180), session(110, 330)]);
    await expect(parse(bytes.slice(0, Math.floor(bytes.length * 0.7)))).rejects.toThrow(/damaged or incomplete/);
    const corrupt = bytes.slice();
    corrupt[Math.floor(bytes.length / 2)] ^= 0xff;
    await expect(parse(corrupt)).rejects.toThrow(/damaged or incomplete/);
    await expect(parse(new Uint8Array([1, 2, 3]))).rejects.toThrow(/not a FIT/);
    await expect(parse(new Uint8Array())).rejects.toThrow(/empty/);
  });

  it('accepts stray bytes after an intact file', async () => {
    const bytes = fitBytes([GARMIN_ID, ...run(0, 0), session(50, 150)]);
    const padded = new Uint8Array(bytes.length + 8);
    padded.set(bytes);
    expect((await parse(padded)).distanceMetres).toBe(150);
  });

  it('explains the compressed-timestamp layout the SDK cannot decode', async () => {
    // Definition: local 0, record message (20), one uint8 field (3 = heart_rate); then one data
    // message with a compressed-timestamp header (bit 7 set).
    const data = [0x40, 0, 0, 20, 0, 1, 3, 1, 2, 0x81, 150];
    const bytes = new Uint8Array([14, 0x20, 0, 0, data.length, 0, 0, 0, 0x2e, 0x46, 0x49, 0x54, 0, 0, ...data, 0, 0]);
    const crc = CrcCalculator.calculateCRC(bytes, 0, 14 + data.length);
    bytes.set([crc & 0xff, crc >> 8], 14 + data.length);
    await expect(parse(bytes)).rejects.toThrow(/older layout.*TCX or GPX/);
  });

  describe('source device', () => {
    const id = (fields: object): FitMesg => ['FILE_ID', { type: 'activity', ...fields }];
    const info = (deviceIndex: number, fields: object): FitMesg => [
      'DEVICE_INFO', { timestamp: at(0), deviceIndex, ...fields },
    ];
    const strap = info(1, { manufacturer: 'garmin', product: 3299, productName: 'HRM strap' });
    it.each<[string, FitMesg[], string | undefined]>([
      ['a paired strap listed first (Wahoo-like)', [
        id({ manufacturer: 'wahooFitness', product: 31 }), strap,
        info(0, { manufacturer: 'wahooFitness', productName: 'ELEMNT BOLT' }),
      ], 'Wahoo ELEMNT BOLT'],
      ['brand already in the name (Coros-like)', [id({ manufacturer: 'coros', product: 1, productName: 'COROS PACE 3' })], 'COROS PACE 3'],
      ['brand only (Polar-like)', [id({ manufacturer: 'polarElectro', product: 5 }), strap], 'Polar'],
      ['name only in file_id (Suunto-like)', [id({ manufacturer: 'suunto', product: 5, productName: 'Suunto Race' })], 'Suunto Race'],
      ['nothing but a strap', [id({}), strap], undefined],
    ])('%s', async (_label, mesgs, expected) => {
      expect((await parse([...mesgs, ...run(0, 0), session(50, 150)])).sourceDevice).toBe(expected);
    });
  });

  it('writes nothing to the console', async () => {
    const spies = (['log', 'warn', 'error', 'info'] as const).map((m) => vi.spyOn(console, m));
    await parse([GARMIN_ID, ...run(0, 0), session(50, 150)]);
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });
});
