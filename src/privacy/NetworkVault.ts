/**
 * Network-Mode Personal Data Vault (owner: Agent 4; docs/SECURITY_MODEL.md §Vault).
 *
 * Device-local IndexedDB store for data that must never leave the device: raw telemetry
 * (`PrivateActivityData`), body stats hidden from the published summary, privacy-zone
 * coordinates, training settings, planned workouts and identity redirects.
 *
 * Isolation: one database per (DNA hash, agent key) pair, named
 * `trailmesh_net_vault_v1::<first 32 hex of SHA-256("trailmesh.net-vault.v1|dna|agent")>`.
 * It never shares a database with Local Demo Mode (`trailmesh_local_v1`). Same-origin
 * script can still open any of these databases: isolation separates identities, it is not
 * an access-control boundary (see SECURITY_MODEL.md, "malicious web content").
 *
 * Encryption (optional, user-enabled): PBKDF2-SHA256 → AES-GCM-256 via `vaultCrypto.ts`.
 * When enabled, telemetry, body stats, privacy zones, training settings AND planned workouts are
 * encrypted at rest with additional authenticated data binding them to this vault and record kind. The key lives only in
 * memory (non-extractable CryptoKey); passphrase and key are never persisted. While locked,
 * telemetry reads report `locked`, and zone reads/writes and telemetry writes throw
 * `VaultLockedError` — callers MUST treat that as "cannot publish a route" (fail closed).
 *
 * Plaintext metadata kept per telemetry row: action hash, `privacyZoneApplied`,
 * `maskedPointCount`, stored-at time and size; per zone row: id and enabled flag.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import {
  createVaultEncryptionConfig,
  decryptJson,
  DEFAULT_PBKDF2_ITERATIONS,
  encryptJson,
  InvalidVaultPassphraseError,
  isEncryptedPayload,
  sha256Hex,
  unlockVaultKey,
  VaultIntegrityError,
  VaultLockedError,
  type AadEncryptedPayload,
} from '../domain/vaultCrypto';
import { applyPlannedWorkoutChange } from '../domain/plannedWorkouts';
import { validateTrainingSettings } from '../domain/training';
import type {
  ActionHashB64,
  ActivityEntry,
  AgentPubKeyB64,
  AthleteProfileEntry,
  EncryptedPayload,
  HiddenAthlete,
  HolochainRecord,
  PlannedWorkout,
  PlannedWorkoutChange,
  PrivacyZone,
  PrivateActivityData,
  PrivateTelemetryStatus,
  TrainingSettings,
  VaultEncryptionConfig,
  VaultSummary,
} from '../domain/types';
import { pickBodyStats, type BodyStats } from './bodyStats';

export { InvalidVaultPassphraseError, VaultIntegrityError, VaultLockedError };

export interface VaultScope {
  dnaHash: string;
  /** Agent key (`AgentPubKeyB64`; plain strings accepted). */
  agentPubKey: AgentPubKeyB64 | string;
}

export interface NetworkVaultOptions {
  /** PBKDF2 iterations for NEW encryption configs (bounded; default 600 000). */
  pbkdf2Iterations?: number;
}

export const NETWORK_VAULT_DB_PREFIX = 'trailmesh_net_vault_v1::';
export const NETWORK_EXPORT_SCHEMA = 'trailmesh.network-export.v1';
export const MIN_VAULT_PASSPHRASE_LENGTH = 8;
const LOCAL_DEMO_DB_NAME = 'trailmesh_local_v1';
/** v2 adds the `bodyStats` store. */
const DB_VERSION = 2;
const META_ID = 'vault_meta';
const MAX_REDIRECT_HOPS = 64;

interface VaultMetaRow {
  id: typeof META_ID;
  schema: 1;
  /** Full SHA-256 of the scope (detects prefix collisions / mis-scoped databases). */
  scopeDigest: string;
  createdAt: number;
  encryption?: VaultEncryptionConfig;
  /** Encrypted whenever `encryption` is enabled. */
  trainingSettings?: TrainingSettings | AadEncryptedPayload;
  /** Encrypted whenever `encryption` is enabled. */
  plannedWorkouts?: PlannedWorkout[] | AadEncryptedPayload;
}

interface TelemetryRow {
  originalActionHash: string;
  data: PrivateActivityData | AadEncryptedPayload | EncryptedPayload;
  privacyZoneApplied: boolean;
  maskedPointCount: number;
  storedAt: number;
}

