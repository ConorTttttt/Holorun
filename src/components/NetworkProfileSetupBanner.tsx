import { UserPlus } from 'lucide-react';
import { useApp } from '../repositories/AppContext';

/** Network Mode: this agent has no profile yet. Never creates one silently. */
export function NetworkProfileSetupBanner() {
  const { networkProfileMissing, navigate } = useApp();
  if (!networkProfileMissing) return null;
  return (
    <div
      data-testid="network-profile-missing"
      className="rounded-2xl border border-[#FF6B35]/30 bg-[#FF6B35]/5 p-4 flex flex-wrap items-center justify-between gap-3"
    >
      <div className="text-sm text-[#0F172A] dark:text-[#F1F5F9]">
        <p className="font-semibold">Create your public athlete profile</p>
        <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
          This network identity has no profile yet. Your display name and bio are public; units and
          goals are stored as a private entry.
        </p>
      </div>
      <button
        type="button"
        onClick={() => navigate('settings')}
        className="inline-flex items-center gap-2 rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] px-4 py-2 text-sm font-semibold text-[#0B1015] cursor-pointer"
      >
        <UserPlus className="h-4 w-4" aria-hidden="true" />
        Create profile
      </button>
    </div>
  );
}
