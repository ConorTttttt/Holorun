import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import {
  createDemoActionHash,
  createDemoEntryHash,
  generateRandomisedDemoDataset,
  type SeededDemoDataset,
} from '../data/seed';
import {
  createVaultEncryptionConfig,
  decryptJson,
  decryptPrivateActivityData,
  encryptJson,
  encryptPrivateActivityData,
  isEncryptedPayload,
  unlockVaultKey,
  VaultLockedError,
} from '../domain/vaultCrypto';
import { applyPlannedWorkoutChange } from '../domain/plannedWorkouts';
import { validateTrainingSettings } from '../domain/training';
import { resolveHideBiometrics } from '../privacy/bodyStats';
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
  EncryptedPayload,
  FeedItem,
  FollowLink,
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
  PrivateTelemetryStatus,
  RepositoryEvent,
  RepositoryEventType,
  TrainingSettings,
  VaultEncryptionConfig,
  VaultSummary,
} from '../domain/types';
import { endRelationship } from './endRelationship';
import type { FitnessRepository, PublishOptions } from './FitnessRepository';
import { LocalRepositoryError } from '../holochain/errors';
import { HiddenAthletesStore, HiddenLookup } from '../privacy/hiddenAthletes';
import { LOCAL_EXPORT_SCHEMA, type ParsedBackup } from '../privacy/backup';
import {
  previewRestore,
  runRestore,
  type RestoreOptions,
  type RestorePreview,
  type RestoreResult,
  type RestoreTarget,
} from '../privacy/restore';

interface StoredMetaState {
  id: 'app_meta';
  localDemoId: string;
  currentAgent: AgentPubKeyB64;
  activeHub: DemoHubMetadata;
  demoRecordHashes: string[];
  seededAt: number;
  vaultEncryption?: VaultEncryptionConfig;
  /** Encrypted whenever `vaultEncryption` is enabled. */
  trainingSettings?: TrainingSettings | EncryptedPayload;
  /** Encrypted whenever `vaultEncryption` is enabled. */
  plannedWorkouts?: PlannedWorkout[] | EncryptedPayload;
}

interface StoredPrivateRecord {
  originalActionHash: string;
  data: PrivateActivityData | EncryptedPayload;
  privacyZoneApplied?: boolean;
  maskedPointCount?: number;
}

interface StoredFollowRecord {
  key: string;
  link: FollowLink;
}

interface TrailMeshDB extends DBSchema {
  meta: {
    key: string;
    value: StoredMetaState;
  };
  profiles: {
    key: string;
    value: HolochainRecord<AthleteProfileEntry>;
  };
  activities: {
    key: string;
    value: HolochainRecord<ActivityEntry>;
  };
  privateData: {
    key: string;
    value: StoredPrivateRecord;
  };
  privacyZones: {
    key: string;
    value: PrivacyZone;
  };
  kudos: {
    key: string;
    value: KudosLink;
    indexes: { 'by-activity': string };
  };
  comments: {
    key: string;
    value: CommentRecord;
    indexes: { 'by-activity': string };
  };
  follows: {
    key: string;
    value: StoredFollowRecord;
    indexes: { 'by-follower': string };
  };
  clubs: {
    key: string;
    value: HolochainRecord<ClubEntry>;
  };
}

const DB_NAME = 'trailmesh_local_v1';
const DB_VERSION = 2;
const TRAINING_SETTINGS_AAD = 'trailmesh.local-vault.v1|training';
const PLANNED_WORKOUTS_AAD = 'trailmesh.local-vault.v1|plans';
const DEFAULT_CONDUCTOR_URL = 'ws://localhost:8888';

export class LocalFitnessRepository implements FitnessRepository {
  private dbPromise: Promise<IDBPDatabase<TrailMeshDB>> | null = null;
  private initPromise: Promise<void> | null = null;
  private listeners = new Set<(event: RepositoryEvent) => void>();
  /** In-memory only AES-GCM CryptoKey — never persisted to IndexedDB or localStorage */
  private vaultKey: CryptoKey | null = null;
  private updateQueue: Promise<unknown> = Promise.resolve();
  private hiddenStore: Promise<HiddenAthletesStore> | null = null;
  /** Data events are held back during a restore and sent once at the end. */
  private restoring = false;

