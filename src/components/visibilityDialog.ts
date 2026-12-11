import type { ActivityEntry, ActivityVisibility, BackendMode } from '../domain/types';
import type { VisibilityDialogKind } from './PublishConfirmDialog';

/**
 * Which confirmation a save needs in Network Mode: every public save needs explicit
 * publication confirmation; moving a published record to non-public needs a withdrawal warning.
 */
export function requiredVisibilityDialog(
  backendMode: BackendMode,
  previous: Pick<ActivityEntry, 'visibility' | 'sharingStatus'> | null,
  nextVisibility: ActivityVisibility,
): VisibilityDialogKind | null {
  if (backendMode !== 'holochain_network') return null;
  if (nextVisibility === 'public') return 'publish';
  const wasPublished =
    previous !== null && (previous.sharingStatus === 'published' || (!previous.sharingStatus && previous.visibility === 'public'));
  return wasPublished ? 'unpublish' : null;
}
