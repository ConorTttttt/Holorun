import type {
  EncryptedPayload,
  PrivateActivityData,
  VaultEncryptionConfig,
} from './types';

/**
 * Vault cryptography (owner: Agent 4; see docs/SECURITY_MODEL.md §Cryptography).
 *
 * - KDF: PBKDF2-HMAC-SHA256, random 128-bit salt per vault. New configs use 600 000
 *   iterations (OWASP 2023 guidance for PBKDF2-SHA256). The iteration count is stored in the
 *   config, so Local Demo vaults created with the former 210 000 still unlock unchanged.
 * - Cipher: AES-GCM-256, fresh random 96-bit IV per encryption (no IV reuse; random IVs are
 *   safe far below the 2^32 messages-per-key bound). Keys are non-extractable CryptoKeys held
 *   in memory only; neither key nor passphrase is persisted.
 * - Verifier: AES-GCM encryption of a constant. A wrong key fails GCM tag verification, so
 *   the verifier reveals nothing beyond "this passphrase is (in)correct" — the same oracle an
 *   offline attacker already has from any ciphertext. Its cost is the PBKDF2 cost.
 * - New (Network Mode) payloads bind additional authenticated data (`aad`) so ciphertexts
 *   cannot be swapped between vaults or record kinds without detection.
 */
const PBKDF2_ITERATIONS = 600_000;
/** Configs outside these bounds are treated as corrupt (prevents a tampered config from
 * forcing a trivially weak derivation or an unbounded CPU loop). */
export const MIN_ACCEPTED_PBKDF2_ITERATIONS = 100_000;
export const MAX_ACCEPTED_PBKDF2_ITERATIONS = 10_000_000;
export const DEFAULT_PBKDF2_ITERATIONS = PBKDF2_ITERATIONS;
const VERIFIER_PLAINTEXT = 'trailmesh-vault-verifier-v1';

export class InvalidVaultPassphraseError extends Error {
  constructor() {
    super('Incorrect vault passphrase. Unable to decrypt local telemetry.');
    this.name = 'InvalidVaultPassphraseError';
  }
}

export class VaultLockedError extends Error {
  constructor() {
    super('Your Personal Data Vault is locked. Unlock it with your passphrase to view raw telemetry.');
    this.name = 'VaultLockedError';
  }
}

/** Stored vault data failed authentication (corruption or tampering), or config is invalid. */
export class VaultIntegrityError extends Error {
  constructor() {
    super('Vault data could not be authenticated. It may be corrupted or tampered with.');
    this.name = 'VaultIntegrityError';
  }
}

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto API is unavailable in this browser context.');
  }
  return subtle;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(length);
  const arr = new Uint8Array(buffer);
  globalThis.crypto.getRandomValues(arr);
  return arr;
}

export async function deriveAesGcmKey(
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
): Promise<CryptoKey> {
  const subtle = getSubtle();
  const enc = new TextEncoder();
  const keyMaterial = await subtle.importKey(
    'raw',
    enc.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );

  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    {
      name: 'AES-GCM',
      length: 256,
    },
    false,
    ['encrypt', 'decrypt'],
  );
}

function aadParams(aad?: string): { additionalData?: Uint8Array<ArrayBuffer> } {
  if (aad === undefined) return {};
  const enc = new TextEncoder().encode(aad);
  const buf = new Uint8Array(new ArrayBuffer(enc.length));
  buf.set(enc);
  return { additionalData: buf };
}

async function encryptString(
  key: CryptoKey,
  plaintext: string,
  aad?: string,
): Promise<{ ivB64: string; cipherB64: string }> {
  const subtle = getSubtle();
  const iv = randomBytes(12);
  const encoded = new TextEncoder().encode(plaintext);
  const cipherBuffer = await subtle.encrypt({ name: 'AES-GCM', iv, ...aadParams(aad) }, key, encoded);

  return {
    ivB64: bytesToBase64(iv),
    cipherB64: bytesToBase64(new Uint8Array(cipherBuffer)),
  };
}

async function decryptString(
  key: CryptoKey,
  ivB64: string,
  cipherB64: string,
  aad?: string,
): Promise<string> {
  const subtle = getSubtle();
  const iv = base64ToBytes(ivB64);
  const cipher = base64ToBytes(cipherB64);
  const plainBuffer = await subtle.decrypt({ name: 'AES-GCM', iv, ...aadParams(aad) }, key, cipher);
  return new TextDecoder().decode(plainBuffer);
}

/**
 * Initialises vault encryption from a user passphrase, returning both the storable
 * non-secret config (salt + encrypted verifier) and the in-memory AES-GCM CryptoKey.
 * Neither the passphrase nor the key is ever persisted.
 */
