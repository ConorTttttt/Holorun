/**
 * TrailMesh multi-agent dev network: the stable Node API used by `npm run holochain:dev`
 * (scripts/dev.ts) AND by QA's real-conductor multi-agent tests. Keep it backwards
 * compatible; document any change here and in docs/DEVELOPMENT_SETUP.md.
 *
 * ```ts
 * import { startDevNetwork, openAppSession } from "../scripts/lib/network.ts";
 * import { AppWebsocket, setSigningCredentials } from "@holochain/client";
 *
 * const net = await startDevNetwork({ agents: ["alice", "bob"], happPath: "workdir/trailmesh.happ" });
 * try {
 *   const alice = net.agent("alice");
 *   const s = await openAppSession(alice, { origin: "trailmesh-qa", functions: [["profiles", "get_my_profile"]] });
 *   setSigningCredentials(s.cellId, { capSecret: s.capSecret, keyPair: s.keyPair, signingKey: s.signingKey });
 *   const app = await AppWebsocket.connect({ url: new URL(s.appWsUrl), token: s.token, wsClientOptions: { origin: "trailmesh-qa" } });
 *   await app.callZome({ role_name: "trailmesh", zome_name: "profiles", fn_name: "get_my_profile", payload: null });
 *   await net.disconnect("bob"); // bob's conductor process is stopped (offline peer)
 *   await net.reconnect("bob");  // same data dir + keystore: same agent, same source chain
 * } finally {
 *   await net.stop();
 * }
 * ```
 *
 * What `startDevNetwork` does:
 * 1. Resolves and version-checks `holochain` 0.7.2 and `kitsune2-bootstrap-srv` 0.5.4
 *    (`./tools.ts`).
 * 2. Starts ONE project-owned kitsune2 bootstrap server (with its embedded iroh relay) on
 *    127.0.0.1 (random free ports). It is both bootstrap_url and relay_url for every
 *    conductor. Public bootstrap/relay services are never used.
 * 3. Per agent: writes a loopback-only conductor config to `<runDir>/<label>/`, starts one
 *    `holochain` process with an in-process Lair keystore unlocked by a random passphrase
 *    (stdin only; kept in memory; never logged or written), admin interface on 127.0.0.1
 *    with `allowed_origins = ADMIN_ORIGIN` (a non-URL string browsers cannot send).
 * 4. Each conductor generates its own agent key; the hApp is installed as `trailmesh` with
 *    the SAME network seed on every conductor (so all agents share one DNA hash / network),
 *    then enabled. Throws if the DNA hashes differ.
 *
 * Run directories default to `.dev/r/<8 hex>` (short on purpose: Lair's Unix socket path
 * must stay < 107 bytes). They contain conductor databases and keystores: never commit them.
 *
 * `disconnect(label)` / `reconnect(label)`: the simplest honest network interruption we can
 * produce without root: the agent's conductor PROCESS is stopped (SIGTERM) and later started
 * again with the same config, data dir and passphrase. While disconnected the agent is fully
 * offline (no gossip, no zome calls, its admin/app websockets are closed); its source chain
 * persists. It is NOT a partition in which both sides keep running. Existing AppWebsocket
 * connections to that conductor break; open a new session after `reconnect` (app interfaces
 * are not persisted by holochain 0.7.2, so the new session gets a NEW app port). Agent keys,
 * cell ids, installed apps and the admin port are unchanged across restarts.
 *
 * Capability grants: every `openAppSession` grant is tracked and revoked by `stop()` before
 * the conductors stop (or earlier via `session.revoke()`); `disconnect` does not revoke.
 *
 * Process hygiene: only processes started here are signalled; all of them are terminated on
 * `stop()`, on process exit, SIGINT and SIGTERM (see `./dev-runtime.ts`).
 */
import {
  AdminWebsocket,
  decodeHashFromBase64,
  encodeHashToBase64,
  generateSigningKeyPair,
  type AgentPubKey,
  type CapSecret,
  type CellId,
  type SigningCredentials,
} from "@holochain/client";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import {
  ADMIN_ORIGIN,
  LOOPBACK,
  conductorEnv,
  freePort,
  isRunning,
  newPassphrase,
  shortId,
  startBootstrap,
  startConductor,
  stopManaged,
  waitForOutput,
  waitForTcp,
  writeConductorConfig,
  type ConductorPaths,
  type ManagedProcess,
} from "./dev-runtime.ts";
import {
  APP_ID,
  ROLE_NAME,
  SHARING_ROLE_NAME,
  ensureAppInterface,
  grantSigningCapability,
  issueSingleUseToken,
  provisionedCellId,
  type ZomeFunctionList,
} from "./session.ts";
import { resolveToolchain } from "./tools.ts";

