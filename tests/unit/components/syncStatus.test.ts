import { describe, expect, it } from 'vitest';
import { getEntrySyncStatus } from '../../../src/components/syncStatus';
import { getHonestSyncStatus } from '../../../src/domain/analytics';

// Regression for QA finding B1: Local Demo Mode recursed forever here and blanked the UI.
describe('getEntrySyncStatus', () => {
  it('delegates to the honest local status outside Network Mode (no recursion)', () => {
    for (const visibility of ['public', 'private', 'followers', 'club'] as const) {
      expect(getEntrySyncStatus({ visibility }, 'local_demo')).toEqual(
        getHonestSyncStatus(visibility, 'local_demo'),
      );
    }
  });

  it('never describes restricted sharing as shared in Network Mode', () => {
    const s = getEntrySyncStatus({ visibility: 'followers' }, 'holochain_network');
    expect(s.isPrivate).toBe(true);
    expect(s.shortLabel).toBe('Private (restricted)');
  });

  it('labels published public records as published', () => {
    const s = getEntrySyncStatus(
      { visibility: 'public', sharingStatus: 'published' },
      'holochain_network',
    );
    expect(s.isPrivate).toBe(false);
  });
});
