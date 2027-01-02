import type {
  ActionHashB64,
  ActivityEntry,
  ActivityFilter,
  AgentPubKeyB64,
  AthleteProfileEntry,
  ClubEntry,
  ClubInput,
  CommentRecord,
  DemoHubMetadata,
  FeedItem,
  FollowerSharingStatus,
  FollowRequest,
  GetStrategy,
  HiddenAthlete,
  HideLevel,
  HolochainRecord,
  KudosLink,
  NetworkStatus,
  PlannedWorkout,
  PlannedWorkoutChange,
  PrivacyZone,
  PrivateActivityData,
  RepositoryEvent,
  RepositoryEventType,
  TrainingSettings,
  VaultSummary,
} from '../domain/types';
import type { FitnessRepository, PublishOptions } from './FitnessRepository';
import { HolochainConnection, type ConnectionInfo } from '../holochain/connection';
import {
  LIMITS,
  type WireActivityPage,
  type WireActivityRecord,
  type WireActivityType,
  type WireGetStrategy,
  type ZomeFunctionKey,
  type ZomeInput,
  type ZomeOutput,
} from '../holochain/contract';
import { TrailMeshNetworkError, isConnectionFailure } from '../holochain/errors';
import {
  clubInputToWire,
  fromActionHashB64,
  fromAgentPubKeyB64,
  isLocalChangeSignal,
  isValidHashB64,
  mapActivityRecord,
  mapClubRecord,
  mapCommentRecord,
  mapKudos,
  mapProfileFields,
  mapProfileRecord,
  nameOnlyProfile,
  profileEntryToWire,
  sanitisedSummaryToWire,
  signalZomeToEventType,
  toActionHashB64,
  toAgentPubKeyB64,
} from '../holochain/mappers';
import { isVaultLockedError, openVaultPort, type VaultPort } from '../holochain/vaultPort';
import {
  buildPublicationPayload,
  PublicationSanitiserError,
  type PublicationReport,
  type SanitisedSummary,
} from '../privacy/publication';
import { pickBodyStats, resolveHideBiometrics, wasSharedWith, type BodyStats } from '../privacy/bodyStats';
import type { ParsedBackup } from '../privacy/backup';
import {
  previewRestore,
  runRestore,
  type RestoreOptions,
  type RestorePreview,
  type RestoreResult,
  type RestoreTarget,
} from '../privacy/restore';
import { assertSafeOutgoingPayload } from '../privacy/outgoingGuard';
import { endRelationship } from './endRelationship';
import { PrivateSharing } from './privateSharing';
import { HiddenAthletesStore, HiddenLookup } from '../privacy/hiddenAthletes';

const SIGNAL_COALESCE_MS = 250;
const FEED_LIMIT = 50;
const DISCOVERY_MAX_DAYS = 30;
/** Extra pages fetched so one busy hidden athlete cannot empty a feed. */
const MAX_FEED_PAGES = 5;
const DAY_MICROS = 86_400_000_000;

export interface PublicationPreview {
  summary: SanitisedSummary;
  report: PublicationReport;
  /** Privacy zones could not be read (vault locked): route publication is blocked. */
  zonesUnavailable: boolean;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function utf8Bytes(s: string): number {
  return new TextEncoder().encode(s).length;
}

function hasRouteData(entry: ActivityEntry, privateData?: PrivateActivityData): boolean {
  if (entry.hideMap) return false;
  return (
    (privateData?.rawGpsTrack?.length ?? 0) >= 2 ||
    (entry.publicRouteSegments?.some((s) => s.length >= 2) ?? false) ||
    (entry.publicRoutePoints?.length ?? 0) >= 2
  );
}

/**
 * Holochain Network Mode repository (`@holochain/client` 0.21.2).
 *
 * Honesty contract:
 * - Every record, hash and author comes from the conductor; nothing is fabricated.
 * - Never falls back to Local Demo data; operations fail with typed `TrailMeshNetworkError`s.
 * - Raw telemetry goes only to the device-local NetworkVault, keyed by original action hash.
 * - Every outgoing payload passes `assertSafeOutgoingPayload` before `callZome`; content for
 *   followers passes it before it is encoded and encrypted (`privateSharing.ts`).
 */
export class HolochainFitnessRepository implements FitnessRepository {
  readonly connection = new HolochainConnection();
  private readonly sharing = new PrivateSharing(
    (key, payload) => this.call(key, payload),
    (key, payload) => this.connection.call(key, payload),
  );
  private listeners = new Set<(event: RepositoryEvent) => void>();
  private vault: VaultPort | null = null;
  private vaultKey: string | null = null;
  private vaultPromise: Promise<VaultPort> | null = null;
  private hiddenStore: { key: string; store: Promise<HiddenAthletesStore> } | null = null;
  private observedRemoteAuthors = new Set<string>();
  private identityKey: string | null = null;
  private pendingSignalTypes = new Set<RepositoryEventType>();
  private signalTimer: ReturnType<typeof setTimeout> | null = null;
  private lastState: ConnectionInfo['state'] = 'idle';
  /** Data events are held back during a restore and sent once at the end. */
  private restoring = false;

  constructor() {
    this.connection.addListener({
      onStateChange: (info) => this.handleConnectionChange(info),
      onSignal: (_zome, payload) => this.handleSignal(payload),
    });
  }

  // ------------------------------------------------------------ connection ---

  /** Connects (or switches identity) to the given dev-runtime agent label. */
  async connect(agentLabel: string): Promise<void> {
    await this.connection.connect(agentLabel);
  }

  async reconnect(): Promise<void> {
    await this.connection.reconnect();
  }

  disconnect(): void {
    this.connection.close();
  }

  getConnectionInfo(): ConnectionInfo {
    return this.connection.getInfo();
  }

  private handleConnectionChange(info: ConnectionInfo): void {
    const identity = info.agentPubKey && info.dnaHash ? `${info.dnaHash}/${info.agentPubKey}` : null;
    if (info.state === 'connected' && identity !== this.identityKey) {
      this.identityKey = identity;
      this.observedRemoteAuthors.clear();
      this.sharing.reset();
      this.closeVault();
    }
    if (info.state === 'idle') {
      this.identityKey = null;
      this.observedRemoteAuthors.clear();
      this.sharing.reset();
      this.closeVault();
    }
    const stateChanged = info.state !== this.lastState;
    this.lastState = info.state;
    this.emit('network_changed');
    if (stateChanged && info.state === 'connected') {
      this.emit('activities_changed');
    }
  }

  private handleSignal(payload: unknown): void {
    if (!isLocalChangeSignal(payload)) return;
    const type = signalZomeToEventType(payload.zome);
    if (!type) return;
    this.pendingSignalTypes.add(type);
    if (this.signalTimer) return;
    this.signalTimer = setTimeout(() => {
      this.signalTimer = null;
      const types = [...this.pendingSignalTypes];
      this.pendingSignalTypes.clear();
      types.forEach((t) => this.emit(t));
    }, SIGNAL_COALESCE_MS);
  }

