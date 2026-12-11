/**
 * `npm run holochain:setup` — check (and where possible install) the TrailMesh Holochain
 * toolchain. Every check is real (runs the tool); nothing is assumed.
 *
 *   tsx scripts/setup.ts            check, then install missing/wrong binaries
 *   tsx scripts/setup.ts --check    check only (exit 1 if anything is missing)
 *
 * Installs `holochain` 0.7.2, `hc` (holochain_cli 0.7.2) and `kitsune2-bootstrap-srv` 0.5.4
 * with `cargo install --locked --root ~/.hc-tools` (compiles from crates.io; holochain takes
 * 10-30 min). Respects CARGO_BUILD_JOBS (default 2). Never uses sudo or global installs.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { TOOL_CRATES, TOOL_VERSIONS, findTool, hcToolsRoot, toolVersion, type ToolName } from "./lib/tools.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const EXPECTED_RUSTC = "1.97.0";
const EXPECTED_CLIENT = "0.21.2";
const MIN_NODE_MAJOR = 22;

const { values } = parseArgs({ options: { check: { type: "boolean", default: false } }, strict: true });

let failures = 0;
function ok(msg: string): void {
  console.log(`  ok    ${msg}`);
}
function bad(msg: string): void {
  failures++;
  console.log(`  FAIL  ${msg}`);
}

function run(cmd: string, args: string[]): string | null {
  try {
    return execFileSync(cmd, args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 }).trim();
  } catch {
    return null;
  }
}

console.log("TrailMesh Holochain setup\n");

// --- Node + JS dependencies ---
const nodeMajor = Number(process.versions.node.split(".")[0]);
if (nodeMajor >= MIN_NODE_MAJOR) ok(`node ${process.version}`);
else bad(`node ${process.version}: need >= ${MIN_NODE_MAJOR}`);

const clientPkg = path.join(ROOT, "node_modules", "@holochain", "client", "package.json");
if (existsSync(clientPkg)) {
  const v = (JSON.parse(readFileSync(clientPkg, "utf8")) as { version?: string }).version;
  if (v === EXPECTED_CLIENT) ok(`@holochain/client ${v}`);
  else bad(`@holochain/client ${v ?? "?"}: expected ${EXPECTED_CLIENT} (run: bun install --frozen-lockfile)`);
} else {
  bad("node_modules/@holochain/client missing (run: bun install --frozen-lockfile)");
}

// --- Rust toolchain (rustup reads rust-toolchain.toml in this directory) ---
const rustc = run("rustc", ["--version"]);
if (rustc === null) bad("rustc not found (install rustup: https://rustup.rs)");
else if (rustc.startsWith(`rustc ${EXPECTED_RUSTC} `)) ok(rustc);
else bad(`${rustc}: expected ${EXPECTED_RUSTC} (pinned in rust-toolchain.toml; rustup installs it automatically)`);

const targets = run("rustup", ["target", "list", "--installed"]);
if (targets === null) bad("rustup not found: cannot verify the wasm32-unknown-unknown target");
else if (targets.split("\n").includes("wasm32-unknown-unknown")) ok("wasm32-unknown-unknown target installed");
else bad("wasm32-unknown-unknown target missing (run: rustup target add wasm32-unknown-unknown)");

const cc = run(process.env.CC ?? "cc", ["--version"]);
if (cc !== null) ok(`C compiler available (${cc.split("\n")[0] ?? "cc"})`);
else console.log("  warn  no C compiler: needed to build holochain and, on hosts without IPv6, the dev shim");

// --- Holochain binaries ---
const missing: ToolName[] = [];
for (const name of Object.keys(TOOL_VERSIONS) as ToolName[]) {
  const p = findTool(name);
  const expected = TOOL_VERSIONS[name];
  if (p === null) {
    bad(`${name}: not found ($HOLOCHAIN_BIN_DIR, ${path.join(hcToolsRoot(), "bin")}, PATH)`);
    missing.push(name);
    continue;
  }
  const v = toolVersion(p);
  if (v === expected) {
    ok(`${name}: ${v} (${p})`);
  } else {
    bad(`${name}: ${p} reports "${v ?? "?"}", expected "${expected}"`);
    missing.push(name);
  }
}

if (missing.length > 0 && !values.check) {
  if (rustc === null) {
    console.log("\nCannot install binaries without a Rust toolchain.");
  } else {
    const jobs = process.env.CARGO_BUILD_JOBS ?? "2";
    const root = hcToolsRoot();
    console.log(`\nInstalling ${missing.length} binary(ies) into ${root}/bin (CARGO_BUILD_JOBS=${jobs}):`);
    for (const name of missing) {
      const { crate, version } = TOOL_CRATES[name];
      const args = ["install", "--locked", "--root", root, `${crate}@${version}`];
      console.log(`  $ cargo ${args.join(" ")}`);
      const r = spawnSync("cargo", args, { stdio: "inherit", env: { ...process.env, CARGO_BUILD_JOBS: jobs } });
      const p = path.join(root, "bin", name);
      if (r.status === 0 && toolVersion(p) === TOOL_VERSIONS[name]) {
        console.log(`  ok    ${name} installed`);
        failures--;
      } else {
        console.log(`  FAIL  ${name}: cargo install failed (exit ${String(r.status)})`);
      }
    }
    if (process.env.HOLOCHAIN_BIN_DIR && path.resolve(process.env.HOLOCHAIN_BIN_DIR) !== path.join(root, "bin")) {
      console.log(`  note  HOLOCHAIN_BIN_DIR is set and is searched before ${root}/bin`);
    }
  }
} else if (missing.length > 0) {
  console.log("\n--check: not installing. Run without --check to install the missing binaries.");
}

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
process.exitCode = failures === 0 ? 0 : 1;