export async function createVaultEncryptionConfig(
  passphrase: string,
  options: { minLength?: number; iterations?: number } = {},
): Promise<{ config: VaultEncryptionConfig; key: CryptoKey }> {
  const minLength = options.minLength ?? 6;
  if (passphrase.trim().length < minLength) {
    throw new Error(`Choose a passphrase of at least ${minLength} characters.`);
  }
  const iterations = options.iterations ?? PBKDF2_ITERATIONS;
  if (
    !Number.isInteger(iterations) ||
    iterations < MIN_ACCEPTED_PBKDF2_ITERATIONS ||
    iterations > MAX_ACCEPTED_PBKDF2_ITERATIONS
  ) {
    throw new Error('Unsupported key-derivation iteration count.');
  }

  const salt = randomBytes(16);
  const key = await deriveAesGcmKey(passphrase, salt, iterations);
  const verifier = await encryptString(key, VERIFIER_PLAINTEXT);

  return {
    key,
    config: {
      enabled: true,
      saltB64: bytesToBase64(salt),
      iterations,
      verifierIvB64: verifier.ivB64,
      verifierCipherB64: verifier.cipherB64,
      enabledAt: Date.now(),
    },
  };
}

/**
 * Derives the AES-GCM key from the supplied passphrase and verifies it against
 * the stored verifier ciphertext. Throws InvalidVaultPassphraseError on mismatch.
 */
export async function unlockVaultKey(
  passphrase: string,
  config: VaultEncryptionConfig,
): Promise<CryptoKey> {
  if (
    !Number.isInteger(config.iterations) ||
    config.iterations < MIN_ACCEPTED_PBKDF2_ITERATIONS ||
    config.iterations > MAX_ACCEPTED_PBKDF2_ITERATIONS ||
    typeof config.saltB64 !== 'string' ||
    typeof config.verifierIvB64 !== 'string' ||
    typeof config.verifierCipherB64 !== 'string'
  ) {
    throw new VaultIntegrityError();
  }
  let salt: Uint8Array<ArrayBuffer>;
  try {
    salt = base64ToBytes(config.saltB64);
  } catch {
    throw new VaultIntegrityError();
  }
  if (salt.length < 16) throw new VaultIntegrityError();
  const key = await deriveAesGcmKey(passphrase, salt, config.iterations);

  try {
    const check = await decryptString(key, config.verifierIvB64, config.verifierCipherB64);
    if (check !== VERIFIER_PLAINTEXT) {
      throw new InvalidVaultPassphraseError();
    }
    return key;
  } catch {
    throw new InvalidVaultPassphraseError();
  }
}

export async function encryptPrivateActivityData(
  key: CryptoKey,
  data: PrivateActivityData,
): Promise<EncryptedPayload> {
  const { ivB64, cipherB64 } = await encryptString(key, JSON.stringify(data));
  return {
    encrypted: true,
    ivB64,
    cipherB64,
  };
}

export async function decryptPrivateActivityData(
  key: CryptoKey,
  payload: EncryptedPayload,
): Promise<PrivateActivityData> {
  try {
    const json = await decryptString(key, payload.ivB64, payload.cipherB64);
    return JSON.parse(json) as PrivateActivityData;
  } catch {
    throw new InvalidVaultPassphraseError();
  }
}

export function isEncryptedPayload(value: unknown): value is EncryptedPayload {
  return (
    typeof value === 'object' &&
    value !== null &&
    'encrypted' in value &&
    (value as { encrypted?: unknown }).encrypted === true &&
    typeof (value as { ivB64?: unknown }).ivB64 === 'string' &&
    typeof (value as { cipherB64?: unknown }).cipherB64 === 'string'
  );
}

/** Network-Mode payload: AES-GCM with additional authenticated data (format version 1). */
export interface AadEncryptedPayload extends EncryptedPayload {
  aadV: 1;
}

export function isAadEncryptedPayload(value: unknown): value is AadEncryptedPayload {
  return isEncryptedPayload(value) && (value as { aadV?: unknown }).aadV === 1;
}

/**
 * Encrypts any JSON-serialisable value, binding `aad` (e.g. vault id + record kind) as
 * additional authenticated data. Fresh random IV per call.
 */
export async function encryptJson(
  key: CryptoKey,
  value: unknown,
  aad: string,
): Promise<AadEncryptedPayload> {
  const { ivB64, cipherB64 } = await encryptString(key, JSON.stringify(value), aad);
  return { encrypted: true, aadV: 1, ivB64, cipherB64 };
}

/**
 * Decrypts a payload produced by `encryptJson` with the same `aad`.
 * Throws `VaultIntegrityError` (never echoing data) when authentication fails. The key was
 * already verified at unlock time, so a failure here means corruption or tampering.
 */
export async function decryptJson<T>(
  key: CryptoKey,
  payload: EncryptedPayload,
  aad: string,
): Promise<T> {
  try {
    const json = await decryptString(key, payload.ivB64, payload.cipherB64, aad);
    return JSON.parse(json) as T;
  } catch {
    throw new VaultIntegrityError();
  }
}

/** SHA-256 hex digest of a UTF-8 string (Web Crypto). */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await getSubtle().digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
