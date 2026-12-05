import { execFile } from 'node:child_process';
import {
  X509Certificate,
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { promisify } from 'node:util';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { request as httpRequest, type ClientRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { TLSSocket } from 'node:tls';
import { networkInterfaces } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  protocol,
  safeStorage,
  session,
  shell,
  Tray,
} from 'electron';
import {
  Aes256GcmStorageCipher,
  EncryptedVaultDb,
  MAX_INLINE_BACKUP_BLOB_BYTES,
  SignalPqEngine,
  decryptAttachmentFile,
  decryptPortableBackup,
  decryptVaultSyncHistory,
  deriveVaultSyncKey,
  detectMimeAndKind,
  encryptAttachmentFile,
  encryptPortableBackup,
  encryptVaultSyncHistory,
  readDecryptedAttachmentRange,
} from '@app/crypto-node';
import {
  createRelayServer,
  hashAccountPassword,
  normalizeFingerprint,
  type RelayServerHandle,
} from '@app/relay-server/lib';
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ENVELOPE_BODY_BASE64_LEN,
  MAX_PLAINTEXT_BYTES,
  encodeInviteCode,
  isValidBase64,
  isValidDeviceId,
  isValidUuid,
  type AccountLoginParams,
  type AccountLoginResult,
  type AttachmentPointer,
  type AttachmentProgressEvent,
  type ChatMessage,
  type CryptoInitParams,
  type DesktopNotificationParams,
  type DeviceId,
  type DownloadAttachmentParams,
  type EmbeddedRelayStatus,
  type GenerateChannelParams,
  type GeneratedChannelBundle,
  type LoginResponse,
  type PeerId,
  type PersistedAppState,
  type PickedFileInfo,
  type PreKeyBundleDTO,
  type ProfileInfo,
  type StartEmbeddedRelayParams,
  type UpdateCheckResult,
  type UpdateInstallResult,
  type UploadAttachmentParams,
  type VaultStats,
  type VaultSyncDTO,
} from '@app/shared';

const __dirname = dirname(fileURLToPath(import.meta.url));
const execFileAsync = promisify(execFile);
const GITHUB_REPO = 'Sladow324/Ferb-s-Signal';

function buildEnhancedEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (process.platform === 'darwin') {
    const extra = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin';
    env.PATH = env.PATH ? `${extra}:${env.PATH}` : extra;
  }
  return env;
}

function resolveGitRepoRoot(): string | null {
  if (app.isPackaged) {
    return null;
  }
  const candidate = join(__dirname, '..', '..', '..');
  if (existsSync(join(candidate, '.git'))) {
    return candidate;
  }
  return null;
}

function compareSemver(a: string, b: string): number {
  const pa = a
    .replace(/^v/i, '')
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  const pb = b
    .replace(/^v/i, '')
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

function fetchGitHubJson(
  targetUrl: string,
  githubToken?: string
): Promise<{ status: number; data: unknown }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    if (parsed.protocol !== 'https:') {
      reject(new Error('Solo URL HTTPS consentiti per gli aggiornamenti'));
      return;
    }
    const headers: Record<string, string> = {
      'User-Agent': 'Ferbs-Signal-Updater',
      Accept: 'application/vnd.github+json',
    };
    if (githubToken?.trim()) {
      headers.Authorization = `Bearer ${githubToken.trim()}`;
    }
    const req = httpsRequest(
      {
        hostname: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers,
        timeout: 15_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let data: unknown = null;
          try {
            data = text ? JSON.parse(text) : null;
          } catch {
            data = text;
          }
          resolve({ status: res.statusCode ?? 0, data });
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Timeout connessione a GitHub'));
    });
    req.end();
  });
}

function downloadHttpsFile(
  targetUrl: string,
  destPath: string,
  githubToken?: string,
  redirectsLeft = 5
): Promise<void> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    if (parsed.protocol !== 'https:') {
      reject(new Error('Solo download HTTPS consentiti'));
      return;
    }
    const headers: Record<string, string> = {
      'User-Agent': 'Ferbs-Signal-Updater',
      Accept: 'application/octet-stream',
    };
    if (
      githubToken?.trim() &&
      (parsed.hostname === 'api.github.com' || parsed.hostname === 'github.com')
    ) {
      headers.Authorization = `Bearer ${githubToken.trim()}`;
    }
    const req = httpsRequest(
      {
        hostname: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers,
        timeout: 60_000,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (
          (status === 301 || status === 302 || status === 307 || status === 308) &&
          res.headers.location &&
          redirectsLeft > 0
        ) {
          res.resume();
          const nextUrl = new URL(res.headers.location, targetUrl).toString();
          downloadHttpsFile(nextUrl, destPath, githubToken, redirectsLeft - 1)
            .then(resolve)
            .catch(reject);
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`Download fallito (HTTP ${status})`));
          return;
        }
        const out = createWriteStream(destPath);
        res.pipe(out);
        out.on('finish', () => {
          out.close();
          resolve();
        });
        out.on('error', (err) => {
          out.close();
          reject(err);
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Timeout durante il download aggiornamento'));
    });
    req.end();
  });
}

// Must be called before app.whenReady()
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'asig-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
]);

function resolveProfileName(): string {
  const arg = process.argv.find((a) => a.startsWith('--profile='));
  if (!arg) {
    return 'default';
  }
  const clean = arg.slice('--profile='.length).replace(/[^a-zA-Z0-9_-]/g, '');
  return clean || 'default';
}

function resolvePresetHint(): 'alice' | 'bob' | undefined {
  const arg = process.argv.find((a) => a.startsWith('--preset='));
  if (!arg) {
    return undefined;
  }
  const val = arg.slice('--preset='.length);
  return val === 'alice' || val === 'bob' ? val : undefined;
}

const profileName = resolveProfileName();
const presetHint = resolvePresetHint();
const userDataDir = app.getPath('userData');
const masterKeyPath = join(userDataDir, `master-key-${profileName}.bin`);
const storePath = join(userDataDir, `signal-store-${profileName}.json`);
const legacyAppStatePath = join(userDataDir, `app-state-${profileName}.json`);
const vaultDbPath = join(userDataDir, `vault-${profileName}.sqlite`);
const vaultBlobsDir = join(userDataDir, `vault-blobs-${profileName}`);
const relayStatePath = join(userDataDir, `relay-state-${profileName}.json`);
const relayAttachmentsDir = join(
  userDataDir,
  `relay-attachments-${profileName}`
);

const relayTlsDir = join(userDataDir, `relay-tls-${profileName}`);

