/**
 * Private profiles and followers-only activities in `HolochainFitnessRepository` (unit). Only the
 * transport is fake: a small in-memory stand-in for the two coordinators. Hashes are fixtures.
 * Real encryption and delivery are covered by tests/sweettest and tests/multi-agent.
 */
import { IDBFactory } from 'fake-indexeddb';
import { encodeHashToBase64, fakeActionHash, fakeAgentPubKey, fakeDnaHash, fakeEntryHash } from '@holochain/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityEntry, AgentPubKeyB64, PrivateActivityData } from '../../../src/domain/types';
import { createPrivacyZone } from '../../../src/domain/privacyZones';
import type {
  WireActivityRecord, WireAthleteProfile, WireCreateActivityInput, WirePublishSealedInput, WireSealedView,
  WireUpdateActivityInput, WireUpsertProfileInput,
} from '../../../src/holochain/contract';
import { decodeSealedActivity, decodeSealedProfile, encodeSealedContent } from '../../../src/holochain/sealedContent';
import { parseBackup } from '../../../src/privacy/backup';
import { HolochainFitnessRepository } from '../../../src/repositories/HolochainFitnessRepository';
import { endRelationship } from '../../../src/repositories/endRelationship';
import { locationNeedles, routeClosestApproach, syntheticTrackThroughHome } from '../../shared/geo';

const HOME = { lat: 47.3769183, lng: 8.5417123 };
const FULL: WireAthleteProfile = {
  display_name: 'Alice', bio: 'SECRET-BIO', location: 'SECRET-TOWN', avatar_url: null, favourite_sports: ['running'],
};
const key = (b: Uint8Array) => Array.from(b).join();

class Fake {
  calls: Array<{ key: string; payload: unknown }> = [];
  failing = new Set<string>();
  enabled = false;
  privateProfile = false;
  profile = FULL;
  activities = new Map<string, WireActivityRecord>();
  sealed = new Map<string, WirePublishSealedInput>();
  following: Uint8Array[] = [];
  access: Array<{ owner: Uint8Array; approved: boolean }> = [];
  other = { enabled: false, private_profile: false };
  otherViews: WireSealedView[] = [];
  followers: Uint8Array[] = [];
  requests: Array<{ request: Uint8Array; requester: Uint8Array; requested_at: number }> = [];
  private n = 10;

  constructor(readonly me: Uint8Array, readonly them: Uint8Array) {}

  names(): string[] {
    return this.calls.map((c) => c.key);
  }
  private async profileRecord() {
    const h = await fakeActionHash(1);
    return {
      meta: { original_action_hash: h, action_hash: h, entry_hash: await fakeEntryHash(1), author: this.me, created_at: 1, updated_at: null },
      profile: this.profile, preferences: null,
    };
  }
  private async view(input: WirePublishSealedInput): Promise<WireSealedView> {
    return {
      record: await fakeActionHash(this.n++), entry_hash: await fakeEntryHash(this.n++), created_at: 1, epoch: 1,
      opened: { kind: input.kind, body: input.body },
    };
  }
  private async save(input: WireCreateActivityInput | WireUpdateActivityInput, hash: Uint8Array): Promise<WireActivityRecord> {
    const rec: WireActivityRecord = {
      meta: {
        original_action_hash: hash, action_hash: await fakeActionHash(this.n++), entry_hash: await fakeEntryHash(this.n++),
        author: this.me, created_at: 1, updated_at: null,
      },
      summary: input.summary, visibility: input.visibility, club_hash: null,
      sharing_status: input.visibility === 'public' ? 'published' : input.visibility === 'private' ? 'private' : 'restricted_unavailable',
    };
    this.activities.set(key(hash), rec);
    return rec;
  }

