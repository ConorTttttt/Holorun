/**
 * Mute and block (device-local). Unit: real stores on fake-indexeddb; Network Mode uses a
 * recording fake transport with fixture hashes, NOT a conductor.
 */
import { IDBFactory } from 'fake-indexeddb';
import { encodeHashToBase64, fakeActionHash, fakeAgentPubKey, fakeDnaHash } from '@holochain/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentPubKeyB64 } from '../../../src/domain/types';
import type { WireActivityRecord } from '../../../src/holochain/contract';
import { HolochainFitnessRepository } from '../../../src/repositories/HolochainFitnessRepository';
import { LocalFitnessRepository } from '../../../src/repositories/LocalFitnessRepository';
import { wireActivity, wireMeta } from '../holochain/fixtures';

beforeEach(() => {
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
});

describe('Local Demo Mode', () => {
  async function setup() {
    const repo = new LocalFitnessRepository();
    const me = await repo.getCurrentAgent();
    const feed = await repo.getFeed('community');
    const target = feed.find((f) => f.record.meta.author !== me)!.record.meta.author;
    return { repo, me, target };
  }
  const authors = async (repo: LocalFitnessRepository, scope: 'community' | 'following') =>
    (await repo.getFeed(scope)).map((f) => f.record.meta.author);

  it('mute hides activities from feeds but keeps profile, comments and the follow', async () => {
    const { repo, me, target } = await setup();
    if (!(await repo.listFollowing(me)).includes(target)) await repo.toggleFollow(target);
    expect(await authors(repo, 'following')).toContain(target);

    await repo.setAthleteHidden(target, 'muted', 'Someone');
    expect(await authors(repo, 'following')).not.toContain(target);
    expect(await authors(repo, 'community')).not.toContain(target);
    expect((await repo.listProfiles()).map((p) => p.meta.author)).toContain(target);
    expect(await repo.listFollowing(me)).toContain(target);

    await repo.setAthleteHidden(target, null);
    expect(await authors(repo, 'following')).toContain(target);
    expect(await repo.listHiddenAthletes()).toEqual([]);
  });

  it('block also hides profile, comments and kudos, and the counts agree', async () => {
    const { repo, target } = await setup();
    const before = await repo.getFeed('community');
    let checkedComments = 0;
    let checkedKudos = 0;
    await repo.setAthleteHidden(target, 'blocked', 'Someone');
    for (const item of await repo.getFeed('community')) {
      const hash = item.record.meta.originalActionHash;
      const old = before.find((f) => f.record.meta.originalActionHash === hash)!;
      const comments = await repo.listComments(hash);
      expect(comments.map((c) => c.meta.author)).not.toContain(target);
      expect(item.commentCount).toBe(comments.length);
      expect(item.kudos.map((k) => k.author)).not.toContain(target);
      expect(await repo.getKudos(hash)).toHaveLength(item.kudos.length);
      checkedComments += old.commentCount;
      checkedKudos += old.kudos.filter((k) => k.author === target).length;
    }
    expect(checkedComments).toBeGreaterThan(0);
    expect(checkedKudos).toBeGreaterThan(0);
    expect((await repo.listProfiles()).map((p) => p.meta.author)).not.toContain(target);
  });

  it('survives a reload, refuses yourself, and is cleared with the demo data', async () => {
    const { repo, me, target } = await setup();
    await expect(repo.setAthleteHidden(me, 'blocked')).rejects.toThrow('yourself');
    await repo.setAthleteHidden(target, 'blocked', 'Someone');
    const reopened = new LocalFitnessRepository();
    expect(await reopened.listHiddenAthletes()).toMatchObject([
      { agent: target, level: 'blocked', displayName: 'Someone' },
    ]);
    await reopened.resetDemoData();
    expect(await reopened.listHiddenAthletes()).toEqual([]);
  });
});

