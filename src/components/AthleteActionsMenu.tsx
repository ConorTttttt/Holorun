import { useEffect, useRef, useState } from 'react';
import { Ban, MoreHorizontal, Volume2, VolumeX } from 'lucide-react';
import type { AgentPubKeyB64 } from '../domain/types';
import { useApp } from '../repositories/AppContext';

interface AthleteActionsMenuProps {
  agent: AgentPubKeyB64;
  name: string;
}

const MENU_WIDTH = 240;
const EDGE_GAP = 8;

const ITEM_CLASS =
  'flex w-full items-start gap-2 rounded-lg px-3 py-2 text-left text-xs text-[#0F172A] dark:text-[#F1F5F9] hover:bg-[#F1F5F9] dark:hover:bg-[#0B1015] cursor-pointer';

/** Mute and block controls for another athlete. Renders nothing for the current user. */
export function AthleteActionsMenu({ agent, name }: AthleteActionsMenuProps) {
  const { currentAgent, hiddenByAgent, muteAthlete, unhideAthlete, requestBlockAthlete } = useApp();
  const [open, setOpen] = useState(false);
  const [menuLeft, setMenuLeft] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: PointerEvent) => {
      if (!rootRef.current?.contains(ev.target as Node)) setOpen(false);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  /** Right-aligns the menu with its button, kept inside the page wherever the button wraps to. */
  const toggle = () => {
    const root = rootRef.current;
    if (!open && root) {
      const button = root.getBoundingClientRect();
      const area = (root.closest('main') ?? document.documentElement).getBoundingClientRect();
      const left = Math.max(
        area.left + EDGE_GAP,
        Math.min(button.right - MENU_WIDTH, area.right - MENU_WIDTH - EDGE_GAP),
      );
      setMenuLeft(left - button.left);
    }
    setOpen(!open);
  };

  if (!currentAgent || agent === currentAgent) return null;
  const muted = hiddenByAgent.get(agent)?.level === 'muted';

  return (
    // Feed cards open the activity on click, so clicks in here must not reach them.
    <div ref={rootRef} className="relative shrink-0" onClick={(ev) => ev.stopPropagation()}>
      <button
        ref={triggerRef}
        type="button"
        data-testid="athlete-actions"
        aria-label={`Mute or block ${name}`}
        aria-expanded={open}
        onClick={toggle}
        className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#64748B] dark:text-[#94A3B8] hover:bg-[#F1F5F9] dark:hover:bg-[#0B1015] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] cursor-pointer"
      >
        <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
      </button>
      {open && (
        <div
          style={{ left: menuLeft, width: MENU_WIDTH }}
          className="absolute top-full z-20 mt-1 rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-1 shadow-xl"
        >
          <button
            type="button"
            data-testid="athlete-mute"
            onClick={() => {
              setOpen(false);
              void (muted ? unhideAthlete(agent, name) : muteAthlete(agent, name));
            }}
            className={ITEM_CLASS}
          >
            {muted ? (
              <Volume2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <VolumeX className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span>
              <span className="block font-semibold">{muted ? 'Unmute' : 'Mute'}</span>
              <span className="block text-[#64748B] dark:text-[#94A3B8]">
                {muted
                  ? 'Show their activities in your feed again'
                  : 'Keep their activities out of your feed'}
              </span>
            </span>
          </button>
          <button
            type="button"
            data-testid="athlete-block"
            onClick={() => {
              setOpen(false);
              requestBlockAthlete(agent, name);
            }}
            className={ITEM_CLASS}
          >
            <Ban className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
            <span>
              <span className="block font-semibold text-red-600 dark:text-red-400">Block</span>
              <span className="block text-[#64748B] dark:text-[#94A3B8]">
                Hide them and everything they post
              </span>
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
