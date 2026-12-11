import type {
  ActionHashB64,
  ActivityEntry,
  ActivityFilter,
  AgentPubKeyB64,
  AthleteProfileEntry,
  ClubEntry,
  CommentRecord,
  DemoHubMetadata,
  FeedItem,
  GetStrategy,
  HolochainRecord,
  KudosLink,
  NetworkStatus,
  PrivacyZone,
  PrivateActivityData,
  RepositoryEvent,
  VaultSummary,
} from '../domain/types';
import type { FitnessRepository } from './FitnessRepository';

export class HolochainNotConnectedError extends Error {
  readonly code = 'HOLOCHAIN_NOT_CONNECTED';
  readonly conductorUrl: string;

  constructor(conductorUrl: string, operation: string) {
    super(
      `Cannot execute "${operation}" in Holochain Network Mode: no live Holochain 0.7 conductor is connected at ${conductorUrl}. Switch back to Local Demo Mode or start a local conductor.`,
    );
    this.name = 'HolochainNotConnectedError';
    this.conductorUrl = conductorUrl;
  }
}

export class UnsupportedInBrowserPreviewError extends Error {
  readonly code = 'UNSUPPORTED_IN_BROWSER_PREVIEW';

  constructor(operation: string) {
    super(
      `"${operation}" requires a local Holochain 0.7 conductor running @holochain/client 0.21.0 and is unavailable in standalone browser preview.`,
    );
    this.name = 'UnsupportedInBrowserPreviewError';
  }
}

const CONDUCTOR_URL_STORAGE_KEY = 'trailmesh_conductor_url';
const DEFAULT_CONDUCTOR_URL = 'ws://localhost:8888';

/**
 * Architectural Holochain 0.7 repository stub targeting `@holochain/client` (0.21.0).
 *
 * Honesty contract:
 * - Never silently falls back to Local Demo Mode data.
 * - Reports an accurate disconnected NetworkStatus unless a real conductor session exists.
 * - Throws explicit typed errors when zome calls are attempted without a live conductor.
 */
export class HolochainFitnessRepository implements FitnessRepository {
  private conductorUrl: string;
  private listeners = new Set<(event: RepositoryEvent) => void>();

  constructor(initialConductorUrl?: string) {
    const saved =
      typeof window !== 'undefined'
        ? window.localStorage.getItem(CONDUCTOR_URL_STORAGE_KEY)
        : null;
    this.conductorUrl = initialConductorUrl ?? saved ?? DEFAULT_CONDUCTOR_URL;
  }

  getConductorUrl(): string {
    return this.conductorUrl;
  }

  setConductorUrl(url: string): void {
    const cleaned = url.trim() || DEFAULT_CONDUCTOR_URL;
    this.conductorUrl = cleaned;
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(CONDUCTOR_URL_STORAGE_KEY, cleaned);
    }
    const event: RepositoryEvent = { type: 'network_changed', timestamp: Date.now() };
    this.listeners.forEach((listener) => listener(event));
  }

  subscribe(listener: (event: RepositoryEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async getNetworkStatus(): Promise<NetworkStatus> {
    return {
      mode: 'holochain_network',
      connected: false,
      conductorUrl: this.conductorUrl,
      agentPubKey: undefined,
      localDemoId: 'none',
      lastError: `No live Holochain 0.7 conductor detected at ${this.conductorUrl}. Connect a local conductor running the TrailMesh hApp DNA (via @holochain/client 0.21.0) to enable peer-to-peer synchronisation.`,
    };
  }

  async getActiveDemoHub(): Promise<DemoHubMetadata | null> {
    return null;
  }

  async getCurrentAgent(): Promise<AgentPubKeyB64> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'getCurrentAgent');
  }

  async getProfile(
    _agent: AgentPubKeyB64,
    _strategy?: GetStrategy,
  ): Promise<HolochainRecord<AthleteProfileEntry> | null> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'getProfile');
  }

  async updateProfile(_entry: AthleteProfileEntry): Promise<HolochainRecord<AthleteProfileEntry>> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'updateProfile');
  }

  async createActivity(
    _entry: ActivityEntry,
    _privateData?: PrivateActivityData,
  ): Promise<HolochainRecord<ActivityEntry>> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'createActivity');
  }

  async getActivity(
    _originalActionHash: ActionHashB64,
    _strategy?: GetStrategy,
  ): Promise<{
    record: HolochainRecord<ActivityEntry>;
    privateData?: PrivateActivityData;
    privateDataLocked?: boolean;
    isDemoData?: boolean;
  } | null> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'getActivity');
  }

  async listActivities(
    _filter?: ActivityFilter,
    _strategy?: GetStrategy,
  ): Promise<Array<HolochainRecord<ActivityEntry>>> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'listActivities');
  }

  async updateActivity(
    _originalActionHash: ActionHashB64,
    _patch: Partial<ActivityEntry>,
  ): Promise<HolochainRecord<ActivityEntry>> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'updateActivity');
  }

  async deleteActivity(_originalActionHash: ActionHashB64): Promise<void> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'deleteActivity');
  }

  async deletePrivateActivityData(_originalActionHash: ActionHashB64): Promise<void> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'deletePrivateActivityData');
  }

  async getFeed(_scope: 'following' | 'community' | 'mine'): Promise<FeedItem[]> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'getFeed');
  }

  async toggleKudos(_activityHash: ActionHashB64): Promise<KudosLink[]> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'toggleKudos');
  }

  async listComments(_activityHash: ActionHashB64): Promise<CommentRecord[]> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'listComments');
  }

  async addComment(_activityHash: ActionHashB64, _body: string): Promise<CommentRecord> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'addComment');
  }

  async toggleFollow(_targetAgent: AgentPubKeyB64): Promise<boolean> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'toggleFollow');
  }

  async listFollowing(_agent: AgentPubKeyB64): Promise<AgentPubKeyB64[]> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'listFollowing');
  }

  async listProfiles(): Promise<Array<HolochainRecord<AthleteProfileEntry>>> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'listProfiles');
  }

  async listClubs(): Promise<Array<HolochainRecord<ClubEntry>>> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'listClubs');
  }

  async listPrivacyZones(): Promise<PrivacyZone[]> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'listPrivacyZones');
  }

  async savePrivacyZone(_zone: PrivacyZone): Promise<PrivacyZone> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'savePrivacyZone');
  }

  async deletePrivacyZone(_id: string): Promise<void> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'deletePrivacyZone');
  }

  async getVaultSummary(): Promise<VaultSummary> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'getVaultSummary');
  }

  async enableVaultEncryption(_passphrase: string): Promise<void> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'enableVaultEncryption');
  }

  async lockVault(): Promise<void> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'lockVault');
  }

  async unlockVault(_passphrase: string): Promise<void> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'unlockVault');
  }

  async resetDemoData(): Promise<void> {
    throw new UnsupportedInBrowserPreviewError('resetDemoData');
  }

  async exportLocalActivitiesJson(): Promise<string> {
    throw new HolochainNotConnectedError(this.conductorUrl, 'exportLocalActivitiesJson');
  }
}
