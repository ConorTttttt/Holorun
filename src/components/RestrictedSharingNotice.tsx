import { Info } from 'lucide-react';
import type { ActivityVisibility, BackendMode } from '../domain/types';

/**
 * Network Mode: followers/club sharing is not implemented in this release. Such activities fail
 * closed — they are stored privately and never published (never downgraded to public).
 */
export function RestrictedSharingNotice({
  visibility,
  backendMode,
  wasPublished = false,
}: {
  visibility: ActivityVisibility;
  backendMode: BackendMode;
  wasPublished?: boolean;
}) {
  if (backendMode !== 'holochain_network') return null;
  if (visibility === 'followers' || visibility === 'club') {
    return (
      <p
        data-testid="restricted-sharing-notice"
        className="mt-2 flex items-start gap-1.5 rounded-xl border border-[#2DD4BF]/35 bg-[#2DD4BF]/8 px-3 py-2 text-xs text-[#0F766E] dark:text-[#2DD4BF]"
      >
        <Info className="h-3.5 w-3.5 shrink-0 mt-px" aria-hidden="true" />
        {visibility === 'club' ? 'Club' : 'Followers'}-only sharing is not available yet. This
        activity will stay private on your source chain and will not be shared with anyone
        {wasPublished ? '; the current public version will be withdrawn' : ''}.
      </p>
    );
  }
  if (visibility === 'public') {
    return (
      <p className="mt-2 text-xs text-[#64748B] dark:text-[#94A3B8]">
        Public: you will confirm exactly what is published before anything is sent.
      </p>
    );
  }
  if (wasPublished) {
    return (
      <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">
        Making this activity private withdraws it from feeds but cannot erase copies other peers
        already received.
      </p>
    );
  }
  return null;
}
