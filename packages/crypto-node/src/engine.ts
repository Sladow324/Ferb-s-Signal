import { randomInt } from 'node:crypto';
import {
  Aci,
  CiphertextMessageType,
  Fingerprint,
  IdentityKeyPair,
  KEMKeyPair,
  KEMPublicKey,
  KyberPreKeyRecord,
  PreKeyBundle,
  PreKeyRecord,
  PreKeySignalMessage,
  PrivateKey,
  ProtocolAddress,
  PublicKey,
  SignalMessage,
  SignedPreKeyRecord,
  processPreKeyBundle,
  signalDecrypt,
  signalDecryptPreKey,
  signalEncrypt,
} from '@signalapp/libsignal-client';
import type {
  CryptoBridge,
  CryptoInitParams,
  CryptoInitResult,
  DecryptResult,
  DeviceId,
  EncryptResult,
  PeerId,
  PreKeyBundleDTO,
} from '@app/shared';
import { JsonSignalStore } from './stores.js';
import type { StorageCipher } from './storage-cipher.js';

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

function makeAddress(peerId: PeerId, deviceId: DeviceId): ProtocolAddress {
  return ProtocolAddress.new(Aci.fromUuid(peerId), deviceId);
}

const PREKEY_BATCH_SIZE = 5;

export class SignalPqEngine implements CryptoBridge {
  private readonly store: JsonSignalStore;
  private selfId?: PeerId;
  private deviceId?: DeviceId;
  private localAddress?: ProtocolAddress;

  constructor(storeOrPath?: JsonSignalStore | string, cipher?: StorageCipher) {
    this.store =
      typeof storeOrPath === 'string'
        ? new JsonSignalStore(storeOrPath, cipher)
        : (storeOrPath ?? new JsonSignalStore(undefined, cipher));
  }

  async init(params: CryptoInitParams): Promise<CryptoInitResult> {
    this.selfId = params.selfId;
    this.deviceId = params.deviceId;
    this.localAddress = makeAddress(params.selfId, params.deviceId);

    const existingMeta = this.store.getSelfMetadata();
    if (
      !this.store.hasIdentity() ||
      (existingMeta &&
        (existingMeta.selfId !== params.selfId ||
          existingMeta.deviceId !== params.deviceId))
    ) {
      const registrationId = randomInt(1, 16380);
      const identityKeyPair = IdentityKeyPair.generate();
      this.store.setIdentity(
        params.selfId,
        params.deviceId,
        registrationId,
        identityKeyPair
      );
      await this.ensureSignedPreKey();
      await this.ensureKyberPreKey();
      await this.replenishOneTimePreKeys();
    } else {
      await this.ensureSignedPreKey();
      await this.ensureKyberPreKey();
      await this.replenishOneTimePreKeys();
    }

    const idPair = this.store.getIdentityKeyPair();
    return {
      registrationId: this.store.getRegistrationId(),
      identityKeyBase64: toBase64(idPair.publicKey.serialize()),
    };
  }

  private assertInitialized(): {
    selfId: PeerId;
    deviceId: DeviceId;
    localAddress: ProtocolAddress;
  } {
    if (!this.selfId || this.deviceId === undefined || !this.localAddress) {
      throw new Error('SignalPqEngine non inizializzato: chiama init() prima');
    }
    return {
      selfId: this.selfId,
      deviceId: this.deviceId,
      localAddress: this.localAddress,
    };
  }

  private async ensureSignedPreKey(): Promise<SignedPreKeyRecord> {
    const ids = this.store.listSignedPreKeyIds();
    if (ids.length > 0) {
      return this.store.signedPreKeyStore.getSignedPreKey(ids[ids.length - 1]);
    }
    const idPair = this.store.getIdentityKeyPair();
    const keyPair = PrivateKey.generate();
    const pubKey = keyPair.getPublicKey();
    const sig = idPair.privateKey.sign(pubKey.serialize());
    const id = this.store.allocateSignedPreKeyId();
    const record = SignedPreKeyRecord.new(id, Date.now(), pubKey, keyPair, sig);
    await this.store.signedPreKeyStore.saveSignedPreKey(id, record);
    return record;
  }

