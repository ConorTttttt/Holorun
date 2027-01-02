import { useEffect, useRef, useState } from 'react';
import { Ban } from 'lucide-react';
import { useApp } from '../repositories/AppContext';

/** Confirms a block and says plainly what blocking cannot do on a peer-to-peer network. */
export function BlockAthleteDialog() {
  const { backendMode, blockTarget, cancelBlockAthlete, confirmBlockAthlete } = useApp();
  const [busy, setBusy] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!blockTarget) return;
    const previous = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') cancelBlockAthlete();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previous?.focus?.();
    };
  }, [blockTarget, cancelBlockAthlete]);

  if (!blockTarget) return null;
  const isNetwork = backendMode === 'holochain_network';

  const handleConfirm = async () => {
    setBusy(true);
    try {
      await confirmBlockAthlete();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="block-athlete-title"
      data-testid="block-athlete-dialog"
    >
      <div className="w-full max-w-md rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-6 space-y-4 shadow-xl">
        <div className="flex items-start gap-3">
          <div className="rounded-xl p-2.5 shrink-0 bg-red-500/10 text-red-600 dark:text-red-400">
            <Ban className="h-5 w-5" aria-hidden="true" />
          </div>
          <h2
            id="block-athlete-title"
            className="pt-2 min-w-0 break-words text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]"
          >
            Block {blockTarget.name}?
          </h2>
        </div>
        <ul className="list-disc space-y-2 pl-5 text-sm text-[#475569] dark:text-[#94A3B8]">
          <li>
            You won&apos;t see their activities, comments, kudos or profile, or clubs they created
            that you haven&apos;t joined.
          </li>
          {isNetwork && (
            <li data-testid="block-removes-follower">
              If you approved them as a follower, they&apos;re removed. They won&apos;t see anything
              you share with followers from now on, but keep what they could already open.
            </li>
          )}
          <li>
            If you follow them or asked to, you&apos;ll stop.
            {isNetwork ? ' Other athletes can see that you unfollowed them.' : ''}
          </li>
          <li>The block is saved only on this device, and they aren&apos;t told.</li>
          {isNetwork && (
            <li data-testid="block-limits">
              <strong className="text-[#0F172A] dark:text-[#F1F5F9]">
                They can still see your public profile and activities, and comment on them.
              </strong>{' '}
              Other athletes will see those comments. There is no central server that could stop
              this. To choose who sees your profile, make it private in Settings.
            </li>
          )}
        </ul>
        <div className="flex justify-end gap-2 pt-1">
          <button
            ref={cancelRef}
            type="button"
            onClick={cancelBlockAthlete}
            disabled={busy}
            className="rounded-xl border border-[#CBD5E1] dark:border-[#25313D] px-4 py-2 text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="block-athlete-confirm"
            onClick={() => void handleConfirm()}
            disabled={busy}
            className="rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white cursor-pointer"
          >
            {busy ? 'Blocking…' : 'Block'}
          </button>
        </div>
      </div>
    </div>
  );
}
