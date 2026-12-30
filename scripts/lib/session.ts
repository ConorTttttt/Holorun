/**
 * Admin-side primitives for issuing an app session (used by `network.ts#openAppSession`
 * and by the Vite dev-session plugin). Node-side only: these need the admin websocket.
 *
 * A session is: an origin-restricted app interface (reused per origin), an `assigned`
 * zome-call capability for exactly the listed functions bound to one signing key, and a
 * single-use, short-lived app authentication token.
 */
import {
  CellType,
  randomCapSecret,
  type AdminWebsocket,
  type AgentPubKey,
  type AppInfo,
  type CapSecret,
  type CellId,
  type InstalledAppId,
} from "@holochain/client";

export const APP_ID = "trailmesh";
export const ROLE_NAME = "trailmesh";
/** Private profiles and followers-only activities (docs/PRIVATE_SHARING.md). */
export const SHARING_ROLE_NAME = "sharing";
export const SESSION_GRANT_TAG = "trailmesh-dev-session";
export const TOKEN_EXPIRY_SECONDS = 30;

export type ZomeFunctionList = ReadonlyArray<readonly [string, string]>;

/** Prefix of an AgentPubKey HoloHash (39 bytes = 3 prefix + 32 key + 4 location). */
export const AGENT_PUB_KEY_PREFIX = [0x84, 0x20, 0x24] as const;

export function isAgentPubKey(bytes: Uint8Array): boolean {
  return (
    bytes.length === 39 &&
    bytes[0] === AGENT_PUB_KEY_PREFIX[0] &&
    bytes[1] === AGENT_PUB_KEY_PREFIX[1] &&
    bytes[2] === AGENT_PUB_KEY_PREFIX[2]
  );
}

/** The provisioned cell of `role` in an installed app (throws if absent). */
export function provisionedCellId(info: AppInfo, role = ROLE_NAME): CellId {
  const cell = info.cell_info[role]?.[0];
  if (!cell || cell.type !== CellType.Provisioned) throw new Error(`provisioned cell for role "${role}" not found`);
  return cell.value.cell_id;
}

export async function findCellId(admin: AdminWebsocket, appId: InstalledAppId = APP_ID, role = ROLE_NAME): Promise<CellId> {
  const apps = await admin.listApps({});
  const info = apps.find((a) => a.installed_app_id === appId);
  if (!info) throw new Error(`app "${appId}" is not installed`);
  return provisionedCellId(info, role);
}

/**
 * Return the port of an app interface bound to `appId` whose allowed origins are exactly
 * `origin`, attaching one if none exists. Verified with holochain 0.7.2: attached app
 * interfaces do NOT survive a conductor restart, so after a restart a new port is attached.
 */
export async function ensureAppInterface(admin: AdminWebsocket, origin: string, appId: InstalledAppId = APP_ID): Promise<number> {
  if (origin === "*" || origin.includes(",")) throw new Error("app interface origin must be a single explicit origin");
  const existing = await admin.listAppInterfaces();
  const hit = existing.find((i) => i.allowed_origins === origin && i.installed_app_id === appId);
  if (hit) return hit.port;
  const { port } = await admin.attachAppInterface({ allowed_origins: origin, installed_app_id: appId });
  return port;
}

/** Grant an `assigned` capability for exactly `functions` to `signingKey`. */
export async function grantSigningCapability(
  admin: AdminWebsocket,
  cellId: CellId,
  signingKey: AgentPubKey,
  functions: ZomeFunctionList,
  tag = SESSION_GRANT_TAG,
): Promise<{ capSecret: CapSecret; grantActionHash: Uint8Array }> {
  if (functions.length === 0) throw new Error("refusing to grant an empty function list");
  const capSecret = await randomCapSecret();
  const grantActionHash = await admin.grantZomeCallCapability({
    cell_id: cellId,
    cap_grant: {
      tag,
      grant: { functions: { type: "listed", value: functions.map(([z, f]): [string, string] => [z, f]) } },
      constraint: { type: "assigned", value: { secret: capSecret, assignees: [signingKey] } },
    },
  });
  return { capSecret, grantActionHash };
}

/** Single-use app authentication token that expires after `expirySeconds`. */
export async function issueSingleUseToken(
  admin: AdminWebsocket,
  appId: InstalledAppId = APP_ID,
  expirySeconds = TOKEN_EXPIRY_SECONDS,
): Promise<number[]> {
  const { token } = await admin.issueAppAuthenticationToken({
    installed_app_id: appId,
    single_use: true,
    expiry_seconds: expirySeconds,
  });
  return token;
}
