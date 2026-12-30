/**
 * Restore engine shared by both repositories.
 *
 * - Adds only what is missing; nothing already on this device is changed or overwritten.
 * - Safe to run again after an interruption: activities already here are recognised.
 * - Every restored activity is private. Publishing stays a separate, confirmed step.
 * - Privacy zones go first, so a route is never saved before the zones that protect it.
 */
import type {
  ActionHashB64,
  ActivityEntry,
  AthleteProfileEntry,
  HolochainRecord,
  PrivacyZone,
  PrivateActivityData,
} from '../domain/types';
import type { BackupActivity, ParsedBackup } from './backup';

export interface RestoreTarget {
  /** Throws unless the vault is writable and the identity is still the one restore began with. */
  assertReady(): Promise<void>;
  listOwnActivities(): Promise<Array<HolochainRecord<ActivityEntry>>>;
  listTelemetryHashes(): Promise<string[]>;
  putTelemetry(hash: ActionHashB64, data: PrivateActivityData): Promise<void>;
  createPrivateActivity(entry: ActivityEntry, data?: PrivateActivityData): Promise<void>;
  listPrivacyZones(): Promise<PrivacyZone[]>;
  savePrivacyZone(zone: PrivacyZone): Promise<void>;
  updateProfile(profile: AthleteProfileEntry): Promise<void>;
  /** True when the error concerns one item only, so the rest can continue. */
  isItemError(err: unknown): boolean;
}

export interface RestoreOptions {
  /** Replaces the current profile, units and goals. In Network Mode the profile is public. */
  restoreProfile?: boolean;
  onProgress?: (done: number, total: number) => void;
}

export interface RestorePreview {
  newActivities: number;
  /** Already here, but missing the raw track that the backup has. */
  tracksToReattach: number;
  alreadyHere: number;
  newZones: number;
}

export interface RestoreResult {
  activitiesAdded: number;
  tracksReattached: number;
  alreadyHere: number;
  zonesAdded: number;
  profileRestored: boolean;
  failedTitles: string[];
}

interface RestorePlan {
  zones: PrivacyZone[];
  create: BackupActivity[];
  reattach: Array<{ hash: ActionHashB64; data: PrivateActivityData }>;
  alreadyHere: number;
}

/** A restored activity gets a new identity, so re-runs recognise it by its recorded facts. */
function fingerprint(e: ActivityEntry): string {
  return [Math.floor(e.startedAt), Math.round(e.elapsedTimeSec), Math.round(e.distanceMetres)].join('|');
}

async function plan(target: RestoreTarget, backup: ParsedBackup): Promise<RestorePlan> {
  const own = await target.listOwnActivities();
  const withTrack = new Set(await target.listTelemetryHashes());
  const zoneIds = new Set((await target.listPrivacyZones()).map((z) => z.id));

  const unmatched = new Map(own.map((r) => [String(r.meta.originalActionHash), r]));
  const matches = new Map<BackupActivity, HolochainRecord<ActivityEntry>>();
  for (const item of backup.activities) {
    const same = unmatched.get(item.originalActionHash);
    if (!same) continue;
    matches.set(item, same);
    unmatched.delete(item.originalActionHash);
  }
  // Each activity here accounts for at most one in the file, so genuine lookalikes all survive.
  const byFingerprint = new Map<string, Array<HolochainRecord<ActivityEntry>>>();
  for (const r of unmatched.values()) {
    const key = fingerprint(r.entry);
    byFingerprint.set(key, [...(byFingerprint.get(key) ?? []), r]);
  }

  const result: RestorePlan = { zones: [], create: [], reattach: [], alreadyHere: 0 };
  for (const zone of backup.privacyZones) {
    if (zoneIds.has(zone.id)) continue;
    zoneIds.add(zone.id);
    result.zones.push(zone);
  }
  for (const item of backup.activities) {
    const match = matches.get(item) ?? byFingerprint.get(fingerprint(item.entry))?.shift();
    if (!match) {
      result.create.push(item);
      continue;
    }
    result.alreadyHere += 1;
    const hash = match.meta.originalActionHash;
    if (item.privateData && !withTrack.has(hash)) result.reattach.push({ hash, data: item.privateData });
  }
  // Oldest first, so an interrupted restore leaves a gap at the recent end only.
  result.create.sort((a, b) => a.entry.startedAt - b.entry.startedAt);
  return result;
}

export async function previewRestore(target: RestoreTarget, backup: ParsedBackup): Promise<RestorePreview> {
  await target.assertReady();
  const p = await plan(target, backup);
  return {
    newActivities: p.create.length,
    tracksToReattach: p.reattach.length,
    alreadyHere: p.alreadyHere,
    newZones: p.zones.length,
  };
}

export async function runRestore(
  target: RestoreTarget,
  backup: ParsedBackup,
  options: RestoreOptions = {},
): Promise<RestoreResult> {
  await target.assertReady();
  const p = await plan(target, backup);
  const result: RestoreResult = {
    activitiesAdded: 0,
    tracksReattached: 0,
    alreadyHere: p.alreadyHere,
    zonesAdded: 0,
    profileRestored: false,
    failedTitles: [],
  };
  const total = p.create.length + p.reattach.length;
  let done = 0;
  options.onProgress?.(done, total);

  for (const zone of p.zones) {
    await target.assertReady();
    await target.savePrivacyZone(zone);
    result.zonesAdded += 1;
  }
  for (const { hash, data } of p.reattach) {
    await target.assertReady();
    await target.putTelemetry(hash, data);
    result.tracksReattached += 1;
    options.onProgress?.((done += 1), total);
  }
  for (const item of p.create) {
    await target.assertReady();
    try {
      await target.createPrivateActivity(item.entry, item.privateData);
      result.activitiesAdded += 1;
    } catch (err) {
      if (!target.isItemError(err)) throw err;
      result.failedTitles.push(item.entry.title);
    }
    options.onProgress?.((done += 1), total);
  }
  if (options.restoreProfile && backup.profile) {
    await target.assertReady();
    await target.updateProfile(backup.profile);
    result.profileRestored = true;
  }
  return result;
}
