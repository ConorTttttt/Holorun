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
  GetStrategy,
  HolochainRecord,
  KudosLink,
  NetworkStatus,
  PrivacyZone,
  PrivateActivityData,
  RepositoryEvent,
  VaultSummary,
} from '../domain/types';
import type { ParsedBackup } from '../privacy/backup';
import type { RestoreOptions, RestorePreview, RestoreResult } from '../privacy/restore';

/**
 * v0.3: explicit publication confirmation. In Network Mode, saving an activity with
 * visibility 'public' requires `confirmPublic: true`, set only after the user has
 * confirmed the publication dialog; otherwise the call fails with CONFIRMATION_REQUIRED.
 */
export interface PublishOptions {
  confirmPublic?: boolean;
  /**
   * Restore only: keep the entry's own (already masked) route instead of deriving a new one
   * from `privateData`, whose privacy zones may be missing from the backup.
   */
  keepEntryRoute?: boolean;
}

/**
 * Storage- and network-agnostic repository contract.
 * UI components depend exclusively on this interface so Local Demo Mode (IndexedDB)
 * and Holochain Network Mode (@holochain/client 0.21.2) remain cleanly decoupled.
 *
 * Network Mode semantics (v0.3, see docs/API_CONTRACT.md):
 * - `createActivity`/`updateActivity` with visibility 'public' publish a sanitised summary
 *   only after explicit confirmation by the caller (UI); followers/club fail closed (private).
 * - `privateData` (raw telemetry) is stored only in the device-local Personal Data Vault.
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
    options?: PublishOptions,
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
    options?: PublishOptions,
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

  // ---- v0.3 extensions (both repositories implement these) ----
  /** Every stored version of an activity, oldest first. */
  getActivityHistory(originalActionHash: ActionHashB64): Promise<Array<HolochainRecord<ActivityEntry>>>;
  listFollowers(agent: AgentPubKeyB64): Promise<AgentPubKeyB64[]>;
  /** Only the comment author may delete; deletion does not erase replicated copies. */
  deleteComment(commentHash: ActionHashB64): Promise<void>;
  createClub(input: ClubInput): Promise<HolochainRecord<ClubEntry>>;
  joinClub(clubHash: ActionHashB64): Promise<HolochainRecord<ClubEntry>>;
  leaveClub(clubHash: ActionHashB64): Promise<HolochainRecord<ClubEntry>>;
  /**
   * Resolves an identity that was replaced by a visibility-class change
   * (public <-> non-public) to its successor, or returns the input unchanged.
   */
  resolveActivityIdentity(originalActionHash: ActionHashB64): Promise<ActionHashB64>;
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
  /** What `restoreBackup` would add. Writes nothing; throws while the vault is locked. */
  previewRestore(backup: ParsedBackup): Promise<RestorePreview>;
  /** Adds missing data only; every restored activity is private. Safe to run again. */
  restoreBackup(backup: ParsedBackup, options?: RestoreOptions): Promise<RestoreResult>;
}