export { ADMIN_ORIGIN, APP_ID, ROLE_NAME, SHARING_ROLE_NAME, LOOPBACK };

/** libsodium key pair type, as used by @holochain/client signing credentials. */
export type KeyPair = SigningCredentials["keyPair"];

export const TRAILMESH_ROOT = path.resolve(import.meta.dirname, "..", "..");
export const DEFAULT_HAPP_PATH = path.join(TRAILMESH_ROOT, "workdir", "trailmesh.happ");
const CONDUCTOR_READY = "Conductor ready.";
const LABEL_RE = /^[a-z][a-z0-9_-]{0,15}$/;

export interface DevNetworkOptions {
  /** Agent labels, e.g. ["alice", "bob", "charlie"]; lowercase, ≤ 16 chars, unique. */
  agents: string[];
  /** Path to the packed hApp (default workdir/trailmesh.happ). */
  happPath?: string;
  /** Shared network seed (default: random per run, so every run is an isolated network). */
  networkSeed?: string;
  /** Run directory (default `<trailmesh>/.dev/r/<8 hex>`); must keep socket paths short. */
  runDir?: string;
  /** Per-conductor startup timeout (default 120 s). */
  readyTimeoutMs?: number;
}

export interface AgentHandle {
  readonly label: string;
  readonly adminPort: number;
  /** Current admin websocket (replaced after restart/reconnect; null while stopped). */
  readonly adminWs: AdminWebsocket;
  readonly cellId: CellId;
  /** Cell of the `sharing` role (same agent key, separate network). */
  readonly sharingCellId: CellId;
  readonly agentPubKey: AgentPubKey;
  /** `encodeHashToBase64(agentPubKey)` */
  readonly agentPubKeyB64: string;
  readonly dataDir: string;
  readonly logFile: string;
  readonly pid: number | undefined;
  readonly running: boolean;
  /** Stop this agent's conductor process (data dir is kept). */
  stop(): Promise<void>;
  /** Start it again with the same data dir and keystore (no-op stop first if running). */
  restart(): Promise<void>;
}

export interface DevNetwork {
  readonly runId: string;
  readonly runDir: string;
  readonly networkSeed: string;
  /** u-prefixed base64 DNA hash shared by every agent. */
  readonly dnaHashB64: string;
  readonly bootstrapUrl: string;
  /** True when the dev-only IPv4 fallback shim was applied (host without IPv6). */
  readonly ipv6Shim: boolean;
  readonly agents: readonly AgentHandle[];
  agent(label: string): AgentHandle;
  disconnect(label: string): Promise<void>;
  reconnect(label: string): Promise<void>;
  /** Stop every conductor and the bootstrap server. Idempotent. */
  stop(): Promise<void>;
}

async function connectAdmin(port: number): Promise<AdminWebsocket> {
  return AdminWebsocket.connect({
    url: new URL(`ws://${LOOPBACK}:${port}`),
    wsClientOptions: { origin: ADMIN_ORIGIN },
    defaultTimeout: 60_000,
  });
}

async function closeAdmin(ws: AdminWebsocket | null): Promise<void> {
  if (ws === null) return;
  try {
    await ws.client.close();
  } catch {
    // already closed
  }
}

class AgentNode implements AgentHandle {
  proc: ManagedProcess | null = null;
  ws: AdminWebsocket | null = null;
  cell: CellId | null = null;
  sharingCell: CellId | null = null;
  key: AgentPubKey | null = null;
  /** Outstanding session grants issued by openAppSession and their cell (revoked on network stop). */
  readonly grants = new Map<string, CellId>();
  readonly #passphrase = newPassphrase();

  constructor(
    readonly label: string,
    readonly adminPort: number,
    readonly paths: ConductorPaths,
    private readonly holochainBin: string,
    private readonly readyTimeoutMs: number,
    private readonly env: Record<string, string> | undefined,
  ) {}

