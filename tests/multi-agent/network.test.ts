/**
 * GENUINE CROSS-PEER NETWORK tests: three `holochain` processes (alice, bob, charlie) with
 * separate data dirs and keystores, one loopback kitsune2 bootstrap/relay, real signed zome
 * calls over origin-restricted app websockets. Scenarios S1-S3, S5-S8, S10, S12.
 */
import fs from 'fs';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeHashToBase64 } from '@holochain/client';
import type {
  WireActivityPage,
  WireActivityRecord,
  WireActivitySummary,
  WireClubRecord,
  WireCommentRecord,
  WireKudosInfo,
  WireProfileRecord,
  WireSealedView,
  WireSharingInfo,
  WireSharingRequest,
  WireUpdateActivityOutput,
} from '../../src/holochain/contract';
import { buildPublicationPayload } from '../../src/privacy/publication';
import { sanitisedSummaryToWire } from '../../src/holochain/mappers';
import { decodeSealedActivity, encodeSealedContent } from '../../src/holochain/sealedContent';
import { createPrivacyZone } from '../../src/domain/privacyZones';
import type { ActivityEntry } from '../../src/domain/types';
import { locationNeedles, routeClosestApproach, syntheticTrackThroughHome } from '../shared/geo';
import { eventually, RealNet, same, type Label } from './harness';

const MARKER = `QA-REAL-PRIVATE-${Math.random().toString(16).slice(2, 10)}`;
const HOME = { lat: 46.9480913, lng: 7.4474468 };

let r: RealNet;
const log = (...a: unknown[]) => console.log('[multi-agent]', ...a);

function summary(title: string, over: Partial<WireActivitySummary> = {}): WireActivitySummary {
  return {
    title,
    description: 'real-network QA fixture',
    activity_type: 'running',
    started_at: (Date.now() - 3_600_000) * 1000,
    distance_metres: 10_000,
    moving_time_sec: 3_000,
    elapsed_time_sec: 3_100,
    elevation_gain_metres: 50,
    avg_speed_mps: 3.3,
    max_speed_mps: 5.1,
    avg_heart_rate_bpm: 150,
    avg_power_watts: null,
    avg_cadence_rpm: null,
    route: { segments: [[[7.40, 46.90], [7.401, 46.901], [7.402, 46.902]]] },
    elevation_profile: [500, 510, 505],
    source_device: null,
    edited_totals: false,
    hide_biometrics: false,
    hide_map: false,
    ...over,
  };
}

const create = (who: Label, s: WireActivitySummary, visibility = 'public') =>
  r.call<WireActivityRecord>(who, 'activities', 'create_activity', {
    summary: s,
    visibility,
    club_hash: null,
    confirm_public: visibility === 'public',
  });
const get = (who: Label, h: Uint8Array) =>
  r.call<WireActivityRecord | null>(who, 'activities', 'get_activity', { original_action_hash: h, strategy: 'network' });
const recent = async (who: Label) =>
  (await r.call<WireActivityPage>(who, 'activities', 'list_recent_public_activities', {
    before: null, max_days: 3, limit: 100, activity_type: null, strategy: 'network',
  })).items;
const byAuthor = (who: Label, author: Uint8Array) =>
  r.call<WireActivityRecord[]>(who, 'activities', 'list_activities_by_author', {
    author, activity_type: null, before: null, limit: 100, strategy: 'network',
  });
const feed = (who: Label) => r.call<WireActivityRecord[]>(who, 'social', 'get_following_feed', { before: null, limit: 100 });
const has = (list: WireActivityRecord[], h: Uint8Array) => list.some((x) => same(x.meta.original_action_hash, h));
const count = (list: WireActivityRecord[], h: Uint8Array) => list.filter((x) => same(x.meta.original_action_hash, h)).length;
const key = (l: Label) => r.net.agent(l).agentPubKey;

function scanDir(dir: string, needles: string[]): Record<string, string[]> {
  const hits: Record<string, string[]> = {};
  const bufs = needles.map((n) => Buffer.from(n, 'utf8'));
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        let b: Buffer;
        try { b = fs.readFileSync(p); } catch { continue; }
        bufs.forEach((n, i) => {
          if (b.includes(n)) (hits[needles[i]] ??= []).push(path.relative(dir, p));
        });
      }
    }
  };
  walk(dir);
  return hits;
}

