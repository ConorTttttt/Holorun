/**
 * Body stats = average heart rate, power and cadence. They are hidden from others unless the
 * athlete chooses to share them in the publish step.
 */
import type { ActivityEntry, ActivityVisibility } from '../domain/types';

export type BodyStats = Pick<ActivityEntry, 'avgHeartRateBpm' | 'avgPowerWatts' | 'avgCadenceRpm'>;

/** The recorded body stats of an activity, or null when it has none. */
export function pickBodyStats(entry: BodyStats): BodyStats | null {
  const stats: BodyStats = {};
  if (typeof entry.avgHeartRateBpm === 'number') stats.avgHeartRateBpm = entry.avgHeartRateBpm;
  if (typeof entry.avgPowerWatts === 'number') stats.avgPowerWatts = entry.avgPowerWatts;
  if (typeof entry.avgCadenceRpm === 'number') stats.avgCadenceRpm = entry.avgCadenceRpm;
  return Object.keys(stats).length > 0 ? stats : null;
}

/**
 * Decides `hideBiometrics` for a save.
 * - Not shared: unchanged (a private record keeps its own numbers).
 * - Explicit choice in the publish step: that choice.
 * - Already shared before this save: its existing setting is kept.
 * - Newly shared without a choice: hidden. The flag on the unshared record is ignored,
 *   because `false` there only means "not hidden from yourself", never consent to share.
 */
export function resolveHideBiometrics(args: {
  wasShared: boolean;
  willBeShared: boolean;
  current: boolean | undefined;
  shareBodyStats: boolean | undefined;
}): boolean | undefined {
  if (!args.willBeShared) return args.current;
  if (args.shareBodyStats !== undefined) return !args.shareBodyStats;
  return args.wasShared ? (args.current ?? true) : true;
}

/** Whether everyone who will see the activity at `nextVisibility` could already see it. */
export function wasSharedWith(
  previous: Pick<ActivityEntry, 'visibility' | 'sharingStatus'> | null,
  nextVisibility: ActivityVisibility,
): boolean {
  if (previous?.visibility === 'public') return true;
  return previous?.sharingStatus === 'shared_followers' && nextVisibility === 'followers';
}

/** Initial state of the "share" box: only on if the same audience already sees the body stats. */
export function sharesBodyStatsAlready(
  previous: Pick<ActivityEntry, 'visibility' | 'sharingStatus'> | null,
  next: Pick<ActivityEntry, 'visibility' | 'hideBiometrics'>,
): boolean {
  return wasSharedWith(previous, next.visibility) && next.hideBiometrics === false;
}
