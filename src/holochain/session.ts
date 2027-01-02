/**
 * Client for the same-origin dev session broker (Agent 1's Vite plugin):
 *   GET  /__trailmesh/agents   → { agents: string[] }
 *   POST /__trailmesh/session  → session credentials for one runtime agent.
 *
 * Security: the signing key pair is generated in the browser; only the PUBLIC signing key is
 * sent. The cap secret returned by the broker is held in memory only (never persisted or
 * logged). Error bodies are reduced to a typed code; free-form text is never surfaced.
 *
 * In the installed mobile app there is no broker: the conductor runs in the app itself, which
 * issues the session and signs every call natively, so the page holds no signing key or secret.
 */
import type { AgentPubKeyB64, NetworkErrorCode } from '../domain/types';
import { INSTALLED_APP_ID, ROLE_NAME } from './contract';
import { TrailMeshNetworkError } from './errors';
import { bytesToStandardBase64, decodeHash, standardBase64ToBytes } from './mappers';
import { isNativeApp, nativeErrorCode, requestNativeSession } from '../mobile/native';

export const SESSION_ENDPOINT = '/__trailmesh/session';
export const AGENTS_ENDPOINT = '/__trailmesh/agents';
/** The first session after a conductor starts compiles both networks' WASM (about 10 s on 4 cores). */
export const SESSION_REQUEST_TIMEOUT_MS = 45_000;

/** Stands in for the dev identity label, which the mobile app does not have. */
export const NATIVE_AGENT_LABEL = 'this-phone';
/** The first launch creates databases and keys and compiles the app's rules. */
export const NATIVE_SESSION_TIMEOUT_MS = 180_000;

/** Who issued the session: the dev broker, or the conductor inside the mobile app. */
type SessionSource = 'broker' | 'native';

interface CellAccess {
  cellId: [Uint8Array, Uint8Array];
  /** Absent in the mobile app, which signs calls natively. */
  capSecret?: Uint8Array;
}

/** Parsed, validated session. Each `capSecret` must stay in memory only. */
export interface RuntimeSession extends CellAccess {
  appWebsocketUrl: string;
  token: number[];
  /** The sharing cell, with its own capability secret. */
  sharing: CellAccess;
  installedAppId: string;
  roleName: string;
  agentLabel: string;
  agentPubKey: AgentPubKeyB64;
  dnaHash: string;
  /** Mobile app only: false when the build has no servers, so nobody else can be reached. */
  hasServers?: boolean;
}

const AGENT_LABEL_RE = /^[a-z][a-z0-9_-]{0,31}$/;

export function isValidAgentLabel(label: string): boolean {
  return AGENT_LABEL_RE.test(label);
}

async function fetchWithTimeout(input: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal, credentials: 'same-origin', cache: 'no-store' });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new TrailMeshNetworkError('CONNECTION_TIMEOUT');
    }
    throw new TrailMeshNetworkError('SESSION_ENDPOINT_UNREACHABLE');
  } finally {
    clearTimeout(timer);
  }
}

/** Maps a broker error code (upper-snake) to a UI-level code. Never echoes the body. */
export function mapBrokerError(status: number, code: string | undefined): NetworkErrorCode {
  if (status === 404 && !code) return 'SESSION_ENDPOINT_UNREACHABLE';
  switch (code) {
    case 'APP_NOT_INSTALLED':
    case 'APP_NOT_FOUND':
    case 'APP_NOT_RUNNING':
      return 'APP_NOT_INSTALLED';
    case 'CONDUCTOR_UNAVAILABLE':
    case 'RUNTIME_NOT_RUNNING':
    case 'RUNTIME_UNAVAILABLE':
    case 'ADMIN_UNAVAILABLE':
      return 'SESSION_ENDPOINT_UNREACHABLE';
    case 'INVALID_SIGNING_KEY':
    case 'INVALID_REQUEST':
    case 'INVALID_AGENT':
    case 'BAD_REQUEST':
      return 'INVALID_CONFIGURATION';
    default:
      break;
  }
  if (status >= 500 && status !== 503) return 'SESSION_REJECTED';
  if (status === 503) return 'SESSION_ENDPOINT_UNREACHABLE';
  return 'SESSION_REJECTED';
}

async function readErrorCode(res: Response): Promise<string | undefined> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string') {
      const code = (body as { error: string }).error;
      return /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : undefined;
    }
  } catch {
    // non-JSON body (e.g. Vite 404 page): ignore
  }
  return undefined;
}

export async function fetchRuntimeAgents(): Promise<string[]> {
  if (isNativeApp()) return [NATIVE_AGENT_LABEL];
  const res = await fetchWithTimeout(AGENTS_ENDPOINT, { method: 'GET', headers: { Accept: 'application/json' } }, SESSION_REQUEST_TIMEOUT_MS);
  if (!res.ok) {
    throw new TrailMeshNetworkError(mapBrokerError(res.status, await readErrorCode(res)));
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new TrailMeshNetworkError('SESSION_ENDPOINT_UNREACHABLE');
  }
  const agents = (body as { agents?: unknown })?.agents;
  if (!Array.isArray(agents)) throw new TrailMeshNetworkError('INVALID_CONFIGURATION');
  return agents.filter((a): a is string => typeof a === 'string' && isValidAgentLabel(a));
}

function isStr(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}

