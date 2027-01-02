import { encodeHashToBase64, fakeAgentPubKey, fakeDnaHash } from '@holochain/client';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseSessionResponse } from '../../../src/holochain/session';

const secret = (n: number) => Buffer.alloc(64, n).toString('base64');
let body: Record<string, unknown>;
let otherAgent: string;

beforeAll(async () => {
  const agent = encodeHashToBase64(await fakeAgentPubKey(1));
  otherAgent = encodeHashToBase64(await fakeAgentPubKey(2));
  body = {
    appWebsocketUrl: 'ws://127.0.0.1:1234', token: [1, 2], capSecret: secret(1),
    cellId: [encodeHashToBase64(await fakeDnaHash(1)), agent],
    sharing: { capSecret: secret(2), cellId: [encodeHashToBase64(await fakeDnaHash(2)), agent] },
    installedAppId: 'trailmesh', roleName: 'trailmesh',
  };
});

describe('parseSessionResponse', () => {
  it('keeps the two cells and their secrets apart', () => {
    const s = parseSessionResponse(body, 'alice');
    expect(s.capSecret?.[0]).toBe(1);
    expect(s.sharing.capSecret?.[0]).toBe(2);
    expect(s.sharing.cellId[0]).not.toEqual(s.cellId[0]);
    expect(s.sharing.cellId[1]).toEqual(s.cellId[1]);
  });
  it('refuses an app without the sharing network', () => {
    expect(() => parseSessionResponse({ ...body, sharing: undefined }, 'alice')).toThrow(expect.objectContaining({ code: 'INCOMPATIBLE_APP' }));
  });
  it('refuses a sharing cell of another agent', () => {
    const sharing = body.sharing as { cellId: string[] };
    expect(() => parseSessionResponse({ ...body, sharing: { ...sharing, cellId: [sharing.cellId[0], otherAgent] } }, 'alice')).toThrow(
      expect.objectContaining({ code: 'INVALID_CONFIGURATION' }),
    );
  });
});
