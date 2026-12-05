import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export interface StorageCipher {
  encrypt(plaintext: string): string;
  decrypt(serialized: string): string;
  isEncrypted(serialized: string): boolean;
}

interface EncryptedBlobV1 {
  format: 'ASIG_ENC_V1';
  alg: 'AES-256-GCM';
  iv: string;
  tag: string;
  ciphertext: string;
}

const FORMAT_TAG = 'ASIG_ENC_V1';
const AAD = Buffer.from('applicativo-signal-store-v1', 'utf8');

/**
 * Authenticated encryption at rest (AES-256-GCM) for local Signal keystores
 * and desktop application state files.
 */
export class Aes256GcmStorageCipher implements StorageCipher {
  private readonly key: Buffer;

  constructor(key: Buffer) {
    if (!Buffer.isBuffer(key) || key.length !== 32) {
      throw new Error('Aes256GcmStorageCipher richiede una chiave di 32 byte');
    }
    this.key = Buffer.from(key);
  }

  isEncrypted(serialized: string): boolean {
    try {
      const parsed = JSON.parse(serialized) as Partial<EncryptedBlobV1>;
      return parsed.format === FORMAT_TAG && parsed.alg === 'AES-256-GCM';
    } catch {
      return false;
    }
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(AAD);
    const encrypted = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();

    const payload: EncryptedBlobV1 = {
      format: FORMAT_TAG,
      alg: 'AES-256-GCM',
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: encrypted.toString('base64'),
    };
    return JSON.stringify(payload, null, 2);
  }

  decrypt(serialized: string): string {
    const parsed = JSON.parse(serialized) as Partial<EncryptedBlobV1>;
    if (
      parsed.format !== FORMAT_TAG ||
      parsed.alg !== 'AES-256-GCM' ||
      typeof parsed.iv !== 'string' ||
      typeof parsed.tag !== 'string' ||
      typeof parsed.ciphertext !== 'string'
    ) {
      throw new Error('Formato file cifrato non valido');
    }

    const iv = Buffer.from(parsed.iv, 'base64');
    const tag = Buffer.from(parsed.tag, 'base64');
    const ciphertext = Buffer.from(parsed.ciphertext, 'base64');

    const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  }
}
