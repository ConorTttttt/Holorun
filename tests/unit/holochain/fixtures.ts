/**
 * UNIT-TEST FIXTURES ONLY. Hashes are generated with @holochain/client's `fake*Hash`
 * helpers (valid 39-byte HoloHashes with correct type prefixes and DHT location bytes).
 * They are never used outside tests/unit and never presented as network data.
 */
import { fakeActionHash, fakeAgentPubKey, fakeDnaHash, fakeEntryHash } from '@holochain/client';
import type { WireActivityRecord, WireActivitySummary, WireRecordMeta } from '../../../src/holochain/contract';

export async function unitFixtureHashes() {
  return {
    action: await fakeActionHash(1),
    action2: await fakeActionHash(2),
    entry: await fakeEntryHash(3),
    agent: await fakeAgentPubKey(4),
    agent2: await fakeAgentPubKey(5),
    dna: await fakeDnaHash(6),
  };
}

export function wireSummary(overrides: Partial<WireActivitySummary> = {}): WireActivitySummary {
  return {
    title: 'Unit fixture ride',
    description: 'desc',
    activity_type: 'road_cycling',
    started_at: 1_765_000_000_123_456,
    distance_metres: 40_000,
    moving_time_sec: 4_000,
    elapsed_time_sec: 4_200,
    elevation_gain_metres: 300,
    avg_speed_mps: 10,
    max_speed_mps: 15,
    avg_heart_rate_bpm: 140,
    avg_power_watts: null,
    avg_cadence_rpm: null,
    route: { segments: [[[0, 51], [0.001, 51.001]], [[0.01, 51.01], [0.011, 51.011], [0.012, 51.012]]] },
    elevation_profile: [1, 2, 3],
    source_device: null,
    edited_totals: false,
    hide_biometrics: false,
    hide_map: false,
    ...overrides,
  };
}

export async function wireMeta(updated: number | null = null): Promise<WireRecordMeta> {
  const h = await unitFixtureHashes();
  return {
    original_action_hash: h.action,
    action_hash: updated === null ? h.action : h.action2,
    entry_hash: h.entry,
    author: h.agent,
    created_at: 1_765_000_000_999_999,
    updated_at: updated,
  };
}

export async function wireActivity(overrides: Partial<WireActivityRecord> = {}): Promise<WireActivityRecord> {
  return {
    meta: await wireMeta(),
    summary: wireSummary(),
    visibility: 'public',
    sharing_status: 'published',
    club_hash: null,
    ...overrides,
  };
}