  async call(name: string, payload: never): Promise<unknown> {
    this.calls.push({ key: name, payload: structuredClone(payload) });
    if (this.failing.has(name)) throw new Error('injected');
    const p = payload as never;
    switch (name) {
      case 'activities.create_activity':
        return this.save(p, await fakeActionHash(this.n++));
      case 'activities.update_activity': {
        const input = p as WireUpdateActivityInput;
        return { record: await this.save(input, input.original_action_hash), replaced_original_action_hash: null };
      }
      case 'activities.get_activity':
        return this.activities.get(key((p as { original_action_hash: Uint8Array }).original_action_hash)) ?? null;
      case 'activities.delete_activity':
        return null;
      case 'activities.list_my_activities':
        return [...this.activities.values()];
      case 'profiles.get_my_profile':
        return this.profileRecord();
      case 'profiles.upsert_profile':
        this.profile = (p as WireUpsertProfileInput).profile;
        return this.profileRecord();
      case 'profiles.get_profiles':
      case 'social.get_following_feed':
        return [];
      case 'social.get_following':
        return this.following;
      case 'social.follow':
        this.following.push(p);
        return null;
      case 'social.unfollow':
        this.following = [];
        return null;
      case 'sharing.get_sharing_info':
        return (p as Uint8Array[]).map((agent) =>
          key(agent) === key(this.me)
            ? { agent, enabled: this.enabled, private_profile: this.privateProfile }
            : { agent, ...this.other });
      case 'sharing.enable_sharing':
        this.enabled = true;
        return null;
      case 'sharing.set_private_profile':
        this.privateProfile = p;
        return null;
      case 'sharing.publish_sealed':
        this.sealed.set(key((p as WirePublishSealedInput).reference), p);
        return fakeActionHash(this.n++);
      case 'sharing.withdraw_sealed':
        this.sealed.delete(key(p));
        return null;
      case 'sharing.list_published':
        return [...this.sealed.values()].map((s) => s.reference);
      case 'sharing.list_sealed': {
        const { owner, kind } = p as { owner: Uint8Array; kind: string };
        if (key(owner) !== key(this.me)) return this.otherViews.filter((v) => v.opened?.kind === kind);
        return Promise.all([...this.sealed.values()].filter((s) => s.kind === kind).map((s) => this.view(s)));
      }
      case 'sharing.list_my_access':
        return this.access;
      case 'sharing.collect_keys':
        return 0;
      case 'sharing.list_requests':
        return this.requests;
      case 'sharing.list_followers':
        return this.followers;
      case 'sharing.remove_follower':
        this.followers = this.followers.filter((f) => key(f) !== key(p));
        return null;
      case 'sharing.request_access':
        this.access.push({ owner: p, approved: false });
        return fakeActionHash(this.n++);
      case 'sharing.withdraw_request':
        this.access = [];
        return null;
      default:
        throw new Error(`unexpected call ${name}`);
    }
  }
}

let repo: HolochainFitnessRepository;
let fake: Fake;
let them: AgentPubKeyB64;

beforeEach(async () => {
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  repo = new HolochainFitnessRepository();
  const me = await fakeAgentPubKey(7);
  const other = await fakeAgentPubKey(8);
  them = encodeHashToBase64(other) as AgentPubKeyB64;
  fake = new Fake(me, other);
  vi.spyOn(repo.connection, 'getInfo').mockReturnValue({
    state: 'connected', agentPubKey: encodeHashToBase64(me), dnaHash: encodeHashToBase64(await fakeDnaHash(9)),
    generation: 1, reconnectAttempt: 0,
  });
  vi.spyOn(repo.connection, 'getGeneration').mockReturnValue(1);
  vi.spyOn(repo.connection, 'call').mockImplementation(((k: string, p: never) => fake.call(k, p)) as never);
});

function entry(visibility: ActivityEntry['visibility']): ActivityEntry {
  return {
    title: 'Morning loop', description: '', activityType: 'running', startedAt: Date.UTC(2026, 11, 1, 6),
    distanceMetres: 9_000, movingTimeSec: 2_900, elapsedTimeSec: 3_000, elevationGainMetres: 40,
    avgSpeedMps: 3.1, maxSpeedMps: 4.5, visibility, syncState: 'local_private',
  };
}
const telemetry = (): PrivateActivityData => ({
  rawGpsTrack: syntheticTrackThroughHome(HOME, Date.UTC(2026, 11, 1, 6)),
  originalFileName: 'QA-FILE.fit', originalFileFormat: 'fit', privacyZoneApplied: false,
});
const yes = { confirmFollowers: true };