let engine: SignalPqEngine | null = null;
let storageCipher: Aes256GcmStorageCipher | null = null;
let vaultDb: EncryptedVaultDb | null = null;
let activeRelay: RelayServerHandle | null = null;
let activeRelayPort = 8787;
let activeRelayKey: string | null = null;
let pinnedTlsFingerprint: string | null = null;
let mainWindow: BrowserWindow | null = null;
let appTray: Tray | null = null;
let isQuitting = false;
let trayNoticeShown = false;

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function createSystemTray(): void {
  if (appTray) return;
  const iconPath = resolveAppIconPath(process.platform === 'win32');
  if (!iconPath) return;

  let trayIcon = nativeImage.createFromPath(iconPath);
  if (process.platform === 'darwin') {
    trayIcon = trayIcon.resize({ width: 18, height: 18 });
  }

  appTray = new Tray(trayIcon);
  appTray.setToolTip("Ferb's Signal — Attivo in background (server e notifiche)");
  const contextMenu = Menu.buildFromTemplate([
    {
      label: "Apri Ferb's Signal",
      click: () => showMainWindow(),
    },
    { type: 'separator' },
    {
      label: 'Esci completamente',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  appTray.setContextMenu(contextMenu);
  appTray.on('click', () => showMainWindow());
  appTray.on('double-click', () => showMainWindow());
}

function resolveAppIconPath(preferIco = false): string | undefined {
  const candidates = preferIco
    ? [
        join(__dirname, '..', 'assets', 'icon.ico'),
        join(__dirname, '..', 'build', 'icon.ico'),
        join(__dirname, '..', 'assets', 'icon.png'),
      ]
    : [
        join(__dirname, '..', 'assets', 'icon.png'),
        join(__dirname, '..', 'build', 'icon.png'),
      ];
  return candidates.find((p) => existsSync(p));
}

function fingerprintEquals(a: string, b: string): boolean {
  const na = Buffer.from(normalizeFingerprint(a), 'utf8');
  const nb = Buffer.from(normalizeFingerprint(b), 'utf8');
  if (na.length === 0 || na.length !== nb.length) {
    return false;
  }
  return timingSafeEqual(na, nb);
}

function attachTlsPinningCheck(req: ClientRequest, expectedFp?: string | null): void {
  if (!expectedFp) return;
  req.on('socket', (socket) => {
    const tlsSock = socket as TLSSocket;
    tlsSock.on('secureConnect', () => {
      try {
        const peerCert = tlsSock.getPeerCertificate(true);
        if (!peerCert || !peerCert.raw) {
          req.destroy(new Error('Certificato TLS mancante dal server'));
          return;
        }
        const actualFp = new X509Certificate(peerCert.raw).fingerprint256;
        if (!fingerprintEquals(actualFp, expectedFp)) {
          req.destroy(
            new Error(
              'Impronta certificato TLS non corrispondente (possibile intercettazione!)'
            )
          );
        }
      } catch (err) {
        req.destroy(err instanceof Error ? err : new Error('Errore verifica TLS'));
      }
    });
  });
}

function pinnedFetchJson<T>(
  targetUrl: string,
  options: {
    method: 'GET' | 'POST' | 'PUT';
    headers?: Record<string, string>;
    body?: string;
    tlsFingerprint?: string | null;
  }
): Promise<{ status: number; data: T }> {
  return new Promise((resolve, reject) => {
    const url = new URL(targetUrl);
    const isHttps = url.protocol === 'https:';
    const expectedFp = options.tlsFingerprint ?? pinnedTlsFingerprint;
    const reqFn = isHttps ? httpsRequest : httpRequest;

    const req = reqFn(
      url,
      {
        method: options.method,
        headers: options.headers,
        ...(isHttps && expectedFp ? { rejectUnauthorized: false } : {}),
        timeout: 30_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let data: unknown = {};
          try {
            data = text ? JSON.parse(text) : {};
          } catch {
            data = { error: text };
          }
          resolve({ status: res.statusCode ?? 0, data: data as T });
        });
      }
    );

    if (isHttps) {
      attachTlsPinningCheck(req, expectedFp);
    }
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Timeout richiesta al server')));
    if (options.body) {
      req.write(options.body, 'utf8');
    }
    req.end();
  });
}

function assertEngine(): SignalPqEngine {
  if (!engine) {
    throw new Error('Motore crittografico non ancora pronto');
  }
  return engine;
}

function assertCipher(): Aes256GcmStorageCipher {
  if (!storageCipher) {
    throw new Error('Cipher locale non ancora inizializzato');
  }
  return storageCipher;
}

function assertVaultDb(): EncryptedVaultDb {
  if (!vaultDb) {
    throw new Error('Database cifrato non ancora inizializzato');
  }
  return vaultDb;
}

function assertValidUuid(val: unknown, label: string): string {
  if (!isValidUuid(val)) {
    throw new Error(`${label} non valido: atteso UUID`);
  }
  return val;
}

function assertValidDeviceId(val: unknown): number {
  if (!isValidDeviceId(val)) {
    throw new Error('DeviceId non valido (1..127)');
  }
  return val;
}

function assertValidPort(port: unknown): number {
  if (
    typeof port !== 'number' ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535
  ) {
    throw new Error('Porta non valida (1024..65535)');
  }
  return port;
}

function emitProgress(evt: AttachmentProgressEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('desktop:attachmentProgress', evt);
    }
  }
}

function loadOrCreateMasterKey(): Buffer {
  if (!existsSync(userDataDir)) {
    mkdirSync(userDataDir, { recursive: true, mode: 0o700 });
  }

  const osCryptoReady = safeStorage.isEncryptionAvailable();

  if (existsSync(masterKeyPath)) {
    const raw = readFileSync(masterKeyPath);
    if (osCryptoReady) {
      try {
        const decryptedB64 = safeStorage.decryptString(raw);
        const key = Buffer.from(decryptedB64, 'base64');
        if (key.length === 32) {
          return key;
        }
      } catch {
        // Fallback check if stored raw before OS keystore availability
      }
    }
    const text = raw.toString('utf8').trim();
    if (text.startsWith('RAW:')) {
      const key = Buffer.from(text.slice(4), 'base64');
      if (key.length === 32) {
        if (osCryptoReady) {
          const wrapped = safeStorage.encryptString(key.toString('base64'));
          writeFileSync(masterKeyPath, wrapped, { mode: 0o600 });
        }
        return key;
      }
    }
    throw new Error('Impossibile decifrare la master key locale del profilo');
  }

  const newKey = randomBytes(32);
  if (osCryptoReady) {
    const wrapped = safeStorage.encryptString(newKey.toString('base64'));
    writeFileSync(masterKeyPath, wrapped, { mode: 0o600 });
  } else {
    console.warn(
      '[desktop] safeStorage non disponibile in questo ambiente: chiave salvata con permessi 0600.'
    );
    writeFileSync(masterKeyPath, `RAW:${newKey.toString('base64')}`, {
      encoding: 'utf8',
      mode: 0o600,
    });
  }
  return newKey;
}

function migrateLegacyAppState(db: EncryptedVaultDb, cipher: Aes256GcmStorageCipher): void {
  if (!existsSync(legacyAppStatePath)) {
    return;
  }
  try {
    const raw = readFileSync(legacyAppStatePath, 'utf8');
    const jsonText = cipher.isEncrypted(raw) ? cipher.decrypt(raw) : raw;
    const parsed = JSON.parse(jsonText) as PersistedAppState;
    if (parsed && parsed.config) {
      db.saveState(parsed);
      renameSync(legacyAppStatePath, `${legacyAppStatePath}.migrated.bak`);
    }
  } catch {
    // Ignore unreadable legacy file
  }
}