interface BodyStatsRow {
  originalActionHash: string;
  data: BodyStats | AadEncryptedPayload;
}

interface ZoneRow {
  id: string;
  enabled: boolean;
  plain?: PrivacyZone;
  enc?: AadEncryptedPayload;
}

interface RedirectRow {
  from: string;
  to: string;
  at: number;
}

interface NetworkVaultDB extends DBSchema {
  meta: { key: string; value: VaultMetaRow };
  telemetry: { key: string; value: TelemetryRow };
  bodyStats: { key: string; value: BodyStatsRow };
  zones: { key: string; value: ZoneRow };
  redirects: { key: string; value: RedirectRow };
}

function assertScopePart(name: string, value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200 || value.includes('|')) {
    throw new Error(`Invalid vault scope: ${name}.`);
  }
  return value;
}

function assertHash(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200) {
    throw new Error('Invalid activity identity.');
  }
  return value;
}

/** Derives the per-identity database name (exported for tests and tooling). */
export async function networkVaultDbName(scope: VaultScope): Promise<string> {
  const { digest } = await scopeDigest(scope);
  return `${NETWORK_VAULT_DB_PREFIX}${digest.slice(0, 32)}`;
}

async function scopeDigest(scope: VaultScope): Promise<{ digest: string }> {
  const dna = assertScopePart('dnaHash', scope?.dnaHash);
  const agent = assertScopePart('agentPubKey', scope?.agentPubKey);
  return { digest: await sha256Hex(`trailmesh.net-vault.v1|${dna}|${agent}`) };
}

function normalisePassphrase(passphrase: string): string {
  if (typeof passphrase !== 'string') throw new InvalidVaultPassphraseError();
  return passphrase.normalize('NFC');
}

export function validateZone(zone: PrivacyZone): PrivacyZone {
  const ok =
    zone &&
    typeof zone.id === 'string' &&
    zone.id.length > 0 &&
    zone.id.length <= 128 &&
    typeof zone.label === 'string' &&
    zone.label.length <= 200 &&
    [zone.trueLat, zone.maskedCenterLat].every((v) => Number.isFinite(v) && v >= -90 && v <= 90) &&
    [zone.trueLng, zone.maskedCenterLng].every((v) => Number.isFinite(v) && v >= -180 && v <= 180) &&
    Number.isFinite(zone.radiusMetres) &&
    zone.radiusMetres > 0 &&
    zone.radiusMetres <= 10_000 &&
    typeof zone.enabled === 'boolean' &&
    Number.isFinite(zone.createdAt);
  if (!ok) throw new Error('Invalid privacy zone.');
  // Copy only known fields (no smuggled extras).
  return {
    id: zone.id,
    label: zone.label,
    trueLat: zone.trueLat,
    trueLng: zone.trueLng,
    maskedCenterLat: zone.maskedCenterLat,
    maskedCenterLng: zone.maskedCenterLng,
    radiusMetres: zone.radiusMetres,
    enabled: zone.enabled,
    createdAt: zone.createdAt,
  };
}

function cloneTelemetry(data: PrivateActivityData): PrivateActivityData {
  // JSON round-trip: plain data only, no prototypes/functions; mirrors what is encrypted.
  return JSON.parse(JSON.stringify(data)) as PrivateActivityData;
}

function approxBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

export class NetworkVault {
  readonly dbName: string;
  #db: IDBPDatabase<NetworkVaultDB>;
  #scope: VaultScope;
  #digest: string;
  #key: CryptoKey | null = null;
  #queue: Promise<unknown> = Promise.resolve();
  #iterations: number;
  #closed = false;

  private constructor(
    db: IDBPDatabase<NetworkVaultDB>,
    dbName: string,
    scope: VaultScope,
    digest: string,
    iterations: number,
  ) {
    this.#db = db;
    this.dbName = dbName;
    this.#scope = { dnaHash: scope.dnaHash, agentPubKey: scope.agentPubKey };
    this.#digest = digest;
    this.#iterations = iterations;
  }

