/**
 * Contract tests: the TypeScript wire layer must mirror the Rust DTO crate and the
 * integrity entry structs (docs/API_CONTRACT.md "Sources of truth").
 */
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { UI_CALLABLE_FUNCTIONS, SHARING_CALLABLE_FUNCTIONS, SHARING_ZOME, COORDINATOR_ZOMES, LIMITS } from '../../../src/holochain/contract';
import { sanitisedSummaryToWire } from '../../../src/holochain/mappers';
import { SEALED_BOUNDS } from '../../../src/holochain/sealedContent';

const root = path.resolve(__dirname, '../../..');
const apiRs = fs.readFileSync(path.join(root, 'crates/trailmesh_api/src/lib.rs'), 'utf8');
const integrityDir = path.join(root, 'dnas/trailmesh/zomes/integrity/trailmesh_integrity/src');
const activityRs = fs.readFileSync(path.join(integrityDir, 'activity.rs'), 'utf8');
const typesRs = fs.readFileSync(path.join(integrityDir, 'types.rs'), 'utf8');

const sharingRs = fs.readFileSync(path.join(root, 'dnas/sharing/zomes/coordinator/sharing/src/lib.rs'), 'utf8');

function rustCallable(name: 'UI_CALLABLE_FUNCTIONS' | 'SHARING_CALLABLE_FUNCTIONS'): Array<[string, string]> {
  const block = new RegExp(`pub const ${name}[^=]*=\\s*&\\[([\\s\\S]*?)\\];`).exec(apiRs);
  if (!block) throw new Error(`${name} not found in trailmesh_api`);
  return [...block[1].matchAll(/\(\s*"([a-z_]+)"\s*,\s*"([a-z_]+)"\s*\)/g)].map((m) => [m[1], m[2]]);
}

function rustStructFields(src: string, name: string): string[] {
  const m = new RegExp(`pub struct ${name}\\s*\\{([\\s\\S]*?)\\n\\}`).exec(src);
  if (!m) throw new Error(`struct ${name} not found`);
  return [...m[1].matchAll(/^\s*pub\s+([a-z_0-9]+)\s*:/gm)].map((x) => x[1]);
}

function rustConst(name: string): number {
  const m = new RegExp(`pub const ${name}: usize = ([0-9_]+);`).exec(typesRs);
  if (!m) throw new Error(`const ${name} not found`);
  return Number(m[1].replace(/_/g, ''));
}

describe('UI_CALLABLE_FUNCTIONS contract', () => {
  it('TypeScript list equals trailmesh_api::UI_CALLABLE_FUNCTIONS (same order)', () => {
    const rust = rustCallable('UI_CALLABLE_FUNCTIONS');
    expect(rust.length).toBeGreaterThan(30);
    expect(UI_CALLABLE_FUNCTIONS.map(([z, f]) => [z, f])).toEqual(rust);
  });
  it('only coordinator zomes are callable; no duplicates; no integrity zome', () => {
    const keys = UI_CALLABLE_FUNCTIONS.map(([z, f]) => `${z}.${f}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const [z] of UI_CALLABLE_FUNCTIONS) expect(COORDINATOR_ZOMES).toContain(z);
    expect(keys.some((k) => k.startsWith('trailmesh_integrity.'))).toBe(false);
  });
});

describe('SHARING_CALLABLE_FUNCTIONS contract', () => {
  it('lists every function of the sharing coordinator and no test-only probe', () => {
    const released = sharingRs.split('mod probe {')[0];
    const rust = [...released.matchAll(/#\[hdk_extern\]\s*pub fn ([a-z_]+)/g)].map((m) => m[1]).sort();
    expect(rust.length).toBeGreaterThan(10);
    expect(rust.some((f) => f.startsWith('probe_'))).toBe(false);
    expect(SHARING_CALLABLE_FUNCTIONS.map(([, f]) => f).sort()).toEqual(rust);
    expect(SHARING_CALLABLE_FUNCTIONS.every(([z]) => z === SHARING_ZOME)).toBe(true);
    expect(COORDINATOR_ZOMES as readonly string[]).not.toContain(SHARING_ZOME); // calls are routed by zome name
  });
  it('TypeScript list equals trailmesh_api::SHARING_CALLABLE_FUNCTIONS, which the mobile app signs for', () => {
    expect(SHARING_CALLABLE_FUNCTIONS.map(([z, f]) => [z, f])).toEqual(rustCallable('SHARING_CALLABLE_FUNCTIONS'));
  });
  it('field sets of the sharing inputs and views', () => {
    expect(rustStructFields(sharingRs, 'PublishInput').sort()).toEqual(['body', 'kind', 'reference']);
    expect(rustStructFields(sharingRs, 'ListSealedInput').sort()).toEqual(['kind', 'limit', 'owner']);
    expect(rustStructFields(sharingRs, 'SealedView').sort()).toEqual(['created_at', 'entry_hash', 'epoch', 'opened', 'record']);
    expect(rustStructFields(sharingRs, 'SharingInfo').sort()).toEqual(['agent', 'enabled', 'private_profile']);
  });
  it('bounds for opened content equal the public ones', () => {
    for (const [name, value] of Object.entries(SEALED_BOUNDS)) expect(value, name).toBe(rustConst(name));
  });
});

describe('wire field names mirror Rust structs', () => {
  it('ActivitySummary keys produced by sanitisedSummaryToWire equal the Rust fields', () => {
    const wire = sanitisedSummaryToWire({
      title: 't', description: 'd', activityType: 'running', startedAt: 1, distanceMetres: 1,
      movingTimeSec: 1, elapsedTimeSec: 1, elevationGainMetres: 0, avgSpeedMps: 1, maxSpeedMps: 1,
      avgHeartRateBpm: null, avgPowerWatts: null, avgCadenceRpm: null, route: null,
      elevationProfile: [], sourceDevice: null, editedTotals: false, hideBiometrics: false, hideMap: false,
    } as never);
    expect(Object.keys(wire).sort()).toEqual(rustStructFields(activityRs, 'ActivitySummary').sort());
  });
  it('CreateActivityInput / RecordMeta / ActivityRecord field sets', () => {
    expect(rustStructFields(apiRs, 'CreateActivityInput').sort()).toEqual(['club_hash', 'confirm_public', 'summary', 'visibility']);
    expect(rustStructFields(apiRs, 'RecordMeta').sort()).toEqual(
      ['action_hash', 'author', 'created_at', 'entry_hash', 'original_action_hash', 'updated_at'],
    );
    expect(rustStructFields(apiRs, 'ActivityRecord').sort()).toEqual(['club_hash', 'meta', 'sharing_status', 'summary', 'visibility']);
  });
  it('LIMITS match integrity constants', () => {
    expect(LIMITS.routeMaxSegments).toBe(rustConst('MAX_ROUTE_SEGMENTS'));
    expect(LIMITS.routeMaxPointsTotal).toBe(rustConst('MAX_ROUTE_POINTS_TOTAL'));
    expect(LIMITS.elevationMaxSamples).toBe(rustConst('MAX_ELEVATION_SAMPLES'));
    expect(LIMITS.commentMaxBytes).toBe(rustConst('MAX_COMMENT_BYTES'));
  });
});