  get adminWs(): AdminWebsocket {
    if (this.ws === null) throw new Error(`agent ${this.label} is not running`);
    return this.ws;
  }
  get cellId(): CellId {
    if (this.cell === null) throw new Error(`agent ${this.label} has no cell yet`);
    return this.cell;
  }
  get sharingCellId(): CellId {
    if (this.sharingCell === null) throw new Error(`agent ${this.label} has no sharing cell yet`);
    return this.sharingCell;
  }
  get agentPubKey(): AgentPubKey {
    if (this.key === null) throw new Error(`agent ${this.label} has no agent key yet`);
    return this.key;
  }
  get agentPubKeyB64(): string {
    return encodeHashToBase64(this.agentPubKey);
  }
  get dataDir(): string {
    return this.paths.root;
  }
  get logFile(): string {
    return this.paths.logFile;
  }
  get pid(): number | undefined {
    return this.proc?.child.pid;
  }
  get running(): boolean {
    return this.proc !== null && isRunning(this.proc);
  }

  async start(): Promise<void> {
    if (this.running) return;
    const proc = startConductor(this.holochainBin, this.paths, this.#passphrase, `holochain[${this.label}]`, this.env);
    this.proc = proc;
    await waitForOutput(proc, CONDUCTOR_READY, this.readyTimeoutMs);
    await waitForTcp(this.adminPort, 20_000);
    this.ws = await connectAdmin(this.adminPort);
  }

  async stop(): Promise<void> {
    await closeAdmin(this.ws);
    this.ws = null;
    if (this.proc !== null) await stopManaged(this.proc);
  }

  async revokeAllGrants(): Promise<void> {
    if (!this.running || this.ws === null) return;
    for (const [b64, cellId] of [...this.grants]) {
      try {
        await this.ws.revokeZomeCallCapability({ action_hash: decodeHashFromBase64(b64), cell_id: cellId });
      } catch {
        // conductor stopping; nothing else to do
      }
      this.grants.delete(b64);
    }
  }

  async restart(): Promise<void> {
    await this.stop();
    await this.start();
  }
}

/** Start the bootstrap/relay server and one conductor per agent; install + enable the hApp. */
export async function startDevNetwork(opts: DevNetworkOptions): Promise<DevNetwork> {
  const labels = opts.agents;
  if (labels.length === 0) throw new Error("startDevNetwork: at least one agent is required");
  if (new Set(labels).size !== labels.length) throw new Error("startDevNetwork: agent labels must be unique");
  for (const l of labels) if (!LABEL_RE.test(l)) throw new Error(`startDevNetwork: invalid agent label "${l}"`);
  const happPath = path.resolve(opts.happPath ?? DEFAULT_HAPP_PATH);
  if (!existsSync(happPath)) throw new Error(`hApp bundle not found: ${happPath} (run npm run holochain:build && npm run holochain:pack)`);

  const tools = resolveToolchain();
  const runId = shortId();
  const runDir = path.resolve(opts.runDir ?? path.join(TRAILMESH_ROOT, ".dev", "r", runId));
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  const networkSeed = opts.networkSeed ?? `trailmesh-dev-${randomBytes(16).toString("hex")}`;
  const readyTimeoutMs = opts.readyTimeoutMs ?? 120_000;

  const nodes: AgentNode[] = [];
  let bootstrap: ManagedProcess | null = null;
  let stopped = false;

  const stopAll = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    // Revoke outstanding session grants first (security finding L3), then stop processes.
    await Promise.allSettled(nodes.map((n) => n.revokeAllGrants()));
    await Promise.allSettled(nodes.map((n) => n.stop()));
    if (bootstrap !== null) await stopManaged(bootstrap);
  };

