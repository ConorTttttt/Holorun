/**
 * Outgoing zome-call payload guard + log redaction (owner: Agent 4).
 *
 * `assertSafeOutgoingPayload` is a defence-in-depth tripwire: the frontend calls it on EVERY
 * zome-call payload before it leaves the browser. It deep-scans for keys/values that must
 * never reach a source chain, the DHT or the network (privacy rule 1, CLAUDE.md) and throws a
 * typed error that names the offending key path and reason but NEVER echoes values.
 *
 * It is not a substitute for building payloads from `buildPublicationPayload`; it catches
 * mistakes (e.g. spreading a `PrivateActivityData` or a `PrivacyZone` into a DTO).
 */

export type UnsafePayloadReason =
  | 'forbidden_key'
  | 'coordinate_key'
  | 'sample_series'
  | 'crypto_key'
  | 'binary_blob'
  | 'file_content'
  | 'oversized_string'
  | 'oversized_array'
  | 'too_deep'
  | 'unsupported_value';

export class UnsafeOutgoingPayloadError extends Error {
  readonly code = 'UNSAFE_OUTGOING_PAYLOAD' as const;
  readonly fnName: string;
  /** Key path such as `summary.route.segments[0]` — keys and indices only, never values. */
  readonly path: string;
  readonly reason: UnsafePayloadReason;
  constructor(fnName: string, path: string, reason: UnsafePayloadReason) {
    super(`Refused to send "${fnName}": payload contains forbidden data (${reason}) at ${path || '<root>'}.`);
    this.name = 'UnsafeOutgoingPayloadError';
    this.fnName = fnName;
    this.path = path;
    this.reason = reason;
  }
}

/** Normalise a key: lower-case, without `_`/`-`, so camelCase and snake_case both match. */
function norm(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, '');
}

/** Keys that must never appear anywhere in an outgoing payload (normalised). */
const FORBIDDEN_KEYS = new Set<string>([
  // Raw telemetry
  'rawgpstrack',
  'gpstrack',
  'gpspoints',
  'rawtrack',
  'trackpoints',
  'rawsamples',
  'sensorsamples',
  'samples',
  'telemetry',
  'privatedata',
  'privateactivitydata',
  'hrsamples',
  'heartratesamples',
  'powersamples',
  'cadencesamples',
  // Original files
  'originalfilename',
  'originalfileformat',
  'filename',
  'filecontent',
  'filebytes',
  'rawfile',
  // Privacy zones
  'truelat',
  'truelng',
  'truelocation',
  'maskedcenterlat',
  'maskedcenterlng',
  'maskedcenter',
  'privacyzone',
  'privacyzones',
  // On-device training settings
  'trainingsettings',
  'maxheartratebpm',
  'restingheartratebpm',
  'thresholdpowerwatts',
  // Planned workouts
  'plannedworkout',
  'plannedworkouts',
  'skippeddates',
  'donedates',
  // Vault secrets / crypto material
  'passphrase',
  'password',
  'salt',
  'saltb64',
  'ivb64',
  'cipherb64',
  'vaultkey',
  'cryptokey',
  'privatekey',
  'secretkey',
  'vaultencryption',
  'encryptionconfig',
  'capsecret',
  'token',
  'apptoken',
  'appauthenticationtoken',
]);

const FORBIDDEN_PREFIXES = ['verifier', 'maskedcenter', 'truelat', 'truelng', 'rawgps'];

/** Coordinate-like keys: the contract carries routes only as `[lng, lat]` arrays. */
const COORDINATE_KEYS = new Set<string>(['lat', 'lng', 'lon', 'long', 'latitude', 'longitude']);

/** Keys whose ARRAY value is a per-sample series. */
const SERIES_KEYS = new Set<string>([
  'hr',
  'heartrate',
  'power',
  'cadence',
  'time',
  'times',
  'timestamps',
  'ele',
  'elevations',
  'altitude',
  'speed',
  'speeds',
]);

