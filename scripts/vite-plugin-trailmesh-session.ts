/**
 * Vite dev-server plugin: TrailMesh dev session broker (development only; `serve` only).
 *
 * Lets a browser tab on the dev UI obtain an app session for one of the local dev agents
 * started by `npm run holochain:dev`, WITHOUT the browser ever reaching a conductor admin
 * interface.
 *
 * Protocol (implemented on the browser side by src/holochain/, Agent 5):
 *
 *   GET  /__trailmesh/agents   -> 200 { "agents": ["alice", "bob", "charlie"] }
 *   POST /__trailmesh/session
 *        headers: Content-Type: application/json, X-TrailMesh-Session: 1
 *        body:    { "agent": "alice", "signingKey": "<std base64 of the 39-byte signing
 *                   AgentPubKey from generateSigningKeyPair()>" }
 *     -> 200 { appWebsocketUrl, token: number[], capSecret: "<std base64>",
 *              cellId: [dnaHashB64, agentPubKeyB64],
 *              sharing: { capSecret: "<std base64>", cellId: [dnaHashB64, agentPubKeyB64] },
 *              installedAppId: "trailmesh",
 *              roleName: "trailmesh", agentLabel, agentPubKey, dnaHash }
 *   Errors: { "error": "<CODE>" } with 4xx/5xx. Codes: FORBIDDEN_REMOTE, BAD_HOST,
 *   BAD_ORIGIN, MISSING_SESSION_HEADER, BAD_CONTENT_TYPE, BODY_TOO_LARGE, BAD_JSON,
 *   UNKNOWN_AGENT, BAD_SIGNING_KEY, RATE_LIMITED, NETWORK_NOT_RUNNING, CONDUCTOR_UNAVAILABLE,
 *   METHOD_NOT_ALLOWED. Responses never contain conductor error text.
 *
 * What the broker does for a valid POST, via that agent's loopback admin websocket:
 * attach (once per origin, then reuse) an app interface with `allowed_origins` = the exact
 * dev-server origin of the request; grant an `assigned` capability
 * `{ secret: randomCapSecret(), assignees: [signingKey] }` for exactly
 * `UI_CALLABLE_FUNCTIONS` (src/holochain/contract.ts) on the trailmesh cell, and a second one
 * with its own secret for exactly `SHARING_CALLABLE_FUNCTIONS` on the sharing cell; issue a single-use app token that
 * expires after 30 s. Grant lifecycle (security finding L3): at most ONE live session (one grant per cell)
 * per agent label: when a new session is issued for an agent, the previous grants for that
 * agent are revoked (`revokeZomeCallCapability`) after the new one exists, so an older tab
 * acting as the same agent loses access. All outstanding grants are revoked when the dev
 * server closes (Vite awaits `buildEnd` on `server.close()`).
 *
 * Trust assumptions (dev only):
 * - The developer's machine and user account are trusted. Any local process running as the
 *   same user could talk to the admin ports directly anyway (they are loopback-only and
 *   only require the non-browser Origin string `trailmesh-dev-launcher`).
 * - Admin ports are never sent to the browser; browsers cannot send the admin Origin, so a
 *   web page cannot drive an admin interface even if it guesses the port.
 * - The broker only answers loopback peers, requires `Host` to be this dev server's
 *   loopback host:port (DNS-rebinding defence) and `Origin` to equal the dev-server origin
 *   (cross-site defence; POST additionally requires the custom header, which a cross-site
 *   page cannot send without a CORS preflight this endpoint never approves). Browsers omit
 *   `Origin` on same-origin GET requests, so GET /__trailmesh/agents checks `Origin` only
 *   when present; it returns labels only.
 * - The capability secret is handed to the page: any script running in the dev UI origin can
 *   act as the selected agent for the listed functions. That is the intended dev trade-off;
 *   a packaged app would keep credentials in a native shell (docs/DEVELOPMENT_SETUP.md).
 * - Agent selection is a dev convenience, not authentication.
 */
import {
  AdminWebsocket,
  HolochainError,
  decodeHashFromBase64,
  encodeHashToBase64,
  type CellId,
} from "@holochain/client";
import { existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin, ViteDevServer } from "vite";
import { SHARING_CALLABLE_FUNCTIONS, UI_CALLABLE_FUNCTIONS } from "../src/holochain/contract.ts";
import { LOOPBACK } from "./lib/dev-runtime.ts";
import { readRuntimeFile, runtimeOwnerAlive, type RuntimeFile } from "./lib/runtime-file.ts";
import {
  SHARING_ROLE_NAME,
  TOKEN_EXPIRY_SECONDS,
  ensureAppInterface,
  findCellId,
  grantSigningCapability,
  isAgentPubKey,
  issueSingleUseToken,
} from "./lib/session.ts";

