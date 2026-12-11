import { getHonestSyncStatus, getVisibilityLabel, type HonestSyncStatus } from '../domain/analytics';
import type { ActivityEntry, BackendMode } from '../domain/types';
import { expectedSharingStatus } from '../holochain/mappers';

/**
 * Honest sharing label for an activity. In Network Mode the label follows the record's real
 * `sharingStatus`: followers/club requests are kept private (restricted sharing unavailable)
 * and must never be described as shared.
 */
export function getEntrySyncStatus(
  entry: Pick<ActivityEntry, 'visibility' | 'sharingStatus'>,
  backendMode: BackendMode,
): HonestSyncStatus {
  if (backendMode !== 'holochain_network') {
    return getHonestSyncStatus(entry.visibility, backendMode);
  }
  const status = entry.sharingStatus ?? expectedSharingStatus(entry.visibility);
  if (status === 'published') {
    return { label: 'Published to network (Public)', shortLabel: 'Published', isPrivate: false };
  }
  if (status === 'restricted_unavailable') {
    return {
      label: `Kept private — ${getVisibilityLabel(entry.visibility)} sharing is not available yet`,
      shortLabel: 'Private (restricted)',
      isPrivate: true,
    };
  }
  return { label: 'Private — your source chain only', shortLabel: 'Private', isPrivate: true };
}
