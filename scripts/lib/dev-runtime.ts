/**
 * Low-level, development-only process helpers for TrailMesh: start and stop project-owned
 * Holochain processes on loopback with isolated data directories under `.dev/`.
 *
 * Most callers want the higher-level API in `./network.ts` (`startDevNetwork`).
 *
 * Guarantees:
 * - Only processes spawned through `spawnManaged` are ever signalled (never foreign PIDs).
 * - Every managed child is terminated on process `exit`, `SIGINT` and `SIGTERM`.
 * - Child stdout/stderr go to per-process log files, never to our console.
 * - Keystore passphrases are passed on stdin only and never logged or written to disk.
 *
 * SECURITY: development use only. This is not a production desktop security architecture.
 * Adapted from the OpenWeb Studio dev runtime proven against a real holochain 0.7.1 conductor.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createServer, connect as tcpConnect } from "node:net";
import path from "node:path";

export const LOOPBACK = "127.0.0.1";
/** Linux sockaddr_un.sun_path is 108 bytes including the terminating NUL. */
export const MAX_UNIX_SOCKET_PATH = 107;
/** Non-browser Origin required by every dev admin interface (browsers cannot send it). */
export const ADMIN_ORIGIN = "trailmesh-dev-launcher";

/** Short random id for run directories (keeps Unix socket paths short). */
export function shortId(): string {
  return randomBytes(4).toString("hex");
}

/** Ask the OS for a currently free TCP port on loopback. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, LOOPBACK, () => {
      const addr = srv.address();
      if (addr === null || typeof addr === "string") {
        srv.close();
        reject(new Error("could not allocate a port"));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

/** True when `port` can currently be bound on loopback. */
export function portIsFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = createServer();
    srv.unref();
    srv.once("error", () => resolve(false));
    srv.listen(port, LOOPBACK, () => srv.close(() => resolve(true)));
  });
}

export async function waitForTcp(port: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const ok = await new Promise<boolean>((resolve) => {
      const sock = tcpConnect({ host: LOOPBACK, port }, () => {
        sock.destroy();
        resolve(true);
      });
      sock.on("error", () => resolve(false));
    });
    if (ok) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${LOOPBACK}:${port}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

export interface ManagedProcess {
  name: string;
  child: ChildProcess;
  logFile: string;
}

const managed = new Set<ManagedProcess>();
let handlersInstalled = false;

/** Synchronously SIGTERM every still-running process started through spawnManaged. */
export function killAll(): void {
  for (const p of managed) {
    if (p.child.exitCode === null && p.child.signalCode === null) p.child.kill("SIGTERM");
  }
}

type ShutdownHook = () => Promise<void>;
const shutdownHooks: ShutdownHook[] = [];
let signalled = false;

/**
 * Register async cleanup to run (in reverse registration order, bounded to 20 s in total)
 * when SIGINT/SIGTERM arrives, before every remaining managed child is SIGTERMed and the
 * process exits. Returns an unregister function.
 */
export function onShutdown(hook: ShutdownHook): () => void {
  installExitHandlers();
  shutdownHooks.push(hook);
  return () => {
    const i = shutdownHooks.indexOf(hook);
    if (i >= 0) shutdownHooks.splice(i, 1);
  };
}

async function runShutdown(code: number): Promise<void> {
  if (signalled) return;
  signalled = true;
  const hooks = [...shutdownHooks].reverse();
  const all = (async () => {
    for (const h of hooks) {
      try {
        await h();
      } catch {
        // keep going: the remaining hooks and killAll still run
      }
    }
  })();
  await Promise.race([all, new Promise((r) => setTimeout(r, 20_000).unref())]);
  killAll();
  process.exit(code);
}

function installExitHandlers(): void {
  if (handlersInstalled) return;
  handlersInstalled = true;
  process.on("exit", killAll);
  for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
    process.on(sig, () => {
      if (signalled) {
        // Second signal: stop waiting for hooks.
        killAll();
        process.exit(code);
      }
      void runShutdown(code);
    });
  }
}

