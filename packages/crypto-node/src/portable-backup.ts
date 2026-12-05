import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from 'node:crypto';
import type { PersistedAppState } from '@app/shared';

export const MAX_INLINE_BACKUP_BLOB_BYTES = 50 * 1024 * 1024;

export interface PortableBackupPayload {
  v: 1;
  exportedAt: number;
  appState: PersistedAppState;
  signalStoreJson: string;
  attachmentBlobs?: Array<{
    id: string;
    encryptedBlobBase64: string;
  }>;
}

interface BackupEnvelopeV1 {
  format: 'ASIG_BACKUP_V1';
  kdf: 'scrypt';
  kdfParams: {
    N: number;
    r: number;
    p: number;
    keyLen: number;
  };
  saltBase64: string;
  alg: 'AES-256-GCM';
  ivBase64: string;
  tagBase64: string;
  ciphertextBase64: string;
}

const BACKUP_FORMAT = 'ASIG_BACKUP_V1';
const BACKUP_AAD = Buffer.from('applicativo-signal-backup-v1', 'utf8');
const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

function deriveBackupKey(
  passphrase: string,
  salt: Buffer,
  N = SCRYPT_N,
  r = SCRYPT_R,
  p = SCRYPT_P
): Buffer {
  return scryptSync(passphrase, salt, 32, { N, r, p, maxmem: SCRYPT_MAXMEM });
}

/**
 * Encrypts the entire user profile (Signal keys, active Ratchet state, SQLite chat
 * history, and optional attachments) with a user passphrase using scrypt + AES-256-GCM
 * so it can be moved safely across Windows, macOS, and future mobile devices.
 */
export function encryptPortableBackup(
  payload: PortableBackupPayload,
  passphrase: string
): string {
  if (typeof passphrase !== 'string' || passphrase.length < 8) {
    throw new Error('La password del backup deve avere almeno 8 caratteri.');
  }

  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = deriveBackupKey(passphrase, salt);

  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(BACKUP_AAD);
  const ct = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  const envelope: BackupEnvelopeV1 = {
    format: BACKUP_FORMAT,
    kdf: 'scrypt',
    kdfParams: { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, keyLen: 32 },
    saltBase64: salt.toString('base64'),
    alg: 'AES-256-GCM',
    ivBase64: iv.toString('base64'),
    tagBase64: tag.toString('base64'),
    ciphertextBase64: ct.toString('base64'),
  };

  return JSON.stringify(envelope, null, 2);
}

export function decryptPortableBackup(
  serialized: string,
  passphrase: string
): PortableBackupPayload {
  if (typeof passphrase !== 'string' || passphrase.length < 8) {
    throw new Error('Inserisci la password del backup (almeno 8 caratteri).');
  }

  let parsed: Partial<BackupEnvelopeV1>;
  try {
    parsed = JSON.parse(serialized) as Partial<BackupEnvelopeV1>;
  } catch {
    throw new Error('File di backup non valido o corrotto.');
  }

  if (
    parsed.format !== BACKUP_FORMAT ||
    parsed.kdf !== 'scrypt' ||
    parsed.alg !== 'AES-256-GCM' ||
    !parsed.kdfParams ||
    typeof parsed.saltBase64 !== 'string' ||
    typeof parsed.ivBase64 !== 'string' ||
    typeof parsed.tagBase64 !== 'string' ||
    typeof parsed.ciphertextBase64 !== 'string'
  ) {
    throw new Error('Formato backup non riconosciuto.');
  }

  const salt = Buffer.from(parsed.saltBase64, 'base64');
  const iv = Buffer.from(parsed.ivBase64, 'base64');
  const tag = Buffer.from(parsed.tagBase64, 'base64');
  const ct = Buffer.from(parsed.ciphertextBase64, 'base64');
  const key = deriveBackupKey(
    passphrase,
    salt,
    parsed.kdfParams.N,
    parsed.kdfParams.r,
    parsed.kdfParams.p
  );

  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(BACKUP_AAD);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ct), decipher.final()]);
    const payload = JSON.parse(plain.toString('utf8')) as PortableBackupPayload;
    if (
      payload.v !== 1 ||
      !payload.appState?.config ||
      typeof payload.signalStoreJson !== 'string'
    ) {
      throw new Error('Contenuto backup incompleto.');
    }
    return payload;
  } catch {
    throw new Error('Password errata o file di backup danneggiato.');
  }
}
