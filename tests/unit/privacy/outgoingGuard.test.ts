import { describe, expect, it } from 'vitest';
import {
  assertSafeOutgoingPayload,
  redactForLog,
  UnsafeOutgoingPayloadError,
} from '../../../src/privacy/outgoingGuard';

const SECRET = 'S3CRET-VALUE-do-not-echo';
const hash = () => new Uint8Array(39).fill(7);

function expectRejected(payload: unknown, reason?: string) {
  try {
    assertSafeOutgoingPayload('create_activity', payload);
  } catch (err) {
    expect(err).toBeInstanceOf(UnsafeOutgoingPayloadError);
    const e = err as UnsafeOutgoingPayloadError;
    expect(e.code).toBe('UNSAFE_OUTGOING_PAYLOAD');
    expect(e.message).not.toContain(SECRET);
    expect(e.message).not.toContain('54.6');
    if (reason) expect(e.reason).toBe(reason);
    return e;
  }
  throw new Error('payload was not rejected');
}

describe('assertSafeOutgoingPayload', () => {
  const forbiddenKeys = [
    'rawGpsTrack', 'raw_gps_track', 'gpsPoints', 'gps_points', 'originalFileName', 'original_file_name',
    'trueLat', 'true_lng', 'maskedCenterLat', 'masked_center_lng', 'privacyZones', 'passphrase',
    'saltB64', 'salt_b64', 'verifierIvB64', 'verifierCipherB64', 'verifier_cipher_b64', 'cipherB64',
    'ivB64', 'vaultKey', 'privateData', 'telemetry', 'password', 'cap_secret', 'token',
  ];
  for (const key of forbiddenKeys) {
    it(`rejects forbidden key "${key}" (nested)`, () => {
      const e = expectRejected({ summary: { route: null, nested: [{ [key]: SECRET }] } }, 'forbidden_key');
      expect(e.path).toBe(`summary.nested[0].${key}`);
    });
  }

  it('rejects per-sample series arrays (hr, power, cadence, time)', () => {
    for (const key of ['hr', 'power', 'cadence', 'time', 'timestamps', 'heart_rate']) {
      expectRejected({ summary: { [key]: [120, 121, 122] } }, 'sample_series');
    }
  });

  it('allows aggregate scalars with similar names', () => {
    expect(() => assertSafeOutgoingPayload('x', { avg_heart_rate_bpm: 140, avg_power_watts: 200, avg_cadence_rpm: 90 })).not.toThrow();
  });

  it('rejects GPS-point shaped objects / coordinate keys', () => {
    expectRejected({ summary: { start: { lat: 54.6013, lng: -3.13 } } }, 'coordinate_key');
    expectRejected({ latitude: 54.6 }, 'coordinate_key');
  });

  it('rejects CryptoKey objects', async () => {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt']);
    expectRejected({ input: { k: key } }, 'crypto_key');
  });

  it('rejects large binary blobs and file contents', () => {
    expectRejected({ data: new Uint8Array(4096) }, 'binary_blob');
    expectRejected({ description: '<?xml version="1.0"?><gpx version="1.1"><trk>' }, 'file_content');
    expectRejected({ description: 'x'.repeat(10_000) }, 'oversized_string');
    expectRejected({ list: new Array(600).fill(1) }, 'oversized_array');
  });

  it('accepts a valid snake_case create_activity payload with 39-byte hashes', () => {
    const payload = {
      summary: {
        title: 'Run', description: '', activity_type: 'running', started_at: 1_700_000_000_000_000,
        distance_metres: 1000, moving_time_sec: 300, elapsed_time_sec: 300, elevation_gain_metres: 0,
        avg_speed_mps: 3, max_speed_mps: 4, avg_heart_rate_bpm: null, avg_power_watts: null,
        avg_cadence_rpm: null, route: { segments: [[[8.5, 47.3], [8.51, 47.31]]] },
        elevation_profile: [1, 2], source_device: null, edited_totals: false, hide_biometrics: false, hide_map: false,
      },
      visibility: 'public',
      confirm_public: true,
      club_hash: hash(),
      previous_action_hash: hash(),
    };
    expect(() => assertSafeOutgoingPayload('create_activity', payload)).not.toThrow();
  });

  it('handles cycles without looping', () => {
    const a: Record<string, unknown> = { title: 'x' };
    a.self = a;
    expect(() => assertSafeOutgoingPayload('x', a)).not.toThrow();
  });
});

describe('redactForLog', () => {
  it('redacts secrets, coordinates, routes, error messages and URL query strings', () => {
    const err = Object.assign(new Error(`conductor said ${SECRET}`), { code: 'CONDUCTOR_ERROR' });
    const out = redactForLog({
      passphrase: SECRET,
      zone: { trueLat: 54.6, trueLng: -3.1, label: 'Home' },
      summary: { route: { segments: [[[1, 2]]] }, title: 'ok' },
      err,
      url: `ws://127.0.0.1:1234/?token=${SECRET}`,
      key: new Uint8Array(32),
    });
    const s = JSON.stringify(out);
    expect(s).not.toContain(SECRET);
    expect(s).not.toContain('54.6');
    expect(s).toContain('"title":"ok"');
    expect(s).toContain('CONDUCTOR_ERROR');
  });
});
