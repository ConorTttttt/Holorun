import type {
  EncryptedPayload,
  PrivateActivityData,
  VaultEncryptionConfig,
} from './types';

const PBKDF2_ITERATIONS = 210_000;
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

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto API is unavailable in this browser context.');
  }
  return subtle;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(length);
  const arr = new Uint8Array(buffer);
  globalThis.crypto.getRandomValues(arr);
  return arr;
}

async function deriveAesGcmKey(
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

async function encryptString(
  key: CryptoKey,
  plaintext: string,
): Promise<{ ivB64: string; cipherB64: string }> {
  const subtle = getSubtle();
  const iv = randomBytes(12);
  const encoded = new TextEncoder().encode(plaintext);
  const cipherBuffer = await subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);

  return {
    ivB64: bytesToBase64(iv),
    cipherB64: bytesToBase64(new Uint8Array(cipherBuffer)),
  };
}

async function decryptString(
  key: CryptoKey,
  ivB64: string,
  cipherB64: string,
): Promise<string> {
  const subtle = getSubtle();
  const iv = base64ToBytes(ivB64);
  const cipher = base64ToBytes(cipherB64);
  const plainBuffer = await subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher);
  return new TextDecoder().decode(plainBuffer);
}

/**
 * Initialises vault encryption from a user passphrase, returning both the storable
 * non-secret config (salt + encrypted verifier) and the in-memory AES-GCM CryptoKey.
 * Neither the passphrase nor the key is ever persisted.
 */
export async function createVaultEncryptionConfig(
  passphrase: string,
): Promise<{ config: VaultEncryptionConfig; key: CryptoKey }> {
  if (passphrase.trim().length < 6) {
    throw new Error('Choose a passphrase of at least 6 characters.');
  }

  const salt = randomBytes(16);
  const key = await deriveAesGcmKey(passphrase, salt, PBKDF2_ITERATIONS);
  const verifier = await encryptString(key, VERIFIER_PLAINTEXT);

  return {
    key,
    config: {
      enabled: true,
      saltB64: bytesToBase64(salt),
      iterations: PBKDF2_ITERATIONS,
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
  const salt = base64ToBytes(config.saltB64);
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
