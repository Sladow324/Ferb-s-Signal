import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  Direction,
  IdentityChange,
  IdentityKeyPair,
  IdentityKeyStore,
  KyberPreKeyRecord,
  KyberPreKeyStore,
  PreKeyRecord,
  PreKeyStore,
  PrivateKey,
  ProtocolAddress,
  PublicKey,
  SessionRecord,
  SessionStore,
  SignedPreKeyRecord,
  SignedPreKeyStore,
} from '@signalapp/libsignal-client';
import type { StorageCipher } from './storage-cipher.js';

interface SerializedSignalState {
  selfId?: string;
  deviceId?: number;
  registrationId?: number;
  identityKeyPairBase64?: string;
  nextPreKeyId: number;
  nextSignedPreKeyId: number;
  nextKyberPreKeyId: number;
  identities: Record<string, string>;
  sessions: Record<string, string>;
  preKeys: Record<string, string>;
  signedPreKeys: Record<string, string>;
  kyberPreKeys: Record<string, string>;
  usedKyberPreKeys: Record<string, string[]>;
}

const DEFAULT_STATE = (): SerializedSignalState => ({
  nextPreKeyId: 1,
  nextSignedPreKeyId: 1,
  nextKyberPreKeyId: 1,
  identities: {},
  sessions: {},
  preKeys: {},
  signedPreKeys: {},
  kyberPreKeys: {},
  usedKyberPreKeys: {},
});

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

function addrKey(address: ProtocolAddress): string {
  return address.toString();
}

export class JsonSignalStore {
  private readonly filePath?: string;
  private readonly cipher?: StorageCipher;
  private state: SerializedSignalState;

  readonly identityStore: IdentityKeyStore;
  readonly sessionStore: SessionStore;
  readonly preKeyStore: PreKeyStore;
  readonly signedPreKeyStore: SignedPreKeyStore;
  readonly kyberPreKeyStore: KyberPreKeyStore;

  constructor(filePath?: string, cipher?: StorageCipher) {
    this.filePath = filePath;
    this.cipher = cipher;
    const { state, needsMigration } = this.loadFromDisk();
    this.state = state;
    if (needsMigration) {
      this.persist();
    }

    const store = this;

    this.identityStore = new (class extends IdentityKeyStore {
      async getIdentityKey(): Promise<PrivateKey> {
        return store.getIdentityKeyPair().privateKey;
      }

      async getLocalRegistrationId(): Promise<number> {
        if (store.state.registrationId === undefined) {
          throw new Error('Signal store non inizializzato: registrationId mancante');
        }
        return store.state.registrationId;
      }

      async saveIdentity(
        name: ProtocolAddress,
        key: PublicKey
      ): Promise<IdentityChange> {
        const keyId = addrKey(name);
        const existingB64 = store.state.identities[keyId];
        const newB64 = toBase64(key.serialize());
        if (!existingB64) {
          store.state.identities[keyId] = newB64;
          store.persist();
          return IdentityChange.NewOrUnchanged;
        }
        const existingKey = PublicKey.deserialize(fromBase64(existingB64));
        if (existingKey.equals(key)) {
          return IdentityChange.NewOrUnchanged;
        }
        store.state.identities[keyId] = newB64;
        store.persist();
        return IdentityChange.ReplacedExisting;
      }

      async isTrustedIdentity(
        name: ProtocolAddress,
        key: PublicKey,
        _direction: Direction
      ): Promise<boolean> {
        const existingB64 = store.state.identities[addrKey(name)];
        if (!existingB64) {
          // Strict TOFU: first identity seen for this peer is trusted.
          return true;
        }
        const existingKey = PublicKey.deserialize(fromBase64(existingB64));
        return existingKey.equals(key);
      }

      async getIdentity(name: ProtocolAddress): Promise<PublicKey | null> {
        const b64 = store.state.identities[addrKey(name)];
        return b64 ? PublicKey.deserialize(fromBase64(b64)) : null;
      }
    })();

    this.sessionStore = new (class extends SessionStore {
      async saveSession(
        name: ProtocolAddress,
        record: SessionRecord
      ): Promise<void> {
        store.state.sessions[addrKey(name)] = toBase64(record.serialize());
        store.persist();
      }

      async getSession(name: ProtocolAddress): Promise<SessionRecord | null> {
        const b64 = store.state.sessions[addrKey(name)];
        return b64 ? SessionRecord.deserialize(fromBase64(b64)) : null;
      }

      async getExistingSessions(
        addresses: ProtocolAddress[]
      ): Promise<SessionRecord[]> {
        const result: SessionRecord[] = [];
        for (const addr of addresses) {
          const rec = await this.getSession(addr);
          if (rec) {
            result.push(rec);
          }
        }
        return result;
      }
    })();

    this.preKeyStore = new (class extends PreKeyStore {
      async savePreKey(id: number, record: PreKeyRecord): Promise<void> {
        store.state.preKeys[String(id)] = toBase64(record.serialize());
        store.persist();
      }

      async getPreKey(id: number): Promise<PreKeyRecord> {
        const b64 = store.state.preKeys[String(id)];
        if (!b64) {
          throw new Error(`PreKey ${id} non trovata`);
        }
        return PreKeyRecord.deserialize(fromBase64(b64));
      }

      async removePreKey(id: number): Promise<void> {
        delete store.state.preKeys[String(id)];
        store.persist();
      }
    })();

    this.signedPreKeyStore = new (class extends SignedPreKeyStore {
      async saveSignedPreKey(
        id: number,
        record: SignedPreKeyRecord
      ): Promise<void> {
        store.state.signedPreKeys[String(id)] = toBase64(record.serialize());
        store.persist();
      }

      async getSignedPreKey(id: number): Promise<SignedPreKeyRecord> {
        const b64 = store.state.signedPreKeys[String(id)];
        if (!b64) {
          throw new Error(`SignedPreKey ${id} non trovata`);
        }
        return SignedPreKeyRecord.deserialize(fromBase64(b64));
      }
    })();

    this.kyberPreKeyStore = new (class extends KyberPreKeyStore {
      async saveKyberPreKey(
        kyberPreKeyId: number,
        record: KyberPreKeyRecord
      ): Promise<void> {
        store.state.kyberPreKeys[String(kyberPreKeyId)] = toBase64(
          record.serialize()
        );
        store.persist();
      }

      async getKyberPreKey(kyberPreKeyId: number): Promise<KyberPreKeyRecord> {
        const b64 = store.state.kyberPreKeys[String(kyberPreKeyId)];
        if (!b64) {
          throw new Error(`KyberPreKey ${kyberPreKeyId} non trovata`);
        }
        return KyberPreKeyRecord.deserialize(fromBase64(b64));
      }

      async markKyberPreKeyUsed(
        kyberPreKeyId: number,
        signedPreKeyId: number,
        baseKey: PublicKey
      ): Promise<void> {
        const k = String(kyberPreKeyId);
        const entry = `${signedPreKeyId}:${toBase64(baseKey.serialize())}`;
        const existing = store.state.usedKyberPreKeys[k] ?? [];
        if (existing.includes(entry)) {
          throw new Error(
            `KyberPreKey ${kyberPreKeyId} già usata per la stessa baseKey`
          );
        }
        existing.push(entry);
        store.state.usedKyberPreKeys[k] = existing;
        store.persist();
      }
    })();
  }

