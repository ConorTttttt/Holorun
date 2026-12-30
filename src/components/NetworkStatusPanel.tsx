import { Info, RefreshCw } from 'lucide-react';
import { NETWORK_ERROR_MESSAGES } from '../holochain/errors';
import { isNativeApp } from '../mobile/native';
import { SESSION_ENDPOINT_LABEL, useApp } from '../repositories/AppContext';

function formatTime(ms: number | undefined): string {
  return ms ? new Date(ms).toLocaleString() : '—';
}

function Row({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-3 gap-y-0.5 py-1.5 border-b border-[#E2E8F0] dark:border-[#25313D] last:border-b-0">
      <dt className="text-[#64748B] dark:text-[#94A3B8]">{label}</dt>
      <dd data-testid={testId} className="font-mono text-[#0F172A] dark:text-[#F1F5F9] break-all text-right">
        {value}
      </dd>
    </div>
  );
}

/**
 * Network Mode runtime panel. Every value is genuine (from the session broker, the conductor's
 * app info or this session's own calls); nothing is estimated or simulated.
 */
export function NetworkStatusPanel() {
  const {
    networkStatus,
    connectionState,
    connectionErrorCode,
    runtimeAgents,
    selectedRuntimeAgent,
    setSelectedRuntimeAgent,
    reconnect,
  } = useApp();

  const agents = runtimeAgents.length > 0 ? runtimeAgents : [selectedRuntimeAgent];
  const busy = connectionState === 'connecting' || connectionState === 'reconnecting';

  return (
    <div data-testid="network-status-panel" className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        {!isNativeApp() && <label className="space-y-1 text-xs font-medium text-[#334155] dark:text-[#CBD5E1]">
          <span className="block">Runtime agent (dev identity)</span>
          <select
            data-testid="runtime-agent-select"
            value={selectedRuntimeAgent}
            onChange={(ev) => setSelectedRuntimeAgent(ev.target.value)}
            className="rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-3 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9]"
          >
            {agents.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </label>}
        <button
          type="button"
          data-testid="network-reconnect-settings"
          onClick={() => void reconnect()}
          disabled={busy}
          className="inline-flex items-center gap-2 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#1B2632] hover:border-[#FF6B35] disabled:opacity-50 px-4 py-2 text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9] cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
          Reconnect
        </button>
      </div>

      {networkStatus?.hasServers === false && (
        <p data-testid="network-no-servers" className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-700 dark:text-amber-300 leading-relaxed">
          This test version is not connected to other people yet. Everything you add, including
          activities you mark public, stays on this phone.
        </p>
      )}

      <dl className="rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-4 py-2 text-xs">
        <Row label="Runtime connection" value={connectionState} testId="network-connection-state" />
        <Row
          label="Session endpoint"
          value={isNativeApp() ? 'inside this app' : `${SESSION_ENDPOINT_LABEL} (same origin)`}
        />
        <Row label="App WebSocket URL" value={networkStatus?.appWebsocketUrl ?? '—'} />
        <Row label="Agent public key" value={networkStatus?.agentPubKey ?? '—'} testId="network-agent-pubkey" />
        <Row label="Installed app id" value={networkStatus?.installedAppId ?? '—'} />
        <Row label="DNA hash" value={networkStatus?.dnaHash ?? '—'} testId="network-dna-hash" />
        <Row
          label="App compatibility"
          value={
            networkStatus?.appCompatible === true
              ? 'compatible (role, cell and UI functions verified)'
              : networkStatus?.appCompatible === false
                ? 'incompatible'
                : 'unknown'
          }
        />
        <Row label="Last connected" value={formatTime(networkStatus?.lastConnectedAt)} />
        <Row label="Last conductor activity" value={formatTime(networkStatus?.lastActivityAt)} />
        <Row
          label="Observed remote authors (this session)"
          value={networkStatus?.observedRemoteAuthors !== undefined ? String(networkStatus.observedRemoteAuthors) : '—'}
          testId="network-observed-authors"
        />
        <Row label="Last error code" value={connectionErrorCode ?? 'none'} testId="network-last-error" />
      </dl>

      {connectionErrorCode && (
        <p className="text-xs text-amber-700 dark:text-amber-300 leading-relaxed">
          {NETWORK_ERROR_MESSAGES[connectionErrorCode]}
        </p>
      )}

      <p className="flex items-start gap-1.5 text-[11px] text-[#64748B] dark:text-[#94A3B8] leading-relaxed">
        <Info className="h-3.5 w-3.5 shrink-0 mt-px" aria-hidden="true" />
        “Connected” means this browser has a session with your LOCAL conductor; it does not mean
        any peer is reachable. “Observed remote authors” counts other agents whose records your
        conductor actually returned during this session — it is not a live peer count.
      </p>
    </div>
  );
}