describe('followers-only activities', () => {
  it('needs confirmation, and saves nothing without it', async () => {
    fake.enabled = true;
    await expect(repo.createActivity(entry('followers'))).rejects.toMatchObject({ code: 'CONFIRMATION_REQUIRED' });
    expect(fake.names()).not.toContain('activities.create_activity');
  });

  it('stays private while sharing is off', async () => {
    const r = await repo.createActivity(entry('followers'), undefined, yes);
    expect(r.entry.sharingStatus).toBe('restricted_unavailable');
    expect(fake.sealed.size).toBe(0);
  });

  it('seals only the sanitised summary: the masked route, no raw track, file name or home', async () => {
    fake.enabled = true;
    const zone = createPrivacyZone({ label: 'QA-HOME', trueLat: HOME.lat, trueLng: HOME.lng, radiusMetres: 300 });
    await repo.savePrivacyZone(zone);
    const r = await repo.createActivity(entry('followers'), telemetry(), yes);
    expect(r.entry.sharingStatus).toBe('shared_followers');
    const create = fake.calls.find((c) => c.key === 'activities.create_activity')!.payload as WireCreateActivityInput;
    expect(create.visibility).toBe('followers');
    expect(create.confirm_public).toBe(false);

    const [sealed] = [...fake.sealed.values()];
    const text = new TextDecoder().decode(sealed.body);
    for (const s of ['QA-FILE', 'QA-HOME', zone.id, 'rawGpsTrack', ...locationNeedles(HOME)]) expect(text).not.toContain(s);
    const summary = decodeSealedActivity(sealed.body)!;
    expect(summary).toEqual(create.summary);
    expect(summary.route!.segments.length).toBeGreaterThan(1);
    expect(routeClosestApproach(summary.route!.segments, HOME)).toBeGreaterThan(zone.radiusMetres);
    expect((await repo.listActivities())[0].entry.sharingStatus).toBe('shared_followers');
  });

  it('says it is private when sealing fails, and never falls back to public', async () => {
    fake.enabled = true;
    fake.failing.add('sharing.publish_sealed');
    const r = await repo.createActivity(entry('followers'), undefined, yes);
    expect(r.entry.sharingStatus).toBe('restricted_unavailable');
    const create = fake.calls.find((c) => c.key === 'activities.create_activity')!.payload as WireCreateActivityInput;
    expect(create.visibility).toBe('followers');
    expect(fake.names()).toContain('sharing.withdraw_sealed');
  });

  it('reports an old copy that could not be replaced or withdrawn', async () => {
    fake.enabled = true;
    const r = await repo.createActivity(entry('followers'), undefined, yes);
    fake.failing.add('sharing.publish_sealed').add('sharing.withdraw_sealed');
    await expect(repo.updateActivity(r.meta.originalActionHash, { hideMap: true }, yes)).rejects.toThrow(/could not be updated/);
  });

  it.each(['private', 'club', 'public'] as const)('withdraws the copy before changing to %s', async (next) => {
    fake.enabled = true;
    const r = await repo.createActivity(entry('followers'), undefined, yes);
    fake.calls = [];
    await repo.updateActivity(r.meta.originalActionHash, { visibility: next }, { confirmPublic: true });
    const names = fake.names();
    expect(names.indexOf('sharing.withdraw_sealed')).toBeGreaterThan(-1);
    expect(names.indexOf('sharing.withdraw_sealed')).toBeLessThan(names.indexOf('activities.update_activity'));
    expect(fake.sealed.size).toBe(0);
  });

  it('does not delete an activity while its copy is still shared', async () => {
    fake.enabled = true;
    const r = await repo.createActivity(entry('followers'), undefined, yes);
    fake.failing.add('sharing.withdraw_sealed');
    await expect(repo.deleteActivity(r.meta.originalActionHash)).rejects.toThrow();
    expect(fake.names()).not.toContain('activities.delete_activity');
  });
});