/** Largest binary value allowed (Holochain hashes are 39 bytes). */
const MAX_BINARY_BYTES = 64;
/** Larger than any contract text field (description/comment ≤ 2000 bytes). */
const MAX_STRING_LENGTH = 8_192;
/** No contract array exceeds 512 items (route points total). */
const MAX_ARRAY_LENGTH = 512;
const MAX_DEPTH = 24;

const FILE_SIGNATURES = [/<\s*gpx[\s>]/i, /<\s*trkpt[\s>]/i, /<\s*TrainingCenterDatabase/i, /-----BEGIN [A-Z ]*KEY-----/];

function isCryptoKey(value: object): boolean {
  if (typeof CryptoKey !== 'undefined' && value instanceof CryptoKey) return true;
  return Object.prototype.toString.call(value) === '[object CryptoKey]';
}

function isBlobLike(value: object): boolean {
  return typeof Blob !== 'undefined' && value instanceof Blob;
}

function keyIsForbidden(n: string): boolean {
  if (FORBIDDEN_KEYS.has(n)) return true;
  return FORBIDDEN_PREFIXES.some((p) => n.startsWith(p));
}

function safeSegment(key: string): string {
  const cleaned = key.replace(/[^A-Za-z0-9_$-]/g, '?').slice(0, 64);
  return cleaned || '?';
}

function safeFnName(fnName: string): string {
  return String(fnName).replace(/[^A-Za-z0-9_.:-]/g, '?').slice(0, 64);
}

/**
 * Throws `UnsafeOutgoingPayloadError` if `payload` contains any forbidden key or value.
 * Never includes values in the error.
 */
export function assertSafeOutgoingPayload(fnName: string, payload: unknown): void {
  const fn = safeFnName(fnName);
  const seen = new WeakSet<object>();

  const visit = (value: unknown, path: string, depth: number): void => {
    if (value === null || value === undefined) return;
    const t = typeof value;
    if (t === 'number' || t === 'boolean' || t === 'bigint') return;
    if (t === 'string') {
      const s = value as string;
      if (s.length > MAX_STRING_LENGTH) throw new UnsafeOutgoingPayloadError(fn, path, 'oversized_string');
      if (FILE_SIGNATURES.some((re) => re.test(s))) throw new UnsafeOutgoingPayloadError(fn, path, 'file_content');
      return;
    }
    if (t === 'function' || t === 'symbol') {
      throw new UnsafeOutgoingPayloadError(fn, path, 'unsupported_value');
    }
    const obj = value as object;
    if (depth > MAX_DEPTH) throw new UnsafeOutgoingPayloadError(fn, path, 'too_deep');
    if (isCryptoKey(obj)) throw new UnsafeOutgoingPayloadError(fn, path, 'crypto_key');
    if (isBlobLike(obj)) throw new UnsafeOutgoingPayloadError(fn, path, 'binary_blob');
    if (obj instanceof ArrayBuffer || ArrayBuffer.isView(obj)) {
      const len = obj instanceof ArrayBuffer ? obj.byteLength : (obj as ArrayBufferView).byteLength;
      if (len > MAX_BINARY_BYTES) throw new UnsafeOutgoingPayloadError(fn, path, 'binary_blob');
      return;
    }
    if (seen.has(obj)) return;
    seen.add(obj);

    if (Array.isArray(obj)) {
      if (obj.length > MAX_ARRAY_LENGTH) throw new UnsafeOutgoingPayloadError(fn, path, 'oversized_array');
      obj.forEach((item, i) => visit(item, `${path}[${i}]`, depth + 1));
      return;
    }
    if (obj instanceof Map) {
      for (const [k, v] of obj) {
        const key = typeof k === 'string' ? k : '?';
        checkKey(key, v, path);
        visit(v, path ? `${path}.${safeSegment(key)}` : safeSegment(key), depth + 1);
      }
      return;
    }
    if (obj instanceof Set) {
      let i = 0;
      for (const v of obj) visit(v, `${path}[${i++}]`, depth + 1);
      return;
    }
    if (obj instanceof Date) return;
    for (const key of Object.keys(obj)) {
      const v = (obj as Record<string, unknown>)[key];
      checkKey(key, v, path);
      visit(v, path ? `${path}.${safeSegment(key)}` : safeSegment(key), depth + 1);
    }
  };

  const checkKey = (key: string, v: unknown, parentPath: string): void => {
    const n = norm(key);
    const at = parentPath ? `${parentPath}.${safeSegment(key)}` : safeSegment(key);
    if (keyIsForbidden(n)) throw new UnsafeOutgoingPayloadError(fn, at, 'forbidden_key');
    if (COORDINATE_KEYS.has(n)) throw new UnsafeOutgoingPayloadError(fn, at, 'coordinate_key');
    if (SERIES_KEYS.has(n) && Array.isArray(v)) throw new UnsafeOutgoingPayloadError(fn, at, 'sample_series');
  };

  visit(payload, '', 0);
}

