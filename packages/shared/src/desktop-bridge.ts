import type {
  AccountSessionMeta,
  AttachmentKind,
  AttachmentPointer,
  ChatMessage,
  ClosedPairConfig,
  DeviceId,
  InvitePayload,
  PeerId,
  PersistedAppState,
  RelayHostAccounts,
} from './protocol.js';

export interface EmbeddedRelayStatus {
  running: boolean;
  port: number;
  protocol: 'http' | 'https';
  tlsEnabled: boolean;
  tlsFingerprint?: string;
  addresses: string[];
}

export interface GeneratedChannelBundle {
  hostConfig: ClosedPairConfig;
  peerToken: string;
  detectedAddresses: string[];
  invitePayload: InvitePayload;
  inviteCode: string;
}

export interface ProfileInfo {
  profileName: string;
  presetHint?: 'alice' | 'bob';
}

export interface GenerateChannelParams {
  selfName: string;
  peerName: string;
  port?: number;
  publicUrl?: string;
  enableTls?: boolean;
}

export interface StartEmbeddedRelayParams {
  port: number;
  selfId: PeerId;
  selfName: string;
  selfToken: string;
  peerId: PeerId;
  peerName: string;
  peerToken: string;
  selfDeviceId?: DeviceId;
  peerDeviceId?: DeviceId;
  enableTls?: boolean;
  accounts?: RelayHostAccounts;
}

export interface PickedFileInfo {
  filePath: string;
  fileName: string;
  mimeType: string;
  kind: AttachmentKind;
  sizeBytes: number;
}

export interface AttachmentProgressEvent {
  attachmentId: string;
  phase: 'encrypting' | 'uploading' | 'downloading' | 'verifying';
  percent: number;
  bytesTransferred: number;
  totalBytes: number;
}

export interface UploadAttachmentParams {
  filePath: string;
  relayUrl: string;
  authToken: string;
  attachmentId?: string;
  tlsFingerprint?: string;
}

export interface DownloadAttachmentParams {
  pointer: AttachmentPointer;
  relayUrl: string;
  authToken: string;
  tlsFingerprint?: string;
}

export interface VaultStats {
  dbPath: string;
  messageCount: number;
  attachmentCount: number;
}

export interface DesktopNotificationParams {
  title: string;
  body: string;
  tag?: string;
}

export interface UpdateCheckResult {
  currentVersion: string;
  mode: 'git' | 'release';
  available: boolean;
  latestVersion?: string;
  releaseNotes?: string;
  downloadUrl?: string;
  assetName?: string;
  commitsBehind?: number;
  error?: string;
}

export interface UpdateInstallResult {
  ok: boolean;
  restarting?: boolean;
  openedPath?: string;
  message: string;
}

export interface AccountLoginParams {
  relayUrl: string;
  username: string;
  password: string;
  deviceName: string;
  tlsFingerprint?: string;
  existingDeviceId?: DeviceId;
}

export interface AccountLoginResult {
  config: ClosedPairConfig;
  account: AccountSessionMeta;
  restoredMessages: ChatMessage[];
}

/**
 * Desktop-only bridge (Electron) for encrypted SQLite vault persistence,
 * 1-click channel generation, embedded closed-pair relay hosting with TLS,
 * account login & encrypted vault sync, and streaming E2EE transfers up to 1 GB.
 */
export interface DesktopBridge {
  getProfileInfo(): Promise<ProfileInfo>;
  loadAppState(): Promise<PersistedAppState | null>;
  saveAppState(state: PersistedAppState): Promise<void>;
  clearAppState(): Promise<void>;
  generateChannel(params: GenerateChannelParams): Promise<GeneratedChannelBundle>;
  startEmbeddedRelay(
    params: StartEmbeddedRelayParams
  ): Promise<EmbeddedRelayStatus>;
  stopEmbeddedRelay(): Promise<void>;
  getEmbeddedRelayStatus(): Promise<EmbeddedRelayStatus>;
  pickAttachmentFile(): Promise<PickedFileInfo | null>;
  uploadAttachment(params: UploadAttachmentParams): Promise<AttachmentPointer>;
  downloadAttachment(
    params: DownloadAttachmentParams
  ): Promise<{ attachmentId: string; downloaded: boolean }>;
  saveAttachmentAs(
    attachmentId: string
  ): Promise<{ saved: boolean; destPath?: string }>;
  onAttachmentProgress(cb: (evt: AttachmentProgressEvent) => void): () => void;
  getVaultStats(): Promise<VaultStats>;
  exportPortableBackup(params: {
    passphrase: string;
    includeAttachments?: boolean;
  }): Promise<{
    exported: boolean;
    filePath?: string;
    embeddedAttachments: number;
  }>;
  importPortableBackup(params: { passphrase: string }): Promise<{
    imported: boolean;
    state?: PersistedAppState;
  }>;
  openDataFolder(): Promise<void>;
  setPinnedTlsFingerprint(fingerprint: string | null): Promise<void>;
  accountLogin(params: AccountLoginParams): Promise<AccountLoginResult>;
  pushVaultSync(params: {
    relayUrl: string;
    authToken: string;
    syncKeyBase64: string;
    messages: ChatMessage[];
    tlsFingerprint?: string;
  }): Promise<{ version: number; updatedAt: number }>;
  pullVaultSync(params: {
    relayUrl: string;
    authToken: string;
    syncKeyBase64: string;
    tlsFingerprint?: string;
  }): Promise<{ messages: ChatMessage[]; version: number } | null>;
  showNotification(params: DesktopNotificationParams): Promise<void>;
  checkForUpdates(params?: {
    githubToken?: string;
  }): Promise<UpdateCheckResult>;
  installUpdate(params?: {
    downloadUrl?: string;
    assetName?: string;
    githubToken?: string;
  }): Promise<UpdateInstallResult>;
  getAppVersion(): Promise<string>;
  getAutoStart(): Promise<boolean>;
  setAutoStart(enabled: boolean): Promise<boolean>;
}
