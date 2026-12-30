/**
 * Followers-only sharing for Network Mode, on top of the `sharing` role
 * (docs/PRIVATE_SHARING.md). Used only by `HolochainFitnessRepository`.
 *
 * - Content is sealed for approved followers by the coordinator; there is no unencrypted path.
 * - The outgoing privacy guard runs on the readable content BEFORE it is encoded, because the
 *   guard cannot look inside the encoded bytes.
 * - Calls that write to the sharing source chain run one at a time.
 */
import type {
  ActionHashB64,
  ActivityEntry,
  AgentPubKeyB64,
  AthleteProfileEntry,
  FollowerSharingStatus,
  FollowRequest,
  HolochainRecord,
} from '../domain/types';
import type {
  WireActivitySummary,
  WireAthleteProfile,
  WireSealedView,
  ZomeFunctionKey,
  ZomeInput,
  ZomeOutput,
} from '../holochain/contract';
import {
  fromActionHashB64,
  fromAgentPubKeyB64,
  mapActivitySummaryToEntry,
  mapProfileFields,
  microsToMillis,
  toActionHashB64,
  toAgentPubKeyB64,
  toEntryHashB64,
} from '../holochain/mappers';
import { decodeSealedActivity, decodeSealedProfile, encodeSealedContent, type SealedContent } from '../holochain/sealedContent';
import { assertSafeOutgoingPayload } from '../privacy/outgoingGuard';

export type ZomeCaller = <K extends ZomeFunctionKey>(key: K, payload: ZomeInput<K>) => Promise<ZomeOutput<K>>;

const PROFILE_REFERENCE = new TextEncoder().encode('profile');
/** How long opened profiles and the last key collection per athlete are reused. */
const REFRESH_MS = 15_000;
/** Most followed athletes read per feed load. */
const MAX_OWNERS = 50;
const ACTIVITIES_PER_OWNER = 50;

interface Access {
  owner: AgentPubKeyB64;
  approved: boolean;
}

export class PrivateSharing {
  private writes: Promise<unknown> = Promise.resolve();
  private collectedAt = new Map<string, number>();
  private profiles = new Map<string, { at: number; profile: WireAthleteProfile | null }>();
  /** Sealed activity record -> its author, so that a feed item can be opened again. */
  private authors = new Map<string, AgentPubKeyB64>();

  /**
   * `call` is the repository's guarded call. `callEncoded` skips the guard and is used for one
   * thing: sealed bytes whose readable form already passed it.
   */
  constructor(
    private readonly call: ZomeCaller,
    private readonly callEncoded: ZomeCaller,
  ) {}

  /** Forget everything read as the previous identity. */
  reset(): void {
    this.collectedAt.clear();
    this.profiles.clear();
    this.authors.clear();
  }

  private write<T>(run: () => Promise<T>): Promise<T> {
    const next = this.writes.then(run, run);
    this.writes = next.catch(() => undefined);
    return next;
  }

  // ------------------------------------------------------------- settings ---

  async statusOf(agent: AgentPubKeyB64): Promise<FollowerSharingStatus> {
    const [info] = await this.call('sharing.get_sharing_info', [fromAgentPubKeyB64(agent)]);
    return { enabled: info?.enabled ?? false, privateProfile: info?.private_profile ?? false };
  }

  async enable(): Promise<void> {
    await this.write(() => this.call('sharing.enable_sharing', null));
  }

  async setPrivateProfile(value: boolean): Promise<void> {
    await this.write(() => this.call('sharing.set_private_profile', value));
  }

  // ------------------------------------------------------------ own records ---

  private async publish(kind: SealedContent['type'], reference: Uint8Array, content: SealedContent): Promise<void> {
    assertSafeOutgoingPayload('sharing.publish_sealed', { kind, reference, content });
    const body = encodeSealedContent(content);
    await this.write(() => this.callEncoded('sharing.publish_sealed', { kind, reference, body }));
  }

  publishActivity(activity: ActionHashB64, summary: WireActivitySummary): Promise<void> {
    return this.publish('activity', fromActionHashB64(activity), { type: 'activity', summary });
  }

  async withdrawActivity(activity: ActionHashB64): Promise<void> {
    await this.write(() => this.call('sharing.withdraw_sealed', fromActionHashB64(activity)));
  }

  async publishProfile(profile: WireAthleteProfile): Promise<void> {
    this.profiles.clear();
    await this.publish('profile', PROFILE_REFERENCE, { type: 'profile', profile });
  }

  async withdrawProfile(): Promise<void> {
    this.profiles.clear();
    await this.write(() => this.call('sharing.withdraw_sealed', PROFILE_REFERENCE));
  }

  /** Marks which of the user's own followers-only activities really have a sealed copy. */
  async markShared(records: Array<HolochainRecord<ActivityEntry>>): Promise<void> {
    const candidates = records.filter((r) => r.entry.visibility === 'followers');
    if (candidates.length === 0) return;
    const shared = new Set(
      (await this.call('sharing.list_published', null))
        .filter((ref) => ref.length === 39)
        .map((ref) => toActionHashB64(ref)),
    );
    for (const r of candidates) {
      if (shared.has(r.meta.originalActionHash)) r.entry.sharingStatus = 'shared_followers';
    }
  }

  // -------------------------------------------------------------- followers ---

  async listRequests(): Promise<FollowRequest[]> {
    return (await this.call('sharing.list_requests', null)).map((r) => ({
      request: toActionHashB64(r.request),
      requester: toAgentPubKeyB64(r.requester),
      requestedAt: microsToMillis(r.requested_at),
    }));
  }

