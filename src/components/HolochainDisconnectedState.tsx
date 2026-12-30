import { ArrowRight, Loader2, RefreshCw, Settings, WifiOff } from 'lucide-react';
import { NETWORK_ERROR_MESSAGES } from '../holochain/errors';
import { isNativeApp } from '../mobile/native';
import { useApp } from '../repositories/AppContext';

interface HolochainDisconnectedStateProps {
  title?: string;
  errorMessage?: string;
}

/**
 * Shown in Holochain Network Mode only while no usable conductor session exists. Displays the
 * genuine connection state and typed error code (never raw conductor text) with Reconnect.
 */
export function HolochainDisconnectedState({ title, errorMessage }: HolochainDisconnectedStateProps) {
  const {
    conductorUrl,
    setBackendMode,
    navigate,
    connectionState,
    connectionErrorCode,
    selectedRuntimeAgent,
    reconnect,
    isBootstrapping,
  } = useApp();

  const inProgress =
    connectionState === 'connecting' ||
    connectionState === 'reconnecting' ||
    (connectionState === 'connected' && isBootstrapping);

  if (inProgress) {
    return (
      <div
        data-testid="network-connecting"
        className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-6 sm:p-8 max-w-2xl"
      >
        <div className="flex items-center gap-3 text-sm text-[#475569] dark:text-[#94A3B8]">
          <Loader2 className="h-5 w-5 animate-spin text-[#FF6B35]" aria-hidden="true" />
          {isNativeApp()
            ? 'Starting Holochain on this phone. The first time can take a minute…'
            : connectionState === 'reconnecting'
            ? `Reconnecting to the local conductor as “${selectedRuntimeAgent}”…`
            : `Connecting to the local conductor as “${selectedRuntimeAgent}”…`}
        </div>
      </div>
    );
  }

  const heading =
    title ?? (connectionState === 'error' ? 'Holochain Session Unavailable' : 'Holochain Conductor Disconnected');
  const reason = connectionErrorCode ? NETWORK_ERROR_MESSAGES[connectionErrorCode] : null;

  return (
    <div
      data-testid="network-disconnected"
      className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-6 sm:p-8 max-w-2xl"
    >
      <div className="flex items-start gap-4">
        <div className="rounded-xl bg-amber-500/10 border border-amber-500/25 p-3 text-amber-600 dark:text-amber-400 shrink-0">
          <WifiOff className="h-5 w-5" aria-hidden="true" />
        </div>
        <div className="space-y-3 min-w-0">
          <h2 className="text-lg font-semibold text-[#0F172A] dark:text-[#F1F5F9]">{heading}</h2>
          <p className="text-sm text-[#475569] dark:text-[#94A3B8] leading-relaxed">
            {errorMessage ??
              reason ??
              'TrailMesh is in Holochain Network Mode but has no live session with a local conductor. In accordance with our local-first architecture, TrailMesh does not substitute demonstration data while in network mode.'}
          </p>
          <div className="rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-4 py-3 text-xs font-mono text-[#475569] dark:text-[#94A3B8] break-all">
            Endpoint: {conductorUrl} · Agent: {selectedRuntimeAgent} · State: {connectionState}
            {connectionErrorCode ? ` · Error: ${connectionErrorCode}` : ''} · SDK: @holochain/client 0.21.2
          </div>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              data-testid="network-reconnect"
              onClick={() => void reconnect()}
              className="inline-flex items-center gap-2 rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] px-4 py-2.5 text-sm font-semibold text-[#0B1015] transition-colors cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              Reconnect
            </button>
            <button
              type="button"
              onClick={() => setBackendMode('local_demo')}
              className="inline-flex items-center gap-2 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-transparent hover:bg-[#F1F5F9] dark:hover:bg-[#1B2632] px-4 py-2.5 text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9] transition-colors cursor-pointer whitespace-nowrap"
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
