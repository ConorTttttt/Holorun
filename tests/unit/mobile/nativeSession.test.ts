import { afterEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }));

import { encodeHashToBase64 } from '@holochain/client';
import { parseSessionResponse, requestNativeRuntimeSession } from '../../../src/holochain/session';
import { signNativeZomeCall } from '../../../src/mobile/native';

const hash = (kind: number, fill: number) =>
  encodeHashToBase64(new Uint8Array([0x84, kind, 0x24, ...new Array<number>(36).fill(fill)]));
const dna = hash(0x2d, 1);
const agent = hash(0x20, 2);
const response = {
  appWebsocketUrl: 'ws://127.0.0.1:4242',
  token: [1, 2, 3],
  cellId: [dna, agent],
  installedAppId: 'trailmesh',
  roleName: 'trailmesh',
  hasServers: false,
};

afterEach(() => invoke.mockReset());

describe('sessions in the installed app', () => {
  it('accepts a native session without a capability secret', async () => {
    invoke.mockResolvedValue(response);
    const session = await requestNativeRuntimeSession();
    expect(invoke).toHaveBeenCalledWith('network_session');
    expect(session).toMatchObject({ agentPubKey: agent, dnaHash: dna, hasServers: false });
    expect(session.capSecret).toBeUndefined();
  });

  it('still requires the secret from the dev broker', () => {
    expect(() => parseSessionResponse(response, 'alice')).toThrow(
      expect.objectContaining({ code: 'INVALID_CONFIGURATION' }),
    );
  });

  it.each([
    ['CONDUCTOR_UNAVAILABLE', 'SESSION_ENDPOINT_UNREACHABLE'],
    ['APP_NOT_INSTALLED', 'APP_NOT_INSTALLED'],
    ['DEVICE_KEY_UNAVAILABLE', 'AUTHENTICATION_FAILED'],
    ['raw text with secret 0xabc', 'SESSION_REJECTED'],
  ])('maps %s to a typed code and drops the text', async (native, code) => {
    invoke.mockRejectedValue(native);
    const error: unknown = await requestNativeRuntimeSession().catch((e: unknown) => e);
    expect(error).toMatchObject({ code });
    expect(String(error)).not.toContain('0xabc');
  });

  it('hands the payload to native code as plain bytes', async () => {
    invoke.mockResolvedValue({ bytes: [9], signature: [8] });
    await signNativeZomeCall('profiles', 'get_my_profile', new Uint8Array([0xc0]));
    expect(invoke).toHaveBeenCalledWith('sign_zome_call', {
      zomeName: 'profiles',
      fnName: 'get_my_profile',
      payload: [0xc0],
    });
  });
});
