import { randomBytes } from 'node:crypto';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from 'node:http';
import {
  createServer as createHttpsServer,
  type Server as HttpsServer,
} from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import {
  MAX_ENCRYPTED_ATTACHMENT_BYTES,
  isValidBase64,
  isValidDeviceId,
  isValidUuid,
  type AccountDeviceInfo,
  type DevicesListResponse,
  type DeviceId,
  type EncryptedEnvelope,
  type LoginRequest,
  type LoginResponse,
  type PeerId,
  type PreKeyBundleDTO,
  type VaultSyncDTO,
  type WsClientEvent,
  type WsServerEvent,
} from '@app/shared';
import {
  authenticateToken,
  constantTimeStringMatch,
  hashAccountPassword,
  verifyAccountPassword,
  type AuthPeerResult,
  type PeerEntry,
  type RelayConfig,
} from './config.js';
import { loadOrCreateTlsMaterial } from './tls.js';

export interface RelayServerHandle {
  port: number;
  protocol: 'http' | 'https';
  tlsFingerprint?: string;
  close: () => Promise<void>;
}

interface AttachmentMeta {
  id: string;
  uploadedBy: PeerId;
  recipientId: PeerId;
  sizeBytes: number;
  createdAt: number;
}

interface QueuedReceipt {
  id: string;
  status: 'delivered' | 'read';
  timestamp: number;
}

interface StoredDevice {
  peerId: PeerId;
  deviceId: DeviceId;
  deviceName: string;
  sessionToken: string;
  bundle?: PreKeyBundleDTO;
  lastSeen: number;
}

interface PersistedRelayState {
  bundles: Record<string, PreKeyBundleDTO>;
  pendingQueue: Record<string, EncryptedEnvelope[]>;
  pendingReceipts?: Record<string, QueuedReceipt[]>;
  attachments?: Record<string, AttachmentMeta>;
  devices?: Record<string, StoredDevice>;
  syncSalts?: Record<string, string>;
  vaultSync?: Record<string, VaultSyncDTO>;
}

const MAX_HTTP_BODY_BYTES = 256 * 1024;
const MAX_VAULT_SYNC_BYTES = 16 * 1024 * 1024;
const MAX_WS_PAYLOAD_BYTES = 4 * 1024 * 1024;
const MAX_PENDING_ENVELOPES = 500;
const MAX_PENDING_RECEIPTS = 1000;
const WS_AUTH_TIMEOUT_MS = 5000;
const WS_RATE_LIMIT_PER_MIN = 120;
const LOGIN_RATE_LIMIT_PER_MIN = 15;

class PayloadTooLargeError extends Error {
  constructor() {
    super('Payload troppo grande');
  }
}

class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly maxHits: number,
    private readonly windowMs = 60_000
  ) {}

  allow(key: string): boolean {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (recent.length >= this.maxHits) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }
}

const DUMMY_PASSWORD_CRED = hashAccountPassword(
  randomBytes(24).toString('hex')
);

function deviceKey(peerId: PeerId, deviceId: DeviceId): string {
  return `${peerId}:${deviceId}`;
}

function securityHeaders(
  allowedOrigin: string,
  tlsEnabled = false
): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Permitted-Cross-Domain-Policies': 'none',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  };
  if (tlsEnabled) {
    headers['Strict-Transport-Security'] =
      'max-age=31536000; includeSubDomains';
  }
  return headers;
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  allowedOrigin: string,
  extraHeaders?: Record<string, string>
): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...securityHeaders(allowedOrigin),
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

function extractHttpBearerToken(req: IncomingMessage): string | null {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) {
    return auth.slice('Bearer '.length).trim();
  }
  return null;
}

async function readJsonBody<T>(
  req: IncomingMessage,
  maxBytes = MAX_HTTP_BODY_BYTES
): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new PayloadTooLargeError();
    }
    chunks.push(buf);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T;
}

function streamRequestToFile(
  req: IncomingMessage,
  destPath: string,
  maxBytes: number
): Promise<number> {
  return new Promise((resolve, reject) => {
    let total = 0;
    let settled = false;
    const ws = createWriteStream(destPath, { mode: 0o600 });

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      req.destroy();
      ws.destroy();
      try {
        if (existsSync(destPath)) unlinkSync(destPath);
      } catch {
        // Ignore cleanup failure
      }
      reject(err);
    };

    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        fail(new PayloadTooLargeError());
        return;
      }
      if (!ws.write(chunk)) {
        req.pause();
      }
    });

    ws.on('drain', () => {
      if (!settled) req.resume();
    });

    req.on('end', () => {
      ws.end(() => {
        if (!settled) {
          settled = true;
          resolve(total);
        }
      });
    });

    req.on('error', (err) => fail(err));
    ws.on('error', (err) => fail(err));
  });
}

