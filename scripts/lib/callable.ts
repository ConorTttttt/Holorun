/**
 * Helpers for the zome-function allow-list granted to UI sessions.
 * The source of truth for the browser session is `UI_CALLABLE_FUNCTIONS` in
 * `src/holochain/contract.ts`; it must equal `trailmesh_api::UI_CALLABLE_FUNCTIONS`
 * (crates/trailmesh_api/src/lib.rs). `scripts/dev.ts` warns when they differ.
 */
export type FunctionList = ReadonlyArray<readonly [string, string]>;

/** Extract `UI_CALLABLE_FUNCTIONS` pairs from the Rust source (simple, format-tolerant parse). */
export function parseRustCallableFunctions(rustSource: string): Array<[string, string]> {
  const m = /pub const UI_CALLABLE_FUNCTIONS\s*:[^=]*=\s*&\[([\s\S]*?)\];/.exec(rustSource);
  if (!m?.[1]) throw new Error("UI_CALLABLE_FUNCTIONS not found in trailmesh_api");
  const out: Array<[string, string]> = [];
  for (const pair of m[1].matchAll(/\(\s*"([a-z0-9_]+)"\s*,\s*"([a-z0-9_]+)"\s*\)/g)) {
    if (pair[1] && pair[2]) out.push([pair[1], pair[2]]);
  }
  return out;
}

export function sameFunctionList(a: FunctionList, b: FunctionList): boolean {
  return a.length === b.length && a.every(([z, f], i) => b[i]?.[0] === z && b[i]?.[1] === f);
}
