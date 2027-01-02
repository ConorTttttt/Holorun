/**
 * Live connection to the local conductor's app interface.
 *
 * - State machine: idle → connecting → connected → (reconnecting → connected | disconnected)
 *   and error for non-transient failures (rejected session, missing hApp, incompatible app).
 * - Every (re)connect acquires a FRESH session from the dev broker (new signing key pair, new
 *   single-use app token, new cap secret). Credentials live in memory only.
 * - A generation counter invalidates every in-flight result from an older connection or
 *   identity: results whose generation no longer matches are discarded (`NOT_CONNECTED`).
 * - Raw conductor errors are converted to typed codes immediately and never logged.
 */
import {
  AppWebsocket,
  CellType,
  SignalType,
  WsClient,
  encodeHashToBase64,
  generateSigningKeyPair,
  setSigningCredentials,
  type AppInfo,
  type CallZomeTransform,
  type Signal,
} from '@holochain/client';
import { decode, encode } from '@msgpack/msgpack';
import type { NetworkErrorCode, RuntimeConnectionState } from '../domain/types';
import {
  INSTALLED_APP_ID,
  ROLE_NAME,
  SHARING_ROLE_NAME,
  SHARING_ZOME,
  type ZomeFunctionKey,
  type ZomeInput,
  type ZomeOutput,
} from './contract';
import { TrailMeshNetworkError, isConnectionFailure, toNetworkError } from './errors';
import {
  NATIVE_SESSION_TIMEOUT_MS,
  requestNativeRuntimeSession,
  requestRuntimeSession,
  type RuntimeSession,
} from './session';
import { isNativeApp, signNativeZomeCall } from '../mobile/native';
import { assertSafeOutgoingPayload } from '../privacy/outgoingGuard';

export const CONNECT_TIMEOUT_MS = 15_000;
export const ZOME_CALL_TIMEOUT_MS = 30_000;
export const RECONNECT_BASE_DELAY_MS = 1_000;
export const RECONNECT_MAX_DELAY_MS = 16_000;
export const RECONNECT_MAX_ATTEMPTS = 5;

/** Non-secret view of the session, safe to show in the UI. */
export interface ConnectionInfo {
  state: RuntimeConnectionState;
  agentLabel?: string;
  agentPubKey?: string;
  dnaHash?: string;
  appWebsocketUrl?: string;
  installedAppId?: string;
  roleName?: string;
  appCompatible?: boolean;
  /** Mobile app only: false when the build has no servers, so nobody else can be reached. */
  hasServers?: boolean;
  lastConnectedAt?: number;
  lastActivityAt?: number;
  lastErrorCode?: NetworkErrorCode;
  generation: number;
  reconnectAttempt: number;
}

export interface ConnectionListener {
  onStateChange?(info: ConnectionInfo): void;
  /** Decoded app-signal payload from the TrailMesh cell (hashes only per contract §9). */
  onSignal?(zomeName: string, payload: unknown): void;
}

/** Exponential backoff, bounded. Exported for unit tests. */
export function reconnectDelayMs(attempt: number): number {
  const exp = RECONNECT_BASE_DELAY_MS * 2 ** Math.max(0, attempt - 1);
  return Math.min(RECONNECT_MAX_DELAY_MS, exp);
}

