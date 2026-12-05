import {
  createHash,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import { DEV_PAIR_DEFAULTS, type DeviceId, type PeerId } from '@app/shared';

export interface PeerEntry {
  peerId: PeerId;
  name: string;
  token: string;
  username?: string;
  passwordHash?: string;
  passwordSalt?: string;
  syncSaltBase64?: string;
}

export interface RelayTlsConfig {
  enabled: boolean;
  certDir?: string;
  certPath?: string;
  keyPath?: string;
  extraHosts?: string[];
}

export interface RelayConfig {
  port: number;
  host: string;
  peerA: PeerEntry;
  peerB: PeerEntry;
  stateFilePath?: string;
  attachmentsDir?: string;
  allowedOrigin?: string;
  rateLimitMaxPerMin?: number;
  tls?: RelayTlsConfig;
}

export interface AuthPeerResult {
  peerId: PeerId;
  deviceId: DeviceId;
  name: string;
  allowedRecipientId: PeerId;
}

const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

export function hashAccountPassword(
  password: string,
  saltHex = randomBytes(16).toString('hex')
): { hashHex: string; saltHex: string } {
  const hash = scryptSync(password, Buffer.from(saltHex, 'hex'), 32, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return { hashHex: hash.toString('hex'), saltHex };
}

export function verifyAccountPassword(
  password: string,
  hashHex: string,
  saltHex: string
): boolean {
  if (!password || !hashHex || !saltHex) {
    return false;
  }
  const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), 32, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  const expected = Buffer.from(hashHex, 'hex');
  if (actual.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(actual, expected);
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export function constantTimeStringMatch(
  candidate: string,
  expected: string
): boolean {
  return timingSafeEqual(sha256(candidate), sha256(expected));
}

export function loadRelayConfig(
  env: NodeJS.ProcessEnv = process.env
): RelayConfig {
  const isProd = env.NODE_ENV === 'production';

  const hasAccountA = Boolean(
    env.PEER_A_USERNAME?.trim() && env.PEER_A_PASSWORD?.trim()
  );
  const hasAccountB = Boolean(
    env.PEER_B_USERNAME?.trim() && env.PEER_B_PASSWORD?.trim()
  );
  const hasBothAccounts = hasAccountA && hasAccountB;

  const peerAToken =
    env.PEER_A_TOKEN ||
    (hasBothAccounts
      ? randomBytes(32).toString('base64url')
      : isProd
        ? ''
        : DEV_PAIR_DEFAULTS.aliceToken);
  const peerBToken =
    env.PEER_B_TOKEN ||
    (hasBothAccounts
      ? randomBytes(32).toString('base64url')
      : isProd
        ? ''
        : DEV_PAIR_DEFAULTS.bobToken);

  if (!peerAToken || !peerBToken) {
    throw new Error(
      'In produzione devi impostare (PEER_A_USERNAME + PEER_A_PASSWORD e PEER_B_USERNAME + PEER_B_PASSWORD) oppure PEER_A_TOKEN e PEER_B_TOKEN.'
    );
  }

  if (!env.PEER_A_TOKEN && !env.PEER_B_TOKEN && !hasBothAccounts) {
    console.warn(
      '[relay-server] ATTENZIONE: token di sviluppo predefiniti attivi. Imposta PEER_A_TOKEN e PEER_B_TOKEN (o gli account PEER_A/B_USERNAME+PASSWORD) prima di esporre il server.'
    );
  }

  const rateLimit = env.RATE_LIMIT_MAX_PER_MIN
    ? Number(env.RATE_LIMIT_MAX_PER_MIN)
    : 120;

  if (isProd && hasBothAccounts) {
    const passA = env.PEER_A_PASSWORD?.trim() ?? '';
    const passB = env.PEER_B_PASSWORD?.trim() ?? '';
    if (
      passA.length < 8 ||
      passB.length < 8 ||
      passA.toUpperCase().includes('CAMBIA-QUESTA-PASSWORD') ||
      passB.toUpperCase().includes('CAMBIA-QUESTA-PASSWORD') ||
      passA.toUpperCase().includes('CHANGE-THIS-PASSWORD') ||
      passB.toUpperCase().includes('CHANGE-THIS-PASSWORD')
    ) {
      throw new Error(
        'In produzione le password degli account (PEER_A_PASSWORD e PEER_B_PASSWORD) devono avere almeno 8 caratteri e non possono usare i valori di esempio.'
      );
    }
  }

  const peerACreds = env.PEER_A_PASSWORD
    ? hashAccountPassword(env.PEER_A_PASSWORD)
    : undefined;
  const peerBCreds = env.PEER_B_PASSWORD
    ? hashAccountPassword(env.PEER_B_PASSWORD)
    : undefined;

  const tlsEnabled = env.TLS_ENABLED === 'true' || env.TLS_ENABLED === '1';

  return {
    port: Number(env.PORT ?? 8787),
    host: env.HOST ?? '0.0.0.0',
    peerA: {
      peerId: env.PEER_A_ID ?? DEV_PAIR_DEFAULTS.aliceId,
      name: env.PEER_A_NAME ?? DEV_PAIR_DEFAULTS.aliceName,
      token: peerAToken,
      username: env.PEER_A_USERNAME || undefined,
      passwordHash: peerACreds?.hashHex,
      passwordSalt: peerACreds?.saltHex,
    },
    peerB: {
      peerId: env.PEER_B_ID ?? DEV_PAIR_DEFAULTS.bobId,
      name: env.PEER_B_NAME ?? DEV_PAIR_DEFAULTS.bobName,
      token: peerBToken,
      username: env.PEER_B_USERNAME || undefined,
      passwordHash: peerBCreds?.hashHex,
      passwordSalt: peerBCreds?.saltHex,
    },
    stateFilePath: env.RELAY_STATE_FILE || undefined,
    attachmentsDir: env.RELAY_ATTACHMENTS_DIR || undefined,
    allowedOrigin: env.ALLOWED_ORIGIN || undefined,
    rateLimitMaxPerMin:
      Number.isFinite(rateLimit) && rateLimit > 0 ? rateLimit : 120,
    tls: tlsEnabled
      ? {
          enabled: true,
          certDir: env.TLS_CERT_DIR || undefined,
          certPath: env.TLS_CERT_PATH || undefined,
          keyPath: env.TLS_KEY_PATH || undefined,
          extraHosts: env.TLS_EXTRA_HOSTS
            ? env.TLS_EXTRA_HOSTS.split(',').map((s) => s.trim())
            : undefined,
        }
      : undefined,
  };
}

export function authenticateToken(
  config: RelayConfig,
  token: string | undefined | null
): AuthPeerResult | null {
  if (!token || typeof token !== 'string') {
    return null;
  }
  const matchA = constantTimeStringMatch(token, config.peerA.token);
  const matchB = constantTimeStringMatch(token, config.peerB.token);
  if (matchA) {
    return {
      peerId: config.peerA.peerId,
      deviceId: 1,
      name: config.peerA.name,
      allowedRecipientId: config.peerB.peerId,
    };
  }
  if (matchB) {
    return {
      peerId: config.peerB.peerId,
      deviceId: 1,
      name: config.peerB.name,
      allowedRecipientId: config.peerA.peerId,
    };
  }
  return null;
}