function isTailscaleIp(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

function isLanIp(ip: string): boolean {
  if (ip.startsWith('192.168.') || ip.startsWith('10.')) {
    return true;
  }
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31;
}

function detectLocalAddresses(
  port: number,
  protocolScheme: 'http' | 'https' = 'http'
): string[] {
  const nets = networkInterfaces();
  const tailscale: string[] = [];
  const lan: string[] = [];
  const other: string[] = [];

  for (const entries of Object.values(nets)) {
    if (!entries) {
      continue;
    }
    for (const info of entries) {
      if (info.family !== 'IPv4' || info.internal) {
        continue;
      }
      const url = `${protocolScheme}://${info.address}:${port}`;
      if (isTailscaleIp(info.address)) {
        tailscale.push(url);
      } else if (isLanIp(info.address)) {
        lan.push(url);
      } else {
        other.push(url);
      }
    }
  }

  return Array.from(
    new Set([
      ...tailscale,
      ...lan,
      ...other,
      `${protocolScheme}://127.0.0.1:${port}`,
    ])
  );
}

function getRelayStatus(): EmbeddedRelayStatus {
  const proto = activeRelay?.protocol ?? 'http';
  const port = activeRelay ? activeRelay.port : activeRelayPort;
  return {
    running: activeRelay !== null,
    port,
    protocol: proto,
    tlsEnabled: proto === 'https',
    tlsFingerprint: activeRelay?.tlsFingerprint,
    addresses: detectLocalAddresses(port, proto),
  };
}

function streamPutFile(
  targetUrl: string,
  authToken: string,
  filePath: string,
  attachmentId: string,
  tlsFingerprint?: string | null
): Promise<void> {
  return new Promise((resolve, reject) => {
    const url = new URL(targetUrl);
    const st = statSync(filePath);
    const isHttps = url.protocol === 'https:';
    const expectedFp = tlsFingerprint ?? pinnedTlsFingerprint;
    const reqFn = isHttps ? httpsRequest : httpRequest;

    const req = reqFn(
      url,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(st.size),
        },
        ...(isHttps && expectedFp ? { rejectUnauthorized: false } : {}),
        timeout: 30 * 60 * 1000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            emitProgress({
              attachmentId,
              phase: 'uploading',
              percent: 100,
              bytesTransferred: st.size,
              totalBytes: st.size,
            });
            resolve();
          } else {
            const msg = Buffer.concat(chunks).toString('utf8');
            reject(
              new Error(`Upload allegato fallito (${res.statusCode}): ${msg}`)
            );
          }
        });
      }
    );

    if (isHttps) {
      attachTlsPinningCheck(req, expectedFp);
    }
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Timeout durante upload allegato'));
    });

    let sent = 0;
    let lastEmit = 0;
    const rs = createReadStream(filePath, { highWaterMark: 256 * 1024 });
    rs.on('data', (chunk) => {
      sent += chunk.length;
      const now = Date.now();
      if (now - lastEmit > 120 || sent === st.size) {
        lastEmit = now;
        emitProgress({
          attachmentId,
          phase: 'uploading',
          percent: st.size === 0 ? 100 : Math.min(99, Math.round((sent / st.size) * 100)),
          bytesTransferred: sent,
          totalBytes: st.size,
        });
      }
    });
    rs.on('error', (err) => req.destroy(err));
    rs.pipe(req);
  });
}

