import type { DeviceId, PeerId, PreKeyBundleDTO } from './protocol.js';

export interface CryptoInitParams {
  selfId: PeerId;
  deviceId: DeviceId;
  storageKey?: string;
}

export interface CryptoInitResult {
  registrationId: number;
  identityKeyBase64: string;
}

export interface EncryptResult {
  messageType: 2 | 3;
  bodyBase64: string;
}

export interface DecryptResult {
  plaintext: string;
  pqRatchetBytes: number;
}

/**
 * Platform-agnostic Signal PQXDH + SPQR cryptographic bridge.
 * Implemented by `@app/crypto-node` in Electron (Windows/macOS)
 * and by native Capacitor plugins on Android / iOS.
 */
export interface CryptoBridge {
  init(params: CryptoInitParams): Promise<CryptoInitResult>;
  createPreKeyBundle(params?: {
    includeOneTimePreKey?: boolean;
  }): Promise<PreKeyBundleDTO>;
  hasSession(peerId: PeerId, peerDeviceId: DeviceId): Promise<boolean>;
  establishSession(
    peerId: PeerId,
    peerDeviceId: DeviceId,
    bundle: PreKeyBundleDTO
  ): Promise<void>;
  encryptMessage(
    peerId: PeerId,
    peerDeviceId: DeviceId,
    plaintext: string
  ): Promise<EncryptResult>;
  decryptMessage(
    peerId: PeerId,
    peerDeviceId: DeviceId,
    messageType: 2 | 3,
    bodyBase64: string
  ): Promise<DecryptResult>;
  getSafetyNumber(peerId: PeerId, peerDeviceId: DeviceId): Promise<string | null>;
}