  private async ensureKyberPreKey(): Promise<KyberPreKeyRecord> {
    const ids = this.store.listKyberPreKeyIds();
    if (ids.length > 0) {
      return this.store.kyberPreKeyStore.getKyberPreKey(ids[ids.length - 1]);
    }
    const idPair = this.store.getIdentityKeyPair();
    const kemPair = KEMKeyPair.generate();
    const sig = idPair.privateKey.sign(kemPair.getPublicKey().serialize());
    const id = this.store.allocateKyberPreKeyId();
    const record = KyberPreKeyRecord.new(id, Date.now(), kemPair, sig);
    await this.store.kyberPreKeyStore.saveKyberPreKey(id, record);
    return record;
  }

  private async replenishOneTimePreKeys(): Promise<void> {
    const existing = this.store.listPreKeyIds();
    const needed = Math.max(0, PREKEY_BATCH_SIZE - existing.length);
    for (let i = 0; i < needed; i++) {
      const priv = PrivateKey.generate();
      const id = this.store.allocatePreKeyId();
      const record = PreKeyRecord.new(id, priv.getPublicKey(), priv);
      await this.store.preKeyStore.savePreKey(id, record);
    }
  }

  async createPreKeyBundle(params?: {
    includeOneTimePreKey?: boolean;
  }): Promise<PreKeyBundleDTO> {
    const { deviceId } = this.assertInitialized();
    const idPair = this.store.getIdentityKeyPair();
    const signedPreKey = await this.ensureSignedPreKey();
    const kyberPreKey = await this.ensureKyberPreKey();

    let oneTimePreKeyId: number | undefined;
    let oneTimePreKey: string | undefined;

    if (params?.includeOneTimePreKey !== false) {
      await this.replenishOneTimePreKeys();
      const ids = this.store.listPreKeyIds();
      if (ids.length > 0) {
        const preKey = await this.store.preKeyStore.getPreKey(ids[0]);
        oneTimePreKeyId = preKey.id();
        oneTimePreKey = toBase64(preKey.publicKey().serialize());
      }
    }

    return {
      registrationId: this.store.getRegistrationId(),
      deviceId,
      identityKey: toBase64(idPair.publicKey.serialize()),
      signedPreKeyId: signedPreKey.id(),
      signedPreKey: toBase64(signedPreKey.publicKey().serialize()),
      signedPreKeySignature: toBase64(signedPreKey.signature()),
      kyberPreKeyId: kyberPreKey.id(),
      kyberPreKey: toBase64(kyberPreKey.publicKey().serialize()),
      kyberPreKeySignature: toBase64(kyberPreKey.signature()),
      oneTimePreKeyId,
      oneTimePreKey,
    };
  }

  async hasSession(peerId: PeerId, peerDeviceId: DeviceId): Promise<boolean> {
    this.assertInitialized();
    const session = await this.store.sessionStore.getSession(
      makeAddress(peerId, peerDeviceId)
    );
    return session !== null && session.hasCurrentState();
  }

  async establishSession(
    peerId: PeerId,
    peerDeviceId: DeviceId,
    bundleDto: PreKeyBundleDTO
  ): Promise<void> {
    const { localAddress } = this.assertInitialized();
    const remoteAddress = makeAddress(peerId, peerDeviceId);

    const bundle = PreKeyBundle.new(
      bundleDto.registrationId,
      bundleDto.deviceId,
      bundleDto.oneTimePreKeyId ?? null,
      bundleDto.oneTimePreKey
        ? PublicKey.deserialize(fromBase64(bundleDto.oneTimePreKey))
        : null,
      bundleDto.signedPreKeyId,
      PublicKey.deserialize(fromBase64(bundleDto.signedPreKey)),
      fromBase64(bundleDto.signedPreKeySignature),
      PublicKey.deserialize(fromBase64(bundleDto.identityKey)),
      bundleDto.kyberPreKeyId,
      KEMPublicKey.deserialize(fromBase64(bundleDto.kyberPreKey)),
      fromBase64(bundleDto.kyberPreKeySignature)
    );

    await processPreKeyBundle(
      bundle,
      remoteAddress,
      localAddress,
      this.store.sessionStore,
      this.store.identityStore
    );
  }