function streamGetFileAndVerifySha256(
  targetUrl: string,
  authToken: string,
  destTmpPath: string,
  expectedSha256: string,
  attachmentId: string,
  expectedEncSize: number,
  tlsFingerprint?: string | null
): Promise<void> {
  return new Promise((resolve, reject) => {
    const url = new URL(targetUrl);
    const isHttps = url.protocol === 'https:';
    const expectedFp = tlsFingerprint ?? pinnedTlsFingerprint;
    const reqFn = isHttps ? httpsRequest : httpRequest;

    const req = reqFn(
      url,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${authToken}`,
        },
        ...(isHttps && expectedFp ? { rejectUnauthorized: false } : {}),
        timeout: 30 * 60 * 1000,
      },
      (res) => {
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          reject(
            new Error(`Download allegato fallito (${res.statusCode ?? 0})`)
          );
          return;
        }

        const total =
          Number(res.headers['content-length']) || expectedEncSize || 1;
        const hash = createHash('sha256');
        const ws = createWriteStream(destTmpPath, { mode: 0o600 });
        let downloaded = 0;
        let lastEmit = 0;

        res.on('data', (chunk: Buffer) => {
          downloaded += chunk.length;
          hash.update(chunk);
          const now = Date.now();
          if (now - lastEmit > 120 || downloaded >= total) {
            lastEmit = now;
            emitProgress({
              attachmentId,
              phase: 'downloading',
              percent: Math.min(99, Math.round((downloaded / total) * 100)),
              bytesTransferred: downloaded,
              totalBytes: total,
            });
          }
        });

        ws.on('finish', () => {
          emitProgress({
            attachmentId,
            phase: 'verifying',
            percent: 100,
            bytesTransferred: downloaded,
            totalBytes: total,
          });
          const actualSha = hash.digest('hex');
          if (actualSha !== expectedSha256) {
            try {
              if (existsSync(destTmpPath)) unlinkSync(destTmpPath);
            } catch {
              // Ignore
            }
            reject(
              new Error('Integrità allegato non valida (SHA-256 non corrispondente)')
            );
            return;
          }
          resolve();
        });

        res.on('error', (err) => {
          ws.destroy();
          reject(err);
        });
        ws.on('error', (err) => {
          res.destroy();
          reject(err);
        });

        res.pipe(ws);
      }
    );

    if (isHttps) {
      attachTlsPinningCheck(req, expectedFp);
    }
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Timeout durante download allegato'));
    });
    req.end();
  });
}

function registerMediaProtocol(): void {
  protocol.handle('asig-media', async (request) => {
    try {
      const url = new URL(request.url);
      const segments = url.pathname.split('/').filter(Boolean);
      const attachmentId =
        url.hostname === 'attachment' ? segments[0] : segments[segments.length - 1];

      if (!isValidUuid(attachmentId)) {
        return new Response('Invalid attachment id', { status: 400 });
      }

      const rec = assertVaultDb().getAttachmentRecord(attachmentId);
      if (!rec || !rec.downloaded || !rec.localBlobPath || !existsSync(rec.localBlobPath)) {
        return new Response('Not found', { status: 404 });
      }

      const total = rec.pointer.sizeBytes;
      const mimeType = rec.pointer.mimeType || 'application/octet-stream';
      const rangeHeader = request.headers.get('range');

      if (total === 0) {
        return new Response(new Uint8Array(0), {
          status: 200,
          headers: {
            'Content-Type': mimeType,
            'Content-Length': '0',
            'Accept-Ranges': 'bytes',
          },
        });
      }

      if (rangeHeader && rangeHeader.startsWith('bytes=')) {
        const [rawStart, rawEnd] = rangeHeader.slice('bytes='.length).split('-');
        const start = rawStart ? Number(rawStart) : 0;
        // Cap open-ended ranges to 4 MiB chunks so 1 GB video streaming stays snappy
        const requestedEnd = rawEnd
          ? Number(rawEnd)
          : Math.min(total - 1, start + 4 * 1024 * 1024 - 1);
        const end = Math.min(total - 1, requestedEnd);

        if (
          !Number.isInteger(start) ||
          !Number.isInteger(end) ||
          start < 0 ||
          start > end ||
          end >= total
        ) {
          return new Response('Range Not Satisfiable', {
            status: 416,
            headers: { 'Content-Range': `bytes */${total}` },
          });
        }

        const buf = await readDecryptedAttachmentRange(
          rec.localBlobPath,
          rec.pointer,
          start,
          end
        );
        return new Response(new Uint8Array(buf), {
          status: 206,
          headers: {
            'Content-Type': mimeType,
            'Content-Length': String(buf.length),
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Accept-Ranges': 'bytes',
          },
        });
      }

      const buf = await readDecryptedAttachmentRange(
        rec.localBlobPath,
        rec.pointer,
        0,
        total - 1
      );
      return new Response(new Uint8Array(buf), {
        status: 200,
        headers: {
          'Content-Type': mimeType,
          'Content-Length': String(buf.length),
          'Accept-Ranges': 'bytes',
        },
      });
    } catch {
      return new Response('Failed to read encrypted media', { status: 500 });
    }
  });
}

function registerCryptoIpc(): void {
  ipcMain.handle('crypto:init', (_evt, params: CryptoInitParams) => {
    assertValidUuid(params?.selfId, 'selfId');
    assertValidDeviceId(params?.deviceId);
    return assertEngine().init(params);
  });

  ipcMain.handle(
    'crypto:createPreKeyBundle',
    (_evt, params?: { includeOneTimePreKey?: boolean }) =>
      assertEngine().createPreKeyBundle(params)
  );

  ipcMain.handle(
    'crypto:hasSession',
    (_evt, peerId: PeerId, peerDeviceId: DeviceId) => {
      assertValidUuid(peerId, 'peerId');
      assertValidDeviceId(peerDeviceId);
      return assertEngine().hasSession(peerId, peerDeviceId);
    }
  );

  ipcMain.handle(
    'crypto:establishSession',
    (
      _evt,
      peerId: PeerId,
      peerDeviceId: DeviceId,
      bundle: PreKeyBundleDTO
    ) => {
      assertValidUuid(peerId, 'peerId');
      assertValidDeviceId(peerDeviceId);
      return assertEngine().establishSession(peerId, peerDeviceId, bundle);
    }
  );

  ipcMain.handle(
    'crypto:encryptMessage',
    (_evt, peerId: PeerId, peerDeviceId: DeviceId, plaintext: string) => {
      assertValidUuid(peerId, 'peerId');
      assertValidDeviceId(peerDeviceId);
      if (
        typeof plaintext !== 'string' ||
        Buffer.byteLength(plaintext, 'utf8') > MAX_PLAINTEXT_BYTES
      ) {
        throw new Error('Messaggio non valido o troppo lungo (max 2 MB)');
      }
      return assertEngine().encryptMessage(peerId, peerDeviceId, plaintext);
    }
  );

  ipcMain.handle(
    'crypto:decryptMessage',
    (
      _evt,
      peerId: PeerId,
      peerDeviceId: DeviceId,
      messageType: 2 | 3,
      bodyBase64: string
    ) => {
      assertValidUuid(peerId, 'peerId');
      assertValidDeviceId(peerDeviceId);
      if (messageType !== 2 && messageType !== 3) {
        throw new Error('messageType non valido');
      }
      if (!isValidBase64(bodyBase64, MAX_ENVELOPE_BODY_BASE64_LEN)) {
        throw new Error('bodyBase64 non valido o troppo grande');
      }
      return assertEngine().decryptMessage(
        peerId,
        peerDeviceId,
        messageType,
        bodyBase64
      );
    }
  );

  ipcMain.handle(
    'crypto:getSafetyNumber',
    (_evt, peerId: PeerId, peerDeviceId: DeviceId) => {
      assertValidUuid(peerId, 'peerId');
      assertValidDeviceId(peerDeviceId);
      return assertEngine().getSafetyNumber(peerId, peerDeviceId);
    }
  );
}

function registerDesktopIpc(): void {
  ipcMain.handle('desktop:getProfileInfo', (): ProfileInfo => ({
    profileName,
    presetHint,
  }));

  ipcMain.handle('desktop:loadAppState', (): PersistedAppState | null => {
    return assertVaultDb().loadState();
  });

  ipcMain.handle(
    'desktop:saveAppState',
    (_evt, state: PersistedAppState): void => {
      assertVaultDb().saveState(state);
    }
  );

  ipcMain.handle('desktop:clearAppState', (): void => {
    assertVaultDb().clearAll();
  });

  ipcMain.handle('desktop:getVaultStats', (): VaultStats => {
    return assertVaultDb().getStats();
  });

  ipcMain.handle('desktop:openDataFolder', async (): Promise<void> => {
    await shell.openPath(userDataDir);
  });

  ipcMain.handle(
    'desktop:exportPortableBackup',
    async (
      _evt,
      params: { passphrase: string; includeAttachments?: boolean }
    ): Promise<{
      exported: boolean;
      filePath?: string;
      embeddedAttachments: number;
    }> => {
      const db = assertVaultDb();
      const currentState = db.loadState();
      if (!currentState) {
        throw new Error('Nessun profilo configurato da esportare.');
      }

      const attachmentBlobs: Array<{ id: string; encryptedBlobBase64: string }> =
        [];
      if (params?.includeAttachments !== false) {
        const seen = new Set<string>();
        for (const msg of currentState.messages) {
          if (!msg.attachment || seen.has(msg.attachment.id)) continue;
          seen.add(msg.attachment.id);
          const rec = db.getAttachmentRecord(msg.attachment.id);
          if (
            rec &&
            rec.downloaded &&
            rec.localBlobPath &&
            existsSync(rec.localBlobPath)
          ) {
            const st = statSync(rec.localBlobPath);
            if (st.size <= MAX_INLINE_BACKUP_BLOB_BYTES) {
              attachmentBlobs.push({
                id: rec.pointer.id,
                encryptedBlobBase64: readFileSync(rec.localBlobPath).toString(
                  'base64'
                ),
              });
            }
          }
        }
      }

      const encryptedBackup = encryptPortableBackup(
        {
          v: 1,
          exportedAt: Date.now(),
          appState: currentState,
          signalStoreJson: assertEngine().exportStoreJson(),
          attachmentBlobs,
        },
        params?.passphrase ?? ''
      );

      const saveRes = await dialog.showSaveDialog({
        title: 'Esporta Backup Cifrato Portabile',
        defaultPath: `FerbsSignal-backup-${profileName}.asigbackup`,
        filters: [
          { name: "Backup Ferb's Signal", extensions: ['asigbackup'] },
        ],
      });
      if (saveRes.canceled || !saveRes.filePath) {
        return { exported: false, embeddedAttachments: 0 };
      }

      writeFileSync(saveRes.filePath, encryptedBackup, {
        encoding: 'utf8',
        mode: 0o600,
      });
      return {
        exported: true,
        filePath: saveRes.filePath,
        embeddedAttachments: attachmentBlobs.length,
      };
    }
  );

  ipcMain.handle(
    'desktop:importPortableBackup',
    async (
      _evt,
      params: { passphrase: string }
    ): Promise<{ imported: boolean; state?: PersistedAppState }> => {
      const openRes = await dialog.showOpenDialog({
        title: 'Seleziona Backup Cifrato (.asigbackup)',
        properties: ['openFile'],
        filters: [
          { name: "Backup Ferb's Signal", extensions: ['asigbackup'] },
          { name: 'Tutti i file', extensions: ['*'] },
        ],
      });
      if (openRes.canceled || openRes.filePaths.length === 0) {
        return { imported: false };
      }

      const raw = readFileSync(openRes.filePaths[0], 'utf8');
      const payload = decryptPortableBackup(raw, params?.passphrase ?? '');

      const db = assertVaultDb();
      db.clearAll();
      assertEngine().importStoreJson(payload.signalStoreJson);
      db.saveState(payload.appState);

      if (payload.attachmentBlobs && payload.attachmentBlobs.length > 0) {
        if (!existsSync(vaultBlobsDir)) {
          mkdirSync(vaultBlobsDir, { recursive: true, mode: 0o700 });
        }
        const pointerMap = new Map(
          payload.appState.messages
            .filter((m) => m.attachment)
            .map((m) => [m.attachment!.id, m.attachment!])
        );
        for (const blob of payload.attachmentBlobs) {
          const pointer = pointerMap.get(blob.id);
          if (!pointer) continue;
          const destBlobPath = join(vaultBlobsDir, `${blob.id}.enc`);
          writeFileSync(
            destBlobPath,
            Buffer.from(blob.encryptedBlobBase64, 'base64'),
            { mode: 0o600 }
          );
          db.upsertAttachmentRecord(pointer, destBlobPath, true);
        }
      }

      return {
        imported: true,
        state: db.loadState() ?? payload.appState,
      };
    }
  );

  ipcMain.handle(
    'desktop:pickAttachmentFile',
    async (): Promise<PickedFileInfo | null> => {
      const res = await dialog.showOpenDialog({
        title: 'Seleziona immagine, video o file (max 1 GB)',
        properties: ['openFile'],
        filters: [
          { name: 'Tutti i file', extensions: ['*'] },
          {
            name: 'Immagini e Video',
            extensions: [
              'png',
              'jpg',
              'jpeg',
              'webp',
              'gif',
              'heic',
              'avif',
              'bmp',
              'mp4',
              'mov',
              'mkv',
              'webm',
              'avi',
            ],
          },
        ],
      });
      if (res.canceled || res.filePaths.length === 0) {
        return null;
      }

      const filePath = res.filePaths[0];
      const st = statSync(filePath);
      if (st.size > MAX_ATTACHMENT_BYTES) {
        throw new Error('Il file supera il limite massimo di 1 GB.');
      }

      const fileName = basename(filePath);
      const { mimeType, kind } = detectMimeAndKind(fileName);
      return {
        filePath,
        fileName,
        mimeType,
        kind,
        sizeBytes: st.size,
      };
    }
  );

  ipcMain.handle(
    'desktop:uploadAttachment',
    async (_evt, params: UploadAttachmentParams): Promise<AttachmentPointer> => {
      if (!params || typeof params.filePath !== 'string' || !existsSync(params.filePath)) {
        throw new Error('File da inviare non trovato');
      }
      if (!existsSync(vaultBlobsDir)) {
        mkdirSync(vaultBlobsDir, { recursive: true, mode: 0o700 });
      }

      const attId = params.attachmentId && isValidUuid(params.attachmentId)
        ? params.attachmentId
        : randomUUID();
      const localBlobPath = join(vaultBlobsDir, `${attId}.enc`);

      let lastEncEmit = 0;
      const pointer = await encryptAttachmentFile(
        params.filePath,
        localBlobPath,
        (done, total) => {
          const now = Date.now();
          if (now - lastEncEmit > 120 || done === total) {
            lastEncEmit = now;
            emitProgress({
              attachmentId: attId,
              phase: 'encrypting',
              percent: total === 0 ? 100 : Math.round((done / total) * 100),
              bytesTransferred: done,
              totalBytes: total,
            });
          }
        },
        attId
      );

      assertVaultDb().upsertAttachmentRecord(pointer, localBlobPath, true);

      const baseUrl = params.relayUrl.replace(/\/+$/, '');
      await streamPutFile(
        `${baseUrl}/api/attachments/${pointer.id}`,
        params.authToken,
        localBlobPath,
        pointer.id,
        params.tlsFingerprint
      );

      return pointer;
    }
  );

  ipcMain.handle(
    'desktop:downloadAttachment',
    async (
      _evt,
      params: DownloadAttachmentParams
    ): Promise<{ attachmentId: string; downloaded: boolean }> => {
      const pointer = params?.pointer;
      if (!pointer || !isValidUuid(pointer.id)) {
        throw new Error('Puntatore allegato non valido');
      }
      if (!existsSync(vaultBlobsDir)) {
        mkdirSync(vaultBlobsDir, { recursive: true, mode: 0o700 });
      }

      const localBlobPath = join(vaultBlobsDir, `${pointer.id}.enc`);
      const tmpBlobPath = join(vaultBlobsDir, `${pointer.id}.${process.pid}.tmp`);

      if (!existsSync(localBlobPath)) {
        const baseUrl = params.relayUrl.replace(/\/+$/, '');
        await streamGetFileAndVerifySha256(
          `${baseUrl}/api/attachments/${pointer.id}`,
          params.authToken,
          tmpBlobPath,
          pointer.ciphertextSha256,
          pointer.id,
          pointer.encryptedSizeBytes,
          params.tlsFingerprint
        );
        renameSync(tmpBlobPath, localBlobPath);
      }

      assertVaultDb().upsertAttachmentRecord(pointer, localBlobPath, true);
      return { attachmentId: pointer.id, downloaded: true };
    }
  );

  ipcMain.handle(
    'desktop:saveAttachmentAs',
    async (
      _evt,
      attachmentId: string
    ): Promise<{ saved: boolean; destPath?: string }> => {
      assertValidUuid(attachmentId, 'attachmentId');
      const rec = assertVaultDb().getAttachmentRecord(attachmentId);
      if (!rec || !rec.downloaded || !rec.localBlobPath || !existsSync(rec.localBlobPath)) {
        throw new Error('Scarica prima l’allegato sul computer');
      }

      const saveRes = await dialog.showSaveDialog({
        title: 'Salva file decifrato',
        defaultPath: rec.pointer.fileName,
      });
      if (saveRes.canceled || !saveRes.filePath) {
        return { saved: false };
      }

      await decryptAttachmentFile(
        rec.localBlobPath,
        saveRes.filePath,
        rec.pointer
      );
      return { saved: true, destPath: saveRes.filePath };
    }
  );

  ipcMain.handle(
    'desktop:setPinnedTlsFingerprint',
    (_evt, fingerprint: string | null): void => {
      pinnedTlsFingerprint = fingerprint ? fingerprint.trim() : null;
    }
  );

  ipcMain.handle(
    'desktop:accountLogin',
    async (_evt, params: AccountLoginParams): Promise<AccountLoginResult> => {
      const baseUrl = params.relayUrl.replace(/\/+$/, '');
      const tlsFp = params.tlsFingerprint?.trim() || null;
      if (tlsFp) {
        pinnedTlsFingerprint = tlsFp;
      }

      const loginRes = await pinnedFetchJson<LoginResponse & { error?: string }>(
        `${baseUrl}/api/auth/login`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: params.username,
            password: params.password,
            deviceName: params.deviceName,
            existingDeviceId: params.existingDeviceId,
          }),
          tlsFingerprint: tlsFp,
        }
      );

      if (loginRes.status < 200 || loginRes.status >= 300) {
        throw new Error(
          loginRes.data?.error ?? `Accesso rifiutato (${loginRes.status})`
        );
      }

      const data = loginRes.data;
      const syncKey = deriveVaultSyncKey(params.password, data.syncSaltBase64);
      const syncKeyBase64 = syncKey.toString('base64');

      let restoredMessages: ChatMessage[] = [];
      try {
        const syncRes = await pinnedFetchJson<VaultSyncDTO>(
          `${baseUrl}/api/vault-sync`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${data.sessionToken}` },
            tlsFingerprint: tlsFp,
          }
        );
        if (syncRes.status === 200 && syncRes.data?.ciphertextJson) {
          restoredMessages = decryptVaultSyncHistory(
            syncRes.data.ciphertextJson,
            syncKey
          );
        }
      } catch {
        // Ignore if no sync history exists yet or key differs
      }

      return {
        config: {
          relayUrl: baseUrl,
          selfId: data.peerId,
          selfName: data.selfName,
          selfDeviceId: data.deviceId,
          authToken: data.sessionToken,
          peerId: data.peerIdOther,
          peerName: data.peerNameOther,
          peerDeviceId: 1,
          tlsFingerprint: tlsFp ?? undefined,
        },
        account: {
          username: params.username.trim().toLowerCase(),
          deviceName: params.deviceName.trim() || 'Dispositivo',
          syncSaltBase64: data.syncSaltBase64,
          syncKeyBase64,
        },
        restoredMessages,
      };
    }
  );

  ipcMain.handle(
    'desktop:pushVaultSync',
    async (
      _evt,
      params: {
        relayUrl: string;
        authToken: string;
        syncKeyBase64: string;
        messages: ChatMessage[];
        tlsFingerprint?: string;
      }
    ): Promise<{ version: number; updatedAt: number }> => {
      const baseUrl = params.relayUrl.replace(/\/+$/, '');
      const syncKey = Buffer.from(params.syncKeyBase64, 'base64');
      const ciphertextJson = encryptVaultSyncHistory(params.messages, syncKey);
      const res = await pinnedFetchJson<{
        version: number;
        updatedAt: number;
        error?: string;
      }>(`${baseUrl}/api/vault-sync`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${params.authToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ciphertextJson }),
        tlsFingerprint: params.tlsFingerprint,
      });
      if (res.status < 200 || res.status >= 300) {
        throw new Error(res.data?.error ?? `Errore sync (${res.status})`);
      }
      return { version: res.data.version, updatedAt: res.data.updatedAt };
    }
  );

  ipcMain.handle(
    'desktop:pullVaultSync',
    async (
      _evt,
      params: {
        relayUrl: string;
        authToken: string;
        syncKeyBase64: string;
        tlsFingerprint?: string;
      }
    ): Promise<{ messages: ChatMessage[]; version: number } | null> => {
      const baseUrl = params.relayUrl.replace(/\/+$/, '');
      const syncKey = Buffer.from(params.syncKeyBase64, 'base64');
      const res = await pinnedFetchJson<VaultSyncDTO>(
        `${baseUrl}/api/vault-sync`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${params.authToken}` },
          tlsFingerprint: params.tlsFingerprint,
        }
      );
      if (res.status === 404) {
        return null;
      }
      if (res.status !== 200 || !res.data?.ciphertextJson) {
        throw new Error(`Errore pull sync (${res.status})`);
      }
      return {
        messages: decryptVaultSyncHistory(res.data.ciphertextJson, syncKey),
        version: res.data.version,
      };
    }
  );

  ipcMain.handle(
    'desktop:generateChannel',
    (_evt, params: GenerateChannelParams): GeneratedChannelBundle => {
      const port = params.port !== undefined ? assertValidPort(params.port) : 8787;
      const selfId = randomUUID();
      const peerId = randomUUID();
      const selfToken = randomBytes(32).toString('hex');
      const peerToken = randomBytes(32).toString('hex');
      const selfName = String(params.selfName ?? '').trim().slice(0, 48) || 'Alice';
      const peerName = String(params.peerName ?? '').trim().slice(0, 48) || 'Amico';
      const proto = params.enableTls ? 'https' : 'http';
      const detectedAddresses = detectLocalAddresses(port, proto);
      const preferredPeerUrl =
        params.publicUrl?.trim() || detectedAddresses[0] || `${proto}://127.0.0.1:${port}`;

      const hostConfig = {
        relayUrl: `${proto}://127.0.0.1:${port}`,
        selfId,
        selfName,
        selfDeviceId: 1,
        authToken: selfToken,
        peerId,
        peerName,
        peerDeviceId: 1,
      };

      const invitePayload = {
        v: 1 as const,
        relayUrl: preferredPeerUrl,
        selfId: peerId,
        selfName: peerName,
        selfDeviceId: 1,
        authToken: peerToken,
        peerId: selfId,
        peerName: selfName,
        peerDeviceId: 1,
      };

      return {
        hostConfig,
        peerToken,
        detectedAddresses,
        invitePayload,
        inviteCode: encodeInviteCode(invitePayload),
      };
    }
  );

  ipcMain.handle(
    'desktop:startEmbeddedRelay',
    async (_evt, params: StartEmbeddedRelayParams): Promise<EmbeddedRelayStatus> => {
      const port = assertValidPort(params.port);
      assertValidUuid(params.selfId, 'selfId');
      assertValidUuid(params.peerId, 'peerId');
      if (
        typeof params.selfToken !== 'string' ||
        params.selfToken.length < 8 ||
        typeof params.peerToken !== 'string' ||
        params.peerToken.length < 8
      ) {
        throw new Error('Token del relay non validi');
      }

      const accSig = params.accounts
        ? `${params.accounts.selfUsername}:${params.accounts.peerUsername}`
        : '';
      const nextKey = `${port}|${Boolean(params.enableTls)}|${params.selfId}|${params.selfToken}|${params.peerId}|${params.peerToken}|${accSig}`;
      if (activeRelay && activeRelayKey === nextKey) {
        return getRelayStatus();
      }

      if (activeRelay) {
        await activeRelay.close();
        activeRelay = null;
        activeRelayKey = null;
      }

      const credsA = params.accounts?.selfPassword
        ? hashAccountPassword(params.accounts.selfPassword)
        : undefined;
      const credsB = params.accounts?.peerPassword
        ? hashAccountPassword(params.accounts.peerPassword)
        : undefined;

      const extraHosts = detectLocalAddresses(port, 'http').map((u) => {
        try {
          return new URL(u).hostname;
        } catch {
          return '';
        }
      });

      activeRelayPort = port;
      activeRelay = await createRelayServer({
        port: activeRelayPort,
        host: '0.0.0.0',
        peerA: {
          peerId: params.selfId,
          name: params.selfName,
          token: params.selfToken,
          username: params.accounts?.selfUsername || undefined,
          passwordHash: credsA?.hashHex,
          passwordSalt: credsA?.saltHex,
        },
        peerB: {
          peerId: params.peerId,
          name: params.peerName,
          token: params.peerToken,
          username: params.accounts?.peerUsername || undefined,
          passwordHash: credsB?.hashHex,
          passwordSalt: credsB?.saltHex,
        },
        stateFilePath: relayStatePath,
        attachmentsDir: relayAttachmentsDir,
        tls: params.enableTls
          ? {
              enabled: true,
              certDir: relayTlsDir,
              extraHosts,
            }
          : undefined,
      });
      activeRelayKey = nextKey;
      if (activeRelay.tlsFingerprint) {
        pinnedTlsFingerprint = activeRelay.tlsFingerprint;
      }

      return getRelayStatus();
    }
  );

  ipcMain.handle('desktop:stopEmbeddedRelay', async (): Promise<void> => {
    if (activeRelay) {
      await activeRelay.close();
      activeRelay = null;
      activeRelayKey = null;
    }
  });

  ipcMain.handle('desktop:getEmbeddedRelayStatus', (): EmbeddedRelayStatus =>
    getRelayStatus()
  );

  ipcMain.handle(
    'desktop:showNotification',
    (_evt, params: DesktopNotificationParams): void => {
      const rawTitle =
        typeof params?.title === 'string' && params.title.trim()
          ? params.title.trim()
          : "Ferb's Signal";
      const rawBody =
        typeof params?.body === 'string' && params.body.trim()
          ? params.body.trim()
          : 'Nuovo messaggio cifrato';
      const title = rawTitle.slice(0, 120);
      const body = rawBody.slice(0, 400);

      if (Notification.isSupported()) {
        const iconPath = resolveAppIconPath(false);
        const icon = iconPath ? nativeImage.createFromPath(iconPath) : undefined;
        const notif = new Notification({
          title,
          body,
          icon,
        });
        notif.on('click', () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            if (mainWindow.isMinimized()) {
              mainWindow.restore();
            }
            mainWindow.show();
            mainWindow.focus();
          }
        });
        notif.show();
      }

      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFocused()) {
        mainWindow.flashFrame(true);
      }
    }
  );

  ipcMain.handle(
    'desktop:checkForUpdates',
    async (
      _evt,
      params?: { githubToken?: string }
    ): Promise<UpdateCheckResult> => {
      let currentVersion = app.getVersion() || '0.1.4';
      try {
        const pkgPath = join(__dirname, '..', 'package.json');
        if (existsSync(pkgPath)) {
          const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
            version?: string;
          };
          if (parsed.version) currentVersion = parsed.version;
        }
      } catch {
        // Ignore
      }
      const repoRoot = resolveGitRepoRoot();

      if (repoRoot) {
        try {
          const env = buildEnhancedEnv();
          await execFileAsync('git', ['fetch', 'origin', 'main'], {
            cwd: repoRoot,
            env,
            timeout: 20_000,
            windowsHide: true,
          });
          const { stdout: countOut } = await execFileAsync(
            'git',
            ['rev-list', '--count', 'HEAD..origin/main'],
            { cwd: repoRoot, env, timeout: 10_000, windowsHide: true }
          );
          const commitsBehind = Number.parseInt(countOut.trim(), 10) || 0;
          let releaseNotes = '';
          let remoteVersion = currentVersion;
          if (commitsBehind > 0) {
            const { stdout: logOut } = await execFileAsync(
              'git',
              ['log', '-n', '5', '--pretty=format:- %s', 'HEAD..origin/main'],
              { cwd: repoRoot, env, timeout: 10_000, windowsHide: true }
            );
            releaseNotes = logOut.trim();
            try {
              const { stdout: pkgOut } = await execFileAsync(
                'git',
                ['show', 'origin/main:package.json'],
                { cwd: repoRoot, env, timeout: 10_000, windowsHide: true }
              );
              const parsedPkg = JSON.parse(pkgOut) as { version?: string };
              if (parsedPkg.version) {
                remoteVersion = parsedPkg.version;
              }
            } catch {
              // Keep fallback version label
            }
          }
          const latestLabel =
            commitsBehind > 0
              ? remoteVersion !== currentVersion
                ? `v${remoteVersion}`
                : `v${remoteVersion} (+${commitsBehind} aggiornament${commitsBehind === 1 ? 'o' : 'i'})`
              : `v${currentVersion}`;
          return {
            currentVersion,
            mode: 'git',
            available: commitsBehind > 0,
            commitsBehind,
            latestVersion: latestLabel,
            releaseNotes: releaseNotes || undefined,
          };
        } catch (err) {
          return {
            currentVersion,
            mode: 'git',
            available: false,
            error:
              err instanceof Error
                ? `Controllo Git fallito: ${err.message}`
                : 'Controllo Git fallito',
          };
        }
      }

      try {
        const res = await fetchGitHubJson(
          `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`,
          params?.githubToken
        );
        if (res.status === 404) {
          // Fallback: check package.json version on main branch directly
          const pkgRes = await fetchGitHubJson(
            `https://api.github.com/repos/${GITHUB_REPO}/contents/package.json?ref=main`,
            params?.githubToken
          );
          if (
            pkgRes.status >= 200 &&
            pkgRes.status < 300 &&
            pkgRes.data &&
            typeof pkgRes.data === 'object'
          ) {
            const contentB64 = (pkgRes.data as { content?: string }).content;
            if (contentB64) {
              const decoded = JSON.parse(
                Buffer.from(contentB64, 'base64').toString('utf8')
              ) as { version?: string };
              const remoteVer = decoded.version?.replace(/^v/i, '') || currentVersion;
              const available = compareSemver(remoteVer, currentVersion) > 0;
              return {
                currentVersion,
                mode: 'release',
                available,
                latestVersion: `v${remoteVer}`,
                releaseNotes: available
                  ? `Nuova versione v${remoteVer} pubblicata su GitHub (branch main).`
                  : undefined,
                downloadUrl: `https://github.com/${GITHUB_REPO}`,
                assetName: undefined,
              };
            }
          }
          return {
            currentVersion,
            mode: 'release',
            available: false,
            error:
              'Nessuna release trovata (se la repo è privata inserisci un Token GitHub nelle impostazioni).',
          };
        }
        if (res.status < 200 || res.status >= 300 || !res.data || typeof res.data !== 'object') {
          return {
            currentVersion,
            mode: 'release',
            available: false,
            error: `Errore GitHub API (HTTP ${res.status})`,
          };
        }

        const rel = res.data as {
          tag_name?: string;
          body?: string;
          assets?: Array<{
            name?: string;
            url?: string;
            browser_download_url?: string;
          }>;
        };
        const latestVersion = (rel.tag_name ?? '').replace(/^v/i, '') || currentVersion;
        const available = compareSemver(latestVersion, currentVersion) > 0;
        const assets = Array.isArray(rel.assets) ? rel.assets : [];

        let chosenAsset: (typeof assets)[number] | undefined;
        if (process.platform === 'win32') {
          chosenAsset =
            assets.find(
              (a) =>
                a.name?.toLowerCase().endsWith('.exe') &&
                a.name.toLowerCase().includes('setup')
            ) ?? assets.find((a) => a.name?.toLowerCase().endsWith('.exe'));
        } else if (process.platform === 'darwin') {
          const archHint = process.arch === 'arm64' ? 'arm64' : 'x64';
          chosenAsset =
            assets.find(
              (a) =>
                a.name?.toLowerCase().endsWith('.dmg') &&
                a.name.toLowerCase().includes(archHint)
            ) ?? assets.find((a) => a.name?.toLowerCase().endsWith('.dmg'));
        }

        // For private repos with token, GitHub API asset `url` downloads with Accept: application/octet-stream
        const downloadUrl = params?.githubToken?.trim()
          ? chosenAsset?.url ?? chosenAsset?.browser_download_url
          : chosenAsset?.browser_download_url ?? chosenAsset?.url;

        return {
          currentVersion,
          mode: 'release',
          available,
          latestVersion: `v${latestVersion}`,
          releaseNotes: rel.body?.slice(0, 600),
          downloadUrl: downloadUrl ?? `https://github.com/${GITHUB_REPO}/releases`,
          assetName: chosenAsset?.name,
        };
      } catch (err) {
        return {
          currentVersion,
          mode: 'release',
          available: false,
          error:
            err instanceof Error
              ? err.message
              : 'Impossibile controllare gli aggiornamenti',
        };
      }
    }
  );

  ipcMain.handle(
    'desktop:installUpdate',
    async (
      _evt,
      params?: {
        downloadUrl?: string;
        assetName?: string;
        githubToken?: string;
      }
    ): Promise<UpdateInstallResult> => {
      const repoRoot = resolveGitRepoRoot();

      if (repoRoot) {
        try {
          const env = buildEnhancedEnv();
          await execFileAsync('git', ['fetch', 'origin', 'main'], {
            cwd: repoRoot,
            env,
            timeout: 25_000,
            windowsHide: true,
          });
          await execFileAsync(
            'git',
            ['pull', '--autostash', '--no-edit', 'origin', 'main'],
            {
              cwd: repoRoot,
              env,
              timeout: 45_000,
              windowsHide: true,
            }
          );
          if (process.platform === 'win32') {
            await execFileAsync('cmd.exe', ['/c', 'npm.cmd', 'run', 'build'], {
              cwd: repoRoot,
              env,
              timeout: 180_000,
              windowsHide: true,
            });
          } else {
            await execFileAsync('npm', ['run', 'build'], {
              cwd: repoRoot,
              env,
              timeout: 180_000,
            });
          }

          // Free relay port & DB cleanly before relaunching so port 6767/8787 is immediately available
          setTimeout(() => {
            void (async () => {
              isQuitting = true;
              if (appTray) {
                appTray.destroy();
                appTray = null;
              }
              if (activeRelay) {
                try {
                  await activeRelay.close();
                } catch {
                  // Ignore close error on exit
                }
                activeRelay = null;
                activeRelayKey = null;
              }
              if (vaultDb) {
                try {
                  vaultDb.close();
                } catch {
                  // Ignore
                }
                vaultDb = null;
              }
              const relaunchArgs = process.argv
                .slice(1)
                .filter((a) => a !== '--hidden');
              app.relaunch({ args: relaunchArgs });
              app.exit(0);
            })();
          }, 500);

          return {
            ok: true,
            restarting: true,
            message: "Aggiornamento installato! Riavvio di Ferb's Signal...",
          };
        } catch (err) {
          return {
            ok: false,
            message:
              err instanceof Error
                ? `Aggiornamento Git fallito: ${err.message}`
                : 'Aggiornamento Git fallito',
          };
        }
      }

      if (!params?.downloadUrl || !params.downloadUrl.startsWith('https://')) {
        return {
          ok: false,
          message:
            'Nessun file di installazione disponibile per questo sistema operativo nella release.',
        };
      }

      // If there's no binary asset yet (fallback GitHub repo/releases page), open it in the browser
      if (!params.assetName) {
        await shell.openExternal(params.downloadUrl);
        return {
          ok: true,
          message:
            'Pagina GitHub aperta nel browser per scaricare la nuova versione!',
        };
      }

      try {
        const fallbackExt = process.platform === 'darwin' ? '.dmg' : '.exe';
        const rawName = params.assetName || `Ferbs-Signal-Update${fallbackExt}`;
        const safeName = basename(rawName).replace(/[^a-zA-Z0-9._ -]/g, '_');
        const destPath = join(app.getPath('downloads'), safeName);
        await downloadHttpsFile(params.downloadUrl, destPath, params.githubToken);
        const openErr = await shell.openPath(destPath);
        if (openErr) {
          return {
            ok: false,
            openedPath: destPath,
            message: `File scaricato in ${destPath}, ma non sono riuscito ad aprirlo automaticamente: ${openErr}`,
          };
        }
        return {
          ok: true,
          openedPath: destPath,
          message:
            process.platform === 'darwin'
              ? `Pacchetto .dmg aperto! Trascina Ferb's Signal in Applicazioni e scegli "Sostituisci".`
              : `Installer avviato (${safeName})! Segui la finestra per completare l'aggiornamento.`,
        };
      } catch (err) {
        return {
          ok: false,
          message:
            err instanceof Error
              ? `Download aggiornamento fallito: ${err.message}`
              : 'Download aggiornamento fallito',
        };
      }
    }
  );

  ipcMain.handle('desktop:getAppVersion', (): string => {
    try {
      const pkgPath = join(__dirname, '..', 'package.json');
      if (existsSync(pkgPath)) {
        const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
          version?: string;
        };
        if (parsed.version) return parsed.version;
      }
    } catch {
      // Fallback to app.getVersion()
    }
    return app.getVersion() || '0.1.3';
  });

  ipcMain.handle('desktop:getAutoStart', (): boolean => {
    try {
      const args = app.isPackaged
        ? ['--hidden']
        : [join(__dirname, '..'), '--hidden'];
      const settings = app.getLoginItemSettings({
        path: process.execPath,
        args,
      });
      return Boolean(settings.openAtLogin);
    } catch {
      return false;
    }
  });

  ipcMain.handle(
    'desktop:setAutoStart',
    (_evt, enabled: boolean): boolean => {
      const flag = Boolean(enabled);
      try {
        if (app.isPackaged) {
          app.setLoginItemSettings({
            openAtLogin: flag,
            openAsHidden: true,
            args: ['--hidden'],
          });
        } else {
          app.setLoginItemSettings({
            openAtLogin: flag,
            openAsHidden: true,
            path: process.execPath,
            args: [join(__dirname, '..'), '--hidden'],
          });
        }
        return flag;
      } catch {
        return false;
      }
    }
  );
}