function sendWs(socket: WebSocket, event: WsServerEvent): void {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(event));
  }
}

function isValidBundleDto(b: unknown): b is PreKeyBundleDTO {
  if (!b || typeof b !== 'object') {
    return false;
  }
  const bundle = b as Partial<PreKeyBundleDTO>;
  if (
    typeof bundle.registrationId !== 'number' ||
    !Number.isInteger(bundle.registrationId) ||
    bundle.registrationId < 1 ||
    !isValidDeviceId(bundle.deviceId) ||
    !isValidBase64(bundle.identityKey, 512) ||
    typeof bundle.signedPreKeyId !== 'number' ||
    !Number.isInteger(bundle.signedPreKeyId) ||
    !isValidBase64(bundle.signedPreKey, 512) ||
    !isValidBase64(bundle.signedPreKeySignature, 512) ||
    typeof bundle.kyberPreKeyId !== 'number' ||
    !Number.isInteger(bundle.kyberPreKeyId) ||
    !isValidBase64(bundle.kyberPreKey, 16 * 1024) ||
    !isValidBase64(bundle.kyberPreKeySignature, 512)
  ) {
    return false;
  }
  if (
    bundle.oneTimePreKey !== undefined &&
    !isValidBase64(bundle.oneTimePreKey, 512)
  ) {
    return false;
  }
  return true;
}

function isValidEnvelope(
  env: unknown,
  auth: AuthPeerResult
): env is EncryptedEnvelope {
  if (!env || typeof env !== 'object') {
    return false;
  }
  const e = env as Partial<EncryptedEnvelope>;
  const validRecipient =
    e.to === auth.allowedRecipientId ||
    (e.to === auth.peerId &&
      isValidDeviceId(e.toDeviceId) &&
      e.toDeviceId !== auth.deviceId);

  return (
    typeof e.id === 'string' &&
    e.id.length > 0 &&
    e.id.length <= 128 &&
    e.from === auth.peerId &&
    e.fromDeviceId === auth.deviceId &&
    validRecipient &&
    isValidDeviceId(e.toDeviceId) &&
    (e.messageType === 2 || e.messageType === 3) &&
    isValidBase64(e.bodyBase64) &&
    typeof e.timestamp === 'number' &&
    Number.isFinite(e.timestamp)
  );
}