/**
 * Decodes one cell and, for the dev broker, its capability secret; throws on any malformed part.
 * The mobile app signs natively, so it must not hand the page a secret at all.
 */
function parseCellAccess(cell: unknown, secret: unknown, source: SessionSource): CellAccess {
  if (!Array.isArray(cell) || !isStr(cell[0]) || !isStr(cell[1])) throw new Error('malformed');
  const cellId: [Uint8Array, Uint8Array] = [decodeHash(cell[0], 'dna'), decodeHash(cell[1], 'agent')];
  if (source === 'native') return { cellId };
  if (!isStr(secret)) throw new Error('malformed');
  const capSecret = standardBase64ToBytes(secret);
  if (capSecret.length !== 64) throw new Error('malformed');
  return { cellId, capSecret };
}

/** Validates the broker (or native) response shape. Exported for unit tests. */
export function parseSessionResponse(
  body: unknown,
  requestedLabel: string,
  source: SessionSource = 'broker',
): RuntimeSession {
  const bad = () => new TrailMeshNetworkError('INVALID_CONFIGURATION');
  if (!body || typeof body !== 'object') throw bad();
  const b = body as Record<string, unknown>;
  if (!isStr(b.appWebsocketUrl) || !Array.isArray(b.token) || !Array.isArray(b.cellId)) {
    throw bad();
  }
  let url: URL;
  try {
    url = new URL(b.appWebsocketUrl);
  } catch {
    throw bad();
  }
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') throw bad();
  const token = b.token as unknown[];
  if (token.length === 0 || !token.every((n) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 255)) {
    throw bad();
  }
  const [dnaB64, agentB64] = b.cellId as unknown[];
  if (!isStr(dnaB64) || !isStr(agentB64)) throw bad();
  let main: CellAccess;
  try {
    main = parseCellAccess(b.cellId, b.capSecret, source);
  } catch {
    throw bad();
  }
  const installedAppId = isStr(b.installedAppId) ? b.installedAppId : '';
  const roleName = isStr(b.roleName) ? b.roleName : '';
  if (installedAppId !== INSTALLED_APP_ID || roleName !== ROLE_NAME) {
    throw new TrailMeshNetworkError('INCOMPATIBLE_APP');
  }
  let sharing: RuntimeSession['sharing'];
  try {
    const s = b.sharing as { cellId?: unknown; capSecret?: unknown } | undefined;
    sharing = parseCellAccess(s?.cellId, s?.capSecret, source);
  } catch {
    // An app bundle from before the sharing network: never run without it, because
    // followers-only activities would have nowhere safe to go.
    throw new TrailMeshNetworkError('INCOMPATIBLE_APP');
  }
  if ((b.sharing as { cellId: unknown[] }).cellId[1] !== agentB64) throw bad();
  if (isStr(b.agentPubKey) && b.agentPubKey !== agentB64) throw bad();
  if (isStr(b.dnaHash) && b.dnaHash !== dnaB64) throw bad();
  return {
    appWebsocketUrl: url.toString(),
    token: token as number[],
    capSecret: main.capSecret,
    cellId: main.cellId,
    sharing,
    installedAppId,
    roleName,
    agentLabel: isStr(b.agentLabel) ? b.agentLabel : requestedLabel,
    agentPubKey: agentB64 as AgentPubKeyB64,
    dnaHash: dnaB64,
    hasServers: typeof b.hasServers === 'boolean' ? b.hasServers : undefined,
  };
}

/**
 * Requests a session for `agentLabel`, authorising the given PUBLIC signing key. The broker
 * grants signing capabilities limited to `UI_CALLABLE_FUNCTIONS` and `SHARING_CALLABLE_FUNCTIONS`.
 */
export async function requestRuntimeSession(agentLabel: string, signingKey: Uint8Array): Promise<RuntimeSession> {
  if (!isValidAgentLabel(agentLabel)) throw new TrailMeshNetworkError('INVALID_CONFIGURATION');
  const res = await fetchWithTimeout(
    SESSION_ENDPOINT,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-TrailMesh-Session': '1',
      },
      body: JSON.stringify({ agent: agentLabel, signingKey: bytesToStandardBase64(signingKey) }),
    },
    SESSION_REQUEST_TIMEOUT_MS,
  );
  if (!res.ok) {
    throw new TrailMeshNetworkError(mapBrokerError(res.status, await readErrorCode(res)));
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new TrailMeshNetworkError('INVALID_CONFIGURATION');
  }
  return parseSessionResponse(body, agentLabel);
}

/** Starts the conductor inside the mobile app if needed, and opens a session with it. */
export async function requestNativeRuntimeSession(): Promise<RuntimeSession> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TrailMeshNetworkError('CONNECTION_TIMEOUT')), NATIVE_SESSION_TIMEOUT_MS);
  });
  try {
    return parseSessionResponse(
      await Promise.race([requestNativeSession(), timeout]),
      NATIVE_AGENT_LABEL,
      'native',
    );
  } catch (err) {
    if (err instanceof TrailMeshNetworkError) throw err;
    const code = nativeErrorCode(err);
    if (code === 'DEVICE_KEY_UNAVAILABLE') throw new TrailMeshNetworkError('AUTHENTICATION_FAILED');
    throw new TrailMeshNetworkError(mapBrokerError(400, code));
  } finally {
    clearTimeout(timer);
  }
}
