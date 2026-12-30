/**
 * Typed, user-safe errors for Network Mode.
 *
 * Conductor error strings can contain capability secrets, keys or entry content. They are
 * NEVER displayed, logged or re-thrown: only the extracted typed code survives, paired with a
 * fixed generic message from `NETWORK_ERROR_MESSAGES`.
 */
import type { NetworkErrorCode } from '../domain/types';
import { BackupError } from '../privacy/backup';
import { isNativeApp } from '../mobile/native';

/** Where the installed app needs other words: there is no dev server and no other tab. */
const NATIVE_MESSAGES: Partial<Record<NetworkErrorCode, string>> = {
  SESSION_ENDPOINT_UNREACHABLE: 'Holochain could not start on this phone. Close TrailMesh and open it again.',
  AUTHENTICATION_FAILED: 'This phone could not unlock your TrailMesh keys.',
};

export const NETWORK_ERROR_MESSAGES: Record<NetworkErrorCode, string> = {
  SESSION_ENDPOINT_UNREACHABLE:
    'The local TrailMesh runtime session endpoint could not be reached. Is `npm run holochain:dev` running?',
  SESSION_REJECTED: 'The local runtime refused to issue a session for this identity.',
  APP_NOT_INSTALLED: 'The TrailMesh hApp is not installed or not enabled on the local conductor.',
  AUTHENTICATION_FAILED:
    'The local conductor rejected this session (another tab or a reconnect may have opened a newer session for the same agent).',
  INVALID_CONFIGURATION: 'The local runtime returned an invalid session configuration.',
  CONNECTION_TIMEOUT: 'Timed out waiting for the local conductor.',
  CONNECTION_LOST: 'The connection to the local conductor was lost.',
  INCOMPATIBLE_APP: 'The installed hApp does not match the version this UI expects.',
  NOT_CONNECTED: 'Not connected to the local conductor.',
  NOT_FOUND: 'The record was not found (it may have been deleted or not yet received).',
  NOT_AUTHOR: 'Only the author can change this record.',
  STALE_UPDATE: 'This record changed since you opened it. Reload and try again.',
  CONFIRMATION_REQUIRED: 'Publishing publicly requires explicit confirmation.',
  INVALID_INPUT: 'Some of the submitted values are invalid or out of range.',
  VALIDATION_FAILED: 'The network rejected this change during validation.',
  SELF_FOLLOW: 'You cannot follow yourself.',
  TARGET_NOT_PUBLIC: 'That activity is not public.',
  LIMIT_EXCEEDED: 'A size or count limit was exceeded.',
  UNSUPPORTED_OPERATION: 'This operation is not available in Holochain Network Mode.',
  VAULT_LOCKED: 'Your Personal Data Vault is locked. Unlock it to access private telemetry.',
  CONDUCTOR_ERROR: 'The local conductor reported an error.',
  ...(isNativeApp() ? NATIVE_MESSAGES : {}),
};

const ALL_CODES = new Set<NetworkErrorCode>(Object.keys(NETWORK_ERROR_MESSAGES) as NetworkErrorCode[]);

export class TrailMeshNetworkError extends Error {
  readonly code: NetworkErrorCode;
  /** Validation sub-code (e.g. `PROFILE_DELETE_FORBIDDEN`) for TM_INVALID errors. */
  readonly detailCode?: string;

  constructor(code: NetworkErrorCode, message?: string, detailCode?: string) {
    super(message ?? NETWORK_ERROR_MESSAGES[code]);
    this.name = 'TrailMeshNetworkError';
    this.code = code;
    this.detailCode = detailCode;
  }
}

export function isTrailMeshNetworkError(err: unknown): err is TrailMeshNetworkError {
  return err instanceof TrailMeshNetworkError;
}

/** Coordinator codes defined in API contract §8 that map 1:1 to `NetworkErrorCode`. */
const COORDINATOR_CODES: ReadonlySet<string> = new Set([
  'NOT_FOUND',
  'NOT_AUTHOR',
  'STALE_UPDATE',
  'CONFIRMATION_REQUIRED',
  'INVALID_INPUT',
  'SELF_FOLLOW',
  'TARGET_NOT_PUBLIC',
  'LIMIT_EXCEEDED',
]);

function extractText(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err instanceof Error) return `${err.name} ${err.message}`;
  if (err && typeof err === 'object') {
    const o = err as Record<string, unknown>;
    const parts: string[] = [];
    if (typeof o.name === 'string') parts.push(o.name);
    if (typeof o.message === 'string') parts.push(o.message);
    if (typeof o.data === 'string') parts.push(o.data);
    return parts.join(' ');
  }
  return '';
}

