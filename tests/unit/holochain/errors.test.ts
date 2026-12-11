import { describe, expect, it } from 'vitest';
import {
  isConnectionFailure,
  parseTrailMeshCode,
  toNetworkError,
  TrailMeshNetworkError,
  userSafeMessage,
  NETWORK_ERROR_MESSAGES,
} from '../../../src/holochain/errors';

const SECRET = 'cap_secret: [1,2,3,4,5,6,7,8] signing key AAAA';

describe('error mapping (API contract §8)', () => {
  it('maps coordinator codes 1:1', () => {
    for (const c of ['NOT_FOUND', 'NOT_AUTHOR', 'STALE_UPDATE', 'CONFIRMATION_REQUIRED', 'INVALID_INPUT', 'SELF_FOLLOW', 'TARGET_NOT_PUBLIC', 'LIMIT_EXCEEDED'] as const) {
      const e = toNetworkError(new Error(`Guest("TM_ERR:${c}: message") ${SECRET}`));
      expect(e.code).toBe(c);
      expect(e.message).toBe(NETWORK_ERROR_MESSAGES[c]);
    }
  });
  it('maps validation failures to VALIDATION_FAILED with detail code', () => {
    const e = toNetworkError({ name: 'RibosomeError', message: `Invalid("TM_INVALID:NOT_AUTHOR: only the author") ${SECRET}` });
    expect(e.code).toBe('VALIDATION_FAILED');
    expect(e.detailCode).toBe('NOT_AUTHOR');
  });
  it('unknown TM_ERR code -> CONDUCTOR_ERROR', () => {
    expect(parseTrailMeshCode('TM_ERR:SOMETHING_NEW: x')).toEqual({ code: 'CONDUCTOR_ERROR', detailCode: 'SOMETHING_NEW' });
    expect(parseTrailMeshCode('no code here')).toBeNull();
  });
  it('never leaks raw conductor text (cap secrets) into the message', () => {
    for (const raw of [new Error(SECRET), { name: 'X', message: SECRET, data: SECRET }, SECRET, 42, null]) {
      const e = toNetworkError(raw);
      expect(e).toBeInstanceOf(TrailMeshNetworkError);
      expect(e.message).not.toMatch(/cap_secret|signing key|AAAA/);
      expect(userSafeMessage(e)).not.toMatch(/cap_secret/);
    }
    expect(userSafeMessage(new Error('Guest("TM_ERR:X") cap_secret'))).toBe('Something went wrong.');
  });
  it('maps client error names and timeouts', () => {
    expect(toNetworkError({ name: 'InvalidTokenError', message: '' }).code).toBe('AUTHENTICATION_FAILED');
    expect(toNetworkError({ name: 'WebsocketClosedError', message: '' }).code).toBe('CONNECTION_LOST');
    expect(toNetworkError(new Error('Request timed out in 30000 ms')).code).toBe('CONNECTION_TIMEOUT');
    expect(isConnectionFailure('CONNECTION_LOST')).toBe(true);
    expect(isConnectionFailure('NOT_FOUND')).toBe(false);
  });
  it('typed errors pass through unchanged', () => {
    const e = new TrailMeshNetworkError('VAULT_LOCKED');
    expect(toNetworkError(e)).toBe(e);
  });
});