function configureSessionSecurity(): void {
  session.defaultSession.setPermissionRequestHandler(
    (_webContents, permission, callback) => {
      callback(
        permission === 'clipboard-sanitized-write' ||
          permission === 'notifications'
      );
    }
  );

  if (!process.env.VITE_DEV_SERVER_URL) {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self'; script-src 'self'; style-src 'self'; connect-src http: https: ws: wss:; img-src 'self' data: asig-media:; media-src 'self' asig-media:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
          ],
        },
      });
    });
  }
}

function createWindow(): void {
  const titleSuffix = profileName === 'default' ? '' : ` — ${profileName}`;
  const startHidden = process.argv.includes('--hidden');
  const win = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 780,
    minHeight: 560,
    show: !startHidden,
    backgroundColor: '#0b0f19',
    autoHideMenuBar: true,
    icon: resolveAppIconPath(process.platform === 'win32'),
    title: `Ferb's Signal${titleSuffix}`,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  mainWindow = win;
  win.on('close', (event) => {
    if (!isQuitting && appTray) {
      event.preventDefault();
      win.hide();
      if (!trayNoticeShown && Notification.isSupported()) {
        trayNoticeShown = true;
        const iconPath = resolveAppIconPath(false);
        const icon = iconPath ? nativeImage.createFromPath(iconPath) : undefined;
        new Notification({
          title: "Ferb's Signal attivo in background",
          body: "Server e notifiche restano attivi. Clicca l'icona blu F vicino all'orologio per riaprire la chat.",
          icon,
        }).show();
      }
    }
  });
  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });
  win.on('focus', () => {
    win.flashFrame(false);
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, targetUrl) => {
    const devUrl = process.env.VITE_DEV_SERVER_URL;
    const isAllowedDev = devUrl && targetUrl.startsWith(devUrl);
    const isLocalFile = targetUrl.startsWith('file://');
    if (!isAllowedDev && !isLocalFile) {
      event.preventDefault();
    }
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
    return;
  }

  const packagedUi = join(__dirname, '..', 'ui-dist', 'index.html');
  const workspaceUi = join(__dirname, '..', '..', 'ui', 'dist', 'index.html');
  const target = existsSync(packagedUi) ? packagedUi : workspaceUi;
  void win.loadFile(target);
}

