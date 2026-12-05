export type PeerId = string;
export type DeviceId = number;

/**
 * Public pre-key bundle for PQXDH session establishment.
 * Contains only public keys and signatures (never private secrets).
 */
export interface PreKeyBundleDTO {
  registrationId: number;
  deviceId: DeviceId;
  identityKey: string;
  signedPreKeyId: number;
  signedPreKey: string;
  signedPreKeySignature: string;
  kyberPreKeyId: number;
  kyberPreKey: string;
  kyberPreKeySignature: string;
  oneTimePreKeyId?: number;
  oneTimePreKey?: string;
}

export interface EncryptedEnvelope {
  id: string;
  from: PeerId;
  fromDeviceId: DeviceId;
  to: PeerId;
  toDeviceId: DeviceId;
  /** 2 = SignalMessage (Whisper), 3 = PreKeySignalMessage (PQXDH) */
  messageType: 2 | 3;
  bodyBase64: string;
  timestamp: number;
}

export type MessageStatus =
  | 'sending'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed';

export type AttachmentKind = 'image' | 'video' | 'file';

export type AttachmentTransferState =
  | 'uploading'
  | 'remote'
  | 'downloading'
  | 'downloaded'
  | 'error';

export interface AttachmentPointer {
  id: string;
  fileName: string;
  mimeType: string;
  kind: AttachmentKind;
  sizeBytes: number;
  encryptedSizeBytes: number;
  keyBase64: string;
  nonceBase64: string;
  ciphertextSha256: string;
}

export interface AttachmentState extends AttachmentPointer {
  transferState: AttachmentTransferState;
  progress: number;
  errorMessage?: string;
}

export interface SignalWirePayload {
  v: 2;
  text: string;
  attachment?: AttachmentPointer;
  syncDirection?: 'out';
  originalMessageId?: string;
}

export interface AccountDeviceInfo {
  peerId: PeerId;
  deviceId: DeviceId;
  deviceName: string;
  bundle?: PreKeyBundleDTO;
  online: boolean;
  lastSeen: number;
}

export interface LoginRequest {
  username: string;
  password: string;
  deviceName: string;
  existingDeviceId?: DeviceId;
}

export interface LoginResponse {
  peerId: PeerId;
  selfName: string;
  peerIdOther: PeerId;
  peerNameOther: string;
  deviceId: DeviceId;
  sessionToken: string;
  syncSaltBase64: string;
}

export interface DevicesListResponse {
  selfDevices: AccountDeviceInfo[];
  peerDevices: AccountDeviceInfo[];
}

export interface VaultSyncDTO {
  version: number;
  updatedAt: number;
  ciphertextJson: string;
}

export interface ChatMessage {
  id: string;
  sender: PeerId;
  text: string;
  timestamp: number;
  direction: 'in' | 'out';
  pqProtected: boolean;
  status: MessageStatus;
  attachment?: AttachmentState;
}

export type WsClientEvent =
  | { type: 'auth'; token: string }
  | { type: 'send'; envelope: EncryptedEnvelope }
  | { type: 'ack'; id: string }
  | { type: 'read'; ids: string[] };

export type WsServerEvent =
  | { type: 'authenticated'; peerId: PeerId }
  | { type: 'envelope'; envelope: EncryptedEnvelope }
  | { type: 'ack'; id: string }
  | { type: 'receipt'; id: string; status: 'delivered' | 'read'; timestamp: number }
  | { type: 'peer_status'; peerId: PeerId; online: boolean }
  | { type: 'error'; message: string };

export const MAX_PLAINTEXT_BYTES = 2 * 1024 * 1024;
export const MAX_ENVELOPE_BODY_BASE64_LEN = 3_670_016;
export const MAX_ATTACHMENT_BYTES = 1024 * 1024 * 1024;
export const MAX_ENCRYPTED_ATTACHMENT_BYTES = MAX_ATTACHMENT_BYTES + 2 * 1024 * 1024;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export function isValidUuid(val: unknown): val is string {
  return typeof val === 'string' && UUID_RE.test(val);
}

export function isValidDeviceId(val: unknown): val is number {
  return typeof val === 'number' && Number.isInteger(val) && val >= 1 && val <= 127;
}