describe('Network Mode', () => {
  const NOW = Date.now() * 1000;
  const HOUR = 3_600_000_000;

  async function setup() {
    const [me, other, blocked, dna, activity] = await Promise.all([
      fakeAgentPubKey(1),
      fakeAgentPubKey(2),
      fakeAgentPubKey(3),
      fakeDnaHash(4),
      fakeActionHash(5),
    ]);
    const b64 = (h: Uint8Array) => encodeHashToBase64(h) as AgentPubKeyB64;
    const repo = new HolochainFitnessRepository();
    const identity = { agentPubKey: b64(me) as string };
    vi.spyOn(repo.connection, 'getInfo').mockImplementation(() => ({
      state: 'connected',
      agentPubKey: identity.agentPubKey,
      dnaHash: encodeHashToBase64(dna),
      generation: 1,
      reconnectAttempt: 0,
    }));
    vi.spyOn(repo.connection, 'getGeneration').mockReturnValue(1);

    const calls: Array<{ key: string; payload: Record<string, unknown> }> = [];
    const replies: Record<string, (payload: Record<string, unknown>) => unknown> = {
      'social.get_social_summaries': () => [],
      'profiles.get_profiles': () => [],
      'sharing.list_my_access': () => [],
    };
    vi.spyOn(repo.connection, 'call').mockImplementation((async (
      key: string,
      payload: Record<string, unknown>,
    ) => {
      calls.push({ key, payload });
      if (!replies[key]) throw new Error(`unexpected call ${key}`);
      return replies[key](payload);
    }) as never);

    let n = 100;
    const act = async (author: Uint8Array, startedAt: number): Promise<WireActivityRecord> => {
      const base = await wireActivity();
      const hash = await fakeActionHash((n += 1));
      return {
        ...base,
        meta: { ...base.meta, author: author as never, original_action_hash: hash, action_hash: hash },
        summary: { ...base.summary, started_at: startedAt },
      };
    };
    return { repo, identity, calls, replies, act, b64, me, other, blocked, activity };
  }

  it('makes no zome call when muting or blocking, and refuses yourself', async () => {
    const { repo, calls, b64, me, blocked } = await setup();
    await repo.setAthleteHidden(b64(blocked), 'blocked', 'Someone');
    await repo.setAthleteHidden(b64(blocked), null);
    expect(calls).toEqual([]);
    await expect(repo.setAthleteHidden(b64(me), 'muted')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('keeps a separate list for each identity', async () => {
    const { repo, identity, b64, me, other, blocked } = await setup();
    await repo.setAthleteHidden(b64(blocked), 'blocked');
    identity.agentPubKey = b64(other);
    expect(await repo.listHiddenAthletes()).toEqual([]);
    identity.agentPubKey = b64(me);
    expect(await repo.listHiddenAthletes()).toHaveLength(1);
  });

  it('works while the vault is locked', async () => {
    const { repo, b64, blocked } = await setup();
    await repo.enableVaultEncryption('unit vault passphrase 123');
    await repo.lockVault();
    await repo.setAthleteHidden(b64(blocked), 'muted');
    expect(await repo.listHiddenAthletes()).toHaveLength(1);
  });

  it('drops comments and kudos of blocked athletes only', async () => {
    const { repo, replies, b64, other, blocked, activity } = await setup();
    const comment = async (author: Uint8Array) => ({
      meta: { ...(await wireMeta()), author },
      activity_hash: activity,
      body: 'hi',
    });
    const rows = [await comment(other), await comment(blocked)];
    const kudos = await Promise.all(
      [other, blocked].map(async (giver, i) => ({
        giver,
        link_action_hash: await fakeActionHash(50 + i),
        created_at: NOW,
      })),
    );
    replies['social.list_comments'] = () => rows;
    replies['social.get_kudos'] = () => kudos;
    const hash = encodeHashToBase64(activity) as never;
    expect(await repo.listComments(hash)).toHaveLength(2);
    await repo.setAthleteHidden(b64(blocked), 'muted');
    expect(await repo.listComments(hash)).toHaveLength(2);
    expect(await repo.getKudos(hash)).toHaveLength(2);
    await repo.setAthleteHidden(b64(blocked), 'blocked');
    expect((await repo.listComments(hash)).map((c) => c.meta.author)).toEqual([b64(other)]);
    expect((await repo.getKudos(hash)).map((k) => k.author)).toEqual([b64(other)]);
  });

  it('community feed: fetches an older page when a blocked athlete filled the first', async () => {
    const { repo, calls, replies, act, b64, other, blocked } = await setup();
    const spam = await Promise.all(Array.from({ length: 50 }, (_, i) => act(blocked, NOW - i)));
    const real = await act(other, NOW - 30 * HOUR);
    replies['activities.list_recent_public_activities'] = (p) =>
      p.before === null
        ? { items: spam, next_before: NOW - 24 * HOUR }
        : { items: [real], next_before: NOW - 31 * 24 * HOUR };

    expect(await repo.getFeed('community')).toHaveLength(50);
    expect(calls.filter((c) => c.key.includes('list_recent'))).toHaveLength(1);

    await repo.setAthleteHidden(b64(blocked), 'blocked');
    calls.length = 0;
    const feed = await repo.getFeed('community');
    expect(feed.map((f) => f.record.meta.author)).toEqual([b64(other)]);
    const pages = calls.filter((c) => c.key.includes('list_recent'));
    expect(pages).toHaveLength(2);
    // The second page still ends at the same 30-day horizon.
    expect(pages[1].payload).toMatchObject({ before: NOW - 24 * HOUR, max_days: 29 });
  });

  it('feeds stop after a fixed number of pages when one athlete floods them', async () => {
    const { repo, calls, replies, act, b64, blocked } = await setup();
    const template = await act(blocked, NOW);
    replies['social.get_following_feed'] = (p) =>
      Array.from({ length: 50 }, (_, i) => ({
        ...template,
        summary: { ...template.summary, started_at: ((p.before as number | null) ?? NOW) - i - 1 },
      }));
    await repo.setAthleteHidden(b64(blocked), 'muted');
    expect(await repo.getFeed('following')).toEqual([]);
    expect(calls.filter((c) => c.key === 'social.get_following_feed')).toHaveLength(5);
  });
});
