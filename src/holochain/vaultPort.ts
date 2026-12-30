/**
 * Thin adapter between the Holochain repository and Agent 4's device-local `NetworkVault`
 * (`src/privacy/NetworkVault.ts`). Keeps the repository independent of the vault's exact
 * method shapes; only this file changes if the vault API evolves.
 */
import type {
  ActionHashB64,
  ActivityEntry,
  AthleteProfileEntry,
  HiddenAthlete,
  HolochainRecord,
  PlannedWorkout,
  PlannedWorkoutChange,
  PrivacyZone,
  PrivateActivityData,
  TrainingSettings,
  VaultSummary,
} from '../domain/types';
import type { BodyStats } from '../privacy/bodyStats';
import { NetworkVault } from '../privacy/NetworkVault';

export interface VaultScopeInput {
  dnaHash: string;
  agentPubKey: string;
}

export interface VaultPort {
  putTelemetry(hash: ActionHashB64, data: PrivateActivityData): Promise<void>;
  /** `locked` when the vault is encrypted and locked; `data` null when none stored. */
  getTelemetry(hash: ActionHashB64): Promise<{ data: PrivateActivityData | null; locked: boolean }>;
  /** Identities that have a stored track; readable while locked. */
  listTelemetryHashes(): Promise<string[]>;
  deleteTelemetry(hash: ActionHashB64): Promise<void>;
  /** Body stats left out of the published summary; kept on this device for their owner. */
  putBodyStats(hash: ActionHashB64, stats: BodyStats): Promise<void>;
  getBodyStats(hash: ActionHashB64): Promise<{ data: BodyStats | null; locked: boolean }>;
  deleteBodyStats(hash: ActionHashB64): Promise<void>;
  /** Moves telemetry and body stats. */
  moveTelemetry(from: ActionHashB64, to: ActionHashB64): Promise<void>;
  listPrivacyZones(): Promise<PrivacyZone[]>;
  savePrivacyZone(zone: PrivacyZone): Promise<PrivacyZone>;
  deletePrivacyZone(id: string): Promise<void>;
  getTrainingSettings(): Promise<{ settings: TrainingSettings; locked: boolean }>;
  saveTrainingSettings(settings: TrainingSettings): Promise<void>;
  getPlannedWorkouts(): Promise<{ plans: PlannedWorkout[]; locked: boolean }>;
  changePlannedWorkouts(change: PlannedWorkoutChange): Promise<void>;
  isLocked(): Promise<boolean>;
  enableEncryption(passphrase: string): Promise<void>;
  lock(): Promise<void>;
  unlock(passphrase: string): Promise<void>;
  setIdentityRedirect(from: ActionHashB64, to: ActionHashB64): Promise<void>;
  resolveIdentity(hash: ActionHashB64): Promise<ActionHashB64>;
  summarise(own: Array<HolochainRecord<ActivityEntry>>): Promise<VaultSummary>;
  exportBundle(
    own: Array<HolochainRecord<ActivityEntry>>,
    includeTelemetry: boolean,
    extras: { profile: HolochainRecord<AthleteProfileEntry> | null; hiddenAthletes: readonly HiddenAthlete[] },
  ): Promise<string>;
  close(): void;
}

export function isVaultLockedError(err: unknown): boolean {
  return err instanceof Error && err.name === 'VaultLockedError';
}

export async function openVaultPort(scope: VaultScopeInput): Promise<VaultPort> {
  const vault = await NetworkVault.open(scope);
  return {
    putTelemetry: async (hash, data) => {
      await vault.putTelemetry(hash, data);
    },
    getTelemetry: async (hash) => {
      try {
        const row = await vault.getTelemetry(hash);
        if (!row) return { data: null, locked: false };
        return { data: row.data ?? null, locked: row.locked };
      } catch (err) {
        if (isVaultLockedError(err)) return { data: null, locked: true };
        throw err;
      }
    },
    listTelemetryHashes: async () => vault.listTelemetryHashes(),
    deleteTelemetry: async (hash) => {
      await vault.deleteTelemetry(hash);
    },
    putBodyStats: async (hash, stats) => {
      await vault.putBodyStats(hash, stats);
    },
    getBodyStats: async (hash) => {
      const row = await vault.getBodyStats(hash);
      return { data: row?.data ?? null, locked: row?.locked ?? false };
    },
    deleteBodyStats: async (hash) => {
      await vault.deleteBodyStats(hash);
    },
    moveTelemetry: async (from, to) => {
      await vault.moveTelemetry(from, to);
    },
    listPrivacyZones: async () => vault.listPrivacyZones(),
    savePrivacyZone: async (zone) => vault.savePrivacyZone(zone),
    deletePrivacyZone: async (id) => {
      await vault.deletePrivacyZone(id);
    },
    getTrainingSettings: async () => vault.getTrainingSettings(),
    saveTrainingSettings: async (settings) => {
      await vault.saveTrainingSettings(settings);
    },
    getPlannedWorkouts: async () => vault.getPlannedWorkouts(),
    changePlannedWorkouts: async (change) => {
      await vault.changePlannedWorkouts(change);
    },
    isLocked: async () => {
      const state = await vault.getEncryptionState();
      return Boolean(state.enabled) && !state.unlocked;
    },
    enableEncryption: async (passphrase) => {
      await vault.enableEncryption(passphrase);
    },
    lock: async () => {
      vault.lock();
    },
    unlock: async (passphrase) => {
      await vault.unlock(passphrase);
    },
    setIdentityRedirect: async (from, to) => {
      await vault.setIdentityRedirect(from, to);
    },
    resolveIdentity: async (hash) => (await vault.resolveIdentity(hash)) as ActionHashB64,
    summarise: async (own) => vault.summarise(own),
    exportBundle: async (own, includeTelemetry, extras) =>
      vault.exportBundle(own, { includeTelemetry, ...extras }),
    close: () => {
      vault.close();
    },
  };
}
