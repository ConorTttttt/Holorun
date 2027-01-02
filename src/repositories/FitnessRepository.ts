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
  TrainingSettings,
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
   * Same for visibility 'followers' once follower sharing is on: set only after the user has
   * confirmed what approved followers will receive.
   */
  confirmFollowers?: boolean;
  /**
   * The athlete's choice in the publish step: share average heart rate, power and cadence.
   * Omitted: hidden when an activity is first shared, unchanged if it already was shared.
   */
  shareBodyStats?: boolean;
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
 *   only after explicit confirmation by the caller (UI). 'followers' stays private unless
 *   follower sharing is on and confirmed, then approved followers get an encrypted copy of the
 *   same summary. 'club' fails closed (private).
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
  /** True when now following, or (private athlete, Network Mode) when a request was sent. */
  toggleFollow(targetAgent: AgentPubKeyB64): Promise<boolean>;
  listFollowing(agent: AgentPubKeyB64): Promise<AgentPubKeyB64[]>;
  /** Athletes this user asked to follow privately and who have not approved yet. */
  listRequestedFollows(): Promise<AgentPubKeyB64[]>;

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

  // Mute and block: device-local, never sent to the network. The feed, profile, comment, kudos
  // and club reads above already leave out hidden athletes. This is not access control.
  listHiddenAthletes(): Promise<HiddenAthlete[]>;
  /**
   * `level: null` unhides. Blocking does not unfollow: callers that want that also call
   * `toggleFollow`, because removing a follow is a public network change.
   */
  setAthleteHidden(agent: AgentPubKeyB64, level: HideLevel | null, displayName?: string): Promise<void>;

  // Privacy Zones (v0.2)
  listPrivacyZones(): Promise<PrivacyZone[]>;
  savePrivacyZone(zone: PrivacyZone): Promise<PrivacyZone>;
  deletePrivacyZone(id: string): Promise<void>;

  // Personal Data Vault & Local Encryption (v0.2)
  getVaultSummary(): Promise<VaultSummary>;
  enableVaultEncryption(passphrase: string): Promise<void>;
  lockVault(): Promise<void>;
  unlockVault(passphrase: string): Promise<void>;

  // On-device training analytics (never leaves the vault)
  /**
   * Reads one of the current agent's raw tracks from this device without any network call.
   * `locked` when the vault is encrypted and locked; `data` absent when none is stored.
   */
  getPrivateActivityData(
    originalActionHash: ActionHashB64,
  ): Promise<{ data?: PrivateActivityData; locked: boolean }>;
  getTrainingSettings(): Promise<{ settings: TrainingSettings; locked: boolean }>;
  /** Replaces all training settings. Throws while the vault is locked. */
  saveTrainingSettings(settings: TrainingSettings): Promise<void>;
  /** Planned workouts, kept in the vault. Empty and `locked` while the vault is locked. */
  getPlannedWorkouts(): Promise<{ plans: PlannedWorkout[]; locked: boolean }>;
  /** Throws while the vault is locked. */
  changePlannedWorkouts(change: PlannedWorkoutChange): Promise<void>;

  // Metadata & Export helpers
  getActiveDemoHub(): Promise<DemoHubMetadata | null>;
  exportLocalActivitiesJson(): Promise<string>;
  /** What `restoreBackup` would add. Writes nothing; throws while the vault is locked. */
  previewRestore(backup: ParsedBackup): Promise<RestorePreview>;
  /** Adds missing data only; every restored activity is private. Safe to run again. */
  restoreBackup(backup: ParsedBackup, options?: RestoreOptions): Promise<RestoreResult>;
}