describe('private profile', () => {
  it('seals the full profile before the public one becomes name-only', async () => {
    await repo.setPrivateProfile(true);
    const names = fake.names().filter((n) => /publish_sealed|set_private|upsert/.test(n));
    expect(names).toEqual(['sharing.publish_sealed', 'sharing.set_private_profile', 'profiles.upsert_profile']);
    expect(fake.profile).toEqual({ display_name: 'Alice', bio: '', location: null, avatar_url: null, favourite_sports: [] });
    expect(decodeSealedProfile([...fake.sealed.values()][0].body)).toEqual(FULL);
    expect((await repo.getProfile(await repo.getCurrentAgent()))?.entry.bio).toBe('SECRET-BIO');
  });

  it('leaves the public profile alone when sealing fails', async () => {
    fake.failing.add('sharing.publish_sealed');
    await expect(repo.setPrivateProfile(true)).rejects.toThrow();
    expect(fake.profile).toEqual(FULL);
    expect(fake.privateProfile).toBe(false);
  });

  it('can be retried after a failure at any step without losing the full profile', async () => {
    for (const step of ['sharing.set_private_profile', 'profiles.upsert_profile']) {
      fake.failing.add(step);
      await expect(repo.setPrivateProfile(true)).rejects.toThrow();
      fake.failing.clear();
    }
    await repo.setPrivateProfile(true);
    expect(decodeSealedProfile([...fake.sealed.values()][0].body)).toEqual(FULL);
    expect(fake.profile.bio).toBe('');
    for (const step of ['profiles.upsert_profile', 'sharing.withdraw_sealed', 'sharing.set_private_profile']) {
      fake.failing.add(step);
      await expect(repo.setPrivateProfile(false, { confirmPublic: true })).rejects.toThrow();
      fake.failing.clear();
    }
    await repo.setPrivateProfile(false, { confirmPublic: true });
    expect(fake.profile).toEqual(FULL);
    expect(fake.privateProfile).toBe(false);
    expect(fake.sealed.size).toBe(0);
  });

  it('going public needs confirmation', async () => {
    await repo.setPrivateProfile(true);
    await expect(repo.setPrivateProfile(false)).rejects.toMatchObject({ code: 'CONFIRMATION_REQUIRED' });
    expect(fake.profile.bio).toBe('');
  });

  it('later edits never put more than the name in the public profile', async () => {
    await repo.setPrivateProfile(true);
    fake.calls = [];
    const mine = (await repo.getProfile(await repo.getCurrentAgent()))!.entry;
    const saved = await repo.updateProfile({ ...mine, bio: 'NEW-SECRET' });
    expect(saved.entry.bio).toBe('NEW-SECRET');
    const upserts = fake.calls.filter((c) => c.key === 'profiles.upsert_profile');
    expect(upserts).toHaveLength(1);
    expect(JSON.stringify(upserts)).not.toMatch(/SECRET/);
  });

  it('saves nothing when the setting cannot be read', async () => {
    await repo.setPrivateProfile(true);
    const mine = (await repo.getProfile(await repo.getCurrentAgent()))!.entry;
    fake.calls = [];
    fake.failing.add('sharing.get_sharing_info');
    await expect(repo.updateProfile(mine)).rejects.toThrow();
    await expect(repo.createActivity(entry('public'), undefined, { confirmPublic: true })).rejects.toThrow();
    expect(fake.names()).not.toContain('profiles.upsert_profile');
    expect(fake.names()).not.toContain('activities.create_activity');
  });

  it('blocks new public activities, but lets an old public one be edited or withdrawn', async () => {
    const old = await repo.createActivity(entry('public'), undefined, { confirmPublic: true });
    await repo.setPrivateProfile(true);
    await expect(repo.createActivity(entry('public'), undefined, { confirmPublic: true })).rejects.toThrow(/profile is private/);
    await repo.updateActivity(old.meta.originalActionHash, { hideMap: true }, { confirmPublic: true });
    await repo.updateActivity(old.meta.originalActionHash, { visibility: 'private' });
    await expect(
      repo.updateActivity(old.meta.originalActionHash, { visibility: 'public' }, { confirmPublic: true }),
    ).rejects.toThrow(/profile is private/);
  });
});

