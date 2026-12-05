# Ferb's Signal — Complete Technical Documentation

🌐 **English** | 🇮🇹 **[Italiano](DOCUMENTAZIONE-COMPLETA.md)**

Full technical and operational guide to **Ferb's Signal** (**Windows & macOS**): architecture, post-quantum cryptography (`PQXDH + SPQR`), how one-time message keys are generated and destroyed, how the encrypted database works, server hosting options (**Port Forwarding** vs. **External Docker Server** vs. **VPN**), security hardening checklist, and step-by-step installation.

---

## Table of Contents
1. [Overview & System Architecture](#1-overview--system-architecture)
2. [Libraries & Tech Stack](#2-libraries--tech-stack)
3. [Post-Quantum Cryptography & One-Time Keys per Message](#3-post-quantum-cryptography--one-time-keys-per-message)
4. [How the Database Works (3 Separate Persistence Layers)](#4-how-the-database-works-3-separate-persistence-layers)
5. [Choosing Your Server: Docker vs. Port Forwarding vs. VPN](#5-choosing-your-server-docker-vs-port-forwarding-vs-vpn)
6. [Complete Feature List](#6-complete-feature-list)
7. [Security Defenses & Hardening Checklist](#7-security-defenses--hardening-checklist)
8. [Step-by-Step Installation Guide (Docker Server + Windows/macOS Clients)](#8-step-by-step-installation-guide-docker-server--windowsmacos-clients)

---

## 1. Overview & System Architecture

**Ferb's Signal** is an open-source, **100% self-hosted**, **closed 2-person** desktop messenger for **Windows and macOS**. There is no central corporate server: each pair of users deploys their own private relay (either on a VPS/NAS/Raspberry Pi with Docker or embedded inside one of their PCs).

```text
┌─────────────────────────────────────┐         ┌─────────────────────────────────────┐
│       USER A CLIENT (Win/Mac)       │         │       USER B CLIENT (Win/Mac)       │
│  ┌───────────────────────────────┐  │         │  ┌───────────────────────────────┐  │
│  │  React UI (Chromium sandbox)  │  │         │  │  React UI (Chromium sandbox)  │  │
│  └───────────────┬───────────────┘  │         │  └───────────────┬───────────────┘  │
│                  │ Strict IPC       │         │                  │ Strict IPC       │
│  ┌───────────────▼───────────────┐  │         │  ┌───────────────▼───────────────┐  │
│  │ Electron Main + libsignal Rust│  │         │  │ Electron Main + libsignal Rust│  │
│  │  (PQXDH Kyber-1024 + SPQR)    │  │         │  │  (PQXDH Kyber-1024 + SPQR)    │  │
│  └───────┬───────────────┬───────┘  │         │  └───────┬───────────────┬───────┘  │
│          │               │          │         │          │               │          │
│  ┌───────▼────────┐      │          │         │          │      ┌────────▼───────┐  │
│  │ Encrypted DB   │      │ HTTPS /  │         │  HTTPS / │      │ Encrypted DB   │  │
│  │ vault.sqlite   │      │ WSS +    │         │  WSS +   │      │ vault.sqlite   │  │
│  │ (DPAPI/Keych.) │      │ TLS Pin  │         │  TLS Pin │      │ (DPAPI/Keych.) │  │
│  └────────────────┘      │          │         │          │      └────────────────┘  │
└──────────────────────────┼──────────┘         └──────────┼──────────────────────────┘
                           │                               │
                           ▼                               ▼
                  ┌─────────────────────────────────────────────────┐
                  │        ZERO-KNOWLEDGE RELAY SERVER              │
                  │    (Docker on VPS/NAS/Pi or embedded on PC)     │
                  │  • Authenticates ONLY the 2 configured accounts │
                  │  • Holds zero private keys, reads zero content  │
                  │  • Queues encrypted envelopes for offline peers │
                  │  • Stores TLS cert + encrypted blobs in /data   │
                  └─────────────────────────────────────────────────┘
```

The relay server acts strictly as a **blind postman (zero-knowledge)**: every message and attachment is encrypted end-to-end before leaving the sender's device.

---

## 2. Libraries & Tech Stack

| Component | Technology / Library | Role |
| :--- | :--- | :--- |
| **E2EE Crypto Engine** | `@signalapp/libsignal-client` (`v0.108.8`, native **Rust** via N-API) | Official Signal library: PQXDH (X25519 + Kyber-1024 / ML-KEM), Double Ratchet + SPQR, 60-digit Safety Numbers |
| **Local & Streaming Crypto** | `node:crypto` (OpenSSL in Node.js 22) | `AES-256-GCM` for SQLite vault, streaming attachments, `.asigbackup` and `vault-sync`; `scrypt` for KDF & password hashing; `SHA-256` & `timingSafeEqual` |
| **Local Database** | `node:sqlite` (`DatabaseSync`, WAL mode) | Built-in SQLite engine (no external C++ compilation), encrypted row-by-row |
| **Desktop Shell** | **Electron 35** + **TypeScript** | Native Windows/macOS app, `safeStorage` (Windows DPAPI / macOS Keychain), 24/7 System Tray, native OS notifications, SHA-256 TLS Pinning, Auto-Updater |
| **User Interface** | **React 19** + **Vite 6** + **CSS3** | Dark, responsive two-pane messenger UI |
| **Relay Server & Docker** | **Node.js 22 Alpine** + `ws` (WebSocket) + `selfsigned` (X.509 TLS) | Lightweight multi-arch (`linux/amd64` + `linux/arm64`) HTTPS/WSS server |

---

## 3. Post-Quantum Cryptography & One-Time Keys per Message

### 3.1 Initial Handshake: PQXDH (Post-Quantum Extended Diffie-Hellman)
When two devices communicate for the **first time**, the sender downloads the recipient's public **`PreKeyBundle`** from the relay (containing **only public keys**, never private secrets):
1. **Public Identity Key** (long-term device identity)
2. **Public Signed PreKey** (signed by the Identity Key)
3. **Public One-Time PreKey** (single-use key consumed on first handshake)
4. **Public Kyber-1024 PreKey (ML-KEM-1024)** (post-quantum key signed by the Identity Key)

`libsignal` combines classical **X25519 elliptic-curve Diffie-Hellman** with post-quantum **Kyber-1024 (ML-KEM)** encapsulation via HKDF-SHA256 to derive the initial shared `Root Key`. This defends against **"Harvest-Now, Decrypt-Later"** attacks by future quantum computers.

### 3.2 How One-Time Keys Are Generated for Every Single Message
After PQXDH establishes the session, **no two messages ever share the same encryption key**. The **Double Ratchet + SPQR (Sparse Post-Quantum Ratchet)** advances two cryptographic ratchets continuously:

```text
                       ┌──────────────────────┐
                       │      Root Key        │ ◄── Advances on every reply turn
                       └──────────┬───────────┘     (X25519 DH + PQ SPQR step)
                                  │ HKDF
                                  ▼
                       ┌──────────────────────┐
                       │   Chain Key (n)      │
                       └────┬────────────┬────┘
                            │ HMAC-SHA256│ HMAC-SHA256
                            ▼            ▼
                  ┌───────────────┐   ┌──────────────────────┐
                  │ Message Key n │   │   Chain Key (n+1)    │
                  │  (ONE-TIME!)  │   └────┬────────────┬────┘
                  └───────┬───────┘        │            │
                          │                ▼            ▼
             Encrypts 1 message      Message Key   Chain Key
              then is DESTROYED        (n+1)         (n+2)
```

1. **Symmetric Ratchet (per message)**: `Chain Key (n)` passes through a one-way `HMAC-SHA256` KDF to derive **`Message Key (n)`** and the next **`Chain Key (n+1)`**, immediately overwriting `Chain Key (n)`.
2. **Encrypt & Destroy**: `Message Key (n)` encrypts **exactly one message**. As soon as the recipient decrypts it in RAM, `Message Key (n)` is **permanently destroyed**.
3. **Asymmetric + Post-Quantum Ratchet (per turn)**: whenever the other peer replies, fresh ephemeral X25519 keys and post-quantum **SPQR** fragments are exchanged to derive a brand-new `Root Key`.

This guarantees both **Perfect Forward Secrecy** (past traffic stays safe even if today's state is stolen) and **Post-Compromise Security** (the session self-heals after the next reply).

### 3.3 Strict TOFU & 60-Digit Safety Number
- **Strict TOFU (Trust On First Use)**: the first identity key seen for your contact is pinned locally; any unexpected replacement (MITM attempt) is rejected by `libsignal`.
- **60-Digit Safety Number**: derived cryptographically from both public Identity Keys. Comparing it out-of-band (in person or by voice via the **Security** button) mathematically proves no third party is intercepting the channel.

### 3.4 Streaming Attachments up to 1 GB (Images, Videos, Any File)
1. The sender generates a fresh random **256-bit AES key** and **96-bit base nonce** unique to that single file.
2. The file is streamed in **1 MiB chunks** (`1,048,576 bytes`), encrypted with **`AES-256-GCM`**:
   - Each chunk `i` uses a unique nonce (`baseNonce XOR chunkIndex`) and **AAD** binding `attachmentId` + chunk index (blocking tampering, truncation, or chunk reordering).
   - A streaming **`SHA-256`** digest of the entire ciphertext is computed in parallel.
3. The encrypted blob is uploaded via HTTP streaming (`PUT /api/attachments/:id`).
4. Only the **encrypted pointer** (attachment ID, filename, MIME type, 256-bit key, nonce, SHA-256) travels inside the Signal **PQXDH + SPQR** message.
5. On the receiving desktop, images and videos are decrypted **on the fly in RAM** (including HTTP `206 Partial Content` range requests for instant video seeking via the internal `asig-media://` protocol) without writing plaintext media to disk.

---

## 4. How the Database Works (3 Separate Persistence Layers)

A common question is: *"If every message uses a one-time key that gets destroyed, how can the app display my chat history when I reopen it?"*
Because **transit encryption** and **storage encryption** are completely separate layers:

### Layer 1 — Local Encrypted SQLite Vault (`vault-default.sqlite`)
Each user has their **own** local SQLite database (`node:sqlite`, WAL mode):
- **Windows**: `%APPDATA%\@app\desktop\vault-default.sqlite` (or `%APPDATA%\Ferb's Signal\vault-default.sqlite` when installed via `.exe`)
- **macOS**: `~/Library/Application Support/Ferb's Signal/vault-default.sqlite`

On first launch, Electron generates a random **256-bit local Master Key** (`master-key-default.bin`) wrapped by the OS keystore (`safeStorage`: **Windows DPAPI** / **macOS Keychain**).
When a message arrives and is decrypted by `libsignal` in RAM, the one-time Signal key is discarded and the plaintext is **re-encrypted with the local Master Key** (`AES-256-GCM`, format `ASIG_ENC_V1`, fresh random nonce per row) and stored across:
- `app_config` (channel configuration, account metadata)
- `messages` (encrypted chat history)
- `attachments` (encrypted local attachment metadata & keys)

The local Signal keystore (`signal-store-default.json`) is also encrypted at rest using the same Master Key.

### Layer 2 — Zero-Knowledge Multi-Device Sync (`vault-sync`)
When signing in from multiple computers (e.g., Windows PC + MacBook), chat history is encrypted **client-side** using a key derived from your **account password** via **`scrypt`** (`N=32768, r=8, p=1`, random salt) + `AES-256-GCM`, and uploaded as an opaque blob (`PUT /api/vault-sync`). The server cannot read it.

### Layer 3 — Persistent Docker Server Storage (`/data` volume)
Inside the Docker container, persistent server state lives in the **`/data`** volume:
- `/data/relay-state.json` — public pre-key bundles, registered devices, offline encrypted message queue (`pendingQueue`, up to 500 envelopes), offline delivery/read receipts, attachment metadata, and opaque `vault-sync` blobs.
- `/data/attachments/` — encrypted streaming attachment blobs.
- `/data/tls/` — auto-generated X.509 HTTPS certificate & private key (keeping your SHA-256 TLS fingerprint stable across container restarts).

### At-a-Glance Summary: Where Data Lives, Cipher & Key

| Data | Where It Is Stored | Encryption Method | Encryption Key |
| :--- | :--- | :--- | :--- |
| **Messages in transit** | Only relayed through the server (if peer is offline: queued in `relay-state.json` / `/data/relay-state.json`) | **Signal `PQXDH` (X25519 + Kyber-1024) + `SPQR / Ratchet`** | **One-time ephemeral key** unique to each message (destroyed after decryption) |
| **Local chat history** | `vault-default.sqlite` *(OS app data folder)* | **AES-256-GCM** (random 96-bit nonce per row) | **Local 256-bit Master Key** (`master-key-default.bin`, wrapped by Windows DPAPI / macOS Keychain / Linux Keyring) |
| **Local Signal keystore** | `signal-store-default.json` *(OS app data folder)* | **AES-256-GCM** | Same **OS-protected Local Master Key** |
| **Attachments (up to 1 GB)** | Server: `/data/attachments` · Client: `vault-blobs-default/` | **AES-256-GCM** (1 MiB chunks + `SHA-256`) | **Random 256-bit key unique per file** (sent inside the E2EE Signal message and saved in `vault-default.sqlite`) |
| **Multi-device sync (`vault-sync`)** | Server: inside `relay-state.json` / `/data/relay-state.json` | **AES-256-GCM** | Derived from your **account password** via **`scrypt`** |
| **Portable backup** | `.asigbackup` file chosen by you | **AES-256-GCM** | Derived from your **backup passphrase** via **`scrypt`** |

### FAQ: Moving to a New Device & Comparison with WhatsApp / Telegram
- **How do I restore history on a new computer?**
  - **If your server stores encrypted `vault-sync` blobs (default)**: simply sign in with your account URL, username, password, and TLS fingerprint — your new computer downloads the opaque blob, decrypts it locally with your password, and populates its own `vault-default.sqlite`.
  - **If your server is a pure stateless relay (stores nothing)**: export a **Portable Encrypted Backup (`.asigbackup`)** from your old computer (*Settings → Export Backup*) and import it on the new computer (*Backup → Import Backup*).
- **How does this compare to WhatsApp and Telegram?**
  - **WhatsApp** follows a similar model (default E2EE Signal Protocol + local encrypted SQLite + optional E2EE cloud backup), except Meta operates the central servers and sees network metadata.
  - **Telegram** default chats are **not** end-to-end encrypted (they are stored in Telegram's cloud with server-side keys; only opt-in Secret Chats are E2EE on a single device).
  - **Ferb's Signal** uses **post-quantum E2EE by default** (`PQXDH + SPQR`), a local OS-protected encrypted SQLite vault, and **your own private server**.

---

## 5. Choosing Your Server: Docker vs. Port Forwarding vs. VPN

### Option A — External Docker Server (Recommended for 24/7 Availability)
Deploy **`sladow324/ferbs-signal-relay:latest`** on:
- Any Linux **VPS** (Hetzner, DigitalOcean, Oracle Cloud ARM, OVH, etc.)
- A **Raspberry Pi** or always-on home mini-PC
- A **NAS** with Docker (Synology, QNAP, TrueNAS, Unraid)

**Benefits**: always online 24/7 even when both desktop computers are turned off, isolated container with persistent `/data` volume, works with built-in HTTPS + SHA-256 TLS Pinning (no domain required) or behind Caddy/Nginx with Let's Encrypt.

### Option B — Embedded PC Server + Router Port Forwarding
If you prefer zero external machines, one computer hosts the server directly inside **Ferb's Signal** (**Host Server (PC)** tab):
1. Open your router's admin panel (e.g., `192.168.1.1`).
2. Add a **Port Forwarding** rule:
   - **Protocol**: `TCP`
   - **External & Internal Port**: your chosen port (e.g., `8787`)
   - **Destination IP**: your host PC's local LAN IP (assign a static DHCP lease in the router).
3. Allow the port in **Windows Firewall** if prompted.
4. If your ISP changes your public IP periodically, configure a free **DDNS** hostname (e.g., DuckDNS or No-IP).
5. Enable **"Start automatically on PC boot (silent in background)"** in **Settings** so the server stays active in the System Tray even when the chat window is closed.

### Option C — Private VPN (Tailscale / WireGuard)
If you are behind CGNAT or cannot open router ports, connect both computers with **Tailscale** or **WireGuard** and use the private VPN IP (`https://100.x.y.z:8787`).

---

## 6. Complete Feature List

- **Strict 2-person channel**: rejects every unauthorized caller (`401`).
- **Simultaneous multi-device**: encrypted fan-out to all of your contact's computers plus self-sync to your own other computers.
- **Large messages & files**: up to **2 MB** text and **1 GB** streaming E2EE attachments with live progress bars, inline image lightbox, and seeking video player.
- **Delivery & read receipts**: sending spinner, `✓` sent to server, `✓✓` delivered, blue `✓✓` read, `!` error.
- **24/7 System Tray & asynchronous offline queue**: closing the window hides to Tray; offline peers receive all queued encrypted messages as soon as they reconnect.
- **Native OS notifications**: Windows & macOS alerts with quick mute toggle, optional preview hiding for lock-screen privacy, and a test notification button.
- **Silent OS Auto-Start**: optional `--hidden` background startup at login.
- **Portable Encrypted Backup (`.asigbackup`)**: passphrase-protected (`scrypt` + `AES-256-GCM`) full migration of Signal keys, history, and attachments.
- **Built-in Auto-Updater**: checks on startup and every 30 minutes, shows a dedicated update popup modal, and supports 1-click Git auto-relaunch or GitHub Releases download.

---

## 7. Security Defenses & Hardening Checklist

### Cryptography & Data-at-Rest
- Official `@signalapp/libsignal-client` Rust core (**PQXDH Kyber-1024 + SPQR / Triple Ratchet**).
- Strict **TOFU** identity key pinning + **60-digit Safety Number** verification.
- 256-bit **Master Key** protected by **Windows DPAPI / macOS Keychain** (`safeStorage`).
- Row-level **AES-256-GCM** encryption for SQLite vault (`ASIG_ENC_V1`) and Signal keystore.
- Streaming 1 MiB chunk **AES-256-GCM** + per-chunk nonce XOR + AAD + **SHA-256** ciphertext verification for attachments.

### Network, Relay Server & Docker
- Native **HTTPS/WSS** with **SHA-256 TLS Certificate Pinning**.
- Account passwords stored exclusively as **`scrypt`** hashes (`N=32768, r=8, p=1`, 128-bit random salt).
- **Constant-time verification** (`SHA-256` + `crypto.timingSafeEqual`) for tokens and usernames.
- **Anti-enumeration timing equalization** on `POST /api/auth/login` (runs dummy `scrypt` even for unknown usernames).
- **Production weak/placeholder password guard** (rejects passwords `< 8` chars or default `.env.example` placeholders when `NODE_ENV=production`).
- **Zero tokens in URLs**: HTTP accepts only `Authorization: Bearer`; WebSocket authenticates only via first JSON frame within 5 seconds.
- **Rate limiting & anti-DoS**: 15 logins/min per IP, 120 HTTP req/min per IP, 120 WS messages/min per peer, strict payload caps (`2 MB` text, `1 GB` attachments, `500` queued envelopes).
- **HTTP Security Headers**: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `Content-Security-Policy: default-src 'none'`, `Cross-Origin-Resource-Policy: same-origin`, `X-Permitted-Cross-Domain-Policies: none`, `Permissions-Policy`, and `Strict-Transport-Security` (HSTS).
- **Hardened Docker image**: multi-stage Node 22 Alpine, non-root `node` user, isolated `/data` volume, built-in `HEALTHCHECK`.

### Desktop App Hardening (Electron)
- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, `allowRunningInsecureContent: false`.
- Strict production **CSP** (`default-src 'self'`, `script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`).
- Blocks `window.open` and external `will-navigate` attempts.
- Strict IPC input validation (`UUID`, `deviceId 1..127`, `port 1024..65535`, `base64`, size caps).
- `requestSingleInstanceLock` to prevent conflicting local database instances.

---

## 8. Step-by-Step Installation Guide (Docker Server + Windows/macOS Clients)

### A. Deploy Your Private Server via Docker Hub

#### Method 1 — Single `docker run`
```bash
docker run -d \
  --name ferbs-signal-relay \
  --restart unless-stopped \
  -p 8787:8787 \
  -v ferbs-signal-data:/data \
  -e PORT=8787 \
  -e TLS_ENABLED=true \
  -e PEER_A_NAME="Alice" \
  -e PEER_A_USERNAME="alice" \
  -e PEER_A_PASSWORD="StrongPasswordUser1!" \
  -e PEER_B_NAME="Bob" \
  -e PEER_B_USERNAME="bob" \
  -e PEER_B_PASSWORD="StrongPasswordUser2!" \
  sladow324/ferbs-signal-relay:latest
```

#### Method 2 — `docker compose`
```bash
git clone https://github.com/Sladow324/Ferb-s-Signal.git
cd Ferb-s-Signal
cp apps/relay-server/.env.example .env
# Edit .env with your own names, usernames, passwords, and port
docker compose up -d
```

#### Copy Your Server's SHA-256 TLS Fingerprint
```bash
docker logs ferbs-signal-relay
```
Copy the printed `SHA-256 TLS Fingerprint` (`AA:BB:CC:...`) for both users to enter on first sign-in.

---

### B. Install Desktop Client on Windows
1. Install **Node.js 22 LTS** from https://nodejs.org/.
2. Clone or download `https://github.com/Sladow324/Ferb-s-Signal`.
3. Open PowerShell in the project folder and run:
   ```powershell
   npm.cmd install
   npm.cmd run build
   ```
4. Launch via double-click on **`Ferb's Signal.vbs`** (or build standalone `.exe` installers via `npm.cmd run dist:win`).

### C. Install Desktop Client on macOS
Follow **[MAC-SETUP.md](../MAC-SETUP.md)** or run:
```bash
npm install
npm run dist:mac
open apps/desktop/release
```
Drag **`Ferb's Signal`** into **Applications**. On first launch (unsigned build): right-click → **Open** (or run `xattr -cr "/Applications/Ferb's Signal.app"`).

### D. First Sign-In & Verification
1. Open **Ferb's Signal** → **Sign in with Account**.
2. Enter your **Server URL** (`https://<IP-or-domain>:<port>`), **Device Name**, **Username**, **Password**, and **SHA-256 TLS Fingerprint**.
3. Click **Sign in & Sync**, then open **Security** in the top-right corner and compare the **60-digit Safety Number** with your contact!