/** Failure codes that should not be retried automatically. */
export function isPermanentFailure(code: NetworkErrorCode): boolean {
  return (
    code === 'SESSION_REJECTED' ||
    code === 'APP_NOT_INSTALLED' ||
    code === 'INVALID_CONFIGURATION' ||
    code === 'INCOMPATIBLE_APP'
  );
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TrailMeshNetworkError('CONNECTION_TIMEOUT')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

/** Checks the installed app exposes both roles with exactly the session's cells. */
export function checkAppInfo(appInfo: AppInfo | null | undefined, session: Pick<RuntimeSession, 'cellId' | 'sharing'>): NetworkErrorCode | null {
  if (!appInfo) return 'APP_NOT_INSTALLED';
  if (appInfo.installed_app_id !== INSTALLED_APP_ID) return 'INCOMPATIBLE_APP';
  if (appInfo.status?.type !== 'enabled') return 'APP_NOT_INSTALLED';
  for (const [role, expected] of [
    [ROLE_NAME, session.cellId],
    [SHARING_ROLE_NAME, session.sharing.cellId],
  ] as const) {
    const cells = appInfo.cell_info?.[role];
    if (!Array.isArray(cells)) return 'INCOMPATIBLE_APP';
    const provisioned = cells.find((c) => c.type === CellType.Provisioned);
    if (!provisioned || provisioned.type !== CellType.Provisioned) return 'INCOMPATIBLE_APP';
    const [dna, agent] = provisioned.value.cell_id;
    if (!bytesEqual(dna, expected[0]) || !bytesEqual(agent, expected[1])) return 'INCOMPATIBLE_APP';
  }
  if (!bytesEqual(appInfo.agent_pub_key, session.cellId[1])) return 'INCOMPATIBLE_APP';
  return null;
}

/** Mobile app: the native side signs with the device's own key, for the UI functions only. */
const nativeCallTransform: CallZomeTransform = {
  input: async (request) => {
    // Already signed.
    if (!('zome_name' in request)) return request;
    const signed = await signNativeZomeCall(request.zome_name, request.fn_name, encode(request.payload));
    return { bytes: new Uint8Array(signed.bytes), signature: new Uint8Array(signed.signature) };
  },
  output: (response) => decode(response),
};

/** Browser: the page makes a signing key and the dev broker grants it the UI functions. */
async function requestBrokerSession(label: string): Promise<RuntimeSession> {
  const [keyPair, signingKey] = await generateSigningKeyPair();
  const session = await requestRuntimeSession(label, signingKey);
  for (const { cellId, capSecret } of [session, session.sharing]) {
    if (!capSecret) throw new TrailMeshNetworkError('INVALID_CONFIGURATION');
    setSigningCredentials(cellId, { capSecret, keyPair, signingKey });
  }
  return session;
}

export class HolochainConnection {
  private ws: AppWebsocket | null = null;
  private session: RuntimeSession | null = null;
  private unsubscribeSignal: (() => void) | null = null;
  private detachClose: (() => void) | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<ConnectionListener>();
  private agentLabel: string | null = null;
  private generation = 0;
  private info: ConnectionInfo = { state: 'idle', generation: 0, reconnectAttempt: 0 };
  private connectPromise: Promise<void> | null = null;

  getInfo(): ConnectionInfo {
    return { ...this.info };
  }

  getGeneration(): number {
    return this.generation;
  }

  isConnected(): boolean {
    return this.info.state === 'connected' && this.ws !== null && this.session !== null;
  }

  getAgentLabel(): string | null {
    return this.agentLabel;
  }

  addListener(listener: ConnectionListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private patch(next: Partial<ConnectionInfo>): void {
    this.info = { ...this.info, ...next, generation: this.generation };
    const snapshot = this.getInfo();
    this.listeners.forEach((l) => {
      try {
        l.onStateChange?.(snapshot);
      } catch {
        // isolate listeners
      }
    });
  }

  /**
   * Connects as `agentLabel`. Any previous connection (and its in-flight results) is
   * invalidated first. Resolves when connected; rejects with a TrailMeshNetworkError.
   */
  connect(agentLabel: string): Promise<void> {
    this.teardown();
    this.agentLabel = agentLabel;
    const gen = ++this.generation;
    this.info = { state: 'idle', generation: gen, reconnectAttempt: 0 };
    this.patch({ state: 'connecting', agentLabel, lastErrorCode: undefined });
    const p = this.establish(gen, false).finally(() => {
      if (this.connectPromise === p) this.connectPromise = null;
    });
    this.connectPromise = p;
    return p;
  }

  /** Manual reconnect (Reconnect button): fresh session for the current agent label. */
  reconnect(): Promise<void> {
    if (!this.agentLabel) return Promise.reject(new TrailMeshNetworkError('INVALID_CONFIGURATION'));
    return this.connect(this.agentLabel);
  }

  /** Waits for an in-progress connect, if any. */
  async ready(): Promise<void> {
    if (this.connectPromise) {
      try {
        await this.connectPromise;
      } catch {
        // state carries the error code
      }
    }
  }

  /** Closes the connection and invalidates all in-flight results. */
  close(): void {
    this.teardown();
    this.generation += 1;
    this.agentLabel = null;
    this.patch({
      state: 'idle',
      agentLabel: undefined,
      agentPubKey: undefined,
      dnaHash: undefined,
      appWebsocketUrl: undefined,
      installedAppId: undefined,
      roleName: undefined,
      appCompatible: undefined,
      reconnectAttempt: 0,
      lastErrorCode: undefined,
    });
  }

  private teardown(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.unsubscribeSignal?.();
    this.unsubscribeSignal = null;
    this.detachClose?.();
    this.detachClose = null;
    const ws = this.ws;
    this.ws = null;
    this.session = null;
    if (ws && ws.client instanceof WsClient) {
      void ws.client.close().catch(() => undefined);
    }
  }

  private async establish(gen: number, isReconnect: boolean): Promise<void> {
    const label = this.agentLabel;
    if (!label) throw new TrailMeshNetworkError('INVALID_CONFIGURATION');
    let ws: AppWebsocket | null = null;
    try {
      const native = isNativeApp();
      const session = await (native ? requestNativeRuntimeSession() : requestBrokerSession(label));
      if (gen !== this.generation) throw new TrailMeshNetworkError('NOT_CONNECTED');
      ws = await withTimeout(
        AppWebsocket.connect({
          url: new URL(session.appWebsocketUrl),
          token: session.token,
          defaultTimeout: ZOME_CALL_TIMEOUT_MS,
          callZomeTransform: native ? nativeCallTransform : undefined,
        }),
        CONNECT_TIMEOUT_MS,
      );
      if (gen !== this.generation) throw new TrailMeshNetworkError('NOT_CONNECTED');
      const appInfo = await withTimeout(ws.appInfo(), CONNECT_TIMEOUT_MS);
      const incompatibility = checkAppInfo(appInfo, session);
      if (incompatibility) throw new TrailMeshNetworkError(incompatibility);
      if (gen !== this.generation) throw new TrailMeshNetworkError('NOT_CONNECTED');

      this.ws = ws;
      this.session = session;
      this.attachSocket(ws, gen, session);

      // Capability/compatibility probe: proves the signing grant covers the UI functions and
      // the coordinator exists. Read-only.
      // Security review L5: the probe goes through the same outgoing-payload guard as every
      // other zome call (a guard failure is a hard failure, not mapped to a network code).
      assertSafeOutgoingPayload('profiles.get_my_profile', null);
      // In the mobile app the first call ever compiles the zomes, which can take a minute on a phone.
      const probeTimeout = native ? NATIVE_SESSION_TIMEOUT_MS : CONNECT_TIMEOUT_MS;
      try {
        await withTimeout(
          ws.callZome({ cell_id: session.cellId, zome_name: 'profiles', fn_name: 'get_my_profile', payload: null }, probeTimeout),
          probeTimeout,
        );
        if (native) {
          // Compiles the sharing zomes too, so that the first follower check does not time out.
          // Asks about nobody, so nothing is read or sent.
          assertSafeOutgoingPayload('sharing.get_sharing_info', []);
          await withTimeout(
            ws.callZome(
              { cell_id: session.sharing.cellId, zome_name: SHARING_ZOME, fn_name: 'get_sharing_info', payload: [] },
              probeTimeout,
            ),
            probeTimeout,
          );
        }
      } catch (probeErr) {
        const e = toNetworkError(probeErr);
        throw isConnectionFailure(e.code) ? e : new TrailMeshNetworkError('INCOMPATIBLE_APP');
      }
      if (gen !== this.generation) throw new TrailMeshNetworkError('NOT_CONNECTED');

      const now = Date.now();
      this.patch({
        state: 'connected',
        agentLabel: session.agentLabel,
        agentPubKey: session.agentPubKey,
        dnaHash: session.dnaHash,
        appWebsocketUrl: session.appWebsocketUrl,
        installedAppId: session.installedAppId,
        roleName: session.roleName,
        appCompatible: true,
        hasServers: session.hasServers,
        lastConnectedAt: now,
        lastActivityAt: now,
        lastErrorCode: undefined,
        reconnectAttempt: 0,
      });
    } catch (raw) {
      const err = toNetworkError(raw);
      if (gen !== this.generation) {
        // A newer connect/close superseded this attempt; drop silently.
        if (ws && ws !== this.ws && ws.client instanceof WsClient) void ws.client.close().catch(() => undefined);
        throw new TrailMeshNetworkError('NOT_CONNECTED');
      }
      this.teardown();
      if (ws && ws.client instanceof WsClient) void ws.client.close().catch(() => undefined);
      if (isReconnect && !isPermanentFailure(err.code)) {
        this.scheduleReconnect(gen, err.code);
      } else {
        this.patch({
          state: isPermanentFailure(err.code) ? 'error' : 'disconnected',
          lastErrorCode: err.code,
          appCompatible: err.code === 'INCOMPATIBLE_APP' ? false : this.info.appCompatible,
        });
      }
      throw err;
    }
  }

  private attachSocket(ws: AppWebsocket, gen: number, session: RuntimeSession): void {
    const cellDna = encodeHashToBase64(session.cellId[0]);
    const cellAgent = encodeHashToBase64(session.cellId[1]);
    this.unsubscribeSignal = ws.on('signal', (signal: Signal) => {
      if (gen !== this.generation) return;
      if (signal.type !== SignalType.App) return;
      const { cell_id, zome_name, payload } = signal.value;
      if (encodeHashToBase64(cell_id[0]) !== cellDna || encodeHashToBase64(cell_id[1]) !== cellAgent) return;
      this.touch();
      this.listeners.forEach((l) => {
        try {
          l.onSignal?.(zome_name, payload);
        } catch {
          // isolate listeners
        }
      });
    });
    if (ws.client instanceof WsClient) {
      const socket = ws.client.socket;
      const onClose = () => {
        if (gen !== this.generation || this.ws !== ws) return;
        this.handleConnectionLost(gen);
      };
      socket.addEventListener('close', onClose);
      this.detachClose = () => socket.removeEventListener('close', onClose);
    }
  }

  private touch(): void {
    this.info = { ...this.info, lastActivityAt: Date.now() };
  }

  /**
   * Tears the current socket down and reconnects with a FRESH broker session (new signing key,
   * cap secret, token and app WebSocket URL). Old credentials are never retried: the broker keeps
   * one live grant per agent label, and the app port changes after a conductor restart.
   */
  private handleConnectionLost(gen: number, code: NetworkErrorCode = 'CONNECTION_LOST'): void {
    if (gen !== this.generation) return;
    this.teardown();
    this.scheduleReconnect(gen, code);
  }

  private scheduleReconnect(gen: number, code: NetworkErrorCode): void {
    const attempt = this.info.reconnectAttempt + 1;
    if (attempt > RECONNECT_MAX_ATTEMPTS) {
      this.patch({ state: 'disconnected', lastErrorCode: code, reconnectAttempt: 0 });
      return;
    }
    this.patch({ state: 'reconnecting', lastErrorCode: code, reconnectAttempt: attempt });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (gen !== this.generation) return;
      const next = ++this.generation;
      const p = this.establish(next, true).catch(() => undefined);
      this.connectPromise = p;
    }, reconnectDelayMs(attempt));
  }

  /**
   * Typed zome call. Throws `NOT_CONNECTED` when not connected or when the connection changed
   * while the call was in flight (stale result discarded).
   */
  async call<K extends ZomeFunctionKey>(key: K, payload: ZomeInput<K>): Promise<ZomeOutput<K>> {
    const ws = this.ws;
    const session = this.session;
    if (!ws || !session || this.info.state !== 'connected') {
      throw new TrailMeshNetworkError('NOT_CONNECTED');
    }
    const gen = this.generation;
    const [zome_name, fn_name] = key.split('.') as [string, string];
    // The sharing coordinator lives in its own cell; everything else is in the trailmesh cell.
    const cell_id = zome_name === SHARING_ZOME ? session.sharing.cellId : session.cellId;
    let result: ZomeOutput<K>;
    try {
      result = await ws.callZome<ZomeOutput<K>>(
        { cell_id, zome_name, fn_name, payload },
        ZOME_CALL_TIMEOUT_MS,
      );
    } catch (raw) {
      const err = toNetworkError(raw);
      // A slow call (timeout) is not a lost connection; a closed socket or rejected token is.
      if (gen === this.generation && (err.code === 'CONNECTION_LOST' || err.code === 'AUTHENTICATION_FAILED')) {
        this.handleConnectionLost(gen, err.code);
      }
      throw gen === this.generation ? err : new TrailMeshNetworkError('NOT_CONNECTED');
    }
    if (gen !== this.generation) throw new TrailMeshNetworkError('NOT_CONNECTED');
    this.touch();
    return result;
  }
}