function errorName(err: unknown): string {
  if (err && typeof err === 'object' && typeof (err as { name?: unknown }).name === 'string') {
    return (err as { name: string }).name;
  }
  return '';
}

/**
 * Parses a typed TrailMesh code out of arbitrary error text. Exported for unit tests.
 * Returns only the code (never any surrounding text).
 */
export function parseTrailMeshCode(
  text: string,
): { code: NetworkErrorCode; detailCode?: string } | null {
  const invalid = /TM_INVALID:([A-Z][A-Z0-9_]{0,63})/.exec(text);
  if (invalid) return { code: 'VALIDATION_FAILED', detailCode: invalid[1] };
  const err = /TM_ERR:([A-Z][A-Z0-9_]{0,63})/.exec(text);
  if (err) {
    const c = err[1];
    if (COORDINATOR_CODES.has(c)) return { code: c as NetworkErrorCode };
    return { code: 'CONDUCTOR_ERROR', detailCode: c };
  }
  return null;
}

/**
 * Converts any thrown value into a `TrailMeshNetworkError` with a generic, safe message.
 * The original error object/text is discarded.
 */
export function toNetworkError(err: unknown, fallback: NetworkErrorCode = 'CONDUCTOR_ERROR'): TrailMeshNetworkError {
  if (err instanceof TrailMeshNetworkError) return err;
  const text = extractText(err);
  const parsed = parseTrailMeshCode(text);
  if (parsed) return new TrailMeshNetworkError(parsed.code, undefined, parsed.detailCode);

  const name = errorName(err);
  switch (name) {
    case 'InvalidTokenError':
    case 'AppAuthenticationTokenMissing':
    // Conductor app-interface wire errors (snake_case `type`): a revoked/superseded signing grant
    // (the dev broker keeps ONE live grant per agent label) surfaces as `zome_call_unauthorized`.
    // Its message embeds the cap secret, so only the name is used.
    case 'zome_call_unauthorized':
    case 'zome_call_authentication_failed':
      return new TrailMeshNetworkError('AUTHENTICATION_FAILED');
    case 'AppNotFound':
    case 'NoCellForRoleName':
    case 'NoProvisionedCellForRoleName':
      return new TrailMeshNetworkError('APP_NOT_INSTALLED');
    case 'ConnectionError':
    case 'WebsocketClosedError':
    case 'ClientClosedWithPendingRequests':
      return new TrailMeshNetworkError('CONNECTION_LOST');
    case 'ConnectionUrlMissing':
    case 'NoSigningCredentialsForCell':
      return new TrailMeshNetworkError('INVALID_CONFIGURATION');
    default:
      break;
  }
  if (/Request timed out in \d+ ms/.test(text)) return new TrailMeshNetworkError('CONNECTION_TIMEOUT');
  if (ALL_CODES.has(fallback)) return new TrailMeshNetworkError(fallback);
  return new TrailMeshNetworkError('CONDUCTOR_ERROR');
}

/** Codes that mean the transport/session is unusable (trigger reconnection). */
export function isConnectionFailure(code: NetworkErrorCode): boolean {
  return code === 'CONNECTION_LOST' || code === 'CONNECTION_TIMEOUT' || code === 'AUTHENTICATION_FAILED';
}

/**
 * Error thrown by Local Demo Mode code with a fixed, author-written message that is safe to
 * show. Never construct it from external text.
 */
export class LocalRepositoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LocalRepositoryError';
  }
}

/** Fixed messages for allowlisted privacy/vault error classes (matched by `name`). */
const SAFE_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  VaultLockedError: NETWORK_ERROR_MESSAGES.VAULT_LOCKED,
  InvalidVaultPassphraseError: 'Incorrect vault passphrase.',
  VaultIntegrityError: 'The Personal Data Vault could not verify stored data.',
  PublicationSanitiserError: NETWORK_ERROR_MESSAGES.INVALID_INPUT,
  UnsafeOutgoingPayloadError:
    'Blocked: the outgoing data contained private fields and was not sent.',
};

/**
 * User-safe message for any error. ALLOWLIST (security review L4): only errors whose messages
 * are authored by TrailMesh code are shown; every other error (conductor, client library,
 * browser, unknown) gets the caller's fallback. Never displays raw error text.
 */
export function userSafeMessage(err: unknown, fallback = 'Something went wrong.'): string {
  if (err instanceof TrailMeshNetworkError) return err.message;
  if (err instanceof LocalRepositoryError) return err.message || fallback;
  if (err instanceof BackupError) return err.message;
  if (err instanceof Error) {
    const fixed = SAFE_ERROR_MESSAGES[err.name];
    if (fixed) return fixed;
  }
  return fallback;
}