  private getDb(): Promise<IDBPDatabase<TrailMeshDB>> {
    if (!this.dbPromise) {
      this.dbPromise = openDB<TrailMeshDB>(DB_NAME, DB_VERSION, {
        upgrade(db) {
          if (!db.objectStoreNames.contains('meta')) {
            db.createObjectStore('meta', { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains('profiles')) {
            db.createObjectStore('profiles', { keyPath: 'meta.author' });
          }
          if (!db.objectStoreNames.contains('activities')) {
            db.createObjectStore('activities', { keyPath: 'meta.originalActionHash' });
          }
          if (!db.objectStoreNames.contains('privateData')) {
            db.createObjectStore('privateData', { keyPath: 'originalActionHash' });
          }
          if (!db.objectStoreNames.contains('privacyZones')) {
            db.createObjectStore('privacyZones', { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains('kudos')) {
            const store = db.createObjectStore('kudos', { keyPath: 'actionHash' });
            store.createIndex('by-activity', 'activityHash');
          }
          if (!db.objectStoreNames.contains('comments')) {
            const store = db.createObjectStore('comments', { keyPath: 'meta.originalActionHash' });
            store.createIndex('by-activity', 'entry.activityHash');
          }
          if (!db.objectStoreNames.contains('follows')) {
            const store = db.createObjectStore('follows', { keyPath: 'key' });
            store.createIndex('by-follower', 'link.follower');
          }
          if (!db.objectStoreNames.contains('clubs')) {
            db.createObjectStore('clubs', { keyPath: 'meta.originalActionHash' });
          }
        },
      });
    }
    return this.dbPromise;
  }

  private async ensureSeeded(): Promise<IDBPDatabase<TrailMeshDB>> {
    const db = await this.getDb();
    if (!this.initPromise) {
      this.initPromise = (async () => {
        const existingMeta = await db.get('meta', 'app_meta');
        if (!existingMeta) {
          const dataset = generateRandomisedDemoDataset();
          await this.writeSeedDataset(db, dataset);
        }
      })();
    }
    await this.initPromise;
    return db;
  }

  private async writeSeedDataset(
    db: IDBPDatabase<TrailMeshDB>,
    dataset: SeededDemoDataset,
  ): Promise<void> {
    this.vaultKey = null;

    const tx = db.transaction(
      [
        'meta',
        'profiles',
        'activities',
        'privateData',
        'privacyZones',
        'kudos',
        'comments',
        'follows',
        'clubs',
      ],
      'readwrite',
    );

    await Promise.all([
      tx.objectStore('meta').clear(),
      tx.objectStore('profiles').clear(),
      tx.objectStore('activities').clear(),
      tx.objectStore('privateData').clear(),
      tx.objectStore('privacyZones').clear(),
      tx.objectStore('kudos').clear(),
      tx.objectStore('comments').clear(),
      tx.objectStore('follows').clear(),
      tx.objectStore('clubs').clear(),
    ]);

    const meta: StoredMetaState = {
      id: 'app_meta',
      localDemoId: dataset.localDemoId,
      currentAgent: dataset.currentAgent,
      activeHub: dataset.activeHub,
      demoRecordHashes: dataset.demoRecordHashes,
      seededAt: Date.now(),
    };
    await tx.objectStore('meta').put(meta);

    for (const profile of dataset.profiles) {
      await tx.objectStore('profiles').put(profile);
    }
    for (const activity of dataset.activities) {
      await tx.objectStore('activities').put(activity);
    }
    for (const [hash, data] of Object.entries(dataset.privateDataByHash)) {
      const maskedCount = data.maskedPointCount ?? 0;
      await tx.objectStore('privateData').put({
        originalActionHash: hash,
        data,
        privacyZoneApplied: maskedCount > 0,
        maskedPointCount: maskedCount,
      });
    }
    for (const zone of dataset.privacyZones) {
      await tx.objectStore('privacyZones').put(zone);
    }
    for (const kudo of dataset.kudos) {
      await tx.objectStore('kudos').put(kudo);
    }
    for (const comment of dataset.comments) {
      await tx.objectStore('comments').put(comment);
    }
    for (const follow of dataset.follows) {
      await tx.objectStore('follows').put({
        key: `${follow.follower}::${follow.following}`,
        link: follow,
      });
    }
    for (const club of dataset.clubs) {
      await tx.objectStore('clubs').put(club);
    }

    await tx.done;
  }

  private emit(type: RepositoryEventType): void {
    if (this.restoring) return;
    const event: RepositoryEvent = { type, timestamp: Date.now() };
    this.listeners.forEach((listener) => {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors
      }
    });
  }

  subscribe(listener: (event: RepositoryEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async getCurrentAgent(): Promise<AgentPubKeyB64> {
    const db = await this.ensureSeeded();
    const meta = await db.get('meta', 'app_meta');
    if (!meta) {
      throw new LocalRepositoryError('Local demo identity could not be initialised.');
    }
    return meta.currentAgent;
  }

  async getActiveDemoHub(): Promise<DemoHubMetadata | null> {
    const db = await this.ensureSeeded();
    const meta = await db.get('meta', 'app_meta');
    return meta?.activeHub ?? null;
  }

  async getProfile(
    agent: AgentPubKeyB64,
    _strategy?: GetStrategy,
  ): Promise<HolochainRecord<AthleteProfileEntry> | null> {
    const db = await this.ensureSeeded();
    const record = await db.get('profiles', agent);
    return record ?? null;
  }

  async updateProfile(entry: AthleteProfileEntry): Promise<HolochainRecord<AthleteProfileEntry>> {
    const db = await this.ensureSeeded();
    const currentAgent = await this.getCurrentAgent();
    const existing = await db.get('profiles', currentAgent);
    const now = Date.now();

    const updated: HolochainRecord<AthleteProfileEntry> = {
      meta: {
        originalActionHash: existing?.meta.originalActionHash ?? createDemoActionHash(),
        actionHash: createDemoActionHash(),
        entryHash: createDemoEntryHash(),
        author: currentAgent,
        createdAt: existing?.meta.createdAt ?? now,
        updatedAt: now,
      },
      entry: { ...entry },
    };

    await db.put('profiles', updated);
    this.emit('profile_changed');
    return updated;
  }

  async createActivity(
    entry: ActivityEntry,
    privateData?: PrivateActivityData,
    options?: PublishOptions,
  ): Promise<HolochainRecord<ActivityEntry>> {
    const db = await this.ensureSeeded();
    const meta = await db.get('meta', 'app_meta');
    const currentAgent = await this.getCurrentAgent();
    const actionHash = createDemoActionHash();
    const now = Date.now();

    if (privateData && meta?.vaultEncryption?.enabled && !this.vaultKey) {
      throw new VaultLockedError();
    }

    const record: HolochainRecord<ActivityEntry> = {
      meta: {
        originalActionHash: actionHash,
        actionHash,
        entryHash: createDemoEntryHash(),
        author: currentAgent,
        createdAt: now,
      },
      entry: {
        ...entry,
        hideBiometrics: resolveHideBiometrics({
          wasShared: false,
          willBeShared: entry.visibility !== 'private',
          current: entry.hideBiometrics,
          shareBodyStats: options?.shareBodyStats,
        }),
        syncState: entry.visibility === 'private' ? 'local_private' : 'published_dht',
      },
    };

    let storedPrivatePayload: PrivateActivityData | EncryptedPayload | undefined = privateData;
    if (privateData && meta?.vaultEncryption?.enabled && this.vaultKey) {
      storedPrivatePayload = await encryptPrivateActivityData(this.vaultKey, privateData);
    }

    const tx = db.transaction(['activities', 'privateData'], 'readwrite');
    await tx.objectStore('activities').put(record);
    if (storedPrivatePayload) {
      const maskedCount = privateData?.maskedPointCount ?? 0;
      await tx.objectStore('privateData').put({
        originalActionHash: actionHash,
        data: storedPrivatePayload,
        privacyZoneApplied: maskedCount > 0,
        maskedPointCount: maskedCount,
      });
    }
    await tx.done;

    this.emit('activities_changed');
    this.emit('vault_changed');
    return record;
  }

  async getActivity(
    originalActionHash: ActionHashB64,
    _strategy?: GetStrategy,
  ): Promise<{
    record: HolochainRecord<ActivityEntry>;
    privateData?: PrivateActivityData;
    privateDataLocked?: boolean;
    isDemoData?: boolean;
  } | null> {
    const db = await this.ensureSeeded();
    const [record, privateRow, meta] = await Promise.all([
      db.get('activities', originalActionHash),
      db.get('privateData', originalActionHash),
      db.get('meta', 'app_meta'),
    ]);

    if (!record) return null;
    const isDemoData = Boolean(meta?.demoRecordHashes.includes(originalActionHash));

    let privateData: PrivateActivityData | undefined;
    let privateDataLocked = false;

    if (privateRow) {
      if (isEncryptedPayload(privateRow.data)) {
        if (this.vaultKey) {
          privateData = await decryptPrivateActivityData(this.vaultKey, privateRow.data);
        } else {
          privateDataLocked = true;
        }
      } else {
        privateData = privateRow.data;
      }
    }

    return {
      record,
      privateData,
      privateDataLocked,
      isDemoData,
    };
  }

  async listActivities(
    filter?: ActivityFilter,
    _strategy?: GetStrategy,
  ): Promise<Array<HolochainRecord<ActivityEntry>>> {
    const db = await this.ensureSeeded();
    const all = await db.getAll('activities');

    const query = filter?.search?.trim().toLowerCase();
    const filtered = all.filter((record) => {
      if (filter?.author && record.meta.author !== filter.author) return false;
      if (
        filter?.activityType &&
        filter.activityType !== 'all' &&
        record.entry.activityType !== filter.activityType
      ) {
        return false;
      }
      if (
        filter?.visibility &&
        filter.visibility !== 'all' &&
        record.entry.visibility !== filter.visibility
      ) {
        return false;
      }
      if (filter?.excludePrivate && record.entry.visibility === 'private') {
        return false;
      }
      if (query) {
        const hay = `${record.entry.title} ${record.entry.description} ${record.entry.sourceDevice ?? ''}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    filtered.sort((a, b) => b.entry.startedAt - a.entry.startedAt);
    return filtered;
  }

  async updateActivity(
    originalActionHash: ActionHashB64,
    patch: Partial<ActivityEntry>,
    options?: PublishOptions,
  ): Promise<HolochainRecord<ActivityEntry>> {
    const run = async (): Promise<HolochainRecord<ActivityEntry>> => {
      const db = await this.ensureSeeded();
      const existing = await db.get('activities', originalActionHash);
      if (!existing) {
        throw new LocalRepositoryError('Activity not found in local storage.');
      }

      const currentAgent = await this.getCurrentAgent();
      if (existing.meta.author !== currentAgent) {
        throw new LocalRepositoryError('Only the original author can update this activity record.');
      }

      const nextVisibility = patch.visibility ?? existing.entry.visibility;
      const updated: HolochainRecord<ActivityEntry> = {
        meta: {
          ...existing.meta,
          actionHash: createDemoActionHash(),
          entryHash: createDemoEntryHash(),
          updatedAt: Date.now(),
        },
        entry: {
          ...existing.entry,
          ...patch,
          hideBiometrics: resolveHideBiometrics({
            wasShared: existing.entry.visibility !== 'private',
            willBeShared: nextVisibility !== 'private',
            current: 'hideBiometrics' in patch ? patch.hideBiometrics : existing.entry.hideBiometrics,
            shareBodyStats: options?.shareBodyStats,
          }),
          syncState: nextVisibility === 'private' ? 'local_private' : 'published_dht',
        },
      };

      await db.put('activities', updated);
      this.emit('activities_changed');
      this.emit('vault_changed');
      return updated;
    };

    const next = this.updateQueue.then(run, run);
    this.updateQueue = next.catch(() => {});
    return next;
  }

  async deleteActivity(originalActionHash: ActionHashB64): Promise<void> {
    const db = await this.ensureSeeded();
    const existing = await db.get('activities', originalActionHash);
    if (!existing) return;

    const currentAgent = await this.getCurrentAgent();
    if (existing.meta.author !== currentAgent) {
      throw new LocalRepositoryError('Only the original author can delete this activity record.');
    }

    const tx = db.transaction(['activities', 'privateData', 'kudos', 'comments'], 'readwrite');
    await tx.objectStore('activities').delete(originalActionHash);
    await tx.objectStore('privateData').delete(originalActionHash);

    const kudosIndex = tx.objectStore('kudos').index('by-activity');
    const relatedKudos = await kudosIndex.getAllKeys(originalActionHash);
    for (const k of relatedKudos) {
      await tx.objectStore('kudos').delete(k);
    }

    const commentsIndex = tx.objectStore('comments').index('by-activity');
    const relatedComments = await commentsIndex.getAllKeys(originalActionHash);
    for (const c of relatedComments) {
      await tx.objectStore('comments').delete(c);
    }

    await tx.done;
    this.emit('activities_changed');
    this.emit('vault_changed');
  }

  async deletePrivateActivityData(originalActionHash: ActionHashB64): Promise<void> {
    const db = await this.ensureSeeded();
    const existing = await db.get('activities', originalActionHash);
    if (!existing) return;

    const currentAgent = await this.getCurrentAgent();
    if (existing.meta.author !== currentAgent) {
      throw new LocalRepositoryError('Only the original author can delete private telemetry.');
    }

    await db.delete('privateData', originalActionHash);
    this.emit('vault_changed');
    this.emit('activities_changed');
  }

  async getFeed(scope: 'following' | 'community' | 'mine'): Promise<FeedItem[]> {
    const db = await this.ensureSeeded();
    const currentAgent = await this.getCurrentAgent();

    const [activities, profiles, allKudos, allComments, followingList, meta, hidden] = await Promise.all([
      db.getAll('activities'),
      db.getAll('profiles'),
      db.getAll('kudos'),
      db.getAll('comments'),
      this.listFollowing(currentAgent),
      db.get('meta', 'app_meta'),
      this.hiddenLookup(),
    ]);

    const demoSet = new Set(meta?.demoRecordHashes ?? []);
    const followingSet = new Set<string>(followingList);
    const profileMap = new Map<string, HolochainRecord<AthleteProfileEntry>>();
    profiles.forEach((p) => profileMap.set(p.meta.author, p));

    const kudosByActivity = new Map<string, KudosLink[]>();
    allKudos.forEach((k) => {
      if (hidden.isBlocked(k.author)) return;
      const list = kudosByActivity.get(k.activityHash) ?? [];
      list.push(k);
      kudosByActivity.set(k.activityHash, list);
    });

    const commentCountByActivity = new Map<string, number>();
    allComments.forEach((c) => {
      if (hidden.isBlocked(c.meta.author)) return;
      const hash = c.entry.activityHash;
      commentCountByActivity.set(hash, (commentCountByActivity.get(hash) ?? 0) + 1);
    });

    const visibleActivities = activities.filter((record) => {
      const isMine = record.meta.author === currentAgent;
      const vis = record.entry.visibility;
      if (scope === 'mine') {
        return isMine;
      }
      if (hidden.isHiddenFromFeeds(record.meta.author)) return false;
      // Private activities NEVER appear in Following, Community, Explore, or Club feeds
      if (vis === 'private') {
        return false;
      }
      if (scope === 'following') {
        if (isMine) return true;
        return followingSet.has(record.meta.author) && (vis === 'followers' || vis === 'public');
      }
      // Community / Explore discovery: strictly public activities only
      return vis === 'public';
    });

    visibleActivities.sort((a, b) => b.entry.startedAt - a.entry.startedAt);

    return visibleActivities.map((record) => ({
      record,
      authorProfile: profileMap.get(record.meta.author) ?? null,
      kudos: kudosByActivity.get(record.meta.originalActionHash) ?? [],
      commentCount: commentCountByActivity.get(record.meta.originalActionHash) ?? 0,
      isDemoData: demoSet.has(record.meta.originalActionHash),
    }));
  }

  async toggleKudos(activityHash: ActionHashB64): Promise<KudosLink[]> {
    const db = await this.ensureSeeded();
    const currentAgent = await this.getCurrentAgent();

    const existingForActivity = await db.getAllFromIndex('kudos', 'by-activity', activityHash);
    const ownKudo = existingForActivity.find((k) => k.author === currentAgent);

    if (ownKudo) {
      await db.delete('kudos', ownKudo.actionHash);
    } else {
      const link: KudosLink = {
        actionHash: createDemoActionHash(),
        activityHash,
        author: currentAgent,
        createdAt: Date.now(),
      };
      await db.put('kudos', link);
    }

    const updated = await this.getKudos(activityHash);
    this.emit('social_changed');
    return updated;
  }

  /** Not in FitnessRepository: kudos for one activity, without blocked athletes. */
  async getKudos(activityHash: ActionHashB64): Promise<KudosLink[]> {
    const db = await this.ensureSeeded();
    const [rows, hidden] = await Promise.all([
      db.getAllFromIndex('kudos', 'by-activity', activityHash),
      this.hiddenLookup(),
    ]);
    return rows.filter((k) => !hidden.isBlocked(k.author));
  }

  async listComments(activityHash: ActionHashB64): Promise<CommentRecord[]> {
    const db = await this.ensureSeeded();
    const rows = await db.getAllFromIndex('comments', 'by-activity', activityHash);
    rows.sort((a, b) => a.meta.createdAt - b.meta.createdAt);
    const hidden = await this.hiddenLookup();
    return rows.filter((c) => !hidden.isBlocked(c.meta.author));
  }

  async addComment(activityHash: ActionHashB64, body: string): Promise<CommentRecord> {
    const trimmed = body.trim();
    if (!trimmed) {
      throw new LocalRepositoryError('Comment cannot be empty.');
    }

    const db = await this.ensureSeeded();
    const currentAgent = await this.getCurrentAgent();
    const actionHash = createDemoActionHash();

    const record: CommentRecord = {
      meta: {
        originalActionHash: actionHash,
        actionHash,
        entryHash: createDemoEntryHash(),
        author: currentAgent,
        createdAt: Date.now(),
      },
      entry: {
        activityHash,
        body: trimmed,
      },
    };

    await db.put('comments', record);
    this.emit('social_changed');
    return record;
  }

  async toggleFollow(targetAgent: AgentPubKeyB64): Promise<boolean> {
    const db = await this.ensureSeeded();
    const currentAgent = await this.getCurrentAgent();
    if (targetAgent === currentAgent) return false;

    const key = `${currentAgent}::${targetAgent}`;
    const existing = await db.get('follows', key);
    if (existing) {
      await db.delete('follows', key);
      this.emit('social_changed');
      return false;
    }

    await db.put('follows', {
      key,
      link: {
        follower: currentAgent,
        following: targetAgent,
        createdAt: Date.now(),
      },
    });
    this.emit('social_changed');
    return true;
  }

  async listRequestedFollows(): Promise<AgentPubKeyB64[]> {
    return [];
  }

  async listFollowing(agent: AgentPubKeyB64): Promise<AgentPubKeyB64[]> {
    const db = await this.ensureSeeded();
    const rows = await db.getAllFromIndex('follows', 'by-follower', agent);
    return rows.map((r) => r.link.following);
  }

  async listProfiles(): Promise<Array<HolochainRecord<AthleteProfileEntry>>> {
    const db = await this.ensureSeeded();
    const [profiles, hidden] = await Promise.all([db.getAll('profiles'), this.hiddenLookup()]);
    return profiles.filter((p) => !hidden.isBlocked(p.meta.author));
  }

  async listClubs(): Promise<Array<HolochainRecord<ClubEntry>>> {
    const db = await this.ensureSeeded();
    const [clubs, hidden] = await Promise.all([db.getAll('clubs'), this.hiddenLookup()]);
    return clubs.filter((c) => c.entry.isMember || !hidden.isBlocked(c.meta.author));
  }

  // ---- v0.3 extensions (Local Demo semantics: single-device, no version history) ----

  async getActivityHistory(
    originalActionHash: ActionHashB64,
  ): Promise<Array<HolochainRecord<ActivityEntry>>> {
    const db = await this.ensureSeeded();
    const record = await db.get('activities', originalActionHash);
    return record ? [record] : [];
  }

  async listFollowers(agent: AgentPubKeyB64): Promise<AgentPubKeyB64[]> {
    const db = await this.ensureSeeded();
    const rows = await db.getAll('follows');
    return rows.filter((r) => r.link.following === agent).map((r) => r.link.follower);
  }

  async deleteComment(commentHash: ActionHashB64): Promise<void> {
    const db = await this.ensureSeeded();
    const existing = await db.get('comments', commentHash);
    if (!existing) return;
    const currentAgent = await this.getCurrentAgent();
    if (existing.meta.author !== currentAgent) {
      throw new LocalRepositoryError('Only the comment author can delete this comment.');
    }
    await db.delete('comments', commentHash);
    this.emit('social_changed');
  }

  async createClub(input: ClubInput): Promise<HolochainRecord<ClubEntry>> {
    const name = input.name.trim();
    if (!name) throw new LocalRepositoryError('Club name is required.');
    const db = await this.ensureSeeded();
    const currentAgent = await this.getCurrentAgent();
    const actionHash = createDemoActionHash();
    const record: HolochainRecord<ClubEntry> = {
      meta: {
        originalActionHash: actionHash,
        actionHash,
        entryHash: createDemoEntryHash(),
        author: currentAgent,
        createdAt: Date.now(),
      },
      entry: {
        name,
        description: input.description.trim(),
        location: input.location.trim(),
        sport: input.sport,
        memberCount: 1,
        isMember: true,
      },
    };
    await db.put('clubs', record);
    this.emit('clubs_changed');
    return record;
  }

  private async setClubMembership(
    clubHash: ActionHashB64,
    member: boolean,
  ): Promise<HolochainRecord<ClubEntry>> {
    const db = await this.ensureSeeded();
    const existing = await db.get('clubs', clubHash);
    if (!existing) throw new LocalRepositoryError('Club not found in local storage.');
    if (Boolean(existing.entry.isMember) === member) return existing;
    const updated: HolochainRecord<ClubEntry> = {
      ...existing,
      entry: {
        ...existing.entry,
        isMember: member,
        memberCount: Math.max(0, existing.entry.memberCount + (member ? 1 : -1)),
      },
    };
    await db.put('clubs', updated);
    this.emit('clubs_changed');
    return updated;
  }

  async joinClub(clubHash: ActionHashB64): Promise<HolochainRecord<ClubEntry>> {
    return this.setClubMembership(clubHash, true);
  }

  async leaveClub(clubHash: ActionHashB64): Promise<HolochainRecord<ClubEntry>> {
    return this.setClubMembership(clubHash, false);
  }

  async resolveActivityIdentity(originalActionHash: ActionHashB64): Promise<ActionHashB64> {
    return originalActionHash;
  }

  // ---- mute and block (device-local) ----

  private getHiddenStore(): Promise<HiddenAthletesStore> {
    if (!this.hiddenStore) {
      const opening = HiddenAthletesStore.open('local_demo');
      this.hiddenStore = opening;
      opening.catch(() => {
        if (this.hiddenStore === opening) this.hiddenStore = null;
      });
    }
    return this.hiddenStore;
  }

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
    if (agent === (await this.getCurrentAgent())) {
      throw new LocalRepositoryError('You cannot mute or block yourself.');
    }
    await (await this.getHiddenStore()).set(agent, level, displayName);
    this.emit('hidden_athletes_changed');
  }

  async listPrivacyZones(): Promise<PrivacyZone[]> {
    const db = await this.ensureSeeded();
    const zones = await db.getAll('privacyZones');
    zones.sort((a, b) => b.createdAt - a.createdAt);
    return zones;
  }

  async savePrivacyZone(zone: PrivacyZone): Promise<PrivacyZone> {
    const db = await this.ensureSeeded();
    await db.put('privacyZones', zone);
    this.emit('privacy_zones_changed');
    return zone;
  }

  async deletePrivacyZone(id: string): Promise<void> {
    const db = await this.ensureSeeded();
    await db.delete('privacyZones', id);
    this.emit('privacy_zones_changed');
  }

  async getPrivateActivityData(
    originalActionHash: ActionHashB64,
  ): Promise<{ data?: PrivateActivityData; locked: boolean }> {
    const db = await this.ensureSeeded();
    const row = await db.get('privateData', originalActionHash);
    if (!row) return { locked: false };
    if (!isEncryptedPayload(row.data)) return { data: row.data, locked: false };
    if (!this.vaultKey) return { locked: true };
    return { data: await decryptPrivateActivityData(this.vaultKey, row.data), locked: false };
  }

  async getTrainingSettings(): Promise<{ settings: TrainingSettings; locked: boolean }> {
    const db = await this.ensureSeeded();
    const meta = await db.get('meta', 'app_meta');
    if (meta?.vaultEncryption?.enabled && !this.vaultKey) return { settings: {}, locked: true };
    const stored = meta?.trainingSettings;
    if (!stored) return { settings: {}, locked: false };
    if (!isEncryptedPayload(stored)) return { settings: stored, locked: false };
    if (!this.vaultKey) return { settings: {}, locked: true };
    return {
      settings: await decryptJson<TrainingSettings>(this.vaultKey, stored, TRAINING_SETTINGS_AAD),
      locked: false,
    };
  }

  async saveTrainingSettings(settings: TrainingSettings): Promise<void> {
    const clean = validateTrainingSettings(settings);
    const db = await this.ensureSeeded();
    const before = (await db.get('meta', 'app_meta'))?.vaultEncryption;
    if (before?.enabled && !this.vaultKey) throw new VaultLockedError();
    const stored =
      before?.enabled && this.vaultKey
        ? await encryptJson(this.vaultKey, clean, TRAINING_SETTINGS_AAD)
        : clean;
    // Re-read inside the transaction so a concurrent encryption change is never overwritten.
    const tx = db.transaction('meta', 'readwrite');
    const current = await tx.store.get('app_meta');
    if (!current || current.vaultEncryption?.saltB64 !== before?.saltB64) {
      await tx.done;
      throw new VaultLockedError();
    }
    await tx.store.put({ ...current, trainingSettings: stored });
    await tx.done;
    this.emit('vault_changed');
  }

  private async readPlannedWorkouts(meta: StoredMetaState | undefined): Promise<PlannedWorkout[] | null> {
    if (meta?.vaultEncryption?.enabled && !this.vaultKey) return null;
    const stored = meta?.plannedWorkouts;
    if (!stored) return [];
    if (!isEncryptedPayload(stored)) return stored;
    if (!this.vaultKey) return null;
    return decryptJson<PlannedWorkout[]>(this.vaultKey, stored, PLANNED_WORKOUTS_AAD);
  }

  async getPlannedWorkouts(): Promise<{ plans: PlannedWorkout[]; locked: boolean }> {
    const db = await this.ensureSeeded();
    const plans = await this.readPlannedWorkouts(await db.get('meta', 'app_meta'));
    return plans ? { plans, locked: false } : { plans: [], locked: true };
  }

  async changePlannedWorkouts(change: PlannedWorkoutChange): Promise<void> {
    const db = await this.ensureSeeded();
    for (;;) {
      const before = await db.get('meta', 'app_meta');
      const plans = await this.readPlannedWorkouts(before);
      if (!before || !plans) throw new VaultLockedError();
      const next = applyPlannedWorkoutChange(plans, change);
      const stored =
        before.vaultEncryption?.enabled && this.vaultKey
          ? await encryptJson(this.vaultKey, next, PLANNED_WORKOUTS_AAD)
          : next;
      // Another write may have landed meanwhile: never undo encryption, never drop its plans.
      const tx = db.transaction('meta', 'readwrite');
      const current = await tx.store.get('app_meta');
      if (!current || current.vaultEncryption?.saltB64 !== before.vaultEncryption?.saltB64) {
        await tx.done;
        throw new VaultLockedError();
      }
      const unchanged = JSON.stringify(current.plannedWorkouts) === JSON.stringify(before.plannedWorkouts);
      if (unchanged) await tx.store.put({ ...current, plannedWorkouts: stored });
      await tx.done;
      if (unchanged) break;
    }
    this.emit('vault_changed');
  }

  async getVaultSummary(): Promise<VaultSummary> {
    const db = await this.ensureSeeded();
    const [meta, currentAgent, allActivities, allPrivateRows, allZones] = await Promise.all([
      db.get('meta', 'app_meta'),
      this.getCurrentAgent(),
      db.getAll('activities'),
      db.getAll('privateData'),
      db.getAll('privacyZones'),
    ]);

    const activePrivacyZoneCount = allZones.filter((z) => z.enabled).length;
    const ownedActivities = allActivities.filter((a) => a.meta.author === currentAgent);
    const ownedHashSet = new Set<string>(ownedActivities.map((a) => a.meta.originalActionHash));
    const ownedPrivateMap = new Map<string, StoredPrivateRecord>();

    let serialisedLocalBytes = 0;
    for (const act of ownedActivities) {
      serialisedLocalBytes += new Blob([JSON.stringify(act)]).size;
    }

    for (const row of allPrivateRows) {
      if (ownedHashSet.has(row.originalActionHash)) {
        ownedPrivateMap.set(row.originalActionHash, row);
        serialisedLocalBytes += new Blob([JSON.stringify(row)]).size;
      }
    }

    const encryptionEnabled = Boolean(meta?.vaultEncryption?.enabled);
    const vaultUnlocked = !encryptionEnabled || this.vaultKey !== null;

    const telemetryStatusByHash: Record<string, PrivateTelemetryStatus> = {};
    const privacyZoneAppliedByHash: Record<string, boolean> = {};
    const maskedPointCountByHash: Record<string, number> = {};

    for (const act of ownedActivities) {
      const hash = act.meta.originalActionHash;
      const row = ownedPrivateMap.get(hash);
      if (!row) {
        telemetryStatusByHash[hash] = 'none';
        privacyZoneAppliedByHash[hash] = false;
        maskedPointCountByHash[hash] = 0;
      } else if (isEncryptedPayload(row.data)) {
        telemetryStatusByHash[hash] = this.vaultKey ? 'encrypted' : 'locked';
        const maskedCount = row.maskedPointCount ?? 0;
        maskedPointCountByHash[hash] = maskedCount;
        // Never claim Masked when zero privacy zones are active or zero points were stripped
        privacyZoneAppliedByHash[hash] = activePrivacyZoneCount > 0 && maskedCount > 0;
      } else {
        telemetryStatusByHash[hash] = 'stored';
        const maskedCount = row.data.maskedPointCount ?? row.maskedPointCount ?? 0;
        maskedPointCountByHash[hash] = maskedCount;
        privacyZoneAppliedByHash[hash] = activePrivacyZoneCount > 0 && maskedCount > 0;
      }
    }

    let storageQuotaBytes: number | undefined;
    let estimatedBytesUsed = serialisedLocalBytes;
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      try {
        const est = await navigator.storage.estimate();
        if (typeof est.quota === 'number') storageQuotaBytes = est.quota;
        if (typeof est.usage === 'number' && est.usage > estimatedBytesUsed) {
          estimatedBytesUsed = est.usage;
        }
      } catch {
        // Fallback to exact serialised size
      }
    }

    const privateOnlyActivities = ownedActivities.filter(
      (a) => a.entry.visibility === 'private',
    ).length;
    const restrictedActivities = ownedActivities.filter(
      (a) => a.entry.visibility === 'followers' || a.entry.visibility === 'club',
    ).length;
    const publicActivities = ownedActivities.filter(
      (a) => a.entry.visibility === 'public',
    ).length;

    return {
      totalLocalActivities: ownedActivities.length,
      storedRawTelemetryTracks: ownedPrivateMap.size,
      privateOnlyActivities,
      restrictedActivities,
      publicActivities,
      publishedPublicSummaries: restrictedActivities + publicActivities,
      estimatedBytesUsed,
      storageQuotaBytes,
      encryptionEnabled,
      vaultUnlocked,
      telemetryStatusByHash,
      privacyZoneAppliedByHash,
      maskedPointCountByHash,
      activePrivacyZoneCount,
    };
  }

  async enableVaultEncryption(passphrase: string): Promise<void> {
    const db = await this.ensureSeeded();
    const meta = await db.get('meta', 'app_meta');
    if (!meta) throw new LocalRepositoryError('Local vault metadata not found.');

    const training = await this.getTrainingSettings();
    if (training.locked) throw new VaultLockedError();

    const { config, key } = await createVaultEncryptionConfig(passphrase);
    const trainingSettings = meta.trainingSettings
      ? await encryptJson(key, training.settings, TRAINING_SETTINGS_AAD)
      : undefined;
    const plans = await this.readPlannedWorkouts(meta);
    if (!plans) throw new VaultLockedError();
    const plannedWorkouts = meta.plannedWorkouts
      ? await encryptJson(key, plans, PLANNED_WORKOUTS_AAD)
      : undefined;
    const allPrivateRows = await db.getAll('privateData');

    const encryptedRows: StoredPrivateRecord[] = [];
    for (const row of allPrivateRows) {
      let plain: PrivateActivityData;
      if (isEncryptedPayload(row.data)) {
        if (!this.vaultKey) {
          throw new VaultLockedError();
        }
        plain = await decryptPrivateActivityData(this.vaultKey, row.data);
      } else {
        plain = row.data;
      }
      const enc = await encryptPrivateActivityData(key, plain);
      const maskedCount = plain.maskedPointCount ?? 0;
      encryptedRows.push({
        originalActionHash: row.originalActionHash,
        data: enc,
        privacyZoneApplied: maskedCount > 0,
        maskedPointCount: maskedCount,
      });
    }

    const tx = db.transaction(['meta', 'privateData'], 'readwrite');
    await tx.objectStore('meta').put({
      ...meta,
      vaultEncryption: config,
      trainingSettings,
      plannedWorkouts,
    });
    for (const row of encryptedRows) {
      await tx.objectStore('privateData').put(row);
    }
    await tx.done;

    this.vaultKey = key;
    this.emit('vault_changed');
  }

  async lockVault(): Promise<void> {
    this.vaultKey = null;
    this.emit('vault_changed');
  }

  async unlockVault(passphrase: string): Promise<void> {
    const db = await this.ensureSeeded();
    const meta = await db.get('meta', 'app_meta');
    if (!meta?.vaultEncryption?.enabled) {
      this.vaultKey = null;
      return;
    }
    const key = await unlockVaultKey(passphrase, meta.vaultEncryption);
    this.vaultKey = key;
    this.emit('vault_changed');
  }

  async getNetworkStatus(): Promise<NetworkStatus> {
    const db = await this.ensureSeeded();
    const meta = await db.get('meta', 'app_meta');
    return {
      mode: 'local_demo',
      connected: true,
      conductorUrl: DEFAULT_CONDUCTOR_URL,
      agentPubKey: undefined,
      localDemoId: meta?.localDemoId ?? 'local-demo-uninitialised',
    };
  }

  async resetDemoData(): Promise<void> {
    const db = await this.ensureSeeded();
    const currentMeta = await db.get('meta', 'app_meta');
    const nextDataset = generateRandomisedDemoDataset({
      excludeHubId: currentMeta?.activeHub.id,
    });
    await this.writeSeedDataset(db, nextDataset);
    await (await this.getHiddenStore()).clear();
    this.emit('demo_reset');
  }

  async exportLocalActivitiesJson(): Promise<string> {
    const db = await this.ensureSeeded();
    const [meta, currentAgent, activities, privateRows, profiles, privacyZones] = await Promise.all([
      db.get('meta', 'app_meta'),
      this.getCurrentAgent(),
      db.getAll('activities'),
      db.getAll('privateData'),
      db.getAll('profiles'),
      db.getAll('privacyZones'),
    ]);

    const myActivities = activities
      .filter((a) => a.meta.author === currentAgent)
      .sort((a, b) => b.entry.startedAt - a.entry.startedAt);
    const privateMap = new Map(privateRows.map((p) => [p.originalActionHash, p.data]));
    const myProfile = profiles.find((p) => p.meta.author === currentAgent) ?? null;

    const demoHashes = new Set<string>(meta?.demoRecordHashes ?? []);
    const exportedActivities = [];
    for (const record of myActivities) {
      const raw = privateMap.get(record.meta.originalActionHash) ?? null;
      let resolvedPrivate: PrivateActivityData | EncryptedPayload | null = raw;
      if (raw && isEncryptedPayload(raw) && this.vaultKey) {
        resolvedPrivate = await decryptPrivateActivityData(this.vaultKey, raw);
      }
      exportedActivities.push({
        record,
        privateData: resolvedPrivate,
        isDemoData: demoHashes.has(record.meta.originalActionHash),
      });
    }

    const training = await this.getTrainingSettings();
    const planned = await this.getPlannedWorkouts();
    const payload = {
      schema: LOCAL_EXPORT_SCHEMA,
      exportedAt: new Date().toISOString(),
      mode: 'local_demo',
      localDemoId: meta?.localDemoId,
      activeDemoHub: meta?.activeHub,
      vaultEncrypted: Boolean(meta?.vaultEncryption?.enabled),
      vaultUnlockedDuringExport: !meta?.vaultEncryption?.enabled || this.vaultKey !== null,
      profile: myProfile,
      privacyZones,
      trainingSettings: training.locked ? { status: 'locked' } : training.settings,
      plannedWorkouts: planned.locked ? { status: 'locked' } : planned.plans,
      hiddenAthletes: await this.listHiddenAthletes(),
      activities: exportedActivities,
    };

    return JSON.stringify(payload, null, 2);
  }

  private async restoreTarget(): Promise<RestoreTarget> {
    const db = await this.ensureSeeded();
    return {
      selfAgent: await this.getCurrentAgent(),
      assertReady: async () => {
        const meta = await db.get('meta', 'app_meta');
        if (meta?.vaultEncryption?.enabled && !this.vaultKey) throw new VaultLockedError();
      },
      listOwnActivities: async () => this.listActivities({ author: await this.getCurrentAgent() }),
      listTelemetryHashes: async () => (await db.getAllKeys('privateData')).map(String),
      putTelemetry: async (hash, data) => {
        const maskedCount = data.maskedPointCount ?? 0;
        await db.put('privateData', {
          originalActionHash: hash,
          data: this.vaultKey ? await encryptPrivateActivityData(this.vaultKey, data) : data,
          privacyZoneApplied: maskedCount > 0,
          maskedPointCount: maskedCount,
        });
      },
      getTrainingSettings: async () => (await this.getTrainingSettings()).settings,
      saveTrainingSettings: (settings) => this.saveTrainingSettings(settings),
      listPlannedWorkouts: async () => (await this.getPlannedWorkouts()).plans,
      addPlannedWorkouts: (plans) => this.changePlannedWorkouts({ put: plans }),
      listHiddenAthletes: () => this.listHiddenAthletes(),
      hideAthlete: async (a) => {
        const unfinished = a.level === 'blocked' ? await endRelationship(this, null, a.agent) : null;
        await this.setAthleteHidden(a.agent, a.level, a.displayName);
        return unfinished;
      },
      createPrivateActivity: async (entry, data) => {
        await this.createActivity({ ...entry, visibility: 'private' }, data);
      },
      listPrivacyZones: () => this.listPrivacyZones(),
      savePrivacyZone: async (zone) => {
        await this.savePrivacyZone(zone);
      },
      updateProfile: async (profile) => {
        await this.updateProfile(profile);
      },
      isItemError: () => false,
    };
  }

  async previewRestore(backup: ParsedBackup): Promise<RestorePreview> {
    return previewRestore(await this.restoreTarget(), backup);
  }

  async restoreBackup(backup: ParsedBackup, options?: RestoreOptions): Promise<RestoreResult> {
    if (this.restoring) throw new LocalRepositoryError('A restore is already running.');
    this.restoring = true;
    try {
      return await runRestore(await this.restoreTarget(), backup, options);
    } finally {
      this.restoring = false;
      this.emit('privacy_zones_changed');
      this.emit('activities_changed');
      this.emit('vault_changed');
      this.emit('hidden_athletes_changed');
      if (options?.restoreProfile) this.emit('profile_changed');
    }
  }
}