  static async open(scope: VaultScope, options: NetworkVaultOptions = {}): Promise<NetworkVault> {
    const { digest } = await scopeDigest(scope);
    const dbName = `${NETWORK_VAULT_DB_PREFIX}${digest.slice(0, 32)}`;
    if (dbName === LOCAL_DEMO_DB_NAME) throw new Error('Vault name collides with Local Demo Mode.');
    const db = await openDB<NetworkVaultDB>(dbName, DB_VERSION, {
      upgrade(database) {
        if (!database.objectStoreNames.contains('meta')) database.createObjectStore('meta', { keyPath: 'id' });
        if (!database.objectStoreNames.contains('telemetry')) {
          database.createObjectStore('telemetry', { keyPath: 'originalActionHash' });
        }
        if (!database.objectStoreNames.contains('bodyStats')) {
          database.createObjectStore('bodyStats', { keyPath: 'originalActionHash' });
        }
        if (!database.objectStoreNames.contains('zones')) database.createObjectStore('zones', { keyPath: 'id' });
        if (!database.objectStoreNames.contains('redirects')) {
          database.createObjectStore('redirects', { keyPath: 'from' });
        }
      },
    });
    const meta = await db.get('meta', META_ID);
    if (meta && meta.scopeDigest !== digest) {
      db.close();
      throw new Error('Vault database belongs to a different identity.');
    }
    if (!meta) {
      await db.put('meta', { id: META_ID, schema: 1, scopeDigest: digest, createdAt: Date.now() });
    }
    return new NetworkVault(db, dbName, scope, digest, options.pbkdf2Iterations ?? DEFAULT_PBKDF2_ITERATIONS);
  }

  // ---- internals -----------------------------------------------------------

  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(fn, fn);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  #assertOpen(): void {
    if (this.#closed) throw new Error('Vault is closed.');
  }