  async approve(request: ActionHashB64): Promise<void> {
    await this.write(() => this.call('sharing.approve_request', fromActionHashB64(request)));
  }

  async dismiss(request: ActionHashB64): Promise<void> {
    await this.write(() => this.call('sharing.dismiss_request', fromActionHashB64(request)));
  }

  async listFollowers(): Promise<AgentPubKeyB64[]> {
    return (await this.call('sharing.list_followers', null)).map(toAgentPubKeyB64);
  }

  async removeFollower(follower: AgentPubKeyB64): Promise<void> {
    await this.write(() => this.call('sharing.remove_follower', fromAgentPubKeyB64(follower)));
  }

  // -------------------------------------------------------------- following ---

  async request(owner: AgentPubKeyB64): Promise<void> {
    await this.write(() => this.call('sharing.request_access', fromAgentPubKeyB64(owner)));
    this.collectedAt.delete(owner);
  }

  async withdrawRequest(owner: AgentPubKeyB64): Promise<void> {
    await this.write(() => this.call('sharing.withdraw_request', fromAgentPubKeyB64(owner)));
    this.profiles.delete(owner);
  }

  private async access(): Promise<Access[]> {
    return (await this.call('sharing.list_my_access', null)).map((a) => ({
      owner: toAgentPubKeyB64(a.owner),
      approved: a.approved,
    }));
  }

  /** Athletes the user asked to follow, after picking up any approvals that have arrived. */
  async listAccess(): Promise<Access[]> {
    const before = await this.access();
    const now = Date.now();
    let collected = 0;
    for (const { owner } of before.slice(0, MAX_OWNERS)) {
      if (now - (this.collectedAt.get(owner) ?? 0) < REFRESH_MS) continue;
      try {
        collected += await this.write(() => this.call('sharing.collect_keys', fromAgentPubKeyB64(owner)));
        this.collectedAt.set(owner, now);
      } catch {
        // One athlete's keys could not be read; try again on the next load.
      }
    }
    if (collected === 0) return before;
    this.profiles.clear();
    return this.access();
  }

  private async approvedOwners(): Promise<AgentPubKeyB64[]> {
    return (await this.listAccess()).filter((a) => a.approved).map((a) => a.owner).slice(0, MAX_OWNERS);
  }

  /** Followers-only activities of one athlete, or of everyone who approved this user. */
  async listActivities(owner?: AgentPubKeyB64): Promise<Array<HolochainRecord<ActivityEntry>>> {
    const approved = await this.approvedOwners();
    const owners = owner ? approved.filter((o) => o === owner) : approved;
    const lists = await Promise.all(owners.map((o) => this.readActivities(o).catch(() => [])));
    return lists.flat();
  }

  private async readActivities(owner: AgentPubKeyB64): Promise<Array<HolochainRecord<ActivityEntry>>> {
    const views = await this.call('sharing.list_sealed', {
      owner: fromAgentPubKeyB64(owner),
      kind: 'activity',
      limit: ACTIVITIES_PER_OWNER,
    });
    return views.flatMap((view) => {
      const summary = view.opened ? decodeSealedActivity(view.opened.body) : null;
      if (!summary) return [];
      const record = {
        meta: this.metaOf(view, owner),
        entry: mapActivitySummaryToEntry(summary, 'followers', 'shared_followers', null),
      };
      this.authors.set(record.meta.originalActionHash, owner);
      return [record];
    });
  }

  private metaOf(view: WireSealedView, author: AgentPubKeyB64): HolochainRecord<ActivityEntry>['meta'] {
    const actionHash = toActionHashB64(view.record);
    return {
      originalActionHash: actionHash,
      actionHash,
      entryHash: toEntryHashB64(view.entry_hash),
      author,
      createdAt: microsToMillis(view.created_at),
    };
  }

  isSealedActivity(hash: ActionHashB64): boolean {
    return this.authors.has(hash);
  }

  /** One activity from an earlier list, read again so a withdrawn one is no longer shown. */
  async getActivity(hash: ActionHashB64): Promise<HolochainRecord<ActivityEntry> | null> {
    const owner = this.authors.get(hash);
    if (!owner) return null;
    return (await this.readActivities(owner)).find((r) => r.meta.originalActionHash === hash) ?? null;
  }

  /** The newest profile `agent` shares with followers (or the user's own), if it can be opened. */
  async readProfile(agent: AgentPubKeyB64): Promise<WireAthleteProfile | null> {
    const cached = this.profiles.get(agent);
    if (cached && Date.now() - cached.at < REFRESH_MS) return cached.profile;
    const [view] = await this.call('sharing.list_sealed', {
      owner: fromAgentPubKeyB64(agent),
      kind: 'profile',
      limit: 1,
    });
    const profile = view?.opened ? decodeSealedProfile(view.opened.body) : null;
    this.profiles.set(agent, { at: Date.now(), profile });
    return profile;
  }

  /** Replaces name-only profiles with the full one for athletes who approved this user. */
  async withFullProfiles(
    records: Array<HolochainRecord<AthleteProfileEntry>>,
  ): Promise<Array<HolochainRecord<AthleteProfileEntry>>> {
    let approved: Set<string>;
    try {
      approved = new Set(await this.approvedOwners());
    } catch {
      return records; // The public profiles are still correct on their own.
    }
    return Promise.all(
      records.map(async (r) => {
        if (!approved.has(r.meta.author)) return r;
        const full = await this.readProfile(r.meta.author).catch(() => null);
        return full ? { ...r, entry: { ...r.entry, ...mapProfileFields(full) } } : r;
      }),
    );
  }
}