describe('following', () => {
  it('a private athlete gets a request and no public follow link', async () => {
    fake.other = { enabled: true, private_profile: true };
    expect(await repo.toggleFollow(them)).toBe(true);
    expect(fake.names()).toContain('sharing.request_access');
    expect(fake.names()).not.toContain('social.follow');
    expect(await repo.listRequestedFollows()).toEqual([them]);
    expect(await repo.listFollowing(await repo.getCurrentAgent())).toEqual([]);
    expect(await repo.toggleFollow(them)).toBe(false);
    expect(await repo.listRequestedFollows()).toEqual([]);
  });

  it('a public athlete is followed even if the extra request fails', async () => {
    fake.other = { enabled: true, private_profile: false };
    fake.failing.add('sharing.request_access');
    expect(await repo.toggleFollow(them)).toBe(true);
    expect(await repo.listFollowing(await repo.getCurrentAgent())).toEqual([them]);
  });

  it('shows opened activities and drops malformed ones', async () => {
    fake.access = [{ owner: fake.them, approved: true }];
    const good = await repo.createActivity(entry('private'));
    const summary = [...fake.activities.values()][0].summary;
    const view = async (n: number, body: Uint8Array): Promise<WireSealedView> => ({
      record: await fakeActionHash(n), entry_hash: await fakeEntryHash(n), created_at: 1, epoch: 1, opened: { kind: 'activity', body },
    });
    fake.otherViews = [
      await view(90, encodeSealedContent({ type: 'activity', summary })),
      await view(91, encodeSealedContent({ type: 'activity', summary: { ...summary, distance_metres: -5 } })),
      await view(92, new Uint8Array([1, 2, 3])),
    ];
    const feed = await repo.getFeed('following');
    expect(feed).toHaveLength(1);
    expect(feed[0].record.meta.author).toBe(them);
    expect(feed[0].record.entry).toMatchObject({ title: good.entry.title, visibility: 'followers', sharingStatus: 'shared_followers' });
    const hash = feed[0].record.meta.originalActionHash;
    expect((await repo.getActivity(hash))?.record.meta.author).toBe(them);
    fake.otherViews = [];
    expect(await repo.getActivity(hash)).toBeNull();
  });
});

describe('body stats in what followers receive', () => {
  const withStats = (visibility: ActivityEntry['visibility']) => ({ ...entry(visibility), avgHeartRateBpm: 142 });
  const sealedSummary = () => {
    const [copy] = [...fake.sealed.values()];
    return decodeSealedActivity(copy.body)!;
  };

  it('are left out unless chosen, and the owner still sees them', async () => {
    fake.enabled = true;
    const saved = await repo.createActivity(withStats('followers'), undefined, { confirmFollowers: true });
    expect(saved.entry.sharingStatus).toBe('shared_followers');
    expect(sealedSummary()).toMatchObject({ hide_biometrics: true, avg_heart_rate_bpm: null });
    expect(saved.entry.avgHeartRateBpm).toBe(142);
    expect((await repo.getActivity(saved.meta.originalActionHash))?.record.entry.avgHeartRateBpm).toBe(142);
  });

  it('sharing them with followers is not consent to publish them', async () => {
    fake.enabled = true;
    const saved = await repo.createActivity(withStats('followers'), undefined, { confirmFollowers: true, shareBodyStats: true });
    expect(sealedSummary().avg_heart_rate_bpm).toBe(142);
    const hash = saved.meta.originalActionHash;
    await repo.updateActivity(hash, { title: 'Renamed' }, { confirmFollowers: true });
    expect(sealedSummary()).toMatchObject({ title: 'Renamed', avg_heart_rate_bpm: 142 });
    await repo.updateActivity(hash, { visibility: 'public' }, { confirmPublic: true });
    const update = fake.calls.filter((c) => c.key === 'activities.update_activity').at(-1)!.payload as WireUpdateActivityInput;
    expect(update.summary).toMatchObject({ hide_biometrics: true, avg_heart_rate_bpm: null });
  });
});