/** Spawn a process we own; stdout/stderr go to a log file, never to our console. */
export function spawnManaged(
  name: string,
  cmd: string,
  args: string[],
  logFile: string,
  stdinText?: string,
  extraEnv?: Record<string, string>,
): ManagedProcess {
  installExitHandlers();
  mkdirSync(path.dirname(logFile), { recursive: true });
  const env = extraEnv ? { ...process.env, ...extraEnv } : process.env;
  const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"], detached: false, env });
  const log = createWriteStream(logFile, { flags: "a", mode: 0o600 });
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  child.stdin?.on("error", () => undefined);
  if (stdinText !== undefined) child.stdin?.end(stdinText);
  else child.stdin?.end();
  const mp: ManagedProcess = { name, child, logFile };
  managed.add(mp);
  child.on("exit", () => managed.delete(mp));
  return mp;
}

export function isRunning(p: ManagedProcess): boolean {
  return p.child.exitCode === null && p.child.signalCode === null;
}

/** SIGTERM, then SIGKILL after `timeoutMs`. Resolves with the exit code (null = signal). */
export async function stopManaged(p: ManagedProcess, timeoutMs = 15_000): Promise<number | null> {
  if (!isRunning(p)) return p.child.exitCode;
  const exited = new Promise<number | null>((resolve) => p.child.once("exit", (code) => resolve(code)));
  p.child.kill("SIGTERM");
  const timer = setTimeout(() => p.child.kill("SIGKILL"), timeoutMs);
  const code = await exited;
  clearTimeout(timer);
  return code;
}

