/**
 * Saves files from a device folder through the active repository, always as private activities.
 */
import { getActivityTypeLabel } from '../domain/analytics';
import type { DeviceFileImporter, FileImportOutcome } from '../domain/deviceFolder';
import { buildImportedActivity, maskImportedRoute } from '../domain/importEntry';
import { parseActivityFile, type ParsedImportActivity } from '../domain/importers';
import type { ActivityEntry, AgentPubKeyB64, NetworkErrorCode, PrivacyZone } from '../domain/types';
import { isTrailMeshNetworkError } from '../holochain/errors';
import type { FitnessRepository } from './FitnessRepository';

type Comparable = Pick<
  ActivityEntry,
  'startedAt' | 'distanceMetres' | 'elapsedTimeSec' | 'sourceDevice'
>;

const within = (a: number, b: number, absolute: number, share: number): boolean =>
  Math.abs(a - b) <= Math.max(absolute, share * Math.max(a, b));

/**
 * Whether two activities are the same recording. The same outing exported as FIT, GPX and TCX
 * can differ by a few seconds and metres, so it matches when all three hold: started within 60 s,
 * distance within 3 % (at least 100 m) and elapsed time within 3 % (at least 60 s). A start time
 * equal to within 2 s is enough by itself, because the user may have corrected the totals after
 * importing; hand-typed entries are excluded there, as their start time is not a recording's.
 */
export function isSameRecording(existing: Comparable, candidate: Comparable): boolean {
  const startGapMs = Math.abs(existing.startedAt - candidate.startedAt);
  if (startGapMs <= 2_000 && existing.sourceDevice !== 'Manual Entry') return true;
  return (
    startGapMs <= 60_000 &&
    within(existing.distanceMetres, candidate.distanceMetres, 100, 0.03) &&
    within(existing.elapsedTimeSec, candidate.elapsedTimeSec, 60, 0.03)
  );
}

/** Parsers fall back to the file name as title; this stand-in keeps the real one out of entries. */
const NEUTRAL_NAME = 'trailmeshdeviceimport';

function entryTitle(parsed: ParsedImportActivity): string {
  const title = parsed.title.trim();
  if (title && !title.toLowerCase().includes(NEUTRAL_NAME)) return title;
  const date = new Date(parsed.startedAt).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  return `${getActivityTypeLabel(parsed.activityType)}, ${date}`;
}

const REJECTED: ReadonlySet<NetworkErrorCode> = new Set<NetworkErrorCode>([
  'INVALID_INPUT',
  'VALIDATION_FAILED',
  'LIMIT_EXCEEDED',
]);

function saveFailure(err: unknown): FileImportOutcome {
  if (err instanceof Error && err.name === 'VaultLockedError') return { status: 'vault_locked' };
  if (isTrailMeshNetworkError(err)) {
    if (err.code === 'VAULT_LOCKED') return { status: 'vault_locked' };
    if (REJECTED.has(err.code)) return { status: 'problem', problem: 'rejected' };
    if (err.code !== 'CONDUCTOR_ERROR') return { status: 'not_ready' };
  }
  return { status: 'problem', problem: 'save_failed' };
}

export function createDeviceImporter(
  repository: FitnessRepository,
  agent: AgentPubKeyB64,
  parse: (file: File) => Promise<ParsedImportActivity> = parseActivityFile,
): DeviceFileImporter {
  let existing: Comparable[] = [];
  let zones: PrivacyZone[] = [];

  const vaultIsLocked = async () => {
    const vault = await repository.getVaultSummary();
    return vault.encryptionEnabled && !vault.vaultUnlocked;
  };

  return {
    async startBatch() {
      try {
        if ((await repository.getCurrentAgent()) !== agent) return 'not_ready';
        if (await vaultIsLocked()) return 'vault_locked';
        zones = (await repository.listPrivacyZones()).filter((z) => z.enabled);
        existing = (await repository.listActivities({ author: agent })).map((r) => r.entry);
        return 'ready';
      } catch (err) {
        return saveFailure(err).status === 'vault_locked' ? 'vault_locked' : 'not_ready';
      }
    },

    async importFile(file) {
      let parsed: ParsedImportActivity;
      try {
        const extension = file.name.slice(file.name.lastIndexOf('.'));
        parsed = await parse(new File([file], `${NEUTRAL_NAME}${extension}`));
      } catch (err) {
        // Parser messages are written for the user and hold nothing from the file.
        const detail = err instanceof Error ? err.message : undefined;
        return { status: 'problem', problem: 'unreadable', detail };
      }
      if (existing.some((activity) => isSameRecording(activity, parsed))) {
        return { status: 'duplicate' };
      }

      // The real name goes only into the vault, next to the raw track, as with a manual import.
      const { entry, privateData } = buildImportedActivity(
        { ...parsed, originalFileName: file.name },
        maskImportedRoute(parsed, zones, true),
        {
          title: entryTitle(parsed),
          description: parsed.description,
          activityType: parsed.activityType,
          visibility: 'private',
        },
        { includeSharedRoute: false },
      );
      try {
        // Both repositories refuse raw data for a locked vault, but a file without GPS has none.
        if (!privateData && (await vaultIsLocked())) return { status: 'vault_locked' };
        if ((await repository.getCurrentAgent()) !== agent) return { status: 'not_ready' };
        await repository.createActivity(entry, privateData);
      } catch (err) {
        return saveFailure(err);
      }
      existing.push(entry);
      return { status: 'imported' };
    },
  };
}