export async function createRelayServer(
  config: RelayConfig
): Promise<RelayServerHandle> {
  const allowedOrigin = config.allowedOrigin ?? '*';
  const httpLimiter = new SlidingWindowLimiter(config.rateLimitMaxPerMin ?? 120);
  const loginLimiter = new SlidingWindowLimiter(LOGIN_RATE_LIMIT_PER_MIN);
  const wsLimiter = new SlidingWindowLimiter(WS_RATE_LIMIT_PER_MIN);

  const ephemeralAttDir =
    !config.attachmentsDir && !config.stateFilePath
      ? mkdtempSync(join(tmpdir(), 'asig-relay-att-'))
      : null;

  const attachmentsDir =
    config.attachmentsDir ??
    (config.stateFilePath
      ? join(dirname(config.stateFilePath), 'relay-attachments')
      : (ephemeralAttDir as string));

  if (!existsSync(attachmentsDir)) {
    mkdirSync(attachmentsDir, { recursive: true, mode: 0o700 });
  }

  const bundles = new Map<PeerId, PreKeyBundleDTO>();
  const sockets = new Map<string, WebSocket>();
  const allWsClients = new Set<WebSocket>();
  const aliveClients = new WeakSet<WebSocket>();
  const pendingQueue = new Map<string, EncryptedEnvelope[]>();
  const pendingReceipts = new Map<string, QueuedReceipt[]>();
  const attachmentsMeta = new Map<string, AttachmentMeta>();
  const devices = new Map<string, StoredDevice>();
  const syncSalts = new Map<PeerId, string>();
  const vaultSyncStore = new Map<PeerId, VaultSyncDTO>();

  if (config.stateFilePath && existsSync(config.stateFilePath)) {
    try {
      const raw = readFileSync(config.stateFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedRelayState>;
      for (const [peerId, bundle] of Object.entries(parsed.bundles ?? {})) {
        bundles.set(peerId, bundle);
      }
      for (const [key, list] of Object.entries(parsed.pendingQueue ?? {})) {
        if (Array.isArray(list) && list.length > 0) {
          // Upgrade legacy peerId-only queue keys to peerId:1
          const normKey = key.includes(':') ? key : deviceKey(key, 1);
          pendingQueue.set(normKey, list.slice(-MAX_PENDING_ENVELOPES));
        }
      }
      for (const [key, list] of Object.entries(parsed.pendingReceipts ?? {})) {
        if (Array.isArray(list) && list.length > 0) {
          const normKey = key.includes(':') ? key : deviceKey(key, 1);
          pendingReceipts.set(normKey, list.slice(-MAX_PENDING_RECEIPTS));
        }
      }
      for (const [id, meta] of Object.entries(parsed.attachments ?? {})) {
        attachmentsMeta.set(id, meta);
      }
      for (const [key, dev] of Object.entries(parsed.devices ?? {})) {
        devices.set(key, dev);
      }
      for (const [peerId, salt] of Object.entries(parsed.syncSalts ?? {})) {
        syncSalts.set(peerId, salt);
      }
      for (const [peerId, sync] of Object.entries(parsed.vaultSync ?? {})) {
        vaultSyncStore.set(peerId, sync);
      }
    } catch {
      // Ignore corrupt/empty state file and start clean.
    }
  }

  const getOrCreateSyncSalt = (peer: PeerEntry): string => {
    if (peer.syncSaltBase64) {
      return peer.syncSaltBase64;
    }
    let salt = syncSalts.get(peer.peerId);
    if (!salt) {
      salt = randomBytes(16).toString('base64');
      syncSalts.set(peer.peerId, salt);
    }
    return salt;
  };
  getOrCreateSyncSalt(config.peerA);
  getOrCreateSyncSalt(config.peerB);

  const persistState = (): void => {
    if (!config.stateFilePath) {
      return;
    }
    const dir = dirname(config.stateFilePath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    const payload: PersistedRelayState = {
      bundles: Object.fromEntries(bundles.entries()),
      pendingQueue: Object.fromEntries(pendingQueue.entries()),
      pendingReceipts: Object.fromEntries(pendingReceipts.entries()),
      attachments: Object.fromEntries(attachmentsMeta.entries()),
      devices: Object.fromEntries(devices.entries()),
      syncSalts: Object.fromEntries(syncSalts.entries()),
      vaultSync: Object.fromEntries(vaultSyncStore.entries()),
    };
    const tmp = `${config.stateFilePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(payload, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
    renameSync(tmp, config.stateFilePath);
  };

  const resolvePeerMeta = (
    peerId: PeerId
  ): { self: PeerEntry; other: PeerEntry } | null => {
    if (peerId === config.peerA.peerId) {
      return { self: config.peerA, other: config.peerB };
    }
    if (peerId === config.peerB.peerId) {
      return { self: config.peerB, other: config.peerA };
    }
    return null;
  };

  const resolveSessionToken = (
    token: string | undefined | null
  ): AuthPeerResult | null => {
    if (!token || typeof token !== 'string') {
      return null;
    }
    for (const dev of devices.values()) {
      if (constantTimeStringMatch(token, dev.sessionToken)) {
        const meta = resolvePeerMeta(dev.peerId);
        if (!meta) continue;
        return {
          peerId: dev.peerId,
          deviceId: dev.deviceId,
          name: meta.self.name,
          allowedRecipientId: meta.other.peerId,
        };
      }
    }
    return authenticateToken(config, token);
  };

  const allocateDeviceId = (peerId: PeerId, preferred?: DeviceId): DeviceId => {
    if (preferred && isValidDeviceId(preferred)) {
      return preferred;
    }
    for (let id = 1; id <= 127; id++) {
      if (!devices.has(deviceKey(peerId, id))) {
        return id;
      }
    }
    throw new Error('Limite massimo dispositivi raggiunto (127)');
  };

  const listDevicesForPeer = (peerId: PeerId): AccountDeviceInfo[] => {
    const out: AccountDeviceInfo[] = [];
    for (const dev of devices.values()) {
      if (dev.peerId !== peerId) continue;
      const ws = sockets.get(deviceKey(dev.peerId, dev.deviceId));
      out.push({
        peerId: dev.peerId,
        deviceId: dev.deviceId,
        deviceName: dev.deviceName,
        bundle: dev.bundle,
        online: Boolean(ws && ws.readyState === WebSocket.OPEN),
        lastSeen: dev.lastSeen,
      });
    }
    return out.sort((a, b) => a.deviceId - b.deviceId);
  };

  const isAnyDeviceOnline = (peerId: PeerId): boolean => {
    for (const [k, ws] of sockets.entries()) {
      if (k.startsWith(`${peerId}:`) && ws.readyState === WebSocket.OPEN) {
        return true;
      }
    }
    return false;
  };

  const notifyPeerStatusToAccount = (
    targetPeerId: PeerId,
    subjectPeerId: PeerId,
    online: boolean
  ): void => {
    for (const [k, ws] of sockets.entries()) {
      if (k.startsWith(`${targetPeerId}:`) && ws.readyState === WebSocket.OPEN) {
        sendWs(ws, { type: 'peer_status', peerId: subjectPeerId, online });
      }
    }
  };

  const enqueue = (
    recipientPeerId: PeerId,
    recipientDeviceId: DeviceId,
    envelope: EncryptedEnvelope
  ): void => {
    const targetKey = deviceKey(recipientPeerId, recipientDeviceId);
    const list = pendingQueue.get(targetKey) ?? [];
    if (!list.some((item) => item.id === envelope.id)) {
      list.push(envelope);
      if (list.length > MAX_PENDING_ENVELOPES) {
        list.splice(0, list.length - MAX_PENDING_ENVELOPES);
      }
      pendingQueue.set(targetKey, list);
      persistState();
    }
  };

  const deliverOrQueueReceiptToPeer = (
    recipientPeerId: PeerId,
    receipt: QueuedReceipt
  ): void => {
    const peerDevs = listDevicesForPeer(recipientPeerId);
    const targets =
      peerDevs.length > 0 ? peerDevs.map((d) => d.deviceId) : [1];

    let changed = false;
    for (const devId of targets) {
      const k = deviceKey(recipientPeerId, devId);
      const targetWs = sockets.get(k);
      if (targetWs && targetWs.readyState === WebSocket.OPEN) {
        sendWs(targetWs, { type: 'receipt', ...receipt });
      } else {
        const list = pendingReceipts.get(k) ?? [];
        list.push(receipt);
        if (list.length > MAX_PENDING_RECEIPTS) {
          list.splice(0, list.length - MAX_PENDING_RECEIPTS);
        }
        pendingReceipts.set(k, list);
        changed = true;
      }
    }
    if (changed) {
      persistState();
    }
  };

  const flushQueue = (
    peerId: PeerId,
    deviceId: DeviceId,
    socket: WebSocket
  ): void => {
    const k = deviceKey(peerId, deviceId);
    const list = pendingQueue.get(k);
    if (list && list.length > 0) {
      for (const envelope of list) {
        sendWs(socket, { type: 'envelope', envelope });
      }
    }
    const receipts = pendingReceipts.get(k);
    if (receipts && receipts.length > 0) {
      for (const receipt of receipts) {
        sendWs(socket, { type: 'receipt', ...receipt });
      }
      pendingReceipts.delete(k);
      persistState();
    }
  };

  const activateAuthenticatedSocket = (
    ws: WebSocket,
    auth: AuthPeerResult
  ): void => {
    const k = deviceKey(auth.peerId, auth.deviceId);
    const previous = sockets.get(k);
    if (previous && previous !== ws) {
      previous.close(4000, 'Nuova connessione aperta');
    }
    sockets.set(k, ws);

    const existingDev = devices.get(k);
    if (existingDev) {
      existingDev.lastSeen = Date.now();
      persistState();
    }

    sendWs(ws, { type: 'authenticated', peerId: auth.peerId });

    sendWs(ws, {
      type: 'peer_status',
      peerId: auth.allowedRecipientId,
      online: isAnyDeviceOnline(auth.allowedRecipientId),
    });
    notifyPeerStatusToAccount(auth.allowedRecipientId, auth.peerId, true);

    flushQueue(auth.peerId, auth.deviceId, ws);
  };

  const handleHttpRequest = async (
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> => {
    const remoteIp = req.socket.remoteAddress ?? 'unknown';
    if (!httpLimiter.allow(remoteIp)) {
      sendJson(
        res,
        429,
        { error: 'Troppe richieste: riprova tra qualche secondo' },
        allowedOrigin,
        { 'Retry-After': '60' }
      );
      return;
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, securityHeaders(allowedOrigin));
      res.end();
      return;
    }

    const url = new URL(req.url ?? '/', 'http://localhost');

    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(
        res,
        200,
        {
          status: 'ok',
          mode: 'closed-pair',
          accountsEnabled: Boolean(
            config.peerA.username &&
              config.peerA.passwordHash &&
              config.peerB.username &&
              config.peerB.passwordHash
          ),
        },
        allowedOrigin
      );
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/auth/login') {
      if (!loginLimiter.allow(remoteIp)) {
        sendJson(
          res,
          429,
          { error: 'Troppi tentativi di login: attendi 1 minuto.' },
          allowedOrigin,
          { 'Retry-After': '60' }
        );
        return;
      }

      try {
        const body = await readJsonBody<Partial<LoginRequest>>(req);
        const username = String(body.username ?? '').trim().toLowerCase();
        const password = String(body.password ?? '');
        const deviceName =
          String(body.deviceName ?? '').trim().slice(0, 48) || 'Dispositivo';

        if (!username || !password) {
          sendJson(
            res,
            400,
            { error: 'Username e password obbligatori' },
            allowedOrigin
          );
          return;
        }

        let matched: { self: PeerEntry; other: PeerEntry } | null = null;
        let checkedPassword = false;
        for (const pair of [
          { self: config.peerA, other: config.peerB },
          { self: config.peerB, other: config.peerA },
        ]) {
          if (
            pair.self.username &&
            pair.self.passwordHash &&
            pair.self.passwordSalt &&
            constantTimeStringMatch(
              pair.self.username.toLowerCase(),
              username
            )
          ) {
            checkedPassword = true;
            if (
              verifyAccountPassword(
                password,
                pair.self.passwordHash,
                pair.self.passwordSalt
              )
            ) {
              matched = pair;
              break;
            }
          }
        }

        // Anti-enumeration timing equalization: always execute scrypt even on unknown username
        if (!checkedPassword) {
          verifyAccountPassword(
            password,
            DUMMY_PASSWORD_CRED.hashHex,
            DUMMY_PASSWORD_CRED.saltHex
          );
        }

        if (!matched) {
          sendJson(
            res,
            401,
            { error: 'Credenziali non valide per questo canale chiuso' },
            allowedOrigin
          );
          return;
        }

        const deviceId = allocateDeviceId(
          matched.self.peerId,
          body.existingDeviceId
        );
        const sessionToken = randomBytes(32).toString('hex');
        const k = deviceKey(matched.self.peerId, deviceId);
        const prev = devices.get(k);
        devices.set(k, {
          peerId: matched.self.peerId,
          deviceId,
          deviceName,
          sessionToken,
          bundle: prev?.bundle,
          lastSeen: Date.now(),
        });

        const syncSaltBase64 = getOrCreateSyncSalt(matched.self);
        persistState();

        const resp: LoginResponse = {
          peerId: matched.self.peerId,
          selfName: matched.self.name,
          peerIdOther: matched.other.peerId,
          peerNameOther: matched.other.name,
          deviceId,
          sessionToken,
          syncSaltBase64,
        };
        sendJson(res, 200, resp, allowedOrigin);
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          sendJson(res, 413, { error: err.message }, allowedOrigin);
          return;
        }
        sendJson(
          res,
          400,
          { error: err instanceof Error ? err.message : 'Richiesta login non valida' },
          allowedOrigin
        );
      }
      return;
    }

    const auth = resolveSessionToken(extractHttpBearerToken(req));
    if (!auth) {
      sendJson(
        res,
        401,
        { error: 'Non autorizzato: accesso chiuso ai 2 peer configurati' },
        allowedOrigin
      );
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/devices') {
      const resp: DevicesListResponse = {
        selfDevices: listDevicesForPeer(auth.peerId),
        peerDevices: listDevicesForPeer(auth.allowedRecipientId),
      };
      sendJson(res, 200, resp, allowedOrigin);
      return;
    }

    if (req.method === 'DELETE' && url.pathname.startsWith('/api/devices/')) {
      const devIdNum = Number(
        decodeURIComponent(url.pathname.slice('/api/devices/'.length))
      );
      if (!isValidDeviceId(devIdNum)) {
        sendJson(res, 400, { error: 'deviceId non valido' }, allowedOrigin);
        return;
      }
      const k = deviceKey(auth.peerId, devIdNum);
      const ws = sockets.get(k);
      if (ws) {
        ws.close(4001, 'Dispositivo revocato');
        sockets.delete(k);
      }
      devices.delete(k);
      pendingQueue.delete(k);
      pendingReceipts.delete(k);
      persistState();
      sendJson(res, 200, { ok: true, revokedDeviceId: devIdNum }, allowedOrigin);
      return;
    }

    if (req.method === 'PUT' && url.pathname === '/api/vault-sync') {
      try {
        const body = await readJsonBody<Partial<VaultSyncDTO>>(
          req,
          MAX_VAULT_SYNC_BYTES
        );
        if (typeof body.ciphertextJson !== 'string' || !body.ciphertextJson) {
          sendJson(res, 400, { error: 'VaultSyncDTO non valido' }, allowedOrigin);
          return;
        }
        const prev = vaultSyncStore.get(auth.peerId);
        const next: VaultSyncDTO = {
          version: (prev?.version ?? 0) + 1,
          updatedAt: Date.now(),
          ciphertextJson: body.ciphertextJson,
        };
        vaultSyncStore.set(auth.peerId, next);
        persistState();
        sendJson(
          res,
          200,
          { version: next.version, updatedAt: next.updatedAt },
          allowedOrigin
        );
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          sendJson(res, 413, { error: 'Cronologia sync oltre 16 MB' }, allowedOrigin);
          return;
        }
        sendJson(
          res,
          400,
          { error: err instanceof Error ? err.message : 'Body sync non valido' },
          allowedOrigin
        );
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/vault-sync') {
      const sync = vaultSyncStore.get(auth.peerId);
      if (!sync) {
        sendJson(res, 404, { error: 'Nessuna cronologia salvata' }, allowedOrigin);
        return;
      }
      sendJson(res, 200, sync, allowedOrigin);
      return;
    }

    if (req.method === 'PUT' && url.pathname === '/api/bundle') {
      try {
        const bundle = await readJsonBody<unknown>(req);
        if (!isValidBundleDto(bundle)) {
          sendJson(res, 400, { error: 'PreKeyBundleDTO non valido' }, allowedOrigin);
          return;
        }
        bundles.set(auth.peerId, bundle);

        const k = deviceKey(auth.peerId, auth.deviceId);
        const existingDev = devices.get(k);
        if (existingDev) {
          existingDev.bundle = bundle;
          existingDev.lastSeen = Date.now();
        } else {
          // Legacy static token login: track as device 1 too
          const meta = resolvePeerMeta(auth.peerId);
          devices.set(k, {
            peerId: auth.peerId,
            deviceId: auth.deviceId,
            deviceName: meta?.self.name ?? 'Dispositivo 1',
            sessionToken: meta?.self.token ?? '',
            bundle,
            lastSeen: Date.now(),
          });
        }

        persistState();
        sendJson(
          res,
          200,
          { ok: true, peerId: auth.peerId, deviceId: auth.deviceId },
          allowedOrigin
        );
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          sendJson(res, 413, { error: err.message }, allowedOrigin);
          return;
        }
        sendJson(
          res,
          400,
          { error: err instanceof Error ? err.message : 'Body JSON non valido' },
          allowedOrigin
        );
      }
      return;
    }

    if (req.method === 'GET' && url.pathname.startsWith('/api/bundle/')) {
      const requestedPeerId = decodeURIComponent(
        url.pathname.slice('/api/bundle/'.length)
      );
      if (!isValidUuid(requestedPeerId)) {
        sendJson(res, 400, { error: 'PeerId UUID non valido' }, allowedOrigin);
        return;
      }
      if (
        requestedPeerId !== auth.allowedRecipientId &&
        requestedPeerId !== auth.peerId
      ) {
        sendJson(
          res,
          403,
          { error: 'Puoi richiedere solo bundle autorizzati' },
          allowedOrigin
        );
        return;
      }

      const devIdParam = url.searchParams.get('deviceId');
      if (devIdParam !== null) {
        const devIdNum = Number(devIdParam);
        if (!isValidDeviceId(devIdNum)) {
          sendJson(res, 400, { error: 'deviceId non valido' }, allowedOrigin);
          return;
        }
        const dev = devices.get(deviceKey(requestedPeerId, devIdNum));
        if (!dev?.bundle) {
          sendJson(
            res,
            404,
            { error: 'PreKeyBundle non trovato per questo dispositivo' },
            allowedOrigin
          );
          return;
        }
        sendJson(res, 200, dev.bundle, allowedOrigin);
        return;
      }

      if (requestedPeerId !== auth.allowedRecipientId) {
        sendJson(
          res,
          403,
          { error: 'Puoi richiedere solo il bundle pubblico del tuo contatto autorizzato' },
          allowedOrigin
        );
        return;
      }
      const bundle =
        bundles.get(requestedPeerId) ??
        listDevicesForPeer(requestedPeerId).find((d) => d.bundle)?.bundle;
      if (!bundle) {
        sendJson(
          res,
          404,
          { error: 'PreKeyBundle non ancora pubblicato dal contatto' },
          allowedOrigin
        );
        return;
      }
      sendJson(res, 200, bundle, allowedOrigin);
      return;
    }

    if (req.url && url.pathname.startsWith('/api/attachments/')) {
      const attId = decodeURIComponent(
        url.pathname.slice('/api/attachments/'.length)
      );
      if (!isValidUuid(attId)) {
        sendJson(res, 400, { error: 'ID allegato non valido' }, allowedOrigin);
        return;
      }

      const finalPath = join(attachmentsDir, `${attId}.enc`);

      if (req.method === 'PUT') {
        const tmpPath = join(attachmentsDir, `${attId}.${process.pid}.tmp`);
        try {
          const sizeBytes = await streamRequestToFile(
            req,
            tmpPath,
            MAX_ENCRYPTED_ATTACHMENT_BYTES
          );
          renameSync(tmpPath, finalPath);
          attachmentsMeta.set(attId, {
            id: attId,
            uploadedBy: auth.peerId,
            recipientId: auth.allowedRecipientId,
            sizeBytes,
            createdAt: Date.now(),
          });
          persistState();
          sendJson(res, 200, { ok: true, id: attId, sizeBytes }, allowedOrigin);
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            sendJson(
              res,
              413,
              { error: 'File allegato oltre il limite di 1 GB' },
              allowedOrigin
            );
            return;
          }
          sendJson(
            res,
            500,
            { error: err instanceof Error ? err.message : 'Errore upload allegato' },
            allowedOrigin
          );
        }
        return;
      }

      if (req.method === 'GET') {
        const meta = attachmentsMeta.get(attId);
        if (!meta || !existsSync(finalPath)) {
          sendJson(res, 404, { error: 'Allegato non trovato' }, allowedOrigin);
          return;
        }
        if (
          meta.uploadedBy !== auth.peerId &&
          meta.recipientId !== auth.peerId
        ) {
          sendJson(res, 403, { error: 'Accesso negato' }, allowedOrigin);
          return;
        }
        const st = statSync(finalPath);
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(st.size),
          ...securityHeaders(allowedOrigin),
        });
        createReadStream(finalPath).pipe(res);
        return;
      }
    }

    sendJson(res, 404, { error: 'Endpoint non trovato' }, allowedOrigin);
  };

  let tlsFingerprint: string | undefined;
  let server: HttpServer | HttpsServer;
  let protocol: 'http' | 'https' = 'http';

  if (config.tls?.enabled) {
    const tlsMat = await loadOrCreateTlsMaterial({
      certDir: config.tls.certDir,
      certPath: config.tls.certPath,
      keyPath: config.tls.keyPath,
      extraHosts: config.tls.extraHosts,
    });
    tlsFingerprint = tlsMat.fingerprint256;
    protocol = 'https';
    server = createHttpsServer(
      { key: tlsMat.key, cert: tlsMat.cert },
      (req, res) => {
        void handleHttpRequest(req, res);
      }
    );
  } else {
    server = createHttpServer((req, res) => {
      void handleHttpRequest(req, res);
    });
  }

  server.requestTimeout = 30 * 60 * 1000;

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    const headerToken = extractHttpBearerToken(req);
    let initialAuth: AuthPeerResult | null = null;
    if (headerToken !== null) {
      initialAuth = resolveSessionToken(headerToken);
      if (!initialAuth) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, initialAuth);
    });
  });

  wss.on('connection', (ws: WebSocket, initialAuth: AuthPeerResult | null) => {
    allWsClients.add(ws);
    aliveClients.add(ws);
    ws.on('pong', () => {
      aliveClients.add(ws);
    });
    let auth: AuthPeerResult | null = initialAuth;

    let authTimer: NodeJS.Timeout | null = null;
    if (auth) {
      activateAuthenticatedSocket(ws, auth);
    } else {
      authTimer = setTimeout(() => {
        if (!auth && ws.readyState === WebSocket.OPEN) {
          ws.close(4008, 'Timeout autenticazione');
        }
      }, WS_AUTH_TIMEOUT_MS);
    }

    ws.on('message', (raw) => {
      let event: WsClientEvent;
      try {
        event = JSON.parse(raw.toString()) as WsClientEvent;
      } catch {
        sendWs(ws, { type: 'error', message: 'Messaggio JSON non valido' });
        return;
      }

      if (!auth) {
        if (event.type !== 'auth' || typeof event.token !== 'string') {
          ws.close(4001, 'Autenticazione richiesta come primo frame');
          return;
        }
        const verified = resolveSessionToken(event.token);
        if (!verified) {
          ws.close(4001, 'Token non valido');
          return;
        }
        if (authTimer) {
          clearTimeout(authTimer);
          authTimer = null;
        }
        auth = verified;
        activateAuthenticatedSocket(ws, auth);
        return;
      }

      if (!wsLimiter.allow(deviceKey(auth.peerId, auth.deviceId))) {
        sendWs(ws, {
          type: 'error',
          message: 'Limite messaggi superato: rallenta invio.',
        });
        return;
      }

      if (event.type === 'ack') {
        if (typeof event.id !== 'string' || !event.id) {
          return;
        }
        const k = deviceKey(auth.peerId, auth.deviceId);
        const current = pendingQueue.get(k);
        let ackedEnvelope: EncryptedEnvelope | undefined;
        if (current) {
          ackedEnvelope = current.find((item) => item.id === event.id);
          const remaining = current.filter((item) => item.id !== event.id);
          if (remaining.length === 0) {
            pendingQueue.delete(k);
          } else {
            pendingQueue.set(k, remaining);
          }
          persistState();
        }
        // Only send delivery receipt back to the other peer (not self-sync copies)
        if (!ackedEnvelope || ackedEnvelope.from !== auth.peerId) {
          deliverOrQueueReceiptToPeer(auth.allowedRecipientId, {
            id: event.id,
            status: 'delivered',
            timestamp: Date.now(),
          });
        }
        return;
      }

      if (event.type === 'read') {
        if (!Array.isArray(event.ids)) {
          return;
        }
        const ts = Date.now();
        for (const id of event.ids.slice(0, 100)) {
          if (typeof id === 'string' && id.length > 0 && id.length <= 128) {
            deliverOrQueueReceiptToPeer(auth.allowedRecipientId, {
              id,
              status: 'read',
              timestamp: ts,
            });
          }
        }
        return;
      }

      if (event.type === 'send') {
        if (!isValidEnvelope(event.envelope, auth)) {
          sendWs(ws, {
            type: 'error',
            message: 'Envelope rifiutata: formato o permessi non validi',
          });
          return;
        }

        const env = event.envelope;
        enqueue(env.to, env.toDeviceId, env);
        sendWs(ws, { type: 'ack', id: env.id });

        const targetWs = sockets.get(deviceKey(env.to, env.toDeviceId));
        if (targetWs && targetWs.readyState === WebSocket.OPEN) {
          sendWs(targetWs, { type: 'envelope', envelope: env });
        }
      }
    });

    ws.on('close', () => {
      allWsClients.delete(ws);
      if (authTimer) {
        clearTimeout(authTimer);
        authTimer = null;
      }
      if (auth) {
        const k = deviceKey(auth.peerId, auth.deviceId);
        if (sockets.get(k) === ws) {
          sockets.delete(k);
          if (!isAnyDeviceOnline(auth.peerId)) {
            notifyPeerStatusToAccount(
              auth.allowedRecipientId,
              auth.peerId,
              false
            );
          }
        }
      }
    });
  });

  const heartbeatTimer = setInterval(() => {
    for (const ws of allWsClients) {
      if (ws.readyState !== WebSocket.OPEN) {
        continue;
      }
      if (!aliveClients.has(ws)) {
        ws.terminate();
        continue;
      }
      aliveClients.delete(ws);
      ws.ping();
    }
  }, 30_000);
  heartbeatTimer.unref();

  await new Promise<void>((resolve) => {
    server.listen(config.port, config.host, () => resolve());
  });

  const addr = server.address() as AddressInfo;

  return {
    port: addr.port,
    protocol,
    tlsFingerprint,
    close: () =>
      new Promise<void>((resolve, reject) => {
        clearInterval(heartbeatTimer);
        for (const ws of allWsClients) {
          ws.terminate();
        }
        allWsClients.clear();
        sockets.clear();
        wss.close(() => {
          server.closeAllConnections();
          server.close((err) => {
            if (ephemeralAttDir) {
              try {
                rmSync(ephemeralAttDir, { recursive: true, force: true });
              } catch {
                // Ignore temp cleanup errors
              }
            }
            if (err) reject(err);
            else resolve();
          });
        });
      }),
  };
}
