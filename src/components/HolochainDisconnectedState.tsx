import { ArrowRight, Settings, WifiOff } from 'lucide-react';
import { useApp } from '../repositories/AppContext';

interface HolochainDisconnectedStateProps {
  title?: string;
  errorMessage?: string;
}

export function HolochainDisconnectedState({
  title = 'Holochain Conductor Disconnected',
  errorMessage,
}: HolochainDisconnectedStateProps) {
  const { conductorUrl, setBackendMode, navigate } = useApp();

  return (
    <div className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-6 sm:p-8 max-w-2xl">
      <div className="flex items-start gap-4">
        <div className="rounded-xl bg-amber-500/10 border border-amber-500/25 p-3 text-amber-600 dark:text-amber-400 shrink-0">
          <WifiOff className="h-5 w-5" aria-hidden="true" />
        </div>
        <div className="space-y-3 min-w-0">
          <h2 className="text-lg font-semibold text-[#0F172A] dark:text-[#F1F5F9]">{title}</h2>
          <p className="text-sm text-[#475569] dark:text-[#94A3B8] leading-relaxed">
            {errorMessage ??
              `TrailMesh is currently in Holochain Network Mode targeting ${conductorUrl}, but no live Holochain 0.7 conductor was detected. In accordance with our local-first architecture, TrailMesh does not silently substitute demonstration data while in network mode.`}
          </p>
          <div className="rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-4 py-3 text-xs font-mono text-[#475569] dark:text-[#94A3B8] break-all">
            Conductor WebSocket: {conductorUrl} · Status: Disconnected · SDK target: @holochain/client 0.21.0
          </div>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              onClick={() => setBackendMode('local_demo')}
              className="inline-flex items-center gap-2 rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] px-4 py-2.5 text-sm font-semibold text-[#0B1015] transition-colors cursor-pointer whitespace-nowrap"
            >
              Switch to Local Demo Mode
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => navigate('settings')}
              className="inline-flex items-center gap-2 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-transparent hover:bg-[#F1F5F9] dark:hover:bg-[#1B2632] px-4 py-2.5 text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9] transition-colors cursor-pointer whitespace-nowrap"
            >
              <Settings className="h-4 w-4" aria-hidden="true" />
              Network Settings
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
