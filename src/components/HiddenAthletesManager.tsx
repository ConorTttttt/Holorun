import { VolumeX } from 'lucide-react';
import { useApp } from '../repositories/AppContext';

/** Settings list of muted and blocked athletes, with the way to undo each one. */
export function HiddenAthletesManager() {
  const { backendMode, hiddenByAgent, unhideAthlete } = useApp();
  const athletes = [...hiddenByAgent.values()];

  return (
    <section
      data-testid="hidden-athletes"
      className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 sm:p-6 space-y-4"
    >
      <div>
        <div className="flex items-center gap-2">
          <VolumeX className="h-4 w-4 text-[#FF6B35]" aria-hidden="true" />
          <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            Muted &amp; Blocked Athletes
          </h2>
        </div>
        <p className="mt-1 text-xs text-[#64748B] dark:text-[#94A3B8] leading-relaxed">
          Muting keeps someone&apos;s activities out of your feed and Explore. Blocking also hides
          their comments, kudos, profile and clubs. This list is stored unencrypted on this device
          and is never shared.
          {backendMode === 'holochain_network' &&
            ' Blocked athletes can still see your public activities and comment on them.'}
        </p>
      </div>
      {athletes.length === 0 ? (
        <p className="text-sm text-[#64748B] dark:text-[#94A3B8]">
          You haven&apos;t muted or blocked anyone. Use the ··· button next to an athlete&apos;s name.
        </p>
      ) : (
        <ul className="divide-y divide-[#E2E8F0] dark:divide-[#25313D]">
          {athletes.map((a) => {
            const name = a.displayName ?? 'Athlete';
            const action = a.level === 'blocked' ? 'Unblock' : 'Unmute';
            return (
              <li
                key={a.agent}
                data-testid="hidden-athlete"
                className="flex items-center justify-between gap-3 py-3"
              >
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    {name}
                  </div>
                  <div className="truncate text-xs text-[#64748B] dark:text-[#94A3B8]">
                    {a.level === 'blocked' ? 'Blocked' : 'Muted'} ·{' '}
                    <span className="font-mono" title={a.agent}>
                      {a.agent.slice(0, 12)}…{a.agent.slice(-6)}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label={`${action} ${name}`}
                  onClick={() => void unhideAthlete(a.agent, name)}
                  className="shrink-0 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] px-3 py-1.5 text-xs font-medium text-[#0F172A] dark:text-[#F1F5F9] hover:border-[#FF6B35] cursor-pointer"
                >
                  {action}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