// ---------------------------------------------------------------------------
// Log redaction
// ---------------------------------------------------------------------------

const REDACT_KEYS = new Set<string>([
  ...FORBIDDEN_KEYS,
  ...COORDINATE_KEYS,
  'route',
  'segments',
  'publicroutepoints',
  'publicroutesegments',
  'elevationprofile',
  'secret',
  'authorization',
  'cookie',
  'signature',
  'signingkey',
  'keypair',
  'key',
  'nonce',
  'credentials',
]);

const REDACTED = '[REDACTED]';

/**
 * Returns a deep copy that is safe to log: secrets, coordinates, routes, telemetry and
 * crypto material are replaced; Errors become `{ name, code }` (messages can carry
 * conductor capability secrets); URLs lose query strings; large values are summarised.
 */
export function redactForLog(value: unknown): unknown {
  const seen = new WeakSet<object>();

  const walk = (v: unknown, depth: number): unknown => {
    if (v === null || v === undefined) return v;
    const t = typeof v;
    if (t === 'number' || t === 'boolean') return v;
    if (t === 'bigint') return String(v);
    if (t === 'string') {
      let s = v as string;
      if (/^(wss?|https?):\/\//i.test(s)) s = s.replace(/[?#].*$/, '?[REDACTED]');
      if (FILE_SIGNATURES.some((re) => re.test(s))) return '[file content]';
      if (s.length > 256) return `[string ${s.length} chars]`;
      return s;
    }
    if (t === 'function' || t === 'symbol') return `[${t}]`;
    const obj = v as object;
    if (obj instanceof Error) {
      const code = (obj as { code?: unknown }).code;
      return { name: obj.name, ...(typeof code === 'string' ? { code } : {}) };
    }
    if (isCryptoKey(obj)) return '[CryptoKey]';
    if (isBlobLike(obj)) return '[Blob]';
    if (obj instanceof ArrayBuffer || ArrayBuffer.isView(obj)) {
      const len = obj instanceof ArrayBuffer ? obj.byteLength : (obj as ArrayBufferView).byteLength;
      return `[binary ${len} bytes]`;
    }
    if (depth > 8) return '[…]';
    if (seen.has(obj)) return '[Circular]';
    seen.add(obj);
    if (Array.isArray(obj)) {
      const head = obj.slice(0, 20).map((x) => walk(x, depth + 1));
      if (obj.length > 20) head.push(`[… ${obj.length - 20} more]`);
      return head;
    }
    const entries: Array<[string, unknown]> =
      obj instanceof Map
        ? Array.from(obj.entries()).map(([k, x]) => [String(k), x])
        : Object.keys(obj).map((k) => [k, (obj as Record<string, unknown>)[k]]);
    const out: Record<string, unknown> = {};
    for (const [k, x] of entries) {
      const n = norm(k);
      out[k] = REDACT_KEYS.has(n) || keyIsForbidden(n) || (SERIES_KEYS.has(n) && Array.isArray(x)) ? REDACTED : walk(x, depth + 1);
    }
    return out;
  };

  return walk(value, 0);
}
