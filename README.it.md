# Ferb's Signal

🌐 **[English](README.md)** | 🇮🇹 **Italiano**

[![Docker Hub](https://img.shields.io/badge/Docker%20Hub-sladow324%2Fferbs--signal--relay-2496ED?logo=docker&logoColor=white)](https://hub.docker.com/r/sladow324/ferbs-signal-relay)
[![Piattaforme](https://img.shields.io/badge/Piattaforme-Windows%20%7C%20macOS%20%7C%20Linux%20%2F%20Raspberry%20Pi-1D4ED8)](docs/DOCUMENTAZIONE-COMPLETA.md)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0--only-blue.svg)](LICENSE)

Applicativo open-source di messaggistica privata **chiuso a 2 utenti** e **100% self-hosted** per **Windows, macOS e Linux (incluso Raspberry Pi 64-bit)**, basato sul protocollo ufficiale **Signal** con crittografia post-quantistica (**PQXDH** con Kyber-1024 / ML-KEM + **SPQR / Triple Ratchet**), database **SQLite cifrato**, messaggi fino a **2 MB**, allegati (immagini, video e qualsiasi file) in streaming E2EE fino a **1 GB**, notifiche native, System Tray 24/7 e relay zero-knowledge HTTPS/TLS su Docker.

> - **Guida Passo-Passo (Server + Applicativo — INIZIA QUI!)**: **[GUIDA-AVVIO.md](GUIDA-AVVIO.md)** *(🌐 [English Setup Guide](SETUP-GUIDE.md))*
> - **Documentazione completa** (crittografia, chiavi one-time, database, Port Forwarding vs Server Docker, sicurezza): **[docs/DOCUMENTAZIONE-COMPLETA.md](docs/DOCUMENTAZIONE-COMPLETA.md)**
> - **Guida installazione su Mac**: **[ISTRUZIONI-MAC.md](ISTRUZIONI-MAC.md)**
> - **Immagine Server su Docker Hub**: **https://hub.docker.com/r/sladow324/ferbs-signal-relay**

---

## Avvia il TUO Server Personale con Docker (Docker Hub)

### Opzione 1 — `docker run` in un comando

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
  -e PEER_A_PASSWORD="ScegliUnaPasswordRobusta1!" \
  -e PEER_B_NAME="Bob" \
  -e PEER_B_USERNAME="bob" \
  -e PEER_B_PASSWORD="ScegliUnaPasswordRobusta2!" \
  sladow324/ferbs-signal-relay:latest
```

### Opzione 2 — Con `docker-compose.yml`

```bash
cp apps/relay-server/.env.example .env
# Modifica .env con i tuoi parametri
docker compose up -d
```

### Recupera l'Impronta TLS SHA-256 del tuo server
```bash
docker logs ferbs-signal-relay
```
Copia l'**Impronta TLS SHA-256** stampata nei log, apri **Ferb's Signal** → **Accedi con Account** → inserisci URL HTTPS, Username, Password e Impronta TLS.

---

## Ruolo del Server: Solo Relay Intermediario oppure con Database

- **Relay Zero-Knowledge (solo intermediario)**: il server può funzionare semplicemente come intermediario cieco che inoltra le buste cifrate end-to-end Signal (`PQXDH + SPQR`) tra i due utenti, senza mai possedere chiavi private né poter leggere alcun messaggio.
- **Collegamento a un Database / Storage Persistente**: è possibile anche collegare un database o uno storage persistente per memorizzare i dati (sempre cifrati):
  - **Su ogni client (Windows / macOS)**: database **SQLite cifrato AES-256-GCM** integrato (`vault-default.sqlite`, protetto da Windows DPAPI / macOS Keychain) per conservare cronologia e chiavi degli allegati.
  - **Sul server (Docker / Self-Hosted)**: tramite il volume persistente `/data` (`RELAY_STATE_FILE`, `RELAY_ATTACHMENTS_DIR`, `TLS_CERT_DIR`) — o collegando un proprio database esterno — il server può memorizzare in modo persistente la coda messaggi cifrati offline, gli allegati cifrati e i backup `vault-sync` zero-knowledge anche dopo riavvii.

---

## Avvio client Desktop (Windows, macOS & Linux)

### Windows
- Dopo `npm.cmd install` e `npm.cmd run build`, fai doppio clic su **[Ferb's Signal.vbs](Ferb's%20Signal.vbs)**.
- Per generare l'eseguibile `.exe`: `npm.cmd run dist:win`.

### macOS
- Segui **[ISTRUZIONI-MAC.md](ISTRUZIONI-MAC.md)** oppure esegui `npm install && npm run dist:mac`.

### Linux & Raspberry Pi (64-bit `x64` / `arm64`)

#### A. Server Relay 24/7 su Linux / VPS / Raspberry Pi
- **Consigliato (Docker — multi-architettura `linux/amd64` e `linux/arm64` per Raspberry Pi OS 64-bit)**:
  1. Installa Docker: `curl -fsSL https://get.docker.com | sh`
  2. Esegui il comando `docker run` oppure `docker compose up -d` mostrato sopra (`sladow324/ferbs-signal-relay:latest` scarica automaticamente la versione giusta per `amd64` o `arm64`).
- **Senza Docker (Node.js 22+ nativo)**:
  ```bash
  git clone https://github.com/Sladow324/Ferb-s-Signal.git
  cd Ferb-s-Signal
  npm install
  npm run build --workspace=@app/shared
  npm run build --workspace=@app/relay-server
  NODE_ENV=production PORT=8787 TLS_ENABLED=true TLS_CERT_DIR=./data/tls \
    RELAY_STATE_FILE=./data/relay-state.json RELAY_ATTACHMENTS_DIR=./data/attachments \
    PEER_A_NAME="Alice" PEER_A_USERNAME="alice" PEER_A_PASSWORD="PasswordRobusta1!" \
    PEER_B_NAME="Bob" PEER_B_USERNAME="bob" PEER_B_PASSWORD="PasswordRobusta2!" \
    node apps/relay-server/dist/src/index.js
  ```

#### B. Client Desktop su Linux (Ubuntu, Debian, Fedora, Arch, Raspberry Pi OS 64-bit Desktop)
1. Installa **Node.js 22 LTS** (assicurati di avere un portachiavi di sistema attivo come **GNOME Keyring** o **KWallet** per `safeStorage`).
2. Clona, compila e avvia:
   ```bash
   git clone https://github.com/Sladow324/Ferb-s-Signal.git
   cd Ferb-s-Signal
   npm install
   npm run build
   npm run start --workspace=@app/desktop
   ```