app.on(
  'certificate-error',
  (event, _webContents, _url, _error, certificate, callback) => {
    if (!pinnedTlsFingerprint) {
      callback(false);
      return;
    }
    try {
      const actualFp = new X509Certificate(certificate.data).fingerprint256;
      if (fingerprintEquals(actualFp, pinnedTlsFingerprint)) {
        event.preventDefault();
        callback(true);
        return;
      }
    } catch {
      // Invalid certificate data
    }
    callback(false);
  }
);

if (profileName === 'default') {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', () => {
      showMainWindow();
    });
  }
}

app.whenReady().then(() => {
  app.setName("Ferb's Signal");
  if (process.platform === 'win32') {
    app.setAppUserModelId('it.ferbssignal.desktop');
  }
  const masterKey = loadOrCreateMasterKey();
  storageCipher = new Aes256GcmStorageCipher(masterKey);
  engine = new SignalPqEngine(storePath, storageCipher);
  vaultDb = new EncryptedVaultDb(vaultDbPath, storageCipher);
  migrateLegacyAppState(vaultDb, storageCipher);
  pinnedTlsFingerprint = vaultDb.loadState()?.config.tlsFingerprint ?? null;

  registerMediaProtocol();
  configureSessionSecurity();
  registerCryptoIpc();
  registerDesktopIpc();
  createSystemTray();
  createWindow();

  app.on('activate', () => {
    showMainWindow();
  });
});

app.on('before-quit', () => {
  isQuitting = true;
  if (appTray) {
    appTray.destroy();
    appTray = null;
  }
  if (activeRelay) {
    void activeRelay.close();
    activeRelay = null;
    activeRelayKey = null;
  }
  if (vaultDb) {
    vaultDb.close();
    vaultDb = null;
  }
});

app.on('window-all-closed', () => {
  if (isQuitting && process.platform !== 'darwin') {
    app.quit();
  }
});
