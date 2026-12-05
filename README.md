# Ferb's Signal

🌐 **English** | 🇮🇹 **[Italiano](README.it.md)**

[![Docker Hub](https://img.shields.io/badge/Docker%20Hub-sladow324%2Fferbs--signal--relay-2496ED?logo=docker&logoColor=white)](https://hub.docker.com/r/sladow324/ferbs-signal-relay)
[![Platforms](https://img.shields.io/badge/Platforms-Windows%20%7C%20macOS%20%7C%20Linux%20%2F%20Raspberry%20Pi-1D4ED8)](docs/DOCUMENTATION.md)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0--only-blue.svg)](LICENSE)

An open-source, **100% self-hosted**, **closed 2-person** private messenger for **Windows, macOS & Linux (including Raspberry Pi 64-bit)**, powered by Signal's official post-quantum cryptography (**PQXDH** with Kyber-1024 / ML-KEM + **SPQR / Triple Ratchet**), an **encrypted local SQLite vault**, **2 MB** text messages, **1 GB** end-to-end encrypted streaming attachments (images, videos, any file), native OS notifications, 24/7 System Tray background mode, and a zero-knowledge **HTTPS/TLS Docker relay server**.

> - **Step-by-Step Setup Guide (Server + App — START HERE!)**: **[SETUP-GUIDE.md](SETUP-GUIDE.md)** *(🇮🇹 [Guida Avvio Rapido](GUIDA-AVVIO.md))*
> - **Complete Technical Documentation** (cryptography, one-time message keys, encrypted database, Port Forwarding vs. Docker Server, security): **[docs/DOCUMENTATION.md](docs/DOCUMENTATION.md)** *(🇮🇹 [Versione Italiana](docs/DOCUMENTAZIONE-COMPLETA.md))*
> - **macOS Installation & Build Guide**: **[MAC-SETUP.md](MAC-SETUP.md)** *(🇮🇹 [Guida in Italiano](ISTRUZIONI-MAC.md))*
> - **Official Relay Image on Docker Hub**: **https://hub.docker.com/r/sladow324/ferbs-signal-relay**

---

## Launch Your Own Private Server with Docker (Docker Hub)

Anyone can deploy their own private 2-person server in 30 seconds on a VPS, Raspberry Pi, NAS, or home PC using their own credentials and port.

### Option 1 — Single `docker run` command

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
  -e PEER_A_PASSWORD="ChooseAStrongPassword1!" \
  -e PEER_B_NAME="Bob" \
  -e PEER_B_USERNAME="bob" \
  -e PEER_B_PASSWORD="ChooseAStrongPassword2!" \
  sladow324/ferbs-signal-relay:latest
```

### Option 2 — Using `docker-compose.yml`

1. Copy the example environment file and set your own names, usernames, passwords, and port:
   ```bash
   cp apps/relay-server/.env.example .env
   ```
2. Start the container:
   ```bash
   docker compose up -d
   ```

### Get Your Server's SHA-256 TLS Fingerprint
After starting the container, check its logs:
```bash
docker logs ferbs-signal-relay
```
Copy the printed **SHA-256 TLS Fingerprint**, open the **Ferb's Signal** desktop app → **Sign in with Account** → enter:
- **Server URL**: `https://<your-server-IP-or-domain>:<port>`
- **Username** and **Password** configured above
- **SHA-256 TLS Fingerprint**

---

## Server Role: Pure Relay Intermediary & Optional Database Storage

- **Zero-Knowledge Relay (Intermediary)**: the server can operate purely as a blind intermediary that routes end-to-end encrypted Signal envelopes (`PQXDH + SPQR`) between the two peers without ever holding private keys or reading any plaintext.
- **Database & Persistent Storage Support**: you can also attach persistent storage or a database to retain encrypted data:
  - **On each client (Desktop)**: built-in **AES-256-GCM encrypted SQLite database** (`vault-default.sqlite`, protected by Windows DPAPI / macOS Keychain) for local chat history and attachment keys.
  - **On the server (Docker / Self-Hosted)**: attach the persistent `/data` volume (`RELAY_STATE_FILE`, `RELAY_ATTACHMENTS_DIR`, `TLS_CERT_DIR`) — or plug in your own database backend — to persist offline encrypted message queues, encrypted attachments, and zero-knowledge `vault-sync` history blobs across restarts.

---

## Desktop Client Installation (Windows, macOS & Linux)

### Windows
1. Install **Node.js 22 LTS** from https://nodejs.org/.
2. Clone or download this repository, then run in PowerShell:
   ```powershell
   npm.cmd install
   npm.cmd run build
   ```
3. Double-click **[Ferb's Signal.vbs](Ferb's%20Signal.vbs)** to launch the app (no terminal window).
   - Closing the window with `X` minimizes **Ferb's Signal** to the **System Tray** (blue **F** icon) so notifications and the embedded server keep running in the background. Right-click the tray icon → **Exit completely** to quit.
   - To build standalone Windows `.exe` installers:
     ```powershell
     npm.cmd run dist:win
     ```

### macOS (Apple Silicon M1–M4 & Intel)
Follow **[MAC-SETUP.md](MAC-SETUP.md)** or run:
```bash
npm install
npm run dist:mac
```

### Linux & Raspberry Pi (64-bit `x64` / `arm64`)

#### A. Always-On Relay Server on Linux / VPS / Raspberry Pi
- **Recommended (Docker — works on both `linux/amd64` and `linux/arm64` / Raspberry Pi OS 64-bit)**:
  1. Install Docker: `curl -fsSL https://get.docker.com | sh`
  2. Run the `docker run` or `docker compose up -d` command shown above (`sladow324/ferbs-signal-relay:latest` automatically pulls the right `amd64` or `arm64` image for your machine).
- **Without Docker (native Node.js 22+)**:
  ```bash
  git clone https://github.com/Sladow324/Ferb-s-Signal.git
  cd Ferb-s-Signal
  npm install
  npm run build --workspace=@app/shared
  npm run build --workspace=@app/relay-server
  NODE_ENV=production PORT=8787 TLS_ENABLED=true TLS_CERT_DIR=./data/tls \
    RELAY_STATE_FILE=./data/relay-state.json RELAY_ATTACHMENTS_DIR=./data/attachments \
    PEER_A_NAME="Alice" PEER_A_USERNAME="alice" PEER_A_PASSWORD="StrongPassword1!" \
    PEER_B_NAME="Bob" PEER_B_USERNAME="bob" PEER_B_PASSWORD="StrongPassword2!" \
    node apps/relay-server/dist/src/index.js
  ```

#### B. Desktop Client on Linux (Ubuntu, Debian, Fedora, Arch, Raspberry Pi OS 64-bit Desktop)
1. Install **Node.js 22 LTS** (and make sure a desktop keyring such as **GNOME Keyring** or **KWallet** is available for Electron `safeStorage`).
2. Clone, build, and launch:
   ```bash
   git clone https://github.com/Sladow324/Ferb-s-Signal.git
   cd Ferb-s-Signal
   npm install
   npm run build
   npm run start --workspace=@app/desktop
   ```

---

## Repository Structure

```text
Ferb-s-Signal/
├── apps/
│   ├── desktop/         # Electron app (Windows/macOS), safeStorage, System Tray, Auto-Updater
│   ├── relay-server/    # Zero-knowledge 2-person HTTPS/TLS relay server + Dockerfile
│   └── ui/              # React 19 / Vite 6 interface
├── packages/
│   ├── crypto-node/     # Official @signalapp/libsignal-client (Rust) + AES-256-GCM SQLite vault
│   └── shared/          # Shared protocol types, validators & bridge interfaces
├── assets/              # Master vector icon (white "F" on blue)
├── docs/                # Complete documentation (DOCUMENTATION.md, ARCHITECTURE.md)
├── docker-compose.yml   # Ready-to-run self-hosted server configuration
├── MAC-SETUP.md         # Step-by-step macOS build & setup guide
├── SECURITY.md          # Threat model & security hardening checklist
└── LICENSE              # GNU AGPL-3.0-only (aligned with libsignal)
```

---

## Official Signal Post-Quantum References

- **Rust core & bindings (PQXDH + SPQR)**: https://github.com/signalapp/libsignal
- **Node.js / Electron native binding**: https://www.npmjs.com/package/@signalapp/libsignal-client
- **Official Specifications**: https://signal.org/docs/specifications/pqxdh/ and https://signal.org/blog/spqr/