export const SESSION_PATH = "/__trailmesh/session";
export const AGENTS_PATH = "/__trailmesh/agents";
export const SESSION_HEADER = "x-trailmesh-session";
const MAX_BODY_BYTES = 2048;
/** Session issuance: at most RATE_MAX requests per RATE_WINDOW_MS (all agents together). */
const RATE_MAX = 20;
const RATE_WINDOW_MS = 60_000;
const STD_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

type ErrorCode =
  | "FORBIDDEN_REMOTE"
  | "BAD_HOST"
  | "BAD_ORIGIN"
  | "MISSING_SESSION_HEADER"
  | "BAD_CONTENT_TYPE"
  | "BODY_TOO_LARGE"
  | "BAD_JSON"
  | "UNKNOWN_AGENT"
  | "BAD_SIGNING_KEY"
  | "RATE_LIMITED"
  | "NETWORK_NOT_RUNNING"
  | "CONDUCTOR_UNAVAILABLE"
  | "METHOD_NOT_ALLOWED";

class BrokerError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
  ) {
    super(code);
  }
}

export interface SessionResponse {
  appWebsocketUrl: string;
  token: number[];
  capSecret: string;
  cellId: [string, string];
  /** Separate capability for the sharing cell (docs/PRIVATE_SHARING.md). */
  sharing: { capSecret: string; cellId: [string, string] };
  installedAppId: string;
  roleName: string;
  agentLabel: string;
  agentPubKey: string;
  dnaHash: string;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(data);
}

