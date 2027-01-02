import type { ActivityEntry, ActivityVisibility, BackendMode } from '../domain/types';
import type { VisibilityDialogKind } from './PublishConfirmDialog';

type Previous = Pick<ActivityEntry, 'visibility' | 'sharingStatus'> | null;

export function wasPublishedPublicly(previous: Previous): boolean {
  return (
    previous !== null &&
    (previous.sharingStatus === 'published' || (!previous.sharingStatus && previous.visibility === 'public'))
  );
}

/**
 * Which confirmation a save needs in Network Mode: every public save and every save shared with
 * followers needs explicit confirmation of its content; taking a record away from people who
 * could see it needs a warning that copies cannot be erased.
 */
export function requiredVisibilityDialog(
  backendMode: BackendMode,
  previous: Previous,
  nextVisibility: ActivityVisibility,
  followerSharingOn = false,
): VisibilityDialogKind | null {
  if (backendMode !== 'holochain_network') return null;
  if (nextVisibility === 'public') return 'publish';
  if (nextVisibility === 'followers' && followerSharingOn) return 'share';
  if (wasPublishedPublicly(previous)) return 'unpublish';
  return previous?.sharingStatus === 'shared_followers' ? 'unshare' : null;
}

/** What really happened to a followers/club save in Network Mode, from the saved record. */
export function restrictedOutcome(saved: Pick<ActivityEntry, 'visibility' | 'sharingStatus'>): string {
  if (saved.sharingStatus === 'shared_followers') return 'Shared with your approved followers.';
  if (saved.visibility === 'club') return 'Club sharing is not available yet. Saved as a private activity.';
  return 'Not shared with anyone. Saved as a private activity.';
}

/** The dialog shows what will be sent, so the athlete's choices in it apply to the save. */
export function showsContent(kind: VisibilityDialogKind): boolean {
  return kind === 'publish' || kind === 'share';
}
