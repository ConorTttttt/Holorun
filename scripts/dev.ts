/**
 * `npm run holochain:dev` — local multi-agent TrailMesh development network + UI.
 *
 *   tsx scripts/dev.ts [--agents alice,bob,charlie] [--no-ui] [--port 3000] [--rebuild]
 *
 * 1. Builds and packs the hApp if `workdir/trailmesh.happ` is missing (or `--rebuild`).
 * 2. Starts a project-owned bootstrap/relay on 127.0.0.1 and one conductor per agent
 *    (scripts/lib/network.ts), all on one random network seed.
 * 3. Writes `.dev/runtime.json` (mode 0600): labels, admin ports, agent keys, DNA hash,
 *    app origin. Never passphrases, tokens or cap secrets.
 * 4. Unless `--no-ui`: starts Vite on 127.0.0.1 with the dev-session plugin
 *    (scripts/vite-plugin-trailmesh-session.ts), which hands browser tabs an
 *    origin-restricted app session for a chosen agent.
 * Ctrl+C stops everything this script started and removes `.dev/runtime.json`.
 */
import { HolochainError } from "@holochain/client";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { UI_CALLABLE_FUNCTIONS } from "../src/holochain/contract.ts";
import { LOOPBACK, freePort, onShutdown, portIsFree } from "./lib/dev-runtime.ts";
import { ADMIN_ORIGIN, APP_ID, DEFAULT_HAPP_PATH, ROLE_NAME, TRAILMESH_ROOT, startDevNetwork, type DevNetwork } from "./lib/network.ts";
import { parseRustCallableFunctions, sameFunctionList } from "./lib/callable.ts";
import { DEFAULT_RUNTIME_FILE, type RuntimeFile } from "./lib/runtime-file.ts";