/** Resolve once `needle` appears in the process's stdout or stderr. */
export function waitForOutput(p: ManagedProcess, needle: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let buf = "";
    const onData = (chunk: Buffer): void => {
      buf += chunk.toString("utf8");
      if (buf.includes(needle)) {
        cleanup();
        resolve();
      } else if (buf.length > 65_536) {
        buf = buf.slice(-4096);
      }
    };
    const onExit = (code: number | null): void => {
      cleanup();
      reject(new Error(`${p.name} exited (code ${String(code)}) before "${needle}"; see ${p.logFile}`));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timed out waiting for "${needle}" from ${p.name}; see ${p.logFile}`));
    }, timeoutMs);
    const cleanup = (): void => {
      clearTimeout(timer);
      p.child.stdout?.off("data", onData);
      p.child.stderr?.off("data", onData);
      p.child.off("exit", onExit);
    };
    p.child.stdout?.on("data", onData);
    p.child.stderr?.on("data", onData);
    p.child.once("exit", onExit);
  });
}

export function isLoopbackUrl(u: string): boolean {
  const host = new URL(u).hostname;
  return host === LOOPBACK || host === "localhost" || host === "[::1]";
}

export interface ConductorPaths {
  root: string;
  configPath: string;
  logFile: string;
}

export interface ConductorConfigInput {
  dir: string;
  adminPort: number;
  /** Only websocket clients presenting exactly this Origin may use the admin API. */
  adminOrigin: string;
  /** Project-owned, loopback-only bootstrap + relay server. */
  bootstrapUrl: string;
  relayUrl: string;
}

/**
 * Write a conductor config whose every endpoint is loopback / project-owned.
 * `hc sandbox generate` is never used: it writes public bootstrap and relay URLs.
 * JSON is valid YAML, which avoids hand-quoting paths that contain spaces.
 * Format verified against `holochain --config-schema` (0.7.2).
 */
export function writeConductorConfig(input: ConductorConfigInput): ConductorPaths {
  for (const u of [input.bootstrapUrl, input.relayUrl]) {
    if (!isLoopbackUrl(u)) throw new Error("dev runtime only supports loopback bootstrap/relay URLs");
  }
  const root = path.resolve(input.dir);
  // Lair listens on a Unix socket under <lair_root>. Linux limits socket paths to 107
  // bytes; fail early with a clear message instead of a conductor crash.
  const socketPath = path.join(root, "ks", "socket");
  if (Buffer.byteLength(socketPath) > MAX_UNIX_SOCKET_PATH) {
    throw new Error(
      `keystore socket path is ${Buffer.byteLength(socketPath)} bytes (max ${MAX_UNIX_SOCKET_PATH}); ` +
        "use a shorter run directory (runDir) or a shorter checkout path",
    );
  }
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const config = {
    tracing_override: null,
    wasm_backend: null,
    data_root_path: root,
    keystore: { type: "lair_server_in_proc", lair_root: path.join(root, "ks") },
    admin_interfaces: [
      {
        driver: {
          type: "websocket",
          port: input.adminPort,
          // null = bind to localhost only. Never set a non-loopback address.
          danger_bind_addr: null,
          allowed_origins: input.adminOrigin,
        },
      },
    ],
    network: {
      base64_auth_material_bootstrap: null,
      base64_auth_material_relay: null,
      bootstrap_url: input.bootstrapUrl,
      relay_url: input.relayUrl,
      request_timeout_s: 60,
      target_arc_factor: 1,
      report: "none",
      // Plaintext relay is allowed ONLY because the relay is a project-owned process bound
      // to 127.0.0.1. relay_url must always be set: without it iroh falls back to public
      // n0 relays.
      advanced: { irohTransport: { relayAllowPlainText: true } },
    },
    db_sync_level: "Normal",
    tuning_params: null,
    tracing_scope: null,
  };
  const configPath = path.join(root, "conductor-config.yaml");
  writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  return { root, configPath, logFile: path.join(root, "conductor.log") };
}

/** A random per-run keystore passphrase. Held in memory only; never logged. */
export function newPassphrase(): string {
  return randomBytes(32).toString("base64url");
}

/** True when this host cannot create IPv6 sockets at all (kernel without IPv6). */
export function ipv6Unsupported(): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = createServer();
    srv.unref();
    srv.once("error", (e: NodeJS.ErrnoException) => resolve(e.code === "EAFNOSUPPORT"));
    srv.listen(0, "::1", () => srv.close(() => resolve(false)));
  });
}

const SHIM_SRC = path.join(import.meta.dirname, "native", "no-ipv6-fallback.c");

/**
 * Environment for the holochain process. On hosts without IPv6 (see
 * scripts/lib/native/no-ipv6-fallback.c) this compiles (once, into `<shimDir>`) and
 * LD_PRELOADs a dev-only shim so holochain 0.7.2 uses its own IPv4-only fallback.
 * Disable with TRAILMESH_IPV6_SHIM=off.
 */
export async function conductorEnv(shimDir: string): Promise<Record<string, string> | undefined> {
  if (process.env.TRAILMESH_IPV6_SHIM === "off" || process.platform !== "linux") return undefined;
  if (!(await ipv6Unsupported())) return undefined;
  const out = path.join(shimDir, "no-ipv6-fallback.so");
  if (!existsSync(out) || statSync(out).mtimeMs < statSync(SHIM_SRC).mtimeMs) {
    mkdirSync(shimDir, { recursive: true, mode: 0o700 });
    const tmp = `${out}.${process.pid}.tmp`;
    const cc = process.env.CC ?? "cc";
    try {
      execFileSync(cc, ["-shared", "-fPIC", "-O2", "-o", tmp, SHIM_SRC, "-ldl"], { stdio: ["ignore", "ignore", "pipe"] });
    } catch {
      throw new Error(
        "this host has no IPv6 support and holochain 0.7.2 cannot bind its interfaces without it; " +
          `compiling the dev-only fallback shim with "${cc}" failed (install a C compiler or set CC)`,
      );
    }
    renameSync(tmp, out);
  }
  const prior = process.env.LD_PRELOAD;
  return { LD_PRELOAD: prior ? `${out}:${prior}` : out };
}

export function startConductor(
  holochainBin: string,
  paths: ConductorPaths,
  passphrase: string,
  name = "holochain",
  env?: Record<string, string>,
): ManagedProcess {
  return spawnManaged(name, holochainBin, ["--piped", "-c", paths.configPath], paths.logFile, passphrase + "\n", env);
}

/** kitsune2 bootstrap server with its embedded iroh relay, bound to loopback only. */
export function startBootstrap(bootstrapBin: string, dir: string, port: number, quicPort: number): ManagedProcess {
  return spawnManaged(
    "kitsune2-bootstrap-srv",
    bootstrapBin,
    ["--listen", `${LOOPBACK}:${port}`, "--quic-bind-addr", `${LOOPBACK}:${quicPort}`],
    path.join(dir, "bootstrap.log"),
  );
}