describe('blocking', () => {
  it('removes a private follower, unfollows them and takes back a request', async () => {
    fake.followers = [fake.them];
    fake.following = [fake.them];
    fake.access = [{ owner: fake.them, approved: true }];
    expect(await endRelationship(repo, repo, them)).toEqual({ stillFollower: false, stillFollowing: false });
    expect(fake.followers).toEqual([]);
    expect(fake.following).toEqual([]);
    expect(fake.access).toEqual([]);
  });

  it('takes back a request that is still waiting, and changes nothing for a stranger', async () => {
    fake.access = [{ owner: fake.them, approved: false }];
    await endRelationship(repo, repo, them);
    expect(fake.access).toEqual([]);
    fake.calls = [];
    await endRelationship(repo, repo, them);
    expect(fake.names()).not.toContain('sharing.remove_follower');
    expect(fake.names()).not.toContain('sharing.request_access');
    expect(fake.names()).not.toContain('social.follow');
  });

  it('says so when they could not be removed, and still unfollows', async () => {
    fake.followers = [fake.them];
    fake.following = [fake.them];
    fake.failing.add('sharing.remove_follower');
    expect(await endRelationship(repo, repo, them)).toEqual({ stillFollower: true, stillFollowing: false });
    expect(fake.following).toEqual([]);
  });

  it('hides their follow requests and followers-only activities', async () => {
    fake.requests = [{ request: await fakeActionHash(90), requester: fake.them, requested_at: 1 }];
    fake.access = [{ owner: fake.them, approved: true }];
    fake.enabled = true;
    await repo.createActivity(entry('followers'), undefined, { confirmFollowers: true });
    const [mine] = [...fake.sealed.values()];
    fake.otherViews = [{
      record: await fakeActionHash(91), entry_hash: await fakeEntryHash(91), created_at: 1, epoch: 1,
      opened: { kind: 'activity', body: mine.body },
    }];
    expect(await repo.listFollowRequests()).toHaveLength(1);
    expect(await repo.getFeed('following')).toHaveLength(1);
    await repo.setAthleteHidden(them, 'blocked');
    expect(await repo.listFollowRequests()).toEqual([]);
    expect(await repo.getFeed('following')).toEqual([]);
  });

  describe('from a restored backup', () => {
    const backupHiding = async (level: 'muted' | 'blocked') => {
      await repo.setAthleteHidden(them, level, 'Bob');
      const json = await repo.exportLocalActivitiesJson();
      await repo.setAthleteHidden(them, null);
      fake.followers = [fake.them];
      fake.following = [fake.them];
      return parseBackup(json, 'holochain_network');
    };

    it('ends private access and follows, like a block made in the app', async () => {
      const result = await repo.restoreBackup(await backupHiding('blocked'));
      expect(result).toMatchObject({ hiddenAthletesAdded: 1, stillFollowers: [], stillFollowing: [] });
      expect(fake.followers).toEqual([]);
      expect(fake.following).toEqual([]);
    });

    it('still blocks and names them when access could not be ended', async () => {
      const backup = await backupHiding('blocked');
      fake.failing.add('sharing.remove_follower');
      const result = await repo.restoreBackup(backup);
      expect(result).toMatchObject({ hiddenAthletesAdded: 1, stillFollowers: ['Bob'], stillFollowing: [] });
      expect(await repo.listHiddenAthletes()).toMatchObject([{ agent: them, level: 'blocked' }]);
    });

    it('a mute changes no access', async () => {
      await repo.restoreBackup(await backupHiding('muted'));
      expect(fake.followers).toHaveLength(1);
      expect(fake.following).toHaveLength(1);
    });
  });
});

it('a backup of a private profile holds the full profile, not just the public name', async () => {
  await repo.setPrivateProfile(true);
  expect(fake.profile.bio).toBe('');
  const backup = JSON.parse(await repo.exportLocalActivitiesJson());
  expect(backup.profile.entry.bio).toBe('SECRET-BIO');
});