  async encryptMessage(
    peerId: PeerId,
    peerDeviceId: DeviceId,
    plaintext: string
  ): Promise<EncryptResult> {
    const { localAddress } = this.assertInitialized();
    const remoteAddress = makeAddress(peerId, peerDeviceId);
    const bytes = new Uint8Array(Buffer.from(plaintext, 'utf8'));

    const ciphertext = await signalEncrypt(
      bytes,
      remoteAddress,
      localAddress,
      this.store.sessionStore,
      this.store.identityStore
    );

    const msgType = ciphertext.type();
    if (
      msgType !== CiphertextMessageType.Whisper &&
      msgType !== CiphertextMessageType.PreKey
    ) {
      throw new Error(`Tipo messaggio cifrato non supportato: ${msgType}`);
    }

    return {
      messageType: msgType,
      bodyBase64: toBase64(ciphertext.serialize()),
    };
  }

  async decryptMessage(
    peerId: PeerId,
    peerDeviceId: DeviceId,
    messageType: 2 | 3,
    bodyBase64: string
  ): Promise<DecryptResult> {
    const { localAddress } = this.assertInitialized();
    const remoteAddress = makeAddress(peerId, peerDeviceId);
    const raw = fromBase64(bodyBase64);

    if (messageType === CiphertextMessageType.PreKey) {
      const preKeyMsg = PreKeySignalMessage.deserialize(raw);
      const plaintextBytes = await signalDecryptPreKey(
        preKeyMsg,
        remoteAddress,
        localAddress,
        this.store.sessionStore,
        this.store.identityStore,
        this.store.preKeyStore,
        this.store.signedPreKeyStore,
        this.store.kyberPreKeyStore
      );
      return {
        plaintext: Buffer.from(plaintextBytes).toString('utf8'),
        pqRatchetBytes: 0,
      };
    }

    if (messageType === CiphertextMessageType.Whisper) {
      const signalMsg = SignalMessage.deserialize(raw);
      const pqRatchetBytes = signalMsg.pqRatchet().length;
      const plaintextBytes = await signalDecrypt(
        signalMsg,
        remoteAddress,
        localAddress,
        this.store.sessionStore,
        this.store.identityStore
      );
      return {
        plaintext: Buffer.from(plaintextBytes).toString('utf8'),
        pqRatchetBytes,
      };
    }

    throw new Error(`Tipo messaggio ricevuto non valido: ${messageType}`);
  }

  async getSafetyNumber(
    peerId: PeerId,
    peerDeviceId: DeviceId
  ): Promise<string | null> {
    const { selfId } = this.assertInitialized();
    const remoteAddress = makeAddress(peerId, peerDeviceId);
    const remoteIdentity = await this.store.identityStore.getIdentity(
      remoteAddress
    );
    if (!remoteIdentity) {
      return null;
    }

    const localIdentity = this.store.getIdentityKeyPair().publicKey;
    const localAci = Aci.fromUuid(selfId);
    const remoteAci = Aci.fromUuid(peerId);

    const fp = Fingerprint.new(
      5200,
      2,
      localAci.getServiceIdBinary(),
      localIdentity,
      remoteAci.getServiceIdBinary(),
      remoteIdentity
    );

    return fp.displayableFingerprint().toString();
  }

  exportStoreJson(): string {
    return this.store.exportStateJson();
  }

  importStoreJson(json: string): void {
    this.store.importStateJson(json);
    const meta = this.store.getSelfMetadata();
    if (meta) {
      this.selfId = meta.selfId;
      this.deviceId = meta.deviceId;
      this.localAddress = makeAddress(meta.selfId, meta.deviceId);
    }
  }
}