  #aad(kind: 'telemetry' | 'bodystats' | 'zone' | 'training' | 'plans', id?: string): string {
    return `trailmesh.net-vault.v1|${this.#digest}|${kind}${id !== undefined ? `|${id}` : ''}`;
  }

  async #meta(): Promise<VaultMetaRow> {
    const meta = await this.#db.get('meta', META_ID);
    if (!meta) throw new VaultIntegrityError();
    return meta;
  }

  async #encryptionEnabled(): Promise<boolean> {
    return Boolean((await this.#meta()).encryption?.enabled);
  }

  async #decodeTelemetry(row: TelemetryRow, key: CryptoKey | null): Promise<PrivateActivityData | null> {
    if (!isEncryptedPayload(row.data)) return row.data as PrivateActivityData;
    if (!key) return null;
    return decryptJson<PrivateActivityData>(key, row.data, this.#aad('telemetry'));
  }

  async #decodeBodyStats(row: BodyStatsRow, key: CryptoKey | null): Promise<BodyStats | null> {
    if (!isEncryptedPayload(row.data)) return row.data;
    if (!key) return null;
    return decryptJson<BodyStats>(key, row.data, this.#aad('bodystats'));
  }

  async #decodeZone(row: ZoneRow, key: CryptoKey | null): Promise<PrivacyZone | null> {
    if (row.plain) return row.plain;
    if (!row.enc) throw new VaultIntegrityError();
    if (!key) return null;
    const zone = await decryptJson<PrivacyZone>(key, row.enc, this.#aad('zone', row.id));
    if (zone.id !== row.id) throw new VaultIntegrityError();
    return zone;
  }

  async #encodeZone(zone: PrivacyZone, key: CryptoKey | null): Promise<ZoneRow> {
    if (!key) return { id: zone.id, enabled: zone.enabled, plain: zone };
    return { id: zone.id, enabled: zone.enabled, enc: await encryptJson(key, zone, this.#aad('zone', zone.id)) };
  }

  // ---- telemetry -----------------------------------------------------------

  putTelemetry(originalActionHash: ActionHashB64, data: PrivateActivityData): Promise<void> {
    return this.#serial(async () => {
      this.#assertOpen();
      const hash = assertHash(originalActionHash);
      const plain = cloneTelemetry(data);
      const enabled = await this.#encryptionEnabled();
      if (enabled && !this.#key) throw new VaultLockedError();
      const stored = enabled && this.#key ? await encryptJson(this.#key, plain, this.#aad('telemetry')) : plain;
      const masked = Number.isFinite(plain.maskedPointCount) ? Number(plain.maskedPointCount) : 0;
      await this.#db.put('telemetry', {
        originalActionHash: hash,
        data: stored,
        privacyZoneApplied: Boolean(plain.privacyZoneApplied) && masked > 0,
        maskedPointCount: masked,
        storedAt: Date.now(),
      });
    });
  }

  async getTelemetry(
    originalActionHash: ActionHashB64,
  ): Promise<{ data?: PrivateActivityData; locked: boolean } | null> {
    this.#assertOpen();
    const row = await this.#db.get('telemetry', assertHash(originalActionHash));
    if (!row) return null;
    const data = await this.#decodeTelemetry(row, this.#key);
    if (data === null) return { locked: true };
    return { data, locked: false };
  }

  deleteTelemetry(originalActionHash: ActionHashB64): Promise<void> {
    return this.#serial(async () => {
      this.#assertOpen();
      await this.#db.delete('telemetry', assertHash(originalActionHash));
    });
  }

  // ---- body stats hidden from the published summary --------------------------

  /** Stores the athlete's own averages; throws `VaultLockedError` while locked. */
  putBodyStats(originalActionHash: ActionHashB64, stats: BodyStats): Promise<void> {
    return this.#serial(async () => {
      this.#assertOpen();
      const hash = assertHash(originalActionHash);
      const plain = pickBodyStats(stats);
      if (!plain) throw new Error('No body stats to store.');
      const enabled = await this.#encryptionEnabled();
      if (enabled && !this.#key) throw new VaultLockedError();
      const data = enabled && this.#key ? await encryptJson(this.#key, plain, this.#aad('bodystats')) : plain;
      await this.#db.put('bodyStats', { originalActionHash: hash, data });
    });
  }

  async getBodyStats(originalActionHash: ActionHashB64): Promise<{ data?: BodyStats; locked: boolean } | null> {
    this.#assertOpen();
    const row = await this.#db.get('bodyStats', assertHash(originalActionHash));
    if (!row) return null;
    const data = await this.#decodeBodyStats(row, this.#key);
    return data === null ? { locked: true } : { data, locked: false };
  }

  deleteBodyStats(originalActionHash: ActionHashB64): Promise<void> {
    return this.#serial(async () => {
      this.#assertOpen();
      await this.#db.delete('bodyStats', assertHash(originalActionHash));
    });
  }

  /**
   * Moves telemetry and body stats to a new identity (works while locked: ciphertext is not
   * hash-bound).
   */
  moveTelemetry(from: ActionHashB64, to: ActionHashB64): Promise<void> {
    return this.#serial(async () => {
      this.#assertOpen();
      const src = assertHash(from);
      const dst = assertHash(to);
      if (src === dst) return;
      const tx = this.#db.transaction(['telemetry', 'bodyStats'], 'readwrite');
      const telemetry = tx.objectStore('telemetry');
      const row = await telemetry.get(src);
      if (row) {
        await telemetry.put({ ...row, originalActionHash: dst });
        await telemetry.delete(src);
      }
      const bodyStats = tx.objectStore('bodyStats');
      const statsRow = await bodyStats.get(src);
      if (statsRow) {
        await bodyStats.put({ ...statsRow, originalActionHash: dst });
        await bodyStats.delete(src);
      }
      await tx.done;
    });
  }

  async listTelemetryHashes(): Promise<string[]> {
    this.#assertOpen();
    return (await this.#db.getAllKeys('telemetry')).map(String);
  }

  // ---- privacy zones -------------------------------------------------------

  /** Throws `VaultLockedError` while encryption is enabled and the vault is locked. */
  async listPrivacyZones(): Promise<PrivacyZone[]> {
    this.#assertOpen();
    const enabled = await this.#encryptionEnabled();
    if (enabled && !this.#key) throw new VaultLockedError();
    const rows = await this.#db.getAll('zones');
    const zones: PrivacyZone[] = [];
    for (const row of rows) {
      const zone = await this.#decodeZone(row, this.#key);
      if (!zone) throw new VaultLockedError();
      zones.push(zone);
    }
    zones.sort((a, b) => b.createdAt - a.createdAt);
    return zones;
  }

  savePrivacyZone(zone: PrivacyZone): Promise<PrivacyZone> {
    return this.#serial(async () => {
      this.#assertOpen();
      const clean = validateZone(zone);
      const enabled = await this.#encryptionEnabled();
      if (enabled && !this.#key) throw new VaultLockedError();
      await this.#db.put('zones', await this.#encodeZone(clean, enabled ? this.#key : null));
      return clean;
    });
  }

  deletePrivacyZone(id: string): Promise<void> {
    return this.#serial(async () => {
      this.#assertOpen();
      if (typeof id !== 'string' || id.length === 0) return;
      await this.#db.delete('zones', id);
    });
  }

  // ---- training settings ---------------------------------------------------

  async #decodeTrainingSettings(meta: VaultMetaRow, key: CryptoKey | null): Promise<TrainingSettings | null> {
    const stored = meta.trainingSettings;
    if (!stored) return {};
    if (!isEncryptedPayload(stored)) return stored;
    if (!key) return null;
    return decryptJson<TrainingSettings>(key, stored, this.#aad('training'));
  }

  async getTrainingSettings(): Promise<{ settings: TrainingSettings; locked: boolean }> {
    this.#assertOpen();
    const meta = await this.#meta();
    if (meta.encryption?.enabled && !this.#key) return { settings: {}, locked: true };
    const settings = await this.#decodeTrainingSettings(meta, this.#key);
    return settings ? { settings, locked: false } : { settings: {}, locked: true };
  }

  saveTrainingSettings(settings: TrainingSettings): Promise<void> {
    return this.#serial(async () => {
      this.#assertOpen();
      const clean = validateTrainingSettings(settings);
      const before = (await this.#meta()).encryption;
      if (before?.enabled && !this.#key) throw new VaultLockedError();
      const stored = before?.enabled && this.#key ? await encryptJson(this.#key, clean, this.#aad('training')) : clean;
      // Re-read inside the transaction: this row also holds the salt, so a stale write from
      // here must never undo encryption that another tab enabled meanwhile.
      const tx = this.#db.transaction('meta', 'readwrite');
      const current = await tx.store.get(META_ID);
      if (!current || current.encryption?.saltB64 !== before?.saltB64) {
        await tx.done;
        throw new VaultLockedError();
      }
      await tx.store.put({ ...current, trainingSettings: stored });
      await tx.done;
    });
  }

  // ---- planned workouts ----------------------------------------------------

  async #decodePlannedWorkouts(meta: VaultMetaRow, key: CryptoKey | null): Promise<PlannedWorkout[] | null> {
    const stored = meta.plannedWorkouts;
    if (!stored) return [];
    if (!isEncryptedPayload(stored)) return stored;
    if (!key) return null;
    return decryptJson<PlannedWorkout[]>(key, stored, this.#aad('plans'));
  }

  async getPlannedWorkouts(): Promise<{ plans: PlannedWorkout[]; locked: boolean }> {
    this.#assertOpen();
    const meta = await this.#meta();
    if (meta.encryption?.enabled && !this.#key) return { plans: [], locked: true };
    const plans = await this.#decodePlannedWorkouts(meta, this.#key);
    return plans ? { plans, locked: false } : { plans: [], locked: true };
  }

  changePlannedWorkouts(change: PlannedWorkoutChange): Promise<void> {
    return this.#serial(async () => {
      this.#assertOpen();
      for (;;) {
        const before = await this.#meta();
        const encrypted = Boolean(before.encryption?.enabled);
        const plans = encrypted && !this.#key ? null : await this.#decodePlannedWorkouts(before, this.#key);
        if (!plans) throw new VaultLockedError();
        const next = applyPlannedWorkoutChange(plans, change);
        const stored = encrypted && this.#key ? await encryptJson(this.#key, next, this.#aad('plans')) : next;
        // Another tab may have written meanwhile: never undo its encryption, never drop its plans.
        const tx = this.#db.transaction('meta', 'readwrite');
        const current = await tx.store.get(META_ID);
        if (!current || current.encryption?.saltB64 !== before.encryption?.saltB64) {
          await tx.done;
          throw new VaultLockedError();
        }
        const unchanged = JSON.stringify(current.plannedWorkouts) === JSON.stringify(before.plannedWorkouts);
        if (unchanged) await tx.store.put({ ...current, plannedWorkouts: stored });
        await tx.done;
        if (unchanged) return;
      }
    });
  }

  // ---- encryption ----------------------------------------------------------

  async getEncryptionState(): Promise<{ enabled: boolean; unlocked: boolean }> {
    this.#assertOpen();
    const enabled = await this.#encryptionEnabled();
    return { enabled, unlocked: enabled ? this.#key !== null : true };
  }

  /**
   * Enables encryption (or changes the passphrase when already enabled and unlocked) and
   * re-encrypts all telemetry, body stats, zones, training settings and planned workouts.
   * Passphrase and key are never persisted.
   */
  enableEncryption(passphrase: string): Promise<void> {
    return this.#serial(async () => {
      this.#assertOpen();
      const meta = await this.#meta();
      const wasEnabled = Boolean(meta.encryption?.enabled);
      if (wasEnabled && !this.#key) throw new VaultLockedError();
      const oldKey = wasEnabled ? this.#key : null;

      const { config, key } = await createVaultEncryptionConfig(normalisePassphrase(passphrase), {
        minLength: MIN_VAULT_PASSPHRASE_LENGTH,
        iterations: this.#iterations,
      });

      // Crypto happens outside the IDB transaction (async Web Crypto would auto-commit it).
      const [telemetryRows, bodyStatsRows, zoneRows] = await Promise.all([
        this.#db.getAll('telemetry'),
        this.#db.getAll('bodyStats'),
        this.#db.getAll('zones'),
      ]);
      const newTelemetry: TelemetryRow[] = [];
      for (const row of telemetryRows) {
        const plain = await this.#decodeTelemetry(row, oldKey);
        if (!plain) throw new VaultLockedError();
        newTelemetry.push({ ...row, data: await encryptJson(key, plain, this.#aad('telemetry')) });
      }
      const newBodyStats: BodyStatsRow[] = [];
      for (const row of bodyStatsRows) {
        const plain = await this.#decodeBodyStats(row, oldKey);
        if (!plain) throw new VaultLockedError();
        newBodyStats.push({ ...row, data: await encryptJson(key, plain, this.#aad('bodystats')) });
      }
      const newZones: ZoneRow[] = [];
      for (const row of zoneRows) {
        const zone = await this.#decodeZone(row, oldKey);
        if (!zone) throw new VaultLockedError();
        newZones.push(await this.#encodeZone(zone, key));
      }

      const training = await this.#decodeTrainingSettings(meta, oldKey);
      if (!training) throw new VaultLockedError();
      const trainingSettings = meta.trainingSettings
        ? await encryptJson(key, training, this.#aad('training'))
        : undefined;
      const plans = await this.#decodePlannedWorkouts(meta, oldKey);
      if (!plans) throw new VaultLockedError();
      const plannedWorkouts = meta.plannedWorkouts
        ? await encryptJson(key, plans, this.#aad('plans'))
        : undefined;

      const tx = this.#db.transaction(['meta', 'telemetry', 'bodyStats', 'zones'], 'readwrite');
      await tx.objectStore('meta').put({ ...meta, encryption: config, trainingSettings, plannedWorkouts });
      for (const row of newTelemetry) await tx.objectStore('telemetry').put(row);
      for (const row of newBodyStats) await tx.objectStore('bodyStats').put(row);
      for (const row of newZones) await tx.objectStore('zones').put(row);
      await tx.done;
      this.#key = key;

      // Sweep: anything written in plaintext by another tab meanwhile gets encrypted too.
      for (const row of await this.#db.getAll('telemetry')) {
        if (!isEncryptedPayload(row.data)) {
          await this.#db.put('telemetry', {
            ...row,
            data: await encryptJson(key, row.data, this.#aad('telemetry')),
          });
        }
      }
      for (const row of await this.#db.getAll('bodyStats')) {
        if (!isEncryptedPayload(row.data)) {
          await this.#db.put('bodyStats', { ...row, data: await encryptJson(key, row.data, this.#aad('bodystats')) });
        }
      }
      for (const row of await this.#db.getAll('zones')) {
        if (row.plain) await this.#db.put('zones', await this.#encodeZone(row.plain, key));
      }
    });
  }

  lock(): void {
    this.#key = null;
  }

  /** Throws `InvalidVaultPassphraseError` on a wrong passphrase. No-op when not encrypted. */
  async unlock(passphrase: string): Promise<void> {
    this.#assertOpen();
    const meta = await this.#meta();
    if (!meta.encryption?.enabled) return;
    this.#key = await unlockVaultKey(normalisePassphrase(passphrase), meta.encryption);
  }

  // ---- identity redirects --------------------------------------------------

  setIdentityRedirect(from: ActionHashB64, to: ActionHashB64): Promise<void> {
    return this.#serial(async () => {
      this.#assertOpen();
      const src = assertHash(from);
      const dst = assertHash(to);
      if (src === dst) return;
      await this.#db.put('redirects', { from: src, to: dst, at: Date.now() });
    });
  }

  /** Follows redirect chains to the newest identity; cycle-safe (stops at a repeat). */
  async resolveIdentity(hash: ActionHashB64): Promise<ActionHashB64> {
    this.#assertOpen();
    let current = assertHash(hash);
    const visited = new Set<string>([current]);
    for (let i = 0; i < MAX_REDIRECT_HOPS; i += 1) {
      const row = await this.#db.get('redirects', current);
      if (!row || visited.has(row.to)) break;
      visited.add(row.to);
      current = row.to;
    }
    return current as ActionHashB64;
  }

  // ---- summary + export ----------------------------------------------------

  async summarise(ownActivities: Array<HolochainRecord<ActivityEntry>>): Promise<VaultSummary> {
    this.#assertOpen();
    const [telemetryRows, bodyStatsRows, zoneRows, enabled] = await Promise.all([
      this.#db.getAll('telemetry'),
      this.#db.getAll('bodyStats'),
      this.#db.getAll('zones'),
      this.#encryptionEnabled(),
    ]);
    const byHash = new Map(telemetryRows.map((r) => [r.originalActionHash, r]));
    const activePrivacyZoneCount = zoneRows.filter((z) => z.enabled).length;
    const unlocked = !enabled || this.#key !== null;

    const telemetryStatusByHash: Record<string, PrivateTelemetryStatus> = {};
    const privacyZoneAppliedByHash: Record<string, boolean> = {};
    const maskedPointCountByHash: Record<string, number> = {};
    let privateOnly = 0;
    let restricted = 0;
    let publicCount = 0;
    let published = 0;

    for (const record of ownActivities) {
      const hash = record.meta.originalActionHash;
      const entry = record.entry;
      const status = entry.sharingStatus;
      if (status === 'published') published += 1;
      if (status === 'restricted_unavailable' || entry.visibility === 'followers' || entry.visibility === 'club') {
        restricted += 1;
      } else if (status === 'private' || entry.visibility === 'private') {
        privateOnly += 1;
      } else if (entry.visibility === 'public') {
        publicCount += 1;
      }

      let row = byHash.get(hash);
      if (!row) {
        const resolved = await this.resolveIdentity(hash);
        row = byHash.get(resolved);
      }
      if (!row) {
        telemetryStatusByHash[hash] = 'none';
        privacyZoneAppliedByHash[hash] = false;
        maskedPointCountByHash[hash] = 0;
        continue;
      }
      telemetryStatusByHash[hash] = isEncryptedPayload(row.data) ? (unlocked ? 'encrypted' : 'locked') : 'stored';
      maskedPointCountByHash[hash] = row.maskedPointCount;
      // Never claim "masked" when no zone is active or nothing was removed.
      privacyZoneAppliedByHash[hash] = activePrivacyZoneCount > 0 && row.privacyZoneApplied && row.maskedPointCount > 0;
    }

    let estimatedBytesUsed = 0;
    for (const r of telemetryRows) estimatedBytesUsed += approxBytes(r);
    for (const r of bodyStatsRows) estimatedBytesUsed += approxBytes(r);
    for (const r of zoneRows) estimatedBytesUsed += approxBytes(r);

    let storageQuotaBytes: number | undefined;
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      try {
        const est = await navigator.storage.estimate();
        if (typeof est.quota === 'number') storageQuotaBytes = est.quota;
      } catch {
        // quota unknown
      }
    }

    return {
      totalLocalActivities: ownActivities.length,
      storedRawTelemetryTracks: telemetryRows.length,
      privateOnlyActivities: privateOnly,
      restrictedActivities: restricted,
      publicActivities: publicCount,
      publishedPublicSummaries: published,
      estimatedBytesUsed,
      storageQuotaBytes,
      encryptionEnabled: enabled,
      vaultUnlocked: unlocked,
      telemetryStatusByHash,
      privacyZoneAppliedByHash,
      maskedPointCountByHash,
      activePrivacyZoneCount,
    };
  }

  /**
   * User-authorised JSON export. Never includes keys, passphrases, salts, verifiers or
   * ciphertext. Items that could not be decrypted (vault locked) are listed in `lockedItems`.
   * Privacy zones are included only when `includePrivacyZones` (default: `includeTelemetry`).
   */
  async exportBundle(
    ownActivities: Array<HolochainRecord<ActivityEntry>>,
    opts: {
      includeTelemetry: boolean;
      includePrivacyZones?: boolean;
      profile?: HolochainRecord<AthleteProfileEntry> | null;
      hiddenAthletes?: readonly HiddenAthlete[];
    },
  ): Promise<string> {
    this.#assertOpen();
    const includeTelemetry = opts?.includeTelemetry === true;
    const includeZones = opts?.includePrivacyZones ?? includeTelemetry;
    const enabled = await this.#encryptionEnabled();
    const unlocked = !enabled || this.#key !== null;
    const lockedItems: string[] = [];

    const activities: Array<{
      record: HolochainRecord<ActivityEntry>;
      telemetry: { status: 'included' | 'locked' | 'none' | 'excluded'; data?: PrivateActivityData };
    }> = [];
    for (const record of ownActivities) {
      const hash = record.meta.originalActionHash;
      // The caller merges readable body stats into `record`; report the ones it could not read.
      if ((await this.getBodyStats(hash))?.locked) lockedItems.push(`bodyStats:${hash}`);
      if (!includeTelemetry) {
        activities.push({ record, telemetry: { status: 'excluded' } });
        continue;
      }
      let row = await this.#db.get('telemetry', hash);
      if (!row) row = await this.#db.get('telemetry', await this.resolveIdentity(hash));
      if (!row) {
        activities.push({ record, telemetry: { status: 'none' } });
        continue;
      }
      const data = await this.#decodeTelemetry(row, this.#key);
      if (data === null) {
        lockedItems.push(`telemetry:${hash}`);
        activities.push({ record, telemetry: { status: 'locked' } });
      } else {
        activities.push({ record, telemetry: { status: 'included', data } });
      }
    }

    let privacyZones: PrivacyZone[] | { status: 'excluded' | 'locked' } = { status: 'excluded' };
    if (includeZones) {
      if (!unlocked) {
        privacyZones = { status: 'locked' };
        lockedItems.push('privacyZones');
      } else {
        privacyZones = await this.listPrivacyZones();
      }
    }

    let trainingSettings: TrainingSettings | { status: 'excluded' | 'locked' } = { status: 'excluded' };
    if (includeTelemetry) {
      const training = await this.getTrainingSettings();
      if (training.locked) lockedItems.push('trainingSettings');
      trainingSettings = training.locked ? { status: 'locked' } : training.settings;
    }

    let plannedWorkouts: PlannedWorkout[] | { status: 'excluded' | 'locked' } = { status: 'excluded' };
    if (includeTelemetry) {
      const planned = await this.getPlannedWorkouts();
      if (planned.locked) lockedItems.push('plannedWorkouts');
      plannedWorkouts = planned.locked ? { status: 'locked' } : planned.plans;
    }

    const redirects = (await this.#db.getAll('redirects')).map((r) => ({ from: r.from, to: r.to }));

    const bundle = {
      schema: NETWORK_EXPORT_SCHEMA,
      exportedAt: new Date().toISOString(),
      mode: 'holochain_network',
      scope: { dnaHash: this.#scope.dnaHash, agentPubKey: this.#scope.agentPubKey },
      notice:
        includeTelemetry || includeZones
          ? 'Contains sensitive device-local data (raw GPS/sensor telemetry, training settings, planned workouts, muted and blocked athletes and/or privacy-zone locations). Anyone who can read this text can read all of it.'
          : 'Contains your activity summaries only.',
      vault: {
        encryptionEnabled: enabled,
        unlockedDuringExport: unlocked,
        telemetryIncluded: includeTelemetry,
        privacyZonesIncluded: includeZones && unlocked,
      },
      lockedItems,
      profile: opts.profile ?? null,
      privacyZones,
      trainingSettings,
      plannedWorkouts,
      hiddenAthletes: opts.hiddenAthletes ?? [],
      identityRedirects: redirects,
      activities,
    };
    // Compact: indentation multiplies the size of raw tracks and could exceed the string limit.
    return JSON.stringify(bundle);
  }

  close(): void {
    this.#key = null;
    if (!this.#closed) {
      this.#closed = true;
      this.#db.close();
    }
  }
}