const { values } = parseArgs({
  options: {
    agents: { type: "string", default: "alice,bob,charlie" },
    "no-ui": { type: "boolean", default: false },
    port: { type: "string" },
    rebuild: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
  strict: true,
});

if (values.help) {
  console.log("usage: tsx scripts/dev.ts [--agents alice,bob,charlie] [--no-ui] [--port 3000] [--rebuild]");
  process.exit(0);
}

function run(cmd: string, args: string[]): void {
  const r = spawnSync(cmd, args, { cwd: TRAILMESH_ROOT, stdio: "inherit" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (exit ${String(r.status)})`);
}

function checkCallableList(): void {
  const rustFile = path.join(TRAILMESH_ROOT, "crates", "trailmesh_api", "src", "lib.rs");
  const rust = parseRustCallableFunctions(readFileSync(rustFile, "utf8"));
  if (!sameFunctionList(rust, UI_CALLABLE_FUNCTIONS)) {
    console.warn(
      "WARNING: src/holochain/contract.ts UI_CALLABLE_FUNCTIONS differs from trailmesh_api::UI_CALLABLE_FUNCTIONS; " +
        "the session plugin grants the TypeScript list. Ask the lead to reconcile them.",
    );
  }
}

async function main(): Promise<void> {
  const agents = values.agents.split(",").map((s) => s.trim()).filter((s) => s.length > 0);
  const noUi = values["no-ui"];
  const runtimeFile = process.env.TRAILMESH_RUNTIME_FILE ? path.resolve(process.env.TRAILMESH_RUNTIME_FILE) : DEFAULT_RUNTIME_FILE;

  if (values.rebuild || !existsSync(DEFAULT_HAPP_PATH)) {
    console.log("dev: building zomes and packing the hApp ...");
    run("bash", ["scripts/build-zomes.sh"]);
    run("bash", ["scripts/pack.sh"]);
  }
  checkCallableList();

  console.log(`dev: starting bootstrap/relay + ${agents.length} conductor(s): ${agents.join(", ")} ...`);
  const t0 = Date.now();
  const net: DevNetwork = await startDevNetwork({ agents, happPath: DEFAULT_HAPP_PATH });

  let uiPort: number | null = null;
  if (!noUi) {
    const wanted = values.port !== undefined ? Number(values.port) : 3000;
    if (!Number.isInteger(wanted) || wanted < 1 || wanted > 65535) throw new Error(`invalid --port ${values.port ?? ""}`);
    uiPort = (await portIsFree(wanted)) ? wanted : await freePort();
  }
  const appOrigin = uiPort === null ? null : `http://${LOOPBACK}:${uiPort}`;

  const runtime: RuntimeFile = {
    version: 1,
    pid: process.pid,
    runId: net.runId,
    runDir: path.relative(TRAILMESH_ROOT, net.runDir),
    installedAppId: APP_ID,
    roleName: ROLE_NAME,
    dnaHash: net.dnaHashB64,
    networkSeed: net.networkSeed,
    bootstrapUrl: net.bootstrapUrl,
    adminOrigin: ADMIN_ORIGIN,
    appOrigin,
    agents: net.agents.map((a) => ({ label: a.label, adminPort: a.adminPort, agentPubKey: a.agentPubKeyB64 })),
  };
  mkdirSync(path.dirname(runtimeFile), { recursive: true, mode: 0o700 });
  writeFileSync(runtimeFile, JSON.stringify(runtime, null, 2) + "\n", { mode: 0o600 });
  process.on("exit", () => {
    try {
      unlinkSync(runtimeFile);
    } catch {
      // already removed
    }
  });

  console.log(`dev: network ready in ${((Date.now() - t0) / 1000).toFixed(1)} s (run ${net.runId}, data in ${runtime.runDir})`);
  console.log(`dev: DNA hash ${net.dnaHashB64} (shared by all agents; network seed is per run)`);
  console.log(`dev: bootstrap/relay ${net.bootstrapUrl} (project-owned, loopback only)`);
  if (net.ipv6Shim) console.log("dev: host has no IPv6: conductors run with the dev-only IPv4 fallback shim (docs/DEVELOPMENT_SETUP.md)");
  for (const a of net.agents) {
    console.log(`dev:   ${a.label.padEnd(8)} agent ${a.agentPubKeyB64}  admin ${LOOPBACK}:${a.adminPort} (Node tooling only)`);
  }
  console.log(`dev: runtime file ${path.relative(TRAILMESH_ROOT, runtimeFile)} (0600, no secrets)`);

  let closeUi: (() => Promise<void>) | null = null;
  if (uiPort !== null) {
    process.env.TRAILMESH_RUNTIME_FILE = runtimeFile;
    const { createServer } = await import("vite");
    const server = await createServer({
      root: TRAILMESH_ROOT,
      configFile: path.join(TRAILMESH_ROOT, "vite.config.ts"),
      server: { host: LOOPBACK, port: uiPort, strictPort: true },
    });
    await server.listen();
    closeUi = () => server.close();
    console.log(`dev: UI http://${LOOPBACK}:${uiPort}/  (use 127.0.0.1 or localhost; agents: ${agents.join(", ")})`);
  } else {
    console.log("dev: --no-ui: network only");
  }
  console.log("dev: press Ctrl+C to stop everything");

  // Graceful shutdown on SIGINT/SIGTERM (dev-runtime then SIGTERMs any remaining child and
  // exits; a second Ctrl+C skips the wait).
  onShutdown(async () => {
    console.log("dev: stopping ...");
    if (closeUi) await closeUi();
    await net.stop();
    console.log("dev: stopped");
  });
  // Keep the event loop alive until a signal arrives.
  setInterval(() => undefined, 1 << 30);
}

main().catch((e: unknown) => {
  // Never print raw conductor errors (they can contain capability secrets): only their class.
  const msg = e instanceof HolochainError ? `conductor error (${e.name})` : e instanceof Error ? e.message : String(e);
  console.error("dev: failed:", msg);
  process.exit(1);
});
