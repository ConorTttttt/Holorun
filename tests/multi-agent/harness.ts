/**
 * Real-conductor harness: Alice, Bob and Charlie as three separate `holochain` processes
 * (Agent 1's scripts/lib/network.ts), each reached through an origin-restricted app
 * websocket with an `assigned` signing capability for exactly UI_CALLABLE_FUNCTIONS and
 * real signed zome calls (@holochain/client 0.21.2). Secrets are never logged.
 */
import { AppWebsocket, setSigningCredentials, WsClient, type CellId } from '@holochain/client';
import { startDevNetwork, openAppSession, SHARING_ROLE_NAME, type DevNetwork } from '../../scripts/lib/network.ts';
import { SHARING_CALLABLE_FUNCTIONS, SHARING_ZOME, UI_CALLABLE_FUNCTIONS } from '../../src/holochain/contract';

export const ORIGIN = 'trailmesh-qa';
export type Label = 'alice' | 'bob' | 'charlie';

/**
 * Close an app websocket without hanging: WsClient.close() waits for the close handshake,
 * which never completes when the conductor process is already gone (observed in S12).
 */
async function closeApp(ws: AppWebsocket): Promise<void> {
  if (!(ws.client instanceof WsClient)) return;
  await Promise.race([
    ws.client.close().catch(() => undefined),
    new Promise((res) => setTimeout(res, 3_000)),
  ]);
}

export class RealNet {
  readonly apps = new Map<Label, { ws: AppWebsocket; cellId: CellId; sharingCellId: CellId }>();
  constructor(readonly net: DevNetwork) {}

  static async start(): Promise<RealNet> {
    const net = await startDevNetwork({ agents: ['alice', 'bob', 'charlie'] });
    const r = new RealNet(net);
    try {
      for (const l of ['alice', 'bob', 'charlie'] as Label[]) await r.connect(l);
    } catch (e) {
      await r.stop();
      throw e;
    }
    return r;
  }

  async connect(label: Label): Promise<void> {
    const old = this.apps.get(label);
    if (old) await closeApp(old.ws);
    const s = await openAppSession(this.net.agent(label), { origin: ORIGIN, functions: UI_CALLABLE_FUNCTIONS });
    setSigningCredentials(s.cellId, { capSecret: s.capSecret, keyPair: s.keyPair, signingKey: s.signingKey });
    const sharing = await openAppSession(this.net.agent(label), {
      origin: ORIGIN, functions: SHARING_CALLABLE_FUNCTIONS, role: SHARING_ROLE_NAME,
    });
    setSigningCredentials(sharing.cellId, { capSecret: sharing.capSecret, keyPair: sharing.keyPair, signingKey: sharing.signingKey });
    const ws = await AppWebsocket.connect({
      url: new URL(s.appWsUrl),
      token: s.token,
      wsClientOptions: { origin: ORIGIN },
      defaultTimeout: 120_000,
    });
    this.apps.set(label, { ws, cellId: s.cellId, sharingCellId: sharing.cellId });
  }

  /** Close and forget an agent's app websocket (e.g. before stopping its conductor). */
  async drop(label: Label): Promise<void> {
    const a = this.apps.get(label);
    this.apps.delete(label);
    if (a) await closeApp(a.ws);
  }

  async call<T>(label: Label, zome: string, fn: string, payload: unknown): Promise<T> {
    const a = this.apps.get(label);
    if (!a) throw new Error(`${label} not connected`);
    return (await a.ws.callZome({ cell_id: zome === SHARING_ZOME ? a.sharingCellId : a.cellId, zome_name: zome, fn_name: fn, payload }, 120_000)) as T;
  }

  /** Error text reduced to its TM_ code (raw conductor errors are never printed). */
  async callErr(label: Label, zome: string, fn: string, payload: unknown): Promise<string> {
    try {
      await this.call(label, zome, fn, payload);
      return 'OK';
    } catch (e) {
      const t = String((e as Error)?.message ?? e);
      return /TM_(ERR|INVALID):[A-Z_]+/.exec(t)?.[0] ?? 'NON_TM_ERROR';
    }
  }

  async stop(): Promise<void> {
    for (const a of this.apps.values()) await closeApp(a.ws);
    this.apps.clear();
    await this.net.stop();
  }
}

/** Bounded polling; never assumes immediate visibility. */
export async function eventually<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 120_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last = 'condition not met';
  for (;;) {
    try {
      const v = await fn();
      if (v !== null && v !== undefined && v !== false) return v as T;
    } catch (e) {
      last = String((e as Error)?.message ?? e).slice(0, 160).replace(/cap_secret[^,]*/gi, '<redacted>');
    }
    if (Date.now() > deadline) throw new Error(`timeout waiting for: ${what} (last: ${last})`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

export function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}
