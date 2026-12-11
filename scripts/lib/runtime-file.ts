/**
 * `.dev/runtime.json`: written by `scripts/dev.ts` (mode 0600), read by the Vite dev-session
 * plugin and by tests. Contains only non-secret coordinates of the running dev network:
 * NEVER passphrases, tokens, cap secrets or private keys.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

export const DEFAULT_RUNTIME_FILE = path.resolve(import.meta.dirname, "..", "..", ".dev", "runtime.json");

export interface RuntimeAgent {
  label: string;
  /** Loopback admin port: for Node-side tooling only, never exposed to the browser. */
  adminPort: number;
  /** u-prefixed base64 AgentPubKey. */
  agentPubKey: string;
}

export interface RuntimeFile {
  version: 1;
  /** PID of the scripts/dev.ts process that owns the network. */
  pid: number;
  runId: string;
  /** Relative to the repository root. */
  runDir: string;
  installedAppId: string;
  roleName: string;
  /** u-prefixed base64 DNA hash. */
  dnaHash: string;
  networkSeed: string;
  bootstrapUrl: string;
  /** Origin the admin interfaces accept (a non-URL string browsers cannot send). */
  adminOrigin: string;
  /** Dev UI origin (`http://127.0.0.1:<port>`), or null with --no-ui. */
  appOrigin: string | null;
  agents: RuntimeAgent[];
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/** Read and shape-check the runtime file; throws on a missing or malformed file. */
export function readRuntimeFile(file: string): RuntimeFile {
  const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!isObj(raw) || raw.version !== 1 || typeof raw.pid !== "number" || typeof raw.adminOrigin !== "string" || !Array.isArray(raw.agents)) {
    throw new Error("malformed runtime file");
  }
  for (const a of raw.agents as unknown[]) {
    if (!isObj(a) || typeof a.label !== "string" || typeof a.adminPort !== "number" || typeof a.agentPubKey !== "string") {
      throw new Error("malformed runtime file agent entry");
    }
  }
  return raw as unknown as RuntimeFile;
}

/** True when the process that wrote the runtime file is still alive. */
export function runtimeOwnerAlive(rt: RuntimeFile): boolean {
  try {
    process.kill(rt.pid, 0); // signal 0 = existence check only, sends nothing
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}
