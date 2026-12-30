import { describe, expect, it } from 'vitest';
import type { WireActivitySummary, WireAthleteProfile } from '../../../src/holochain/contract';
import { decodeSealedActivity, decodeSealedProfile, encodeSealedContent } from '../../../src/holochain/sealedContent';

const summary: WireActivitySummary = {
  title: 'Harbour loop', description: 'easy\nday', activity_type: 'running', started_at: 1_760_000_000_000_000,
  distance_metres: 9_000, moving_time_sec: 2_900, elapsed_time_sec: 3_000, elevation_gain_metres: 40,
  avg_speed_mps: 3.1, max_speed_mps: 4.5, avg_heart_rate_bpm: 142, avg_power_watts: null, avg_cadence_rpm: null,
  route: { segments: [[[-3.1, 54.6], [-3.2, 54.7]]] }, elevation_profile: [10, 12], source_device: null,
  edited_totals: false, hide_biometrics: false, hide_map: false,
};
const profile: WireAthleteProfile = {
  display_name: 'Alice', bio: 'hills', location: 'Keswick', avatar_url: 'https://example.org/a.png', favourite_sports: ['running'],
};
const activity = (patch: Record<string, unknown>) =>
  decodeSealedActivity(encodeSealedContent({ type: 'activity', summary: { ...summary, ...patch } as WireActivitySummary }));
const person = (patch: Record<string, unknown>) =>
  decodeSealedProfile(encodeSealedContent({ type: 'profile', profile: { ...profile, ...patch } as WireAthleteProfile }));

describe('sealed content', () => {
  it('round-trips', () => {
    expect(activity({})).toEqual(summary);
    expect(person({})).toEqual(profile);
  });
  it('one kind never opens as the other', () => {
    expect(decodeSealedProfile(encodeSealedContent({ type: 'activity', summary }))).toBeNull();
    expect(decodeSealedActivity(encodeSealedContent({ type: 'profile', profile }))).toBeNull();
  });
  it('drops unknown fields', () => {
    expect(activity({ rawGpsTrack: [1], extra: 'x' })).toEqual(summary);
  });
  it.each([
    ['empty title', { title: ' ' }],
    ['long title', { title: 'é'.repeat(61) }],
    ['multi-line title', { title: 'a\nb' }],
    ['title of the wrong type', { title: { toString: 'x' } }],
    ['unknown sport', { activity_type: 'chess' }],
    ['negative distance', { distance_metres: -1 }],
    ['distance as text', { distance_metres: '5' }],
    ['huge distance', { distance_metres: 1e12 }],
    ['point out of range', { route: { segments: [[[0, 0], [0, 91]]] } }],
    ['one-point segment', { route: { segments: [[[0, 0]]] } }],
    ['too many points', { route: { segments: [Array(512).fill([0, 0]), Array(2).fill([0, 0])] } }],
    ['too many samples', { elevation_profile: Array(129).fill(1) }],
    ['missing flag', { hide_map: undefined }],
  ])('rejects an activity with %s', (_name, patch) => {
    expect(activity(patch)).toBeNull();
  });
  it('honours the hide flags even if hidden data was included', () => {
    const r = activity({ hide_map: true, hide_biometrics: true });
    expect(r?.route).toBeNull();
    expect(r?.avg_heart_rate_bpm).toBeNull();
  });
  it.each([
    ['script URL', { avatar_url: 'javascript:alert(1)' }],
    ['http URL', { avatar_url: 'http://example.org/a.png' }],
    ['URL with a space', { avatar_url: 'https://example.org/a b' }],
    ['empty name', { display_name: '' }],
    ['long bio', { bio: 'x'.repeat(501) }],
  ])('rejects a profile with %s', (_name, patch) => {
    expect(person(patch)).toBeNull();
  });
  it('rejects bytes that are not our JSON', () => {
    const bytes = (s: string) => new TextEncoder().encode(s);
    for (const b of [bytes(''), bytes('null'), bytes('[]'), bytes('{"version":2,"type":"activity"}'), new Uint8Array([0xff, 0xfe])]) {
      expect(decodeSealedActivity(b)).toBeNull();
    }
  });
});