export function isValidBase64(val: unknown, maxLen = MAX_ENVELOPE_BODY_BASE64_LEN): val is string {
  return (
    typeof val === 'string' &&
    val.length > 0 &&
    val.length <= maxLen &&
    val.length % 4 === 0 &&
    BASE64_RE.test(val)
  );
}

export function isSafeTransportUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol === 'https:') {
      return true;
    }
    if (u.protocol !== 'http:') {
      return false;
    }
    const host = u.hostname.toLowerCase();
    if (host === '127.0.0.1' || host === 'localhost' || host === '::1') {
      return true;
    }
    // Tailscale CGNAT range 100.64.0.0/10 (already WireGuard encrypted)
    const parts = host.split('.');
    if (parts.length === 4 && parts.every((p) => /^\d+$/.test(p))) {
      const a = Number(parts[0]);
      const b = Number(parts[1]);
      if (a === 100 && b >= 64 && b <= 127) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export interface ClosedPairConfig {
  relayUrl: string;
  selfId: PeerId;
  selfName: string;
  selfDeviceId: DeviceId;
  authToken: string;
  peerId: PeerId;
  peerName: string;
  peerDeviceId: DeviceId;
  tlsFingerprint?: string;
}

export interface RelayHostAccounts {
  selfUsername: string;
  selfPassword: string;
  peerUsername: string;
  peerPassword: string;
}

export interface RelayHostSettings {
  enabled: boolean;
  port: number;
  peerToken: string;
  customPublicUrl?: string;
  enableTls?: boolean;
  tlsFingerprint?: string;
  accounts?: RelayHostAccounts;
}

export interface AccountSessionMeta {
  username: string;
  deviceName: string;
  syncSaltBase64: string;
  syncKeyBase64: string;
}

export interface PersistedAppState {
  config: ClosedPairConfig;
  host?: RelayHostSettings;
  account?: AccountSessionMeta;
  messages: ChatMessage[];
  verifiedSafetyNumber?: string | null;
}

export interface InvitePayload {
  v: 1;
  relayUrl: string;
  selfId: PeerId;
  selfName: string;
  selfDeviceId: DeviceId;
  authToken: string;
  peerId: PeerId;
  peerName: string;
  peerDeviceId: DeviceId;
  tlsFingerprint?: string;
}

const INVITE_PREFIX = 'ASIG1:';

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(b64url: string): Uint8Array {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function encodeInviteCode(payload: InvitePayload): string {
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  return `${INVITE_PREFIX}${bytesToBase64Url(bytes)}`;
}

export function decodeInviteCode(rawCode: string): InvitePayload {
  const trimmed = rawCode.trim();
  if (!trimmed.startsWith(INVITE_PREFIX)) {
    throw new Error('Codice invito non valido: deve iniziare con "ASIG1:"');
  }
  const encoded = trimmed.slice(INVITE_PREFIX.length);
  if (!encoded) {
    throw new Error('Codice invito vuoto o incompleto.');
  }

  let parsed: Partial<InvitePayload>;
  try {
    const json = new TextDecoder().decode(base64UrlToBytes(encoded));
    parsed = JSON.parse(json) as Partial<InvitePayload>;
  } catch {
    throw new Error('Impossibile leggere il codice invito: formato corrotto.');
  }

  if (
    parsed.v !== 1 ||
    typeof parsed.relayUrl !== 'string' ||
    !parsed.relayUrl ||
    typeof parsed.selfId !== 'string' ||
    !parsed.selfId ||
    typeof parsed.selfName !== 'string' ||
    typeof parsed.selfDeviceId !== 'number' ||
    typeof parsed.authToken !== 'string' ||
    !parsed.authToken ||
    typeof parsed.peerId !== 'string' ||
    !parsed.peerId ||
    typeof parsed.peerName !== 'string' ||
    typeof parsed.peerDeviceId !== 'number'
  ) {
    throw new Error('Codice invito incompleto: campi obbligatori mancanti.');
  }

  return parsed as InvitePayload;
}

export const DEV_PAIR_DEFAULTS = {
  aliceId: '11111111-1111-4111-8111-111111111111',
  aliceName: 'Alice',
  aliceToken: 'dev-alice-token-change-in-prod',
  bobId: '22222222-2222-4222-8222-222222222222',
  bobName: 'Bob',
  bobToken: 'dev-bob-token-change-in-prod',
  defaultRelayUrl: 'http://127.0.0.1:8787',
  defaultDeviceId: 1,
} as const;
