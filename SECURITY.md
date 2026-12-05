# Security Model & Application Hardening

This document summarizes the cryptographic and application-level defenses implemented in **Ferb's Signal** (**Windows & macOS**).

## 1. Post-Quantum End-to-End Encryption (E2EE)
- **Official Signal library**: `@signalapp/libsignal-client` (`v0.108.8`), written in **Rust** by Signal and prebuilt natively for Windows and macOS.
- **PQXDH Handshake**: hybrid X25519 + **Kyber-1024 (ML-KEM-1024)** key agreement protecting against *"harvest-now, decrypt-later"* quantum adversaries.
- **Continuous Ratchet (Double Ratchet + SPQR)**: every single message derives and destroys its own one-time key (Perfect Forward Secrecy & Post-Compromise Security).
- **Strict TOFU & 60-Digit Safety Number**: pins the contact's initial identity key locally and rejects unexpected key replacements; users can verify the **60-digit Safety Number** out-of-band.

## 2. Data-at-Rest Protection (Encrypted SQLite Vault & Streaming Blobs)
- **OS-Protected Master Key**: Electron generates a random 256-bit Master Key wrapped via `safeStorage` (**Windows DPAPI** / **macOS Keychain**).
- **Encrypted SQLite Database (`vault-*.sqlite`)**: configuration, messages (up to 2 MB), and attachment metadata/keys are stored in SQLite (`node:sqlite`, WAL mode) with every record encrypted using **AES-256-GCM** (`ASIG_ENC_V1`) and a unique random nonce.
- **Streaming Attachments up to 1 GB**: encrypted in 1 MiB chunks with per-file 256-bit `AES-256-GCM` keys, per-chunk XOR nonces, chunk-bound AAD, and full-ciphertext `SHA-256` verification. Media is decrypted on the fly in RAM via `asig-media://` with HTTP `206` byte-range support without writing plaintext media to disk.

## 3. Zero-Knowledge 2-Person Relay (`apps/relay-server` & Docker)
- **Strictly closed to 2 peers**: rejects every unauthorized caller (`401`).
- **Native HTTPS/WSS + SHA-256 TLS Certificate Pinning**: prevents MITM attacks even on self-signed certificates without a domain.
- **`scrypt` Password Hashing & Production Guard**: passwords are stored exclusively as `scrypt` hashes (`N=32768, r=8, p=1`, 128-bit random salt). In production/Docker mode, passwords shorter than 8 characters or default placeholder values are rejected at startup.
- **Constant-Time Verification & Anti-Enumeration**: `SHA-256` + `crypto.timingSafeEqual` for tokens and usernames, plus dummy `scrypt` computation on unknown usernames to prevent timing side-channels.
- **Zero Tokens in URLs**: HTTP accepts only `Authorization: Bearer`; WebSocket authenticates only via first JSON frame within 5 seconds.
- **Rate Limiting & Anti-DoS**: 15 logins/min per IP, 120 HTTP req/min per IP (`429`), 120 WS messages/min per peer, strict payload limits (`2 MB` text, `1 GB` attachments, `500` queued offline envelopes).
- **HTTP Security Headers**: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `Content-Security-Policy: default-src 'none'`, `Cross-Origin-Resource-Policy: same-origin`, `X-Permitted-Cross-Domain-Policies: none`, `Permissions-Policy`, and `Strict-Transport-Security` (HSTS) on HTTPS.
- **Hardened Docker Container**: multi-stage Node 22 Alpine, non-root `node` user, isolated `/data` volume, built-in `HEALTHCHECK`.

## 4. Desktop Hardening (Electron)
- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, `allowRunningInsecureContent: false`.
- Strict production **Content Security Policy (CSP)** (`default-src 'self'`, `script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`).
- Blocks `window.open` (`setWindowOpenHandler -> deny`) and external navigations (`will-navigate`).
- Strict validation of every IPC parameter (`UUID`, `deviceId 1..127`, `port 1024..65535`, `base64`, size caps).
- `requestSingleInstanceLock` preventing conflicting local database instances.