  try {
    // Shared across runs (it is a build artefact, not run state).
    const env = await conductorEnv(path.join(TRAILMESH_ROOT, ".dev", "shim"));
    const bootstrapPort = await freePort();
    const quicPort = await freePort();
    bootstrap = startBootstrap(tools.bootstrap.path, runDir, bootstrapPort, quicPort);
    await waitForTcp(bootstrapPort, 20_000);
    const bootstrapUrl = `http://${LOOPBACK}:${bootstrapPort}`;

    for (const label of labels) {
      const adminPort = await freePort();
      const paths = writeConductorConfig({
        dir: path.join(runDir, label),
        adminPort,
        adminOrigin: ADMIN_ORIGIN,
        bootstrapUrl,
        relayUrl: bootstrapUrl,
      });
      nodes.push(new AgentNode(label, adminPort, paths, tools.holochain.path, readyTimeoutMs, env));
    }
    // Start conductors in parallel (each is an independent process), then install.
    await Promise.all(nodes.map((n) => n.start()));
    await Promise.all(
      nodes.map(async (n) => {
        const admin = n.adminWs;
        const agentKey = await admin.generateAgentPubKey();
        const info = await admin.installApp({
          source: { type: "path", value: happPath },
          agent_key: agentKey,
          installed_app_id: APP_ID,
          network_seed: networkSeed,
        });
        await admin.enableApp({ installed_app_id: APP_ID });
        n.key = agentKey;
        n.cell = provisionedCellId(info, ROLE_NAME);
        n.sharingCell = provisionedCellId(info, SHARING_ROLE_NAME);
      }),
    );

    const dnaHashes = new Set(nodes.map((n) => encodeHashToBase64(n.cellId[0])));
    if (dnaHashes.size !== 1) throw new Error(`agents installed different DNA hashes: ${[...dnaHashes].join(", ")}`);
    const agentKeys = new Set(nodes.map((n) => n.agentPubKeyB64));
    if (agentKeys.size !== nodes.length) throw new Error("agents unexpectedly share an agent key");
    const dnaHashB64 = [...dnaHashes][0] ?? "";

    const byLabel = (label: string): AgentNode => {
      const n = nodes.find((x) => x.label === label);
      if (!n) throw new Error(`unknown agent "${label}"`);
      return n;
    };
    return {
      runId,
      runDir,
      networkSeed,
      dnaHashB64,
      bootstrapUrl,
      ipv6Shim: env !== undefined,
      agents: nodes,
      agent: byLabel,
      disconnect: (label) => byLabel(label).stop(),
      reconnect: (label) => byLabel(label).start(),
      stop: stopAll,
    };
  } catch (e) {
    await stopAll();
    throw e;
  }
}

export interface AppSessionOptions {
  /**
   * Origin the app interface accepts. Node clients pass the same string as
   * `wsClientOptions.origin`; it must be a single explicit origin (no `*`, no lists).
   */
  origin: string;
  /** Exactly the functions the session may call, e.g. UI_CALLABLE_FUNCTIONS. */
  functions: ZomeFunctionList;
  /** Which cell the session is for (default the trailmesh role). */
  role?: typeof ROLE_NAME | typeof SHARING_ROLE_NAME;
  /** App token lifetime (default 30 s; the token is single-use). */
  tokenExpirySeconds?: number;
}

export interface AppSession {
  /** `ws://127.0.0.1:<port>` of the origin-restricted app interface. */
  appWsUrl: string;
  appPort: number;
  /** Single-use app authentication token (pass to AppWebsocket.connect). */
  token: number[];
  cellId: CellId;
  capSecret: CapSecret;
  keyPair: KeyPair;
  signingKey: AgentPubKey;
  /** Action hash of the CapGrant (for revokeZomeCallCapability). */
  grantActionHash: Uint8Array;
  /** Revoke the capability grant through the agent's admin websocket. */
  revoke(): Promise<void>;
}

/**
 * Open an app session for a Node client: attach (or reuse) an app interface restricted to
 * `origin`, grant an `assigned` signing capability for exactly `functions` to a freshly
 * generated signing key, and issue a single-use short-lived token.
 * The returned secrets (token, capSecret, keyPair) must never be logged.
 */
export async function openAppSession(handle: AgentHandle, opts: AppSessionOptions): Promise<AppSession> {
  const admin = handle.adminWs;
  const appPort = await ensureAppInterface(admin, opts.origin, APP_ID);
  const cellId = opts.role === SHARING_ROLE_NAME ? handle.sharingCellId : handle.cellId;
  const [keyPair, signingKey] = await generateSigningKeyPair();
  const { capSecret, grantActionHash } = await grantSigningCapability(admin, cellId, signingKey, opts.functions);
  const token = await issueSingleUseToken(admin, APP_ID, opts.tokenExpirySeconds);
  const grantB64 = encodeHashToBase64(grantActionHash);
  const tracked = handle instanceof AgentNode ? handle.grants : null;
  tracked?.set(grantB64, cellId);
  return {
    appWsUrl: `ws://${LOOPBACK}:${appPort}`,
    appPort,
    token,
    cellId,
    capSecret,
    keyPair,
    signingKey,
    grantActionHash,
    revoke: async () => {
      await handle.adminWs.revokeZomeCallCapability({ action_hash: grantActionHash, cell_id: cellId });
      tracked?.delete(grantB64);
    },
  };
}