beforeAll(async () => {
  r = await RealNet.start();
  log(`run ${r.net.runId}: bootstrap ${r.net.bootstrapUrl}, ipv6Shim=${r.net.ipv6Shim}, dna ${r.net.dnaHashB64}`);
  for (const a of r.net.agents) log(`  ${a.label}: pid ${a.pid} admin :${a.adminPort} agent ${a.agentPubKeyB64}`);
});

afterAll(async () => {
  await r?.stop();
});

describe('real conductors over a loopback network', () => {
  let s2: WireActivityRecord;

  it('S1 identity: 3 processes, 3 distinct agent keys, one DNA hash; profiles visible', async () => {
    const keys = new Set(r.net.agents.map((a) => a.agentPubKeyB64));
    expect(keys.size).toBe(3);
    const pids = new Set(r.net.agents.map((a) => a.pid));
    expect(pids.size).toBe(3);
    const dnas = new Set(r.net.agents.map((a) => encodeHashToBase64(a.cellId[0])));
    expect([...dnas]).toEqual([r.net.dnaHashB64]);
    for (const l of ['alice', 'bob', 'charlie'] as Label[]) {
      await r.call(l, 'profiles', 'upsert_profile', {
        profile: { display_name: l, bio: '', location: null, avatar_url: null, favourite_sports: ['running'] },
        preferences: { unit_preference: 'metric', weekly_distance_goal_km: 30, weekly_goals_by_sport: null },
      });
    }
    const p = await eventually('bob sees alice profile', () =>
      r.call<WireProfileRecord | null>('bob', 'profiles', 'get_profile', { agent: key('alice'), strategy: 'network' }));
    expect(p.profile.display_name).toBe('alice');
    expect(p.preferences).toBeNull();
  });

  it('S2 public activity created by alice is visible to bob and charlie', async () => {
    s2 = await create('alice', summary('S2 real-network run'));
    expect(s2.sharing_status).toBe('published');
    for (const who of ['bob', 'charlie'] as Label[]) {
      const got = await eventually(`${who} get_activity`, () => get(who, s2.meta.original_action_hash));
      expect(got.summary.title).toBe('S2 real-network run');
      expect(same(got.meta.author, key('alice'))).toBe(true);
      await eventually(`${who} discovery`, async () => has(await recent(who), s2.meta.original_action_hash));
    }
  });

  it('S3 update: same original hash, new action hash, ordered history on peers', async () => {
    const out = await r.call<WireUpdateActivityOutput>('alice', 'activities', 'update_activity', {
      original_action_hash: s2.meta.original_action_hash,
      previous_action_hash: s2.meta.action_hash,
      summary: { ...s2.summary, title: 'S2 real-network run (edited)' },
      visibility: 'public',
      club_hash: null,
      confirm_public: true,
    });
    expect(same(out.record.meta.original_action_hash, s2.meta.original_action_hash)).toBe(true);
    expect(same(out.record.meta.action_hash, s2.meta.action_hash)).toBe(false);
    for (const who of ['bob', 'charlie'] as Label[]) {
      await eventually(`${who} sees edit`, async () => {
        const g = await get(who, s2.meta.original_action_hash);
        return g !== null && same(g.meta.action_hash, out.record.meta.action_hash);
      });
      const hist = await eventually(`${who} history`, async () => {
        const h = await r.call<WireActivityRecord[]>(who, 'activities', 'get_activity_history', s2.meta.original_action_hash);
        return h.length === 2 ? h : null;
      });
      expect(hist.map((x) => x.summary.title)).toEqual(['S2 real-network run', 'S2 real-network run (edited)']);
    }
    // Bob cannot update it (coordinator path).
    expect(await r.callErr('bob', 'activities', 'update_activity', {
      original_action_hash: s2.meta.original_action_hash,
      previous_action_hash: out.record.meta.action_hash,
      summary: { ...s2.summary, title: 'hijack' },
      visibility: 'public', club_hash: null, confirm_public: true,
    })).toMatch(/NOT_AUTHOR|NOT_FOUND|TM_INVALID/);
  });

  it('S5 kudos add/remove/dedupe across agents', async () => {
    const h = s2.meta.original_action_hash;
    await r.call('bob', 'social', 'add_kudos', h);
    await r.call('bob', 'social', 'add_kudos', h);
    await r.call('charlie', 'social', 'add_kudos', h);
    await eventually('alice sees 2 distinct givers', async () => {
      const k = await r.call<WireKudosInfo[]>('alice', 'social', 'get_kudos', h);
      return k.length === 2 && new Set(k.map((x) => encodeHashToBase64(x.giver))).size === 2;
    });
    await r.call('bob', 'social', 'remove_kudos', h);
    await eventually('alice sees only charlie', async () => {
      const k = await r.call<WireKudosInfo[]>('alice', 'social', 'get_kudos', h);
      return k.length === 1 && same(k[0].giver, key('charlie'));
    });
  });

  it('S6 charlie comment visible to alice and bob', async () => {
    const c = await r.call<WireCommentRecord>('charlie', 'social', 'add_comment', {
      activity_hash: s2.meta.original_action_hash, body: 'Nice pace, Alice!',
    });
    for (const who of ['alice', 'bob'] as Label[]) {
      await eventually(`${who} sees comment`, async () => {
        const list = await r.call<WireCommentRecord[]>(who, 'social', 'list_comments', s2.meta.original_action_hash);
        return list.some((x) => same(x.meta.original_action_hash, c.meta.original_action_hash) && x.body === 'Nice pace, Alice!');
      });
    }
  });

  it('S7 follow/unfollow changes bob following feed', async () => {
    const charlieRun = await create('charlie', summary('S7 charlie run'));
    expect(await r.callErr('bob', 'social', 'follow', key('bob'))).toBe('TM_ERR:SELF_FOLLOW');
    await r.call('bob', 'social', 'follow', key('alice'));
    await eventually('bob feed has alice, not charlie', async () => {
      const f = await feed('bob');
      return has(f, s2.meta.original_action_hash) && !has(f, charlieRun.meta.original_action_hash);
    });
    await eventually('alice sees follower bob', async () => {
      const f = await r.call<Uint8Array[]>('alice', 'social', 'get_followers', key('alice'));
      return f.length === 1 && same(f[0], key('bob'));
    });
    await r.call('bob', 'social', 'unfollow', key('alice'));
    await eventually('bob feed drops alice', async () => !has(await feed('bob'), s2.meta.original_action_hash));
    await r.call('bob', 'social', 'follow', key('alice'));
  });

  it('club: bob joins and leaves, and alice and charlie see both', async () => {
    const club = await r.call<WireClubRecord>('alice', 'clubs', 'create_club', {
      name: 'QA Real Riders', description: 'real-network QA fixture', location: 'Loopback', sport: 'running',
    });
    const h = club.meta.original_action_hash;
    const members = async (who: Label) =>
      (await r.call<Uint8Array[]>(who, 'clubs', 'list_club_members', h)).map((k) => encodeHashToBase64(k)).sort();
    const b64 = (...labels: Label[]) => labels.map((l) => encodeHashToBase64(key(l))).sort();
    const seen = (who: Label, ...expected: Label[]) =>
      eventually(`${who} sees members ${expected.join(', ')}`, async () => String(await members(who)) === String(b64(...expected)));

    await eventually('bob receives the club', () => r.call<WireClubRecord | null>('bob', 'clubs', 'get_club', h));
    expect((await r.call<WireClubRecord>('bob', 'clubs', 'join_club', h)).is_member).toBe(true);
    for (const who of ['alice', 'bob', 'charlie'] as Label[]) await seen(who, 'alice', 'bob');

    const left = await r.call<WireClubRecord>('bob', 'clubs', 'leave_club', h);
    expect(left.is_member).toBe(false);
    expect(left.member_count).toBe(1);
    for (const who of ['alice', 'charlie'] as Label[]) await seen(who, 'alice');
    expect(await r.call<WireClubRecord[]>('bob', 'clubs', 'list_my_clubs', null)).toEqual([]);
  });

  it('S8 + S10 privacy: private marker and true location never reach bob/charlie (API + disk)', async () => {
    // Private activity with a unique marker.
    const priv = await create('alice', summary(`${MARKER} private ride`, { description: `${MARKER} notes` }), 'private');
    expect(priv.sharing_status).toBe('private');
    // Public activity whose SOURCE track passes through a synthetic privacy zone, sanitised by
    // the production pipeline (Agent 4's buildPublicationPayload) before it is sent.
    const zone = createPrivacyZone({ label: 'QA home', trueLat: HOME.lat, trueLng: HOME.lng, radiusMetres: 300 });
    const startedAt = Date.now() - 7_200_000;
    const entry: ActivityEntry = {
      title: 'S10 run from home', description: 'zone test', activityType: 'running', startedAt,
      distanceMetres: 9000, movingTimeSec: 2900, elapsedTimeSec: 3000, elevationGainMetres: 30,
      avgSpeedMps: 3.1, maxSpeedMps: 4.4, visibility: 'public', syncState: 'local_private',
    };
    const { summary: sanitised, report } = buildPublicationPayload(entry, {
      rawTrack: syntheticTrackThroughHome(HOME, startedAt),
      zones: [zone],
    });
    log(`S10 publication report: masked=${report.maskedPointCount} segmentsRemoved=${report.segmentsRemoved} applied=${report.privacyZoneApplied}`);
    const pub = await create('alice', sanitisedSummaryToWire(sanitised));

    for (const who of ['bob', 'charlie'] as Label[]) {
      const seen = await eventually(`${who} gets S10 route`, () => get(who, pub.meta.original_action_hash));
      const segs = seen.summary.route?.segments ?? [];
      expect(segs.length).toBeGreaterThan(0);
      const closest = routeClosestApproach(segs, HOME);
      log(`S10 ${who}: ${segs.length} segments, closest approach to true location ${closest.toFixed(0)} m (zone radius ${zone.radiusMetres} m)`);
      expect(closest).toBeGreaterThan(zone.radiusMetres);
    }
    // Let the network settle, then check API visibility of the private record.
    await new Promise((res) => setTimeout(res, 15_000));
    for (const who of ['bob', 'charlie'] as Label[]) {
      const g = await get(who, priv.meta.original_action_hash).catch(() => null);
      expect(g).toBeNull();
      for (const list of [await recent(who), await byAuthor(who, key('alice')), await feed(who)]) {
        expect(has(list, priv.meta.original_action_hash)).toBe(false);
        expect(list.some((x) => x.summary.title.includes(MARKER))).toBe(false);
      }
    }
    expect((await get('alice', priv.meta.original_action_hash))?.summary.title).toContain(MARKER);

    // Raw bytes on disk (SQLite files, WAL, logs) of every conductor.
    const needles = [MARKER, ...locationNeedles(HOME)];
    const results: Record<string, Record<string, string[]>> = {};
    for (const a of r.net.agents) results[a.label] = scanDir(a.dataDir, needles);
    for (const [label, hits] of Object.entries(results)) {
      log(`disk scan ${label}: ${JSON.stringify(Object.fromEntries(Object.entries(hits).map(([k, v]) => [k === MARKER ? 'PRIVATE_MARKER' : k, v])))}`);
    }
    const aliceMarker = (results.alice[MARKER] ?? []).length > 0;
    log(`disk scan positive control (marker present in alice's own data dir): ${aliceMarker}`);
    if (!aliceMarker) {
      // Conductor databases are SQLCipher-encrypted: absence of a needle in DB files proves
      // nothing. Only plaintext files (e.g. conductor logs) give meaningful negatives.
      log('disk scan verdict: INCONCLUSIVE for database files (positive control negative: encrypted storage); plaintext logs scanned, negative assertions kept');
    } else {
      log('disk scan verdict: MEANINGFUL (positive control found the marker in alice\'s data)');
    }
    for (const who of ['bob', 'charlie']) {
      expect(results[who][MARKER] ?? [], `${who} stores the private marker`).toEqual([]);
      for (const n of locationNeedles(HOME)) expect(results[who][n] ?? [], `${who} stores true location ${n}`).toEqual([]);
    }
  });

  it('S13 private sharing: only approved followers open it, and removal cuts off new posts', async () => {
    const sharing = <T>(who: Label, fn: string, payload: unknown = null) => r.call<T>(who, 'sharing', fn, payload);
    const secret = `QA-SEALED-${Math.random().toString(16).slice(2, 10)}`;
    const publish = (title: string) =>
      sharing<Uint8Array>('alice', 'publish_sealed', {
        kind: 'activity',
        reference: new TextEncoder().encode(title),
        body: encodeSealedContent({ type: 'activity', summary: summary(title) }),
      });
    const read = async (who: Label, record: Uint8Array) => {
      await sharing(who, 'collect_keys', key('alice'));
      const views = await sharing<WireSealedView[]>(who, 'list_sealed', { owner: key('alice'), kind: 'activity', limit: 50 });
      return views.find((v) => same(v.record, record));
    };
    const title = (v: WireSealedView | undefined) => (v?.opened ? decodeSealedActivity(v.opened.body)?.title : undefined);
    const approve = async (who: Label) => {
      await eventually(`${who} asks alice`, async () => (await sharing<Uint8Array>(who, 'request_access', key('alice'))).length > 0);
      const request = await eventually(`alice gets ${who}'s request`, async () =>
        (await sharing<WireSharingRequest[]>('alice', 'list_requests')).find((q) => same(q.requester, key(who))));
      await sharing('alice', 'approve_request', request.request);
    };

    await sharing('alice', 'set_private_profile', true);
    await eventually('bob sees that alice is private', async () => {
      const [info] = await sharing<WireSharingInfo[]>('bob', 'get_sharing_info', [key('alice')]);
      return info.enabled && info.private_profile;
    });
    const first = await publish(`${secret} first`);
    await approve('bob');
    await eventually('bob opens the first post', async () => title(await read('bob', first)) === `${secret} first`);
    const locked = await eventually('charlie receives the locked post', async () => read('charlie', first));
    expect(locked.opened).toBeNull();

    await approve('charlie');
    await eventually('charlie opens it once approved', async () => title(await read('charlie', first)) === `${secret} first`);
    await sharing('alice', 'remove_follower', key('charlie'));
    const second = await publish(`${secret} second`);
    await eventually('bob opens the second post', async () => title(await read('bob', second)) === `${secret} second`);
    const cutOff = await eventually('charlie receives the second post', async () => read('charlie', second));
    expect(cutOff.opened).toBeNull();

    for (const who of ['bob', 'charlie'] as Label[]) {
      expect(scanDir(path.join(r.net.runDir, who), [secret]), `${who} stored readable content`).toEqual({});
    }
  });

  it('S12 network interruption: bob offline, alice publishes, bob reconnects and sees it once', async () => {
    const bobPidBefore = r.net.agent('bob').pid;
    await r.drop('bob');
    await r.net.disconnect('bob');
    expect(r.net.agent('bob').running).toBe(false);
    const s12 = await create('alice', summary('S12 published while bob offline'));
    await eventually('charlie sees S12 while bob is offline', async () => has(await recent('charlie'), s12.meta.original_action_hash));
    await r.net.reconnect('bob');
    await r.connect('bob');
    log(`S12 bob pid ${bobPidBefore} -> ${r.net.agent('bob').pid}`);
    await eventually('bob sees S12 after reconnect', async () => has(await recent('bob'), s12.meta.original_action_hash), 240_000);
    const rec = await recent('bob');
    expect(count(rec, s12.meta.original_action_hash)).toBe(1);
    expect(count(await byAuthor('bob', key('alice')), s12.meta.original_action_hash)).toBe(1);
    // Bob's chain survived the restart: his follow of alice is still there.
    const following = await r.call<Uint8Array[]>('bob', 'social', 'get_following', key('bob'));
    expect(following.some((k) => same(k, key('alice')))).toBe(true);
  });
});
