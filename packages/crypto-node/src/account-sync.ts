import { scryptSync } from 'node:crypto';
import type { ChatMessage } from '@app/shared';
import { Aes256GcmStorageCipher } from './storage-cipher.js';

const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

interface SyncHistoryEnvelope {
  v: 1;
  messages: ChatMessage[];
}

/**
 * Derives a client-only 256-bit vault-sync key from the user's account password
 * and a random server-stored sync salt. The server never learns this key.
 */
export function deriveVaultSyncKey(
  password: string,
  syncSaltBase64: string
): Buffer {
  if (!password) {
    throw new Error('Password richiesta per derivare chiave sync');
  }
  const salt = Buffer.from(syncSaltBase64, 'base64');
  if (salt.length < 16) {
    throw new Error('syncSalt non valido');
  }
  return scryptSync(`vault-sync-v1:${password}`, salt, 32, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
}

export function encryptVaultSyncHistory(
  messages: ChatMessage[],
  syncKey: Buffer
): string {
  const cipher = new Aes256GcmStorageCipher(syncKey);
  const payload: SyncHistoryEnvelope = {
    v: 1,
    messages,
  };
  return cipher.encrypt(JSON.stringify(payload));
}

export function decryptVaultSyncHistory(
  ciphertextJson: string,
  syncKey: Buffer
): ChatMessage[] {
  const cipher = new Aes256GcmStorageCipher(syncKey);
  const parsed = JSON.parse(
    cipher.decrypt(ciphertextJson)
  ) as Partial<SyncHistoryEnvelope>;
  if (parsed.v !== 1 || !Array.isArray(parsed.messages)) {
    throw new Error('Contenuto vault sync non valido');
  }
  return parsed.messages;
}
