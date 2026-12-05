import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AttachmentPointer,
  ChatMessage,
  ClosedPairConfig,
  PersistedAppState,
  RelayHostSettings,
} from '@app/shared';
import type { StorageCipher } from './storage-cipher.js';

export interface StoredAttachmentRecord {
  pointer: AttachmentPointer;
  localBlobPath: string | null;
  downloaded: boolean;
}

/**
 * AES-256-GCM encrypted SQLite database (`node:sqlite`) storing app config,
 * encrypted message history, and E2EE attachment metadata/pointers.
 */
export class EncryptedVaultDb {
  private readonly db: DatabaseSync;

  constructor(
    private readonly dbPath: string,
    private readonly cipher: StorageCipher
  ) {
    const dir = dirname(dbPath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS kv_store (
        key TEXT PRIMARY KEY,
        value_enc TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        peer_id TEXT NOT NULL,
        direction TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        status TEXT NOT NULL,
        payload_enc TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_messages_ts ON messages(timestamp);

      CREATE TABLE IF NOT EXISTS attachments (
        id TEXT PRIMARY KEY,
        size_bytes INTEGER NOT NULL,
        encrypted_size_bytes INTEGER NOT NULL,
        local_blob_path TEXT,
        downloaded INTEGER NOT NULL DEFAULT 0,
        meta_enc TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
  }

  private getKv<T>(key: string): T | null {
    const row = this.db
      .prepare('SELECT value_enc FROM kv_store WHERE key = ?')
      .get(key) as { value_enc: string } | undefined;
    if (!row) {
      return null;
    }
    return JSON.parse(this.cipher.decrypt(row.value_enc)) as T;
  }

  private setKv(key: string, value: unknown): void {
    const enc = this.cipher.encrypt(JSON.stringify(value));
    this.db
      .prepare(
        `INSERT INTO kv_store (key, value_enc, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_enc = excluded.value_enc, updated_at = excluded.updated_at`
      )
      .run(key, enc, Date.now());
  }

  loadState(): PersistedAppState | null {
    const config = this.getKv<ClosedPairConfig>('config');
    if (!config) {
      return null;
    }
    const host = this.getKv<RelayHostSettings | null>('host') ?? undefined;
    const verifiedSafetyNumber = this.getKv<string | null>(
      'verifiedSafetyNumber'
    );

    const attachmentStatusMap = new Map<string, boolean>();
    const attRows = this.db
      .prepare('SELECT id, downloaded, local_blob_path FROM attachments')
      .all() as Array<{
      id: string;
      downloaded: number;
      local_blob_path: string | null;
    }>;
    for (const r of attRows) {
      attachmentStatusMap.set(
        r.id,
        r.downloaded === 1 && Boolean(r.local_blob_path && existsSync(r.local_blob_path))
      );
    }

    const msgRows = this.db
      .prepare('SELECT payload_enc FROM messages ORDER BY timestamp ASC')
      .all() as Array<{ payload_enc: string }>;

    const messages: ChatMessage[] = msgRows.map((row) => {
      const msg = JSON.parse(this.cipher.decrypt(row.payload_enc)) as ChatMessage;
      const status = msg.status ?? 'sent';
      if (msg.attachment) {
        const isLocallyAvailable = attachmentStatusMap.get(msg.attachment.id);
        const transferState = isLocallyAvailable
          ? 'downloaded'
          : msg.attachment.transferState === 'downloaded'
            ? 'remote'
            : msg.attachment.transferState;
        return {
          ...msg,
          status,
          attachment: {
            ...msg.attachment,
            transferState,
          },
        };
      }
      return { ...msg, status };
    });

    return {
      config,
      host,
      messages,
      verifiedSafetyNumber: verifiedSafetyNumber ?? null,
    };
  }

  saveState(state: PersistedAppState): void {
    const upsertMsg = this.db.prepare(
      `INSERT INTO messages (id, peer_id, direction, timestamp, status, payload_enc)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         status = excluded.status,
         payload_enc = excluded.payload_enc`
    );

    const upsertAtt = this.db.prepare(
      `INSERT INTO attachments (id, size_bytes, encrypted_size_bytes, local_blob_path, downloaded, meta_enc, created_at)
       VALUES (?, ?, ?, NULL, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         meta_enc = excluded.meta_enc`
    );

    this.db.exec('BEGIN');
    try {
      this.setKv('config', state.config);
      this.setKv('host', state.host ?? null);
      this.setKv('verifiedSafetyNumber', state.verifiedSafetyNumber ?? null);

      for (const msg of state.messages) {
        const payloadEnc = this.cipher.encrypt(JSON.stringify(msg));
        upsertMsg.run(
          msg.id,
          state.config.peerId,
          msg.direction,
          msg.timestamp,
          msg.status ?? 'sent',
          payloadEnc
        );

        if (msg.attachment) {
          const pointer: AttachmentPointer = {
            id: msg.attachment.id,
            fileName: msg.attachment.fileName,
            mimeType: msg.attachment.mimeType,
            kind: msg.attachment.kind,
            sizeBytes: msg.attachment.sizeBytes,
            encryptedSizeBytes: msg.attachment.encryptedSizeBytes,
            keyBase64: msg.attachment.keyBase64,
            nonceBase64: msg.attachment.nonceBase64,
            ciphertextSha256: msg.attachment.ciphertextSha256,
          };
          upsertAtt.run(
            pointer.id,
            pointer.sizeBytes,
            pointer.encryptedSizeBytes,
            msg.attachment.transferState === 'downloaded' ? 1 : 0,
            this.cipher.encrypt(JSON.stringify(pointer)),
            msg.timestamp
          );
        }
      }

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  upsertAttachmentRecord(
    pointer: AttachmentPointer,
    localBlobPath: string | null,
    downloaded: boolean
  ): void {
    const metaEnc = this.cipher.encrypt(JSON.stringify(pointer));
    this.db
      .prepare(
        `INSERT INTO attachments (id, size_bytes, encrypted_size_bytes, local_blob_path, downloaded, meta_enc, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           local_blob_path = COALESCE(excluded.local_blob_path, attachments.local_blob_path),
           downloaded = MAX(attachments.downloaded, excluded.downloaded),
           meta_enc = excluded.meta_enc`
      )
      .run(
        pointer.id,
        pointer.sizeBytes,
        pointer.encryptedSizeBytes,
        localBlobPath,
        downloaded ? 1 : 0,
        metaEnc,
        Date.now()
      );
  }

  getAttachmentRecord(id: string): StoredAttachmentRecord | null {
    const row = this.db
      .prepare(
        'SELECT local_blob_path, downloaded, meta_enc FROM attachments WHERE id = ?'
      )
      .get(id) as
      | {
          local_blob_path: string | null;
          downloaded: number;
          meta_enc: string;
        }
      | undefined;

    if (!row) {
      return null;
    }

    return {
      pointer: JSON.parse(this.cipher.decrypt(row.meta_enc)) as AttachmentPointer,
      localBlobPath: row.local_blob_path,
      downloaded: row.downloaded === 1,
    };
  }

  getStats(): { dbPath: string; messageCount: number; attachmentCount: number } {
    const msgRow = this.db
      .prepare('SELECT COUNT(*) as cnt FROM messages')
      .get() as { cnt: number };
    const attRow = this.db
      .prepare('SELECT COUNT(*) as cnt FROM attachments')
      .get() as { cnt: number };
    return {
      dbPath: this.dbPath,
      messageCount: Number(msgRow?.cnt ?? 0),
      attachmentCount: Number(attRow?.cnt ?? 0),
    };
  }

  clearAll(): void {
    this.db.exec('DELETE FROM kv_store; DELETE FROM messages; DELETE FROM attachments;');
  }

  close(): void {
    this.db.close();
  }
}
