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

/**
 * Storage- and network-agnostic repository contract.
 * UI components depend exclusively on this interface so Local Demo Mode (IndexedDB)
 * and Holochain Network Mode (@holochain/client 0.21.0) remain cleanly decoupled.
 */
export interface FitnessRepository {
  getCurrentAgent(): Promise<AgentPubKeyB64>;
  getProfile(
    agent: AgentPubKeyB64,
    strategy?: GetStrategy,
  ): Promise<HolochainRecord<AthleteProfileEntry> | null>;
  updateProfile(entry: AthleteProfileEntry): Promise<HolochainRecord<AthleteProfileEntry>>;

  createActivity(
    entry: ActivityEntry,
    privateData?: PrivateActivityData,
  ): Promise<HolochainRecord<ActivityEntry>>;
  getActivity(
    originalActionHash: ActionHashB64,
    strategy?: GetStrategy,
  ): Promise<{
    record: HolochainRecord<ActivityEntry>;
    privateData?: PrivateActivityData;
    privateDataLocked?: boolean;
    isDemoData?: boolean;
  } | null>;
  listActivities(
    filter?: ActivityFilter,
    strategy?: GetStrategy,
  ): Promise<Array<HolochainRecord<ActivityEntry>>>;
  updateActivity(
    originalActionHash: ActionHashB64,
    patch: Partial<ActivityEntry>,
  ): Promise<HolochainRecord<ActivityEntry>>;
  deleteActivity(originalActionHash: ActionHashB64): Promise<void>;
  deletePrivateActivityData(originalActionHash: ActionHashB64): Promise<void>;

  getFeed(scope: 'following' | 'community' | 'mine'): Promise<FeedItem[]>;
  toggleKudos(activityHash: ActionHashB64): Promise<KudosLink[]>;
  listComments(activityHash: ActionHashB64): Promise<CommentRecord[]>;
  addComment(activityHash: ActionHashB64, body: string): Promise<CommentRecord>;
  toggleFollow(targetAgent: AgentPubKeyB64): Promise<boolean>;
  listFollowing(agent: AgentPubKeyB64): Promise<AgentPubKeyB64[]>;

  listProfiles(): Promise<Array<HolochainRecord<AthleteProfileEntry>>>;
  listClubs(): Promise<Array<HolochainRecord<ClubEntry>>>;
  getNetworkStatus(): Promise<NetworkStatus>;
  subscribe(listener: (event: RepositoryEvent) => void): () => void;
  resetDemoData(): Promise<void>;

  // Privacy Zones (v0.2)
  listPrivacyZones(): Promise<PrivacyZone[]>;
  savePrivacyZone(zone: PrivacyZone): Promise<PrivacyZone>;
  deletePrivacyZone(id: string): Promise<void>;

  // Personal Data Vault & Local Encryption (v0.2)
  getVaultSummary(): Promise<VaultSummary>;
  enableVaultEncryption(passphrase: string): Promise<void>;
  lockVault(): Promise<void>;
  unlockVault(passphrase: string): Promise<void>;

  // Metadata & Export helpers
  getActiveDemoHub(): Promise<DemoHubMetadata | null>;
  exportLocalActivitiesJson(): Promise<string>;
}