function isLoopbackRemote(addr: string | undefined): boolean {
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

/** Allowed Host header values for the port this request arrived on. */
function expectedHosts(req: IncomingMessage): string[] {
  const port = req.socket.localPort;
  if (port === undefined) return [];
  return [`${LOOPBACK}:${port}`, `localhost:${port}`];
}

/** Host/Origin/remote checks shared by both endpoints; returns the dev-server origin. */
function checkCaller(req: IncomingMessage, requireOrigin: boolean): string {
  if (!isLoopbackRemote(req.socket.remoteAddress)) throw new BrokerError(403, "FORBIDDEN_REMOTE");
  const host = req.headers.host ?? "";
  if (!expectedHosts(req).includes(host)) throw new BrokerError(403, "BAD_HOST");
  const devOrigin = `http://${host}`;
  const origin = req.headers.origin;
  if (origin === undefined) {
    if (requireOrigin) throw new BrokerError(403, "BAD_ORIGIN");
    const site = req.headers["sec-fetch-site"];
    if (site !== undefined && site !== "same-origin" && site !== "none") throw new BrokerError(403, "BAD_ORIGIN");
  } else if (origin !== devOrigin) {
    throw new BrokerError(403, "BAD_ORIGIN");
  }
  return devOrigin;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > MAX_BODY_BYTES) throw new BrokerError(413, "BODY_TOO_LARGE");
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function decodeSigningKey(v: unknown): Uint8Array {
  if (typeof v !== "string" || v.length > 64 || !STD_BASE64_RE.test(v)) throw new BrokerError(400, "BAD_SIGNING_KEY");
  const buf = Buffer.from(v, "base64");
  // Reject non-canonical encodings (Buffer's decoder is lenient).
  if (buf.toString("base64") !== v) throw new BrokerError(400, "BAD_SIGNING_KEY");
  const bytes = new Uint8Array(buf);
  if (!isAgentPubKey(bytes)) throw new BrokerError(400, "BAD_SIGNING_KEY");
  return bytes;
}

export interface TrailMeshSessionPluginOptions {
  /** Path of the runtime file written by scripts/dev.ts. */
  runtimeFile: string;
}

export function trailmeshSessionPlugin(opts: TrailMeshSessionPluginOptions): Plugin {
  let devServer: ViteDevServer | null = null;
  const admins = new Map<string, Promise<AdminWebsocket>>();
  const cells = new Map<string, { main: CellId; sharing: CellId }>();
  const appPorts = new Map<string, number>();
  interface LiveGrant { label: string; adminPort: number; rt: RuntimeFile; cellId: CellId; actionHash: Uint8Array }
  /** Live session grants per `${runId}/${label}` (one session, one grant per cell; see header). */
  const grants = new Map<string, LiveGrant[]>();
  let recent: number[] = [];

  const loadRuntime = (): RuntimeFile => {
    if (!existsSync(opts.runtimeFile)) throw new BrokerError(503, "NETWORK_NOT_RUNNING");
    let rt: RuntimeFile;
    try {
      rt = readRuntimeFile(opts.runtimeFile);
    } catch {
      throw new BrokerError(503, "NETWORK_NOT_RUNNING");
    }
    if (!runtimeOwnerAlive(rt)) throw new BrokerError(503, "NETWORK_NOT_RUNNING");
    return rt;
  };

  const adminFor = (rt: RuntimeFile, label: string, port: number): Promise<AdminWebsocket> => {
    const key = `${rt.runId}/${label}/${port}`;
    let p = admins.get(key);
    if (p === undefined) {
      p = AdminWebsocket.connect({
        url: new URL(`ws://${LOOPBACK}:${port}`),
        wsClientOptions: { origin: rt.adminOrigin },
        defaultTimeout: 30_000,
      });
      admins.set(key, p);
      p.catch(() => admins.delete(key));
    }
    return p;
  };

  const forget = (rt: RuntimeFile, label: string, port: number): void => {
    const key = `${rt.runId}/${label}/${port}`;
    const p = admins.get(key);
    admins.delete(key);
    cells.delete(key);
    for (const k of [...appPorts.keys()]) if (k.startsWith(`${key}|`)) appPorts.delete(k);
    p?.then((ws) => ws.client.close()).catch(() => undefined);
  };

  /** Revoke a session grant; failures are ignored (conductor may be stopped) and never logged verbatim. */
  const revokeGrant = async (g: LiveGrant): Promise<boolean> => {
    try {
      const admin = await adminFor(g.rt, g.label, g.adminPort);
      await admin.revokeZomeCallCapability({ action_hash: g.actionHash, cell_id: g.cellId });
      return true;
    } catch {
      return false;
    }
  };

  const issueSession = async (rt: RuntimeFile, label: string, devOrigin: string, signingKey: Uint8Array): Promise<SessionResponse> => {
    const agent = rt.agents.find((a) => a.label === label);
    if (!agent) throw new BrokerError(404, "UNKNOWN_AGENT");
    const key = `${rt.runId}/${label}/${agent.adminPort}`;
    try {
      const admin = await adminFor(rt, label, agent.adminPort);
      let agentCells = cells.get(key);
      if (agentCells === undefined) {
        agentCells = {
          main: await findCellId(admin, rt.installedAppId),
          sharing: await findCellId(admin, rt.installedAppId, SHARING_ROLE_NAME),
        };
        cells.set(key, agentCells);
      }
      const { main: cellId, sharing: sharingCellId } = agentCells;
      const portKey = `${key}|${devOrigin}`;
      let appPort = appPorts.get(portKey);
      if (appPort === undefined) {
        appPort = await ensureAppInterface(admin, devOrigin, rt.installedAppId);
        appPorts.set(portKey, appPort);
      }
      const [main, sharing] = await Promise.all([
        grantSigningCapability(admin, cellId, signingKey, UI_CALLABLE_FUNCTIONS),
        grantSigningCapability(admin, sharingCellId, signingKey, SHARING_CALLABLE_FUNCTIONS),
      ]);
      const grantKey = `${rt.runId}/${label}`;
      const previous = grants.get(grantKey) ?? [];
      const grant = { label, adminPort: agent.adminPort, rt };
      grants.set(grantKey, [
        { ...grant, cellId, actionHash: main.grantActionHash },
        { ...grant, cellId: sharingCellId, actionHash: sharing.grantActionHash },
      ]);
      for (const g of previous) await revokeGrant(g);
      const token = await issueSingleUseToken(admin, rt.installedAppId, TOKEN_EXPIRY_SECONDS);
      const dnaHash = encodeHashToBase64(cellId[0]);
      const agentPubKey = encodeHashToBase64(cellId[1]);
      return {
        appWebsocketUrl: `ws://${LOOPBACK}:${appPort}`,
        token,
        capSecret: Buffer.from(main.capSecret).toString("base64"),
        cellId: [dnaHash, agentPubKey],
        sharing: {
          capSecret: Buffer.from(sharing.capSecret).toString("base64"),
          cellId: [encodeHashToBase64(sharingCellId[0]), encodeHashToBase64(sharingCellId[1])],
        },
        installedAppId: rt.installedAppId,
        roleName: rt.roleName,
        agentLabel: label,
        agentPubKey,
        dnaHash,
      };
    } catch (e) {
      if (e instanceof BrokerError) throw e;
      // Drop cached state (the conductor may have restarted) and never forward the error
      // text: conductor errors can contain capability secrets.
      forget(rt, label, agent.adminPort);
      throw new BrokerError(502, "CONDUCTOR_UNAVAILABLE");
    }
  };

  const rateLimited = (): boolean => {
    const now = Date.now();
    recent = recent.filter((t) => now - t < RATE_WINDOW_MS);
    if (recent.length >= RATE_MAX) return true;
    recent.push(now);
    return false;
  };

  const handle = async (req: IncomingMessage, res: ServerResponse, server: ViteDevServer): Promise<void> => {
    const url = req.url?.split("?")[0];
    try {
      if (url === AGENTS_PATH) {
        if (req.method !== "GET") throw new BrokerError(405, "METHOD_NOT_ALLOWED");
        checkCaller(req, false);
        const rt = loadRuntime();
        sendJson(res, 200, { agents: rt.agents.map((a) => a.label) });
        return;
      }
      // url === SESSION_PATH
      if (req.method !== "POST") throw new BrokerError(405, "METHOD_NOT_ALLOWED");
      const devOrigin = checkCaller(req, true);
      if (req.headers[SESSION_HEADER] !== "1") throw new BrokerError(403, "MISSING_SESSION_HEADER");
      const ct = (req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();
      if (ct !== "application/json") throw new BrokerError(415, "BAD_CONTENT_TYPE");
      if (rateLimited()) throw new BrokerError(429, "RATE_LIMITED");
      const raw = await readBody(req);
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        throw new BrokerError(400, "BAD_JSON");
      }
      if (typeof body !== "object" || body === null) throw new BrokerError(400, "BAD_JSON");
      const { agent, signingKey } = body as { agent?: unknown; signingKey?: unknown };
      const rt = loadRuntime();
      if (typeof agent !== "string" || !rt.agents.some((a) => a.label === agent)) throw new BrokerError(404, "UNKNOWN_AGENT");
      const key = decodeSigningKey(signingKey);
      const session = await issueSession(rt, agent, devOrigin, key);
      // Log the event only: never the token, cap secret or signing key.
      server.config.logger.info(`[trailmesh-session] issued session for ${agent} (${UI_CALLABLE_FUNCTIONS.length + SHARING_CALLABLE_FUNCTIONS.length} functions; previous grant for ${agent} revoked if any)`, { timestamp: true });
      sendJson(res, 200, session);
    } catch (e) {
      if (e instanceof BrokerError) {
        sendJson(res, e.status, { error: e.code });
      } else {
        const kind = e instanceof HolochainError ? "conductor" : "internal";
        server.config.logger.warn(`[trailmesh-session] ${kind} error while issuing a session`);
        sendJson(res, 500, { error: "CONDUCTOR_UNAVAILABLE" });
      }
    }
  };

  return {
    name: "trailmesh-dev-session",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url?.split("?")[0];
        if (url !== SESSION_PATH && url !== AGENTS_PATH) {
          next();
          return;
        }
        void handle(req, res, server);
      });
      server.httpServer?.once("close", () => {
        for (const p of admins.values()) p.then((ws) => ws.client.close()).catch(() => undefined);
        admins.clear();
      });
      devServer = server;
    },
    // Dev server shutdown: revoke every outstanding session grant, then close admin sockets.
    async buildEnd() {
      if (grants.size === 0) return;
      const outstanding = [...grants.values()].flat();
      grants.clear();
      const results = await Promise.all(outstanding.map(revokeGrant));
      const n = results.filter(Boolean).length;
      devServer?.config.logger.info(`[trailmesh-session] revoked ${n}/${outstanding.length} session grant(s) on shutdown`, { timestamp: true });
      for (const p of admins.values()) p.then((ws) => ws.client.close()).catch(() => undefined);
      admins.clear();
    },
  };
}

/** Exposed for tests: decode the cellId strings from a SessionResponse. */
export function decodeSessionCellId(r: SessionResponse): CellId {
  return [decodeHashFromBase64(r.cellId[0]), decodeHashFromBase64(r.cellId[1])];
}
