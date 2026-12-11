/**
 * Resolve the pinned Holochain binaries and assert their versions.
 *
 * Lookup order for each binary: `$HOLOCHAIN_BIN_DIR`, then `~/.hc-tools/bin` (where
 * `npm run holochain:setup` installs them), then `PATH`. A binary that is found but reports
 * the wrong version is an error (never silently fall back to another version: a different
 * holochain/hc can produce a different DNA hash or an incompatible conductor API).
 */
import { execFileSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const TOOL_VERSIONS = {
  holochain: "holochain 0.7.2",
  hc: "holochain_cli 0.7.2",
  "kitsune2-bootstrap-srv": "kitsune2_bootstrap_srv 0.5.4",
} as const;

export type ToolName = keyof typeof TOOL_VERSIONS;

/** `cargo install` arguments that produce each binary (used by scripts/setup.ts). */
export const TOOL_CRATES: Record<ToolName, { crate: string; version: string }> = {
  holochain: { crate: "holochain", version: "0.7.2" },
  hc: { crate: "holochain_cli", version: "0.7.2" },
  "kitsune2-bootstrap-srv": { crate: "kitsune2_bootstrap_srv", version: "0.5.4" },
};

export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolError";
  }
}

/** Default install root for `cargo install --root`. */
export function hcToolsRoot(): string {
  return path.join(homedir(), ".hc-tools");
}

function isExecutable(p: string): boolean {
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Candidate directories in lookup order (deduplicated). */
export function searchDirs(): string[] {
  const dirs: string[] = [];
  const envDir = process.env.HOLOCHAIN_BIN_DIR;
  if (envDir) dirs.push(path.resolve(envDir));
  dirs.push(path.join(hcToolsRoot(), "bin"));
  for (const d of (process.env.PATH ?? "").split(path.delimiter)) if (d) dirs.push(d);
  return [...new Set(dirs)];
}

/** Find a binary without checking its version; null when absent. */
export function findTool(name: ToolName): string | null {
  for (const dir of searchDirs()) {
    const p = path.join(dir, name);
    if (isExecutable(p)) return p;
  }
  return null;
}

/** Run `<bin> --version` and return the trimmed first line (null if it cannot run). */
export function toolVersion(binPath: string): string | null {
  try {
    const out = execFileSync(binPath, ["--version"], { encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "pipe"] });
    return out.split("\n")[0]?.trim() ?? null;
  } catch {
    return null;
  }
}

export interface ResolvedTool {
  name: ToolName;
  path: string;
  version: string;
}

/** Resolve a binary and assert its version; throws ToolError with a fix-it hint. */
export function resolveTool(name: ToolName): ResolvedTool {
  const expected = TOOL_VERSIONS[name];
  const p = findTool(name);
  if (p === null) {
    throw new ToolError(
      `${name} not found (looked in ${searchDirs().slice(0, 2).join(", ")} and PATH). ` +
        "Run `npm run holochain:setup`, or set HOLOCHAIN_BIN_DIR to the directory containing it.",
    );
  }
  const version = toolVersion(p);
  if (version !== expected) {
    throw new ToolError(
      `${p} reports "${version ?? "<no version output>"}", expected "${expected}". ` +
        "Install the pinned version with `npm run holochain:setup` or point HOLOCHAIN_BIN_DIR at it.",
    );
  }
  return { name, path: p, version };
}

export interface Toolchain {
  holochain: ResolvedTool;
  hc: ResolvedTool;
  bootstrap: ResolvedTool;
}

/** Resolve all three binaries (memoised per process). */
let cached: Toolchain | null = null;
export function resolveToolchain(): Toolchain {
  cached ??= {
    holochain: resolveTool("holochain"),
    hc: resolveTool("hc"),
    bootstrap: resolveTool("kitsune2-bootstrap-srv"),
  };
  return cached;
}
