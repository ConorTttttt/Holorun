/**
 * Optional password protection for backup files.
 *
 * Layout: one line of JSON (format, key-derivation settings, IV), a newline, then the
 * AES-GCM-256 ciphertext of the gzipped backup. The header line is authenticated, so changing
 * it makes decryption fail. The password and key are never stored, and there is no recovery.
 */
import {
  DEFAULT_PBKDF2_ITERATIONS,
  MAX_ACCEPTED_PBKDF2_ITERATIONS,
  MIN_ACCEPTED_PBKDF2_ITERATIONS,
  base64ToBytes,
  bytesToBase64,
  deriveAesGcmKey,
  randomBytes,
} from '../domain/vaultCrypto';
import { BackupError, MAX_BACKUP_BYTES } from './backup';

export const PROTECTED_BACKUP_SCHEMA = 'trailmesh.protected-backup.v1';
export const PROTECTED_BACKUP_EXTENSION = '.tmbackup';
export const MIN_BACKUP_PASSWORD_LENGTH = 8;
const MAX_HEADER_BYTES = 1024;
const NEWLINE = 10;

interface Header {
  schema: typeof PROTECTED_BACKUP_SCHEMA;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  saltB64: string;
  cipher: 'AES-GCM-256+gzip';
  ivB64: string;
}

/** Keeps passwords typed on different keyboards or systems equal. */
const normalise = (password: string) => password.normalize('NFC');

async function gzip(text: string): Promise<ArrayBuffer> {
  return new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
}

/** Stops at the size limit instead of trusting the compressed size. */
async function gunzip(data: ArrayBuffer): Promise<string> {
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BACKUP_BYTES) {
      await reader.cancel();
      throw new BackupError('too_large');
    }
    chunks.push(value as Uint8Array<ArrayBuffer>);
  }
  return new Blob(chunks).text();
}

export async function protectBackup(
  json: string,
  password: string,
  iterations = DEFAULT_PBKDF2_ITERATIONS,
): Promise<Blob> {
  if (password.length < MIN_BACKUP_PASSWORD_LENGTH) throw new BackupError('password_too_short');
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const header: Header = {
    schema: PROTECTED_BACKUP_SCHEMA,
    kdf: 'PBKDF2-SHA256',
    iterations,
    saltB64: bytesToBase64(salt),
    cipher: 'AES-GCM-256+gzip',
    ivB64: bytesToBase64(iv),
  };
  const headerBytes = new TextEncoder().encode(JSON.stringify(header));
  const key = await deriveAesGcmKey(normalise(password), salt, iterations);
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: headerBytes },
    key,
    await gzip(json),
  );
  return new Blob([headerBytes, new Uint8Array([NEWLINE]), cipher], { type: 'application/octet-stream' });
}

async function readHeader(file: Blob): Promise<{ header: Header; bytes: Uint8Array<ArrayBuffer> } | null> {
  const start = new Uint8Array(await file.slice(0, MAX_HEADER_BYTES).arrayBuffer());
  const end = start.indexOf(NEWLINE);
  if (end < 0) return null;
  const bytes = start.slice(0, end);
  try {
    const header = JSON.parse(new TextDecoder().decode(bytes)) as Header | null;
    return header?.schema === PROTECTED_BACKUP_SCHEMA ? { header, bytes } : null;
  } catch {
    return null;
  }
}

export async function isProtectedBackup(file: Blob): Promise<boolean> {
  return (await readHeader(file)) !== null;
}

/** The backup JSON. A wrong password and a damaged file cannot be told apart. */
export async function openProtectedBackup(file: Blob, password: string): Promise<string> {
  const found = await readHeader(file);
  if (!found) throw new BackupError('not_a_backup');
  const { header, bytes } = found;
  let salt: Uint8Array<ArrayBuffer>;
  let iv: Uint8Array<ArrayBuffer>;
  try {
    salt = base64ToBytes(header.saltB64);
    iv = base64ToBytes(header.ivB64);
  } catch {
    throw new BackupError('not_a_backup');
  }
  if (
    salt.length !== 16 ||
    iv.length !== 12 ||
    !Number.isInteger(header.iterations) ||
    header.iterations < MIN_ACCEPTED_PBKDF2_ITERATIONS ||
    header.iterations > MAX_ACCEPTED_PBKDF2_ITERATIONS
  ) {
    throw new BackupError('not_a_backup');
  }
  const key = await deriveAesGcmKey(normalise(password), salt, header.iterations);
  const cipher = await file.slice(bytes.length + 1).arrayBuffer();
  let packed: ArrayBuffer;
  try {
    packed = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: bytes }, key, cipher);
  } catch {
    throw new BackupError('wrong_password');
  }
  return gunzip(packed);
}