  private emit(type: RepositoryEventType): void {
    if (this.restoring && type !== 'network_changed') return;
    const event: RepositoryEvent = { type, timestamp: Date.now() };
    this.listeners.forEach((listener) => {
      try {
        listener(event);
      } catch {
        // isolate subscriber errors
      }
    });
  }

  subscribe(listener: (event: RepositoryEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private requireIdentity(): { agent: AgentPubKeyB64; dnaHash: string; generation: number } {
    const info = this.connection.getInfo();
    if (info.state !== 'connected' || !info.agentPubKey || !info.dnaHash) {
      throw new TrailMeshNetworkError('NOT_CONNECTED');
    }
    return { agent: info.agentPubKey as AgentPubKeyB64, dnaHash: info.dnaHash, generation: info.generation };
  }

  private assertGeneration(generation: number): void {
    if (this.connection.getGeneration() !== generation) {
      throw new TrailMeshNetworkError('NOT_CONNECTED');
    }
  }

  /** Every zome call goes through here: outgoing privacy guard, then the typed call. */
  private async call<K extends ZomeFunctionKey>(key: K, payload: ZomeInput<K>): Promise<ZomeOutput<K>> {
    assertSafeOutgoingPayload(key, payload);
    return this.connection.call(key, payload);
  }

  private observe(authors: Iterable<string>): void {
    const self = this.connection.getInfo().agentPubKey;
    for (const a of authors) if (a && a !== self) this.observedRemoteAuthors.add(a);
  }

  private async mapActivities(records: WireActivityRecord[]): Promise<Array<HolochainRecord<ActivityEntry>>> {
    const mapped = records.map(mapActivityRecord);
    this.observe(mapped.map((r) => r.meta.author));
    // Followers-only records are private entries, so only the user's own ever get here.
    await this.sharing.markShared(mapped);
    return mapped;
  }

  /**
   * What a save needs beyond the trailmesh call: refuses to publish publicly from a private
   * profile, and says whether approved followers will get a copy. Runs before anything is saved.
   */
  private async checkAudience(
    entry: ActivityEntry,
    options?: PublishOptions,
    alreadyPublic = false,
  ): Promise<{ shareWithFollowers: boolean }> {
    if (entry.visibility !== 'public' && entry.visibility !== 'followers') return { shareWithFollowers: false };
    const status = await this.sharing.statusOf(this.requireIdentity().agent);
    if (entry.visibility === 'public') {
      // Editing an older public activity stays possible, for example to hide its map.
      if (status.privateProfile && !alreadyPublic) {
        throw new TrailMeshNetworkError(
          'INVALID_INPUT',
          'Your profile is private. Share this activity with followers, or make your profile public in Settings first.',
        );
      }
      return { shareWithFollowers: false };
    }
    if (status.enabled && options?.confirmFollowers !== true) {
      throw new TrailMeshNetworkError('CONFIRMATION_REQUIRED', 'Sharing with followers requires explicit confirmation.');
    }
    return { shareWithFollowers: status.enabled };
  }

  /**
   * Shares an encrypted copy of a saved followers-only activity. On failure the activity stays
   * private and says so; an earlier copy is withdrawn, because it may show what was just hidden.
   */
  private async shareWithFollowers(record: HolochainRecord<ActivityEntry>, summary: SanitisedSummary): Promise<void> {
    const hash = record.meta.originalActionHash;
    try {
      await this.sharing.publishActivity(hash, sanitisedSummaryToWire(summary));
      record.entry.sharingStatus = 'shared_followers';
    } catch {
      record.entry.sharingStatus = 'restricted_unavailable';
      try {
        await this.sharing.withdrawActivity(hash);
      } catch {
        throw new TrailMeshNetworkError(
          'CONDUCTOR_ERROR',
          'The activity was saved, but the copy your followers see could not be updated. Try saving again.',
        );
      }
    }
  }

  /**
   * Fills the owner's hidden averages back in from the device-local vault. Display only:
   * `buildPublicationPayload` removes them again from anything that is sent.
   */
  private async withOwnBodyStats(
    records: Array<HolochainRecord<ActivityEntry>>,
  ): Promise<Array<HolochainRecord<ActivityEntry>>> {
    const self = this.connection.getInfo().agentPubKey;
    const isHiddenOwn = (r: HolochainRecord<ActivityEntry>) =>
      r.meta.author === self && r.entry.hideBiometrics === true;
    if (!records.some(isHiddenOwn)) return records;
    const vault = await this.getVault();
    return Promise.all(
      records.map(async (r) => {
        if (!isHiddenOwn(r)) return r;
        const { data } = await vault.getBodyStats(r.meta.originalActionHash);
        return data ? { ...r, entry: { ...r.entry, ...data } } : r;
      }),
    );
  }

  // ------------------------------------------------------------------ vault ---

  private closeVault(): void {
    this.vault?.close();
    this.vault = null;
    this.vaultKey = null;
    this.vaultPromise = null;
  }

  private async getVault(): Promise<VaultPort> {
    const { agent, dnaHash } = this.requireIdentity();
    const key = `${dnaHash}/${agent}`;
    if (this.vault && this.vaultKey === key) return this.vault;
    if (this.vaultPromise && this.vaultKey === key) return this.vaultPromise;
    this.closeVault();
    this.vaultKey = key;
    const p = openVaultPort({ dnaHash, agentPubKey: agent }).then((v) => {
      if (this.vaultKey !== key) {
        v.close();
        throw new TrailMeshNetworkError('NOT_CONNECTED');
      }
      this.vault = v;
      return v;
    });
    this.vaultPromise = p;
    p.catch(() => {
      if (this.vaultPromise === p) {
        this.vaultPromise = null;
        this.vaultKey = null;
      }
    });
    return p;
  }

  /** Current zones, or null when the vault is locked (fail closed for routes). */
  private async readZones(vault: VaultPort): Promise<PrivacyZone[] | null> {
    try {
      return await vault.listPrivacyZones();
    } catch (err) {
      if (isVaultLockedError(err)) return null;
      throw err;
    }
  }

  private async buildSummary(
    vault: VaultPort,
    entry: ActivityEntry,
    privateData?: PrivateActivityData,
  ): Promise<PublicationPreview> {
    const zones = await this.readZones(vault);
    if (zones === null && hasRouteData(entry, privateData)) {
      // Never compute a route against an empty zone list because the vault is locked.
      throw new TrailMeshNetworkError('VAULT_LOCKED');
    }
    try {
      const { summary, report } = buildPublicationPayload(entry, {
        rawTrack: privateData?.rawGpsTrack,
        zones: zones ?? [],
      });
      return { summary, report, zonesUnavailable: zones === null };
    } catch (err) {
      if (err instanceof PublicationSanitiserError) {
        throw new TrailMeshNetworkError('INVALID_INPUT', err.message);
      }
      throw err;
    }
  }

  /**
   * Shows exactly what would be sent for `entry` (used by the publication confirmation
   * dialog). Throws VAULT_LOCKED when a route would be included but zones are unreadable.
   */
  async previewPublication(entry: ActivityEntry, privateData?: PrivateActivityData): Promise<PublicationPreview> {
    const vault = await this.getVault();
    return this.buildSummary(vault, entry, privateData);
  }

  // ---------------------------------------------- mute and block (device-local) ---

  private getHiddenStore(): Promise<HiddenAthletesStore> {
    const { agent, dnaHash } = this.requireIdentity();
    const key = `${dnaHash}|${agent}`;
    if (this.hiddenStore?.key === key) return this.hiddenStore.store;
    void this.hiddenStore?.store.then((s) => s.close()).catch(() => undefined);
    const store = HiddenAthletesStore.open(key);
    this.hiddenStore = { key, store };
    store.catch(() => {
      if (this.hiddenStore?.store === store) this.hiddenStore = null;
    });
    return store;
  }

  /** Read on every call, so a change made in another tab applies on the next load. */
  private async hiddenLookup(): Promise<HiddenLookup> {
    return new HiddenLookup(await this.listHiddenAthletes());
  }

  async listHiddenAthletes(): Promise<HiddenAthlete[]> {
    return (await this.getHiddenStore()).list();
  }

  async setAthleteHidden(
    agent: AgentPubKeyB64,
    level: HideLevel | null,
    displayName?: string,
  ): Promise<void> {
    if (agent === this.requireIdentity().agent) {
      throw new TrailMeshNetworkError('INVALID_INPUT', 'You cannot mute or block yourself.');
    }
    await (await this.getHiddenStore()).set(agent, level, displayName);
    this.emit('hidden_athletes_changed');
  }

  // --------------------------------------------------------------- identity ---

  async getCurrentAgent(): Promise<AgentPubKeyB64> {
    await this.connection.ready();
    return this.requireIdentity().agent;
  }

  async getProfile(
    agent: AgentPubKeyB64,
    strategy?: GetStrategy,
  ): Promise<HolochainRecord<AthleteProfileEntry> | null> {
    const { agent: self, generation } = this.requireIdentity();
    const rec =
      agent === self
        ? await this.call('profiles.get_my_profile', null)
        : await this.call('profiles.get_profile', {
            agent: fromAgentPubKeyB64(agent),
            strategy: (strategy ?? 'network') as WireGetStrategy,
          });
    this.assertGeneration(generation);
    if (!rec) return null;
    const mapped = mapProfileRecord(rec);
    this.observe([mapped.meta.author]);
    if (agent !== self) return (await this.sharing.withFullProfiles([mapped]))[0];
    if (!(await this.sharing.statusOf(self)).privateProfile) return mapped;
    // The user's own public profile holds only the name; the full one is the encrypted copy.
    const full = await this.sharing.readProfile(self);
    this.assertGeneration(generation);
    return full ? { ...mapped, entry: { ...mapped.entry, ...mapProfileFields(full) } } : mapped;
  }

  async updateProfile(entry: AthleteProfileEntry): Promise<HolochainRecord<AthleteProfileEntry>> {
    const { agent: self, generation } = this.requireIdentity();
    if (!entry.displayName.trim()) throw new TrailMeshNetworkError('INVALID_INPUT', 'Display name is required.');
    // If the setting cannot be read this throws, so a private profile is never published by mistake.
    const { privateProfile } = await this.sharing.statusOf(self);
    const { profile, preferences } = profileEntryToWire(entry);
    if (privateProfile) await this.sharing.publishProfile(profile);
    const rec = await this.call('profiles.upsert_profile', {
      profile: privateProfile ? nameOnlyProfile(profile) : profile,
      preferences,
    });
    this.assertGeneration(generation);
    this.emit('profile_changed');
    const mapped = mapProfileRecord(rec);
    return privateProfile ? { ...mapped, entry: { ...mapped.entry, ...mapProfileFields(profile) } } : mapped;
  }

  // ------------------------------------------------------- private sharing ---

  /** Network Mode extra: the user's own private-sharing settings. */
  async getFollowerSharing(): Promise<FollowerSharingStatus> {
    return this.sharing.statusOf(this.requireIdentity().agent);
  }

  /** Lets others ask for access. Shares nothing by itself. */
  async enableFollowerSharing(): Promise<void> {
    this.requireIdentity();
    await this.sharing.enable();
    this.emit('profile_changed');
  }

  /**
   * Private: seals the full profile for approved followers, then overwrites the public one with
   * the name only. Public (needs `confirmPublic`): publishes the full profile again. Each step is
   * safe to repeat, so a failed switch can be retried. Earlier public versions cannot be recalled.
   */
  async setPrivateProfile(value: boolean, options?: PublishOptions): Promise<void> {
    const { agent, generation } = this.requireIdentity();
    if (!value && options?.confirmPublic !== true) throw new TrailMeshNetworkError('CONFIRMATION_REQUIRED');
    const current = await this.getProfile(agent);
    if (!current) throw new TrailMeshNetworkError('INVALID_INPUT', 'Create your athlete profile first.');
    const { profile, preferences } = profileEntryToWire(current.entry);
    if (value) {
      await this.sharing.enable();
      await this.sharing.publishProfile(profile);
      // The flag goes first: from here on the full profile is read from the encrypted copy, so a
      // retry after a failure can never seal the name-only version over it.
      await this.sharing.setPrivateProfile(true);
      await this.call('profiles.upsert_profile', { profile: nameOnlyProfile(profile), preferences });
    } else {
      await this.call('profiles.upsert_profile', { profile, preferences });
      await this.sharing.withdrawProfile();
      await this.sharing.setPrivateProfile(false);
    }
    this.assertGeneration(generation);
    this.emit('profile_changed');
  }

  async listFollowRequests(): Promise<FollowRequest[]> {
    const { generation } = this.requireIdentity();
    const requests = await this.sharing.listRequests();
    const hidden = await this.hiddenLookup();
    this.assertGeneration(generation);
    return requests.filter((r) => !hidden.isBlocked(r.requester));
  }

  /** Gives access to everything shared with followers, including earlier activities. */
  async approveFollowRequest(request: ActionHashB64): Promise<void> {
    this.requireIdentity();
    await this.sharing.approve(request);
    this.emit('social_changed');
  }

  async dismissFollowRequest(request: ActionHashB64): Promise<void> {
    this.requireIdentity();
    await this.sharing.dismiss(request);
    this.emit('social_changed');
  }

  /** Athletes who can open what the user shares with followers. */
  async listApprovedFollowers(): Promise<AgentPubKeyB64[]> {
    this.requireIdentity();
    return this.sharing.listFollowers();
  }

  /** Cuts off everything shared from now on; what they could already open stays open to them. */
  async removeApprovedFollower(follower: AgentPubKeyB64): Promise<void> {
    this.requireIdentity();
    await this.sharing.removeFollower(follower);
    this.emit('social_changed');
  }

  // ------------------------------------------------------------- activities ---

  private clubHashOrNull(entry: ActivityEntry): Uint8Array | null {
    if (entry.visibility !== 'club' || !entry.clubId) return null;
    return isValidHashB64(entry.clubId, 'action') ? fromActionHashB64(entry.clubId) : null;
  }

  async createActivity(
    entry: ActivityEntry,
    privateData?: PrivateActivityData,
    options?: PublishOptions,
  ): Promise<HolochainRecord<ActivityEntry>> {
    const { generation } = this.requireIdentity();
    const isPublic = entry.visibility === 'public';
    if (isPublic && options?.confirmPublic !== true) {
      throw new TrailMeshNetworkError('CONFIRMATION_REQUIRED');
    }
    const { shareWithFollowers } = await this.checkAudience(entry, options);
    const vault = await this.getVault();
    if (privateData && (await vault.isLocked())) throw new TrailMeshNetworkError('VAULT_LOCKED');
    const toSave: ActivityEntry = {
      ...entry,
      hideBiometrics: resolveHideBiometrics({
        wasShared: false,
        willBeShared: isPublic || shareWithFollowers,
        current: entry.hideBiometrics,
        shareBodyStats: options?.shareBodyStats,
      }),
    };
    const { summary } = await this.buildSummary(
      vault,
      toSave,
      options?.keepEntryRoute ? undefined : privateData,
    );
    // Hidden averages are not in the record, so the vault holds the owner's only copy.
    const hiddenStats = summary.hideBiometrics ? pickBodyStats(entry) : null;

    // Security review L6: write the telemetry to the vault BEFORE the zome commit (under a
    // pending local key), so a locked/unwritable vault aborts the save with nothing published,
    // and a post-commit failure can never lose the telemetry. The pending key is local-only.
    let pendingKey: ActionHashB64 | null = null;
    if (privateData || hiddenStats) {
      // Local vault row key only (never sent, never shown as a record identity). The `pending:`
      // prefix cannot collide with a real `u…` action hash.
      pendingKey = `pending:${crypto.randomUUID()}` as unknown as ActionHashB64;
      try {
        if (privateData) await vault.putTelemetry(pendingKey, privateData);
        if (hiddenStats) await vault.putBodyStats(pendingKey, hiddenStats);
      } catch (err) {
        await vault.deleteTelemetry(pendingKey).catch(() => undefined);
        if (isVaultLockedError(err)) throw new TrailMeshNetworkError('VAULT_LOCKED');
        throw new TrailMeshNetworkError(
          'CONDUCTOR_ERROR',
          'Your private telemetry could not be stored in the Personal Data Vault. Nothing was published.',
        );
      }
    }

    let rec: WireActivityRecord;
    try {
      rec = await this.call('activities.create_activity', {
        summary: sanitisedSummaryToWire(summary),
        visibility: entry.visibility,
        club_hash: this.clubHashOrNull(entry),
        confirm_public: isPublic && options?.confirmPublic === true,
      });
    } catch (err) {
      // Definite rejection: nothing was committed, so drop the pending copy. If the outcome is
      // unknown (timeout / lost connection) the pending copy is KEPT so telemetry is never lost.
      const outcomeUnknown =
        err instanceof TrailMeshNetworkError &&
        (isConnectionFailure(err.code) || err.code === 'NOT_CONNECTED');
      if (pendingKey && !outcomeUnknown) {
        await vault.deleteTelemetry(pendingKey).catch(() => undefined);
        await vault.deleteBodyStats(pendingKey).catch(() => undefined);
      }
      throw err;
    }
    const mapped = mapActivityRecord(rec);
    if (pendingKey) {
      const target = mapped.meta.originalActionHash;
      try {
        await vault.moveTelemetry(pendingKey, target);
      } catch {
        try {
          if (privateData) await vault.putTelemetry(target, privateData);
          if (hiddenStats) await vault.putBodyStats(target, hiddenStats);
          await vault.deleteTelemetry(pendingKey).catch(() => undefined);
          await vault.deleteBodyStats(pendingKey).catch(() => undefined);
        } catch {
          this.emit('activities_changed');
          throw new TrailMeshNetworkError(
            'CONDUCTOR_ERROR',
            'The activity was saved, but its private telemetry could not be linked to it. The telemetry is kept in your vault under a pending entry.',
          );
        }
      }
    }
    this.assertGeneration(generation);
    try {
      if (shareWithFollowers) await this.shareWithFollowers(mapped, summary);
    } finally {
      this.emit('activities_changed');
      this.emit('vault_changed');
    }
    return hiddenStats ? { ...mapped, entry: { ...mapped.entry, ...hiddenStats } } : mapped;
  }

  async resolveActivityIdentity(originalActionHash: ActionHashB64): Promise<ActionHashB64> {
    try {
      const vault = await this.getVault();
      return await vault.resolveIdentity(originalActionHash);
    } catch (err) {
      if (err instanceof TrailMeshNetworkError) throw err;
      return originalActionHash;
    }
  }

  async getActivity(
    originalActionHash: ActionHashB64,
    strategy?: GetStrategy,
  ): Promise<{
    record: HolochainRecord<ActivityEntry>;
    privateData?: PrivateActivityData;
    privateDataLocked?: boolean;
    isDemoData?: boolean;
  } | null> {
    const { agent: self, generation } = this.requireIdentity();
    if (this.sharing.isSealedActivity(originalActionHash)) {
      const sealed = await this.sharing.getActivity(originalActionHash);
      this.assertGeneration(generation);
      return sealed && { record: sealed, isDemoData: false };
    }
    const resolved = await this.resolveActivityIdentity(originalActionHash);
    const rec = await this.call('activities.get_activity', {
      original_action_hash: fromActionHashB64(resolved),
      strategy: (strategy ?? 'network') as WireGetStrategy,
    });
    this.assertGeneration(generation);
    if (!rec) return null;
    const record = mapActivityRecord(rec);
    this.observe([record.meta.author]);
    if (record.meta.author !== self) {
      return { record, isDemoData: false };
    }
    await this.sharing.markShared([record]);
    const vault = await this.getVault();
    const telemetry = await vault.getTelemetry(record.meta.originalActionHash);
    const [ownRecord] = await this.withOwnBodyStats([record]);
    this.assertGeneration(generation);
    return {
      record: ownRecord,
      privateData: telemetry.data ?? undefined,
      privateDataLocked: telemetry.locked,
      isDemoData: false,
    };
  }

  async listActivities(
    filter?: ActivityFilter,
    strategy?: GetStrategy,
  ): Promise<Array<HolochainRecord<ActivityEntry>>> {
    const { agent: self, generation } = this.requireIdentity();
    const activityType: WireActivityType | null =
      filter?.activityType && filter.activityType !== 'all' ? (filter.activityType as WireActivityType) : null;
    let records: Array<HolochainRecord<ActivityEntry>>;
    if (filter?.author && filter.author !== self) {
      const raw = await this.call('activities.list_activities_by_author', {
        author: fromAgentPubKeyB64(filter.author),
        activity_type: activityType,
        before: null,
        limit: LIMITS.pageLimitMax,
        strategy: (strategy ?? 'network') as WireGetStrategy,
      });
      records = [...(await this.mapActivities(raw)), ...(await this.sharing.listActivities(filter.author))];
      if (activityType) records = records.filter((r) => r.entry.activityType === activityType);
    } else {
      const raw = await this.call('activities.list_my_activities', { activity_type: activityType });
      records = await this.withOwnBodyStats(await this.mapActivities(raw));
    }
    this.assertGeneration(generation);
    const query = filter?.search?.trim().toLowerCase();
    return records
      .filter((r) => {
        const vis = r.entry.visibility;
        if (filter?.visibility && filter.visibility !== 'all' && vis !== filter.visibility) return false;
        if (filter?.excludePrivate && r.entry.sharingStatus !== 'published') return false;
        if (query) {
          const hay = `${r.entry.title} ${r.entry.description} ${r.entry.sourceDevice ?? ''}`.toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      })
      .sort((a, b) => b.entry.startedAt - a.entry.startedAt);
  }

  async getActivityHistory(originalActionHash: ActionHashB64): Promise<Array<HolochainRecord<ActivityEntry>>> {
    const { generation } = this.requireIdentity();
    if (this.sharing.isSealedActivity(originalActionHash)) return []; // Only the newest copy is shared.
    const resolved = await this.resolveActivityIdentity(originalActionHash);
    const raw = await this.call('activities.get_activity_history', fromActionHashB64(resolved));
    this.assertGeneration(generation);
    return this.mapActivities(raw);
  }

  async updateActivity(
    originalActionHash: ActionHashB64,
    patch: Partial<ActivityEntry>,
    options?: PublishOptions,
  ): Promise<HolochainRecord<ActivityEntry>> {
    const { agent: self, generation } = this.requireIdentity();
    const resolved = await this.resolveActivityIdentity(originalActionHash);
    const current = await this.call('activities.get_activity', {
      original_action_hash: fromActionHashB64(resolved),
      strategy: 'network',
    });
    this.assertGeneration(generation);
    if (!current) throw new TrailMeshNetworkError('NOT_FOUND');
    const existing = mapActivityRecord(current);
    if (existing.meta.author !== self) throw new TrailMeshNetworkError('NOT_AUTHOR');

    const vault = await this.getVault();
    const wasHidden = existing.entry.hideBiometrics === true;
    const stored = wasHidden ? await vault.getBodyStats(resolved) : { data: null, locked: false };
    const merged: ActivityEntry = { ...existing.entry, ...stored.data, ...patch };
    // Server-derived fields are never taken from the patch.
    delete merged.sharingStatus;
    const isPublic = merged.visibility === 'public';
    if (isPublic && options?.confirmPublic !== true) {
      throw new TrailMeshNetworkError('CONFIRMATION_REQUIRED');
    }
    const { shareWithFollowers } = await this.checkAudience(merged, options, existing.entry.visibility === 'public');
    await this.sharing.markShared([existing]);
    merged.hideBiometrics = resolveHideBiometrics({
      wasShared: wasSharedWith(existing.entry, merged.visibility),
      willBeShared: isPublic || shareWithFollowers,
      current: merged.hideBiometrics,
      shareBodyStats: options?.shareBodyStats,
    });
    const { summary } = await this.buildSummary(vault, merged);
    const undoBodyStats = await this.stageBodyStats(vault, resolved, merged, summary.hideBiometrics, stored);

    const send = () => this.call('activities.update_activity', {
      original_action_hash: fromActionHashB64(resolved),
      previous_action_hash: fromActionHashB64(existing.meta.actionHash),
      summary: sanitisedSummaryToWire(summary),
      visibility: merged.visibility,
      club_hash: this.clubHashOrNull(merged),
      confirm_public: isPublic && options?.confirmPublic === true,
    });
    let out: Awaited<ReturnType<typeof send>>;
    try {
      if (existing.entry.visibility === 'followers' && !shareWithFollowers) {
        // Before the change, so a failure can only leave the activity shared with fewer people.
        await this.sharing.withdrawActivity(existing.meta.originalActionHash);
      }
      out = await send();
    } catch (err) {
      const outcomeUnknown =
        err instanceof TrailMeshNetworkError && (isConnectionFailure(err.code) || err.code === 'NOT_CONNECTED');
      if (!outcomeUnknown) await undoBodyStats().catch(() => undefined);
      throw err;
    }
    this.assertGeneration(generation);
    const updated = mapActivityRecord(out.record);
    if (out.replaced_original_action_hash) {
      // Visibility class changed: the record has a new identity. Carry the private telemetry
      // over and remember the redirect so old links resolve.
      const oldHash = resolved;
      const newHash = updated.meta.originalActionHash;
      try {
        await vault.moveTelemetry(oldHash, newHash);
      } catch (err) {
        if (!isVaultLockedError(err)) throw err;
      }
      await vault.setIdentityRedirect(oldHash, newHash);
      if (originalActionHash !== oldHash) await vault.setIdentityRedirect(originalActionHash, newHash);
      this.emit('vault_changed');
    }
    try {
      if (shareWithFollowers) await this.shareWithFollowers(updated, summary);
    } finally {
      this.emit('activities_changed');
    }
    return (await this.withOwnBodyStats([updated]))[0];
  }

  /**
   * Before an update is sent, stores the averages it hides, so they are never lost. Returns an
   * undo for a rejected update. While the vault is locked an existing copy is left untouched;
   * saves that would need to read or write it fail with VAULT_LOCKED.
   */
  private async stageBodyStats(
    vault: VaultPort,
    hash: ActionHashB64,
    merged: ActivityEntry,
    hide: boolean,
    stored: { data: BodyStats | null; locked: boolean },
  ): Promise<() => Promise<void>> {
    const noop = async () => undefined;
    if (!hide) {
      // The record carries the averages again; the old copy is ignored while they are shared.
      if (stored.locked) throw new TrailMeshNetworkError('VAULT_LOCKED');
      return noop;
    }
    const next = pickBodyStats(merged);
    if (!next && stored.locked) return noop;
    try {
      if (next) await vault.putBodyStats(hash, next);
      else await vault.deleteBodyStats(hash);
    } catch (err) {
      if (isVaultLockedError(err)) throw new TrailMeshNetworkError('VAULT_LOCKED');
      throw new TrailMeshNetworkError(
        'CONDUCTOR_ERROR',
        'Your hidden heart rate, power and cadence could not be stored in the Personal Data Vault. Nothing was changed.',
      );
    }
    const previous = stored.data;
    return () => (previous ? vault.putBodyStats(hash, previous) : vault.deleteBodyStats(hash));
  }

  async deleteActivity(originalActionHash: ActionHashB64): Promise<void> {
    const { generation } = this.requireIdentity();
    const resolved = await this.resolveActivityIdentity(originalActionHash);
    await this.sharing.withdrawActivity(resolved);
    await this.call('activities.delete_activity', fromActionHashB64(resolved));
    this.assertGeneration(generation);
    try {
      const vault = await this.getVault();
      await vault.deleteTelemetry(resolved);
      await vault.deleteBodyStats(resolved);
    } catch {
      // The network record is withdrawn; local telemetry cleanup can be retried from the vault.
    }
    this.emit('activities_changed');
    this.emit('vault_changed');
  }

  async deletePrivateActivityData(originalActionHash: ActionHashB64): Promise<void> {
    this.requireIdentity();
    const resolved = await this.resolveActivityIdentity(originalActionHash);
    const vault = await this.getVault();
    await vault.deleteTelemetry(resolved);
    this.emit('vault_changed');
    this.emit('activities_changed');
  }

  // ------------------------------------------------------------------- feeds ---

  /** Fetches older pages only when hiding athletes left the feed short. */
  private async collectFeed(
    scope: 'following' | 'community',
    hidden: HiddenLookup,
  ): Promise<WireActivityRecord[]> {
    const horizon = Date.now() * 1000 - DISCOVERY_MAX_DAYS * DAY_MICROS;
    const kept: WireActivityRecord[] = [];
    let before: number | null = null;
    for (let page = 0; page < MAX_FEED_PAGES; page += 1) {
      let items: WireActivityRecord[];
      let next: number | null;
      if (scope === 'following') {
        items = await this.call('social.get_following_feed', { before, limit: FEED_LIMIT });
        next =
          items.length < FEED_LIMIT ? null : Math.min(...items.map((r) => r.summary.started_at));
      } else {
        const remainingDays: number =
          before === null ? DISCOVERY_MAX_DAYS : Math.ceil((before - horizon) / DAY_MICROS);
        const result: WireActivityPage = await this.call('activities.list_recent_public_activities', {
          before,
          max_days: remainingDays,
          limit: FEED_LIMIT,
          activity_type: null,
          strategy: 'network',
        });
        items = result.items;
        next = result.next_before !== null && result.next_before > horizon ? result.next_before : null;
      }
      const visible = items.filter((r) => !hidden.isHiddenFromFeeds(toAgentPubKeyB64(r.meta.author)));
      kept.push(...visible);
      if (visible.length === items.length || kept.length >= FEED_LIMIT || next === null) break;
      if (before !== null && next >= before) break;
      before = next;
    }
    return kept.slice(0, FEED_LIMIT);
  }

  async getFeed(scope: 'following' | 'community' | 'mine'): Promise<FeedItem[]> {
    const { generation } = this.requireIdentity();
    const hidden = await this.hiddenLookup();
    const raw =
      scope === 'mine'
        ? await this.call('activities.list_my_activities', { activity_type: null })
        : await this.collectFeed(scope, hidden);
    const records = await this.withOwnBodyStats(await this.mapActivities(raw));
    if (scope === 'following') {
      const sealed = await this.sharing.listActivities();
      records.push(...sealed.filter((r) => !hidden.isHiddenFromFeeds(r.meta.author)));
    }
    records.sort((a, b) => b.entry.startedAt - a.entry.startedAt);

    const publicHashes = records
      .filter((r) => r.entry.sharingStatus === 'published')
      .map((r) => r.meta.originalActionHash);
    const social = new Map<string, { kudos: KudosLink[]; commentCount: number }>();
    for (const part of chunk(publicHashes, LIMITS.batchMax)) {
      const summaries = await this.call('social.get_social_summaries', part.map((h) => fromActionHashB64(h)));
      for (const s of summaries) {
        const activityHash = toActionHashB64(s.activity_hash);
        social.set(activityHash, {
          kudos: mapKudos(activityHash, s.kudos).filter((k) => !hidden.isBlocked(k.author)),
          // A bare total from the zome: it still counts comments by blocked athletes.
          commentCount: s.comment_count,
        });
      }
    }

    const authors = [...new Set(records.map((r) => r.meta.author))];
    const profiles = new Map<string, HolochainRecord<AthleteProfileEntry>>();
    for (const part of chunk(authors, LIMITS.batchMax)) {
      const recs = await this.call('profiles.get_profiles', part.map((a) => fromAgentPubKeyB64(a)));
      (await this.sharing.withFullProfiles(recs.map(mapProfileRecord))).forEach((p) => profiles.set(p.meta.author, p));
    }
    this.assertGeneration(generation);

    return records.map((record) => {
      const s = social.get(record.meta.originalActionHash);
      return {
        record,
        authorProfile: profiles.get(record.meta.author) ?? null,
        kudos: s?.kudos ?? [],
        commentCount: s?.commentCount ?? 0,
        isDemoData: false,
      };
    });
  }

  // ------------------------------------------------------------------ social ---

  async toggleKudos(activityHash: ActionHashB64): Promise<KudosLink[]> {
    const { agent: self, generation } = this.requireIdentity();
    const target = fromActionHashB64(activityHash);
    const current = mapKudos(activityHash, await this.call('social.get_kudos', target));
    const mine = current.some((k) => k.author === self);
    const next = mine
      ? await this.call('social.remove_kudos', target)
      : await this.call('social.add_kudos', target);
    this.assertGeneration(generation);
    this.emit('social_changed');
    return this.withoutBlockedKudos(mapKudos(activityHash, next));
  }

  /** Network Mode extra (not in FitnessRepository): kudos for one published activity. */
  async getKudos(activityHash: ActionHashB64): Promise<KudosLink[]> {
    const { generation } = this.requireIdentity();
    const raw = await this.call('social.get_kudos', fromActionHashB64(activityHash));
    this.assertGeneration(generation);
    return this.withoutBlockedKudos(mapKudos(activityHash, raw));
  }

  private async withoutBlockedKudos(kudos: KudosLink[]): Promise<KudosLink[]> {
    const hidden = await this.hiddenLookup();
    return kudos.filter((k) => !hidden.isBlocked(k.author));
  }

  async listComments(activityHash: ActionHashB64): Promise<CommentRecord[]> {
    const { generation } = this.requireIdentity();
    const raw = await this.call('social.list_comments', fromActionHashB64(activityHash));
    this.assertGeneration(generation);
    const mapped = raw.map(mapCommentRecord).sort((a, b) => a.meta.createdAt - b.meta.createdAt);
    this.observe(mapped.map((c) => c.meta.author));
    const hidden = await this.hiddenLookup();
    return mapped.filter((c) => !hidden.isBlocked(c.meta.author));
  }

  async addComment(activityHash: ActionHashB64, body: string): Promise<CommentRecord> {
    const { generation } = this.requireIdentity();
    const trimmed = body.trim();
    if (!trimmed || utf8Bytes(trimmed) > LIMITS.commentMaxBytes) {
      throw new TrailMeshNetworkError('INVALID_INPUT', `Comments must be 1–${LIMITS.commentMaxBytes} bytes.`);
    }
    const rec = await this.call('social.add_comment', {
      activity_hash: fromActionHashB64(activityHash),
      body: trimmed,
    });
    this.assertGeneration(generation);
    this.emit('social_changed');
    return mapCommentRecord(rec);
  }

  async deleteComment(commentHash: ActionHashB64): Promise<void> {
    const { generation } = this.requireIdentity();
    await this.call('social.delete_comment', fromActionHashB64(commentHash));
    this.assertGeneration(generation);
    this.emit('social_changed');
  }

  async toggleFollow(targetAgent: AgentPubKeyB64): Promise<boolean> {
    const { agent: self, generation } = this.requireIdentity();
    if (targetAgent === self) throw new TrailMeshNetworkError('SELF_FOLLOW');
    const target = fromAgentPubKeyB64(targetAgent);
    const following = (await this.call('social.get_following', fromAgentPubKeyB64(self))).map(toAgentPubKeyB64);
    const isFollowing = following.includes(targetAgent);
    const hasRequest = (await this.sharing.listAccess()).some((a) => a.owner === targetAgent);
    if (isFollowing || hasRequest) {
      if (hasRequest) await this.sharing.withdrawRequest(targetAgent);
      if (isFollowing) await this.call('social.unfollow', target);
    } else {
      const theirs = await this.sharing.statusOf(targetAgent);
      if (theirs.privateProfile) {
        // A follow link is public; a request to a private athlete is all that is sent.
        await this.sharing.request(targetAgent);
      } else {
        await this.call('social.follow', target);
        // Public posts work without approval, so a failed request does not undo the follow.
        if (theirs.enabled) await this.sharing.request(targetAgent).catch(() => undefined);
      }
    }
    this.assertGeneration(generation);
    this.emit('social_changed');
    return !(isFollowing || hasRequest);
  }

  async listFollowing(agent: AgentPubKeyB64): Promise<AgentPubKeyB64[]> {
    const { agent: self, generation } = this.requireIdentity();
    const raw = (await this.call('social.get_following', fromAgentPubKeyB64(agent))).map(toAgentPubKeyB64);
    const approved = agent === self ? (await this.sharing.listAccess()).filter((a) => a.approved) : [];
    this.assertGeneration(generation);
    return [...new Set([...raw, ...approved.map((a) => a.owner)])];
  }

  async listRequestedFollows(): Promise<AgentPubKeyB64[]> {
    const { generation } = this.requireIdentity();
    const pending = (await this.sharing.listAccess()).filter((a) => !a.approved);
    this.assertGeneration(generation);
    return pending.map((a) => a.owner);
  }

  async listFollowers(agent: AgentPubKeyB64): Promise<AgentPubKeyB64[]> {
    const { generation } = this.requireIdentity();
    const raw = await this.call('social.get_followers', fromAgentPubKeyB64(agent));
    this.assertGeneration(generation);
    return raw.map(toAgentPubKeyB64);
  }

  async listProfiles(): Promise<Array<HolochainRecord<AthleteProfileEntry>>> {
    const { generation } = this.requireIdentity();
    const raw = await this.call('profiles.list_profiles', { limit: LIMITS.directoryLimitMax });
    this.assertGeneration(generation);
    const mapped = await this.sharing.withFullProfiles(raw.map(mapProfileRecord));
    this.assertGeneration(generation);
    this.observe(mapped.map((p) => p.meta.author));
    const hidden = await this.hiddenLookup();
    return mapped.filter((p) => !hidden.isBlocked(p.meta.author));
  }

  // ------------------------------------------------------------------- clubs ---

  async listClubs(): Promise<Array<HolochainRecord<ClubEntry>>> {
    const { generation } = this.requireIdentity();
    const raw = await this.call('clubs.list_clubs', { limit: LIMITS.directoryLimitMax });
    this.assertGeneration(generation);
    const mapped = raw.map(mapClubRecord);
    this.observe(mapped.map((c) => c.meta.author));
    const hidden = await this.hiddenLookup();
    // A club you belong to stays listed, so you can still leave it.
    return mapped.filter((c) => c.entry.isMember || !hidden.isBlocked(c.meta.author));
  }

  async createClub(input: ClubInput): Promise<HolochainRecord<ClubEntry>> {
    const { generation } = this.requireIdentity();
    if (!input.name.trim()) throw new TrailMeshNetworkError('INVALID_INPUT', 'Club name is required.');
    const rec = await this.call('clubs.create_club', clubInputToWire(input));
    this.assertGeneration(generation);
    this.emit('clubs_changed');
    return mapClubRecord(rec);
  }

  async joinClub(clubHash: ActionHashB64): Promise<HolochainRecord<ClubEntry>> {
    const { generation } = this.requireIdentity();
    const rec = await this.call('clubs.join_club', fromActionHashB64(clubHash));
    this.assertGeneration(generation);
    this.emit('clubs_changed');
    return mapClubRecord(rec);
  }

  async leaveClub(clubHash: ActionHashB64): Promise<HolochainRecord<ClubEntry>> {
    const { generation } = this.requireIdentity();
    const rec = await this.call('clubs.leave_club', fromActionHashB64(clubHash));
    this.assertGeneration(generation);
    this.emit('clubs_changed');
    return mapClubRecord(rec);
  }

  // ------------------------------------------------------------------ status ---

  async getNetworkStatus(): Promise<NetworkStatus> {
    const info = this.connection.getInfo();
    const connected = info.state === 'connected';
    return {
      mode: 'holochain_network',
      connected,
      conductorUrl: info.appWebsocketUrl ?? '/__trailmesh/session',
      agentPubKey: connected ? (info.agentPubKey as AgentPubKeyB64 | undefined) : undefined,
      localDemoId: 'none',
      lastError: info.lastErrorCode ? new TrailMeshNetworkError(info.lastErrorCode).message : undefined,
      connectionState: info.state,
      lastErrorCode: info.lastErrorCode,
      appWebsocketUrl: info.appWebsocketUrl,
      installedAppId: info.installedAppId,
      roleName: info.roleName,
      dnaHash: info.dnaHash,
      runtimeAgentLabel: info.agentLabel,
      appCompatible: info.appCompatible,
      hasServers: info.hasServers,
      lastConnectedAt: info.lastConnectedAt,
      lastActivityAt: info.lastActivityAt,
      observedRemoteAuthors: connected ? this.observedRemoteAuthors.size : undefined,
    };
  }

  async getActiveDemoHub(): Promise<DemoHubMetadata | null> {
    return null;
  }

  async resetDemoData(): Promise<void> {
    throw new TrailMeshNetworkError('UNSUPPORTED_OPERATION', 'Demo data reset is only available in Local Demo Mode.');
  }

  // ------------------------------------------------- privacy zones and vault ---

  async listPrivacyZones(): Promise<PrivacyZone[]> {
    const vault = await this.getVault();
    const zones = await vault.listPrivacyZones();
    return [...zones].sort((a, b) => b.createdAt - a.createdAt);
  }

  async savePrivacyZone(zone: PrivacyZone): Promise<PrivacyZone> {
    const vault = await this.getVault();
    const saved = await vault.savePrivacyZone(zone);
    this.emit('privacy_zones_changed');
    return saved;
  }

  async deletePrivacyZone(id: string): Promise<void> {
    const vault = await this.getVault();
    await vault.deletePrivacyZone(id);
    this.emit('privacy_zones_changed');
  }

  // ------------------------------------- on-device training analytics (no zome calls) ---

  async getPrivateActivityData(
    originalActionHash: ActionHashB64,
  ): Promise<{ data?: PrivateActivityData; locked: boolean }> {
    const { generation } = this.requireIdentity();
    const vault = await this.getVault();
    const row = await vault.getTelemetry(await vault.resolveIdentity(originalActionHash));
    this.assertGeneration(generation);
    return { data: row.data ?? undefined, locked: row.locked };
  }

  async getTrainingSettings(): Promise<{ settings: TrainingSettings; locked: boolean }> {
    const { generation } = this.requireIdentity();
    const vault = await this.getVault();
    const result = await vault.getTrainingSettings();
    this.assertGeneration(generation);
    return result;
  }

  async saveTrainingSettings(settings: TrainingSettings): Promise<void> {
    const vault = await this.getVault();
    try {
      await vault.saveTrainingSettings(settings);
    } catch (err) {
      if (isVaultLockedError(err)) throw new TrailMeshNetworkError('VAULT_LOCKED');
      throw err;
    }
    this.emit('vault_changed');
  }

  async getPlannedWorkouts(): Promise<{ plans: PlannedWorkout[]; locked: boolean }> {
    const { generation } = this.requireIdentity();
    const vault = await this.getVault();
    const result = await vault.getPlannedWorkouts();
    this.assertGeneration(generation);
    return result;
  }

  async changePlannedWorkouts(change: PlannedWorkoutChange): Promise<void> {
    const vault = await this.getVault();
    try {
      await vault.changePlannedWorkouts(change);
    } catch (err) {
      if (isVaultLockedError(err)) throw new TrailMeshNetworkError('VAULT_LOCKED');
      throw err;
    }
    this.emit('vault_changed');
  }

  private async listOwnActivities(): Promise<Array<HolochainRecord<ActivityEntry>>> {
    const raw = await this.call('activities.list_my_activities', { activity_type: null });
    return this.withOwnBodyStats(await this.mapActivities(raw));
  }

  async getVaultSummary(): Promise<VaultSummary> {
    const { generation } = this.requireIdentity();
    const vault = await this.getVault();
    const own = await this.listOwnActivities();
    const summary = await vault.summarise(own);
    this.assertGeneration(generation);
    return summary;
  }

  async enableVaultEncryption(passphrase: string): Promise<void> {
    const vault = await this.getVault();
    await vault.enableEncryption(passphrase);
    this.emit('vault_changed');
  }

  async lockVault(): Promise<void> {
    const vault = await this.getVault();
    await vault.lock();
    this.emit('vault_changed');
    this.emit('privacy_zones_changed');
  }

  async unlockVault(passphrase: string): Promise<void> {
    const vault = await this.getVault();
    await vault.unlock(passphrase);
    this.emit('vault_changed');
    this.emit('privacy_zones_changed');
  }

  async exportLocalActivitiesJson(): Promise<string> {
    const { agent, generation } = this.requireIdentity();
    const vault = await this.getVault();
    const own = await this.listOwnActivities();
    const bundle = await vault.exportBundle(own, true, {
      // Through getProfile: a private profile's public record holds only the name.
      profile: await this.getProfile(agent),
      hiddenAthletes: await this.listHiddenAthletes(),
    });
    this.assertGeneration(generation);
    return bundle;
  }

  // ----------------------------------------------------------------- restore ---

  private async restoreTarget(): Promise<RestoreTarget> {
    const { agent, dnaHash } = this.requireIdentity();
    const vault = await this.getVault();
    return {
      selfAgent: agent,
      assertReady: async () => {
        if (await vault.isLocked()) throw new TrailMeshNetworkError('VAULT_LOCKED');
        // A reconnect is fine; another person's identity is not.
        const now = this.requireIdentity();
        if (now.agent !== agent || now.dnaHash !== dnaHash) throw new TrailMeshNetworkError('NOT_CONNECTED');
      },
      listOwnActivities: () => this.listOwnActivities(),
      listTelemetryHashes: () => vault.listTelemetryHashes(),
      putTelemetry: (hash, data) => vault.putTelemetry(hash, data),
      putBodyStats: (hash, stats) => vault.putBodyStats(hash, stats),
      getTrainingSettings: async () => (await vault.getTrainingSettings()).settings,
      saveTrainingSettings: (settings) => this.saveTrainingSettings(settings),
      listPlannedWorkouts: async () => (await vault.getPlannedWorkouts()).plans,
      addPlannedWorkouts: (plans) => vault.changePlannedWorkouts({ put: plans }),
      listHiddenAthletes: () => this.listHiddenAthletes(),
      hideAthlete: async (a) => {
        // As when blocking in the app, this also ends private access and follows. It goes first,
        // because a restore that is run again skips athletes who are already on the list.
        const unfinished = a.level === 'blocked' ? await endRelationship(this, this, a.agent) : null;
        await this.setAthleteHidden(a.agent, a.level, a.displayName);
        return unfinished;
      },
      createPrivateActivity: async (entry, data) => {
        await this.createActivity({ ...entry, visibility: 'private' }, data, { keepEntryRoute: true });
      },
      listPrivacyZones: () => vault.listPrivacyZones(),
      savePrivacyZone: async (zone) => {
        await vault.savePrivacyZone(zone);
      },
      updateProfile: async (profile) => {
        await this.updateProfile(profile);
      },
      isItemError: (err) =>
        err instanceof TrailMeshNetworkError &&
        (err.code === 'INVALID_INPUT' || err.code === 'VALIDATION_FAILED' || err.code === 'LIMIT_EXCEEDED'),
    };
  }

  async previewRestore(backup: ParsedBackup): Promise<RestorePreview> {
    return previewRestore(await this.restoreTarget(), backup);
  }

  async restoreBackup(backup: ParsedBackup, options?: RestoreOptions): Promise<RestoreResult> {
    if (this.restoring) throw new TrailMeshNetworkError('UNSUPPORTED_OPERATION', 'A restore is already running.');
    this.restoring = true;
    try {
      return await runRestore(await this.restoreTarget(), backup, options);
    } finally {
      this.restoring = false;
      this.emit('privacy_zones_changed');
      this.emit('activities_changed');
      this.emit('vault_changed');
      this.emit('social_changed');
      this.emit('hidden_athletes_changed');
      if (options?.restoreProfile) this.emit('profile_changed');
    }
  }
}