  private loadFromDisk(): {
    state: SerializedSignalState;
    needsMigration: boolean;
  } {
    if (!this.filePath || !existsSync(this.filePath)) {
      return { state: DEFAULT_STATE(), needsMigration: false };
    }
    const raw = readFileSync(this.filePath, 'utf8');
    let jsonText = raw;
    let needsMigration = false;

    const looksEncrypted = raw.includes('"ASIG_ENC_V1"');
    if (this.cipher) {
      if (this.cipher.isEncrypted(raw)) {
        jsonText = this.cipher.decrypt(raw);
      } else {
        // Legacy plaintext file: load and migrate to AES-256-GCM on disk.
        needsMigration = true;
      }
    } else if (looksEncrypted) {
      throw new Error(
        'Store cifrato (ASIG_ENC_V1) ma nessuna chiave di decifratura fornita'
      );
    }

    const parsed = JSON.parse(jsonText) as Partial<SerializedSignalState>;
    return {
      state: {
        ...DEFAULT_STATE(),
        ...parsed,
      },
      needsMigration,
    };
  }

  private persist(): void {
    if (!this.filePath) {
      return;
    }
    const dir = dirname(this.filePath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    const json = JSON.stringify(this.state, null, 2);
    const out = this.cipher ? this.cipher.encrypt(json) : json;
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    writeFileSync(tmpPath, out, { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpPath, this.filePath);
  }

  hasIdentity(): boolean {
    return (
      this.state.registrationId !== undefined &&
      this.state.identityKeyPairBase64 !== undefined
    );
  }

  setIdentity(
    selfId: string,
    deviceId: number,
    registrationId: number,
    keyPair: IdentityKeyPair
  ): void {
    this.state.selfId = selfId;
    this.state.deviceId = deviceId;
    this.state.registrationId = registrationId;
    this.state.identityKeyPairBase64 = toBase64(keyPair.serialize());
    this.persist();
  }

  getIdentityKeyPair(): IdentityKeyPair {
    if (!this.state.identityKeyPairBase64) {
      throw new Error('Signal store non inizializzato: identityKeyPair mancante');
    }
    return IdentityKeyPair.deserialize(
      fromBase64(this.state.identityKeyPairBase64)
    );
  }

  getRegistrationId(): number {
    if (this.state.registrationId === undefined) {
      throw new Error('Signal store non inizializzato: registrationId mancante');
    }
    return this.state.registrationId;
  }

  getSelfMetadata(): { selfId: string; deviceId: number } | null {
    if (!this.state.selfId || this.state.deviceId === undefined) {
      return null;
    }
    return { selfId: this.state.selfId, deviceId: this.state.deviceId };
  }

  allocatePreKeyId(): number {
    const id = this.state.nextPreKeyId++;
    this.persist();
    return id;
  }

  allocateSignedPreKeyId(): number {
    const id = this.state.nextSignedPreKeyId++;
    this.persist();
    return id;
  }

  allocateKyberPreKeyId(): number {
    const id = this.state.nextKyberPreKeyId++;
    this.persist();
    return id;
  }

  listPreKeyIds(): number[] {
    return Object.keys(this.state.preKeys)
      .map((k) => Number(k))
      .sort((a, b) => a - b);
  }

  listSignedPreKeyIds(): number[] {
    return Object.keys(this.state.signedPreKeys)
      .map((k) => Number(k))
      .sort((a, b) => a - b);
  }

  listKyberPreKeyIds(): number[] {
    return Object.keys(this.state.kyberPreKeys)
      .map((k) => Number(k))
      .sort((a, b) => a - b);
  }

  exportStateJson(): string {
    return JSON.stringify(this.state);
  }

  importStateJson(json: string): void {
    const parsed = JSON.parse(json) as Partial<SerializedSignalState>;
    this.state = {
      ...DEFAULT_STATE(),
      ...parsed,
    };
    this.persist();
  }
}
