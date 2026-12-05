# Ferb's Signal — Documentazione Completa

🌐 **[English](DOCUMENTATION.md)** | 🇮🇹 **Italiano**

Guida tecnica e operativa completa a **Ferb's Signal** (**Windows e macOS**): architettura, crittografia post-quantistica (`PQXDH + SPQR`), generazione delle chiavi one-time per ogni messaggio, funzionamento del database cifrato, scelta del server (**Port Forwarding** vs **Server Esterno Docker**), difese di sicurezza e guida all'installazione passo-passo.

---

## Indice
1. [Cos'è Ferb's Signal e come funziona l'architettura](#1-cosè-ferbs-signal-e-come-funziona-larchitettura)
2. [Librerie e tecnologie utilizzate](#2-librerie-e-tecnologie-utilizzate)
3. [Crittografia Post-Quantistica e Chiavi One-Time per ogni messaggio](#3-crittografia-post-quantistica-e-chiavi-one-time-per-ogni-messaggio)
4. [Come funziona il Database (3 livelli di persistenza separati)](#4-come-funziona-il-database-3-livelli-di-persistenza-separati)
5. [Quale Server usare: Port Forwarding vs Server Esterno Docker vs VPN](#5-quale-server-usare-port-forwarding-vs-server-esterno-docker-vs-vpn)
6. [Tutte le funzionalità dell'applicazione](#6-tutte-le-funzionalità-dellapplicazione)
7. [Tutte le difese e tecniche di sicurezza implementate](#7-tutte-le-difese-e-tecniche-di-sicurezza-implementate)
8. [Guida completa all'installazione (Server Docker + Client Windows/Mac)](#8-guida-completa-allinstallazione-server-docker--client-windowsmac)

---

## 1. Cos'è Ferb's Signal e come funziona l'architettura

**Ferb's Signal** è un applicativo open-source di messaggistica privata **rigorosamente chiuso a 2 utenti** e **100% self-hosted**: non dipende da nessun server centrale aziendale (né Meta, né Google, né servizi cloud terzi). Ogni coppia di utenti gestisce il proprio server privato (sul proprio PC oppure su una macchina/VPS con Docker).

```text
┌─────────────────────────────────────┐         ┌─────────────────────────────────────┐
│       CLIENT UTENTE A (PC/Mac)      │         │       CLIENT UTENTE B (PC/Mac)      │
│  ┌───────────────────────────────┐  │         │  ┌───────────────────────────────┐  │
│  │  React UI (Chromium sandbox)  │  │         │  │  React UI (Chromium sandbox)  │  │
│  └───────────────┬───────────────┘  │         │  └───────────────┬───────────────┘  │
│                  │ IPC sicura       │         │                  │ IPC sicura       │
│  ┌───────────────▼───────────────┐  │         │  ┌───────────────▼───────────────┐  │
│  │ Electron Main + libsignal Rust│  │         │  │ Electron Main + libsignal Rust│  │
│  │  (PQXDH Kyber-1024 + SPQR)    │  │         │  │  (PQXDH Kyber-1024 + SPQR)    │  │
│  └───────┬───────────────┬───────┘  │         │  └───────┬───────────────┬───────┘  │
│          │               │          │         │          │               │          │
│  ┌───────▼────────┐      │          │         │          │      ┌────────▼───────┐  │
│  │ SQLite Cifrato │      │ HTTPS /  │         │  HTTPS / │      │ SQLite Cifrato │  │
│  │ vault.sqlite   │      │ WSS +    │         │  WSS +   │      │ vault.sqlite   │  │
│  │ (DPAPI/Keych.) │      │ TLS Pin  │         │  TLS Pin │      │ (DPAPI/Keych.) │  │
│  └────────────────┘      │          │         │          │      └────────────────┘  │
└──────────────────────────┼──────────┘         └──────────┼──────────────────────────┘
                           │                               │
                           ▼                               ▼
                  ┌─────────────────────────────────────────────────┐
                  │        RELAY SERVER ZERO-KNOWLEDGE              │
                  │   (Docker su VPS/NAS/Raspberry oppure su PC)    │
                  │  • Autentica solo i 2 account configurati       │
                  │  • Non ha chiavi private, non legge mai nulla   │
                  │  • Mette in coda offline buste già cifrate      │
                  │  • Salva stato + allegati cifrati su /data      │
                  └─────────────────────────────────────────────────┘
```

Il server fa esclusivamente da **postino cieco (zero-knowledge)**: riceve e inoltra buste opache già cifrate end-to-end prima di lasciare il dispositivo del mittente.

---

## 2. Librerie e tecnologie utilizzate

| Componente | Tecnologia / Libreria | Ruolo nel progetto |
| :--- | :--- | :--- |
| **Motore Crittografico E2EE** | `@signalapp/libsignal-client` (`v0.108.8`, **Rust** nativo via N-API) | Libreria ufficiale Signal: implementa PQXDH (X25519 + Kyber-1024 / ML-KEM), Double Ratchet + SPQR, Safety Numbers a 60 cifre |
| **Crittografia simmetrica locale & allegati** | `node:crypto` (OpenSSL nativo in Node.js 22) | `AES-256-GCM` per database, allegati streaming, backup `.asigbackup` e `vault-sync`; `scrypt` per derivazione chiavi e hash password; `SHA-256` e `timingSafeEqual` |
| **Database locale** | `node:sqlite` (`DatabaseSync`, modalità WAL) | Database SQLite nativo di Node.js/Electron senza compilazioni C++ esterne, cifrato riga per riga |
| **App Desktop** | **Electron 35** + **TypeScript** | Finestra nativa Windows/macOS, `safeStorage` (Windows DPAPI / macOS Keychain), System Tray 24/7, notifiche native, TLS Pinning, Auto-Updater |
| **Interfaccia Grafica** | **React 19** + **Vite 6** + **CSS3** | Interfaccia scura responsive condivisa tra desktop e mobile |
| **Relay Server & Docker** | **Node.js 22 Alpine** + `ws` (WebSocket) + `selfsigned` (X.509 TLS) | Server HTTPS/WSS leggero, containerizzato multi-architettura (`amd64` + `arm64`) |

---

## 3. Crittografia Post-Quantistica e Chiavi One-Time per ogni messaggio

### 3.1 Handshake iniziale: PQXDH (Post-Quantum Extended Diffie-Hellman)
Quando due dispositivi si scrivono per la **prima volta**, il mittente scarica dal relay il **`PreKeyBundle` pubblico** del destinatario (che contiene **solo chiavi pubbliche**, mai segreti):
1. **Identity Key pubblica** (identità a lungo termine del dispositivo)
2. **Signed PreKey pubblica** (ruotata periodicamente e firmata dalla Identity Key)
3. **One-Time PreKey pubblica** (chiave monouso consumata al primo handshake)
4. **Kyber-1024 PreKey pubblica (ML-KEM-1024)** (chiave post-quantistica firmata dalla Identity Key)

`libsignal` combina insieme gli accordi classici **X25519 (curve ellittiche)** e l'incapsulamento post-quantistico **Kyber-1024 (ML-KEM)** tramite HKDF-SHA256 per calcolare un segreto condiviso iniziale (`Root Key`). Questo protegge anche dagli attacchi **"Harvest-Now, Decrypt-Later"** (chi registra il traffico cifrato oggi non potrà decifrarlo nemmeno con un computer quantistico futuro).

### 3.2 Come viene generata la chiave One-Time per ogni singolo messaggio
Dopo l'handshake PQXDH, ogni singolo messaggio NON usa mai la stessa chiave del precedente. Il **Double Ratchet + SPQR (Sparse Post-Quantum Ratchet)** fa avanzare due "ingranaggi" crittografici:

```text
                       ┌──────────────────────┐
                       │      Root Key        │ ◄── Si aggiorna a ogni cambio turno
                       └──────────┬───────────┘     (DH X25519 + passo PQ SPQR)
                                  │ HKDF
                                  ▼
                       ┌──────────────────────┐
                       │   Chain Key (n)      │
                       └────┬────────────┬────┘
                            │ HMAC-SHA256│ HMAC-SHA256
                            ▼            ▼
                  ┌───────────────┐   ┌──────────────────────┐
                  │ Message Key n │   │   Chain Key (n+1)    │
                  │ (ONE-TIME!)   │   └────┬────────────┬────┘
                  └───────┬───────┘        │            │
                          │                ▼            ▼
              Cifra 1 solo messaggio  Message Key   Chain Key
              e poi viene DISTRUTTA     (n+1)         (n+2)
```

1. **Ratchet Simmetrico (a ogni messaggio)**: dalla `Chain Key (n)` viene derivata con funzione unidirezionale (`HMAC-SHA256`) la **`Message Key (n)`** e contemporaneamente la nuova `Chain Key (n+1)`. La vecchia `Chain Key (n)` viene sovrascritta.
2. **Cifratura & Distruzione**: la `Message Key (n)` cifra **un solo messaggio** (con integrità autenticata). Appena il destinatario lo decifra in RAM, la `Message Key (n)` viene **distrutta per sempre**.
3. **Ratchet Asimmetrico + Post-Quantistico (a ogni scambio di turno)**: quando l'altra persona risponde, vengono generate nuove chiavi effimere Diffie-Hellman (X25519) e frammenti post-quantistici **SPQR**, ricalcolando una nuova `Root Key`.

**Risultato**:
- **Perfect Forward Secrecy**: anche se un attaccante rubasse le chiavi di oggi, non può risalire alle `Message Key` dei messaggi inviati ieri.
- **Post-Compromise Security (Self-Healing)**: anche se uno stato venisse compromesso, dopo un nuovo turno di risposta il ratchet "guarisce" generando chiavi nuove sconosciute all'attaccante.

### 3.3 TOFU Stretto e Numero di Sicurezza a 60 cifre
- **TOFU (Trust On First Use) stretto**: la prima chiave identità osservata per il contatto viene salvata e bloccata nello store locale. Se un server compromesso provasse a sostituire l'identità del contatto (attacco MITM), `libsignal` **rifiuta la sessione**.
- **Numero di Sicurezza a 60 cifre**: calcolato crittograficamente dalle due Identity Key pubbliche. Confrontandolo a voce o di persona (tasto **Sicurezza** in alto a destra), avete la garanzia matematica che nessuno sia in mezzo.

### 3.4 Allegati in streaming fino a 1 GB (immagini, video, qualsiasi file)
I file grandi non passano dentro i frame WebSocket:
1. Il client genera una **chiave simmetrica casuale a 256 bit** e un **base nonce a 96 bit** unici per quel singolo file.
2. Il file viene letto a blocchi da **1 MiB** (`1048576 byte`), cifrato al volo in streaming con **`AES-256-GCM`**:
   - ogni blocco `i` usa un nonce univoco (`baseNonce XOR chunkIndex`) e **AAD** (Additional Authenticated Data) contenente `attachmentId` e indice del blocco (impedisce manomissioni, troncamenti o riordinamenti dei blocchi);
   - in parallelo viene calcolato l'hash **`SHA-256`** dell'intero ciphertext.
3. Il blob già cifrato viene caricato in streaming via HTTP `PUT /api/attachments/:id`.
4. Solo il **puntatore cifrato** (ID file, nome, MIME, chiave AES 256-bit, nonce e SHA-256) viaggia dentro il messaggio Signal **PQXDH + SPQR** verso il destinatario.
5. Sul PC/Mac ricevente, immagini e video vengono decifrati **al volo in memoria RAM** (supportando anche HTTP `206 Partial Content` per lo scorrimento istantaneo dei video tramite protocollo interno `asig-media://`) senza mai scrivere file in chiaro sul disco.

---

## 4. Come funziona il Database (3 livelli di persistenza separati)

Molti si chiedono: *"Se la chiave di ogni messaggio cambia e viene distrutta, come fa l'app a mostrarmi tutta la cronologia quando la riapro?"*
La risposta è che esistono **3 livelli di archiviazione completamente separati**, ognuno con la propria chiave:

### Livello 1 — Database SQLite cifrato locale sul dispositivo (`vault-default.sqlite`)
Ogni utente ha il **proprio** database SQLite locale (`node:sqlite`, modalità WAL):
- **Windows**: `%APPDATA%\@app\desktop\vault-default.sqlite` (o `%APPDATA%\Ferb's Signal\vault-default.sqlite` se installato da `.exe`)
- **macOS**: `~/Library/Application Support/Ferb's Signal/vault-default.sqlite`

Al primo avvio, Electron genera una **Master Key locale casuale a 256 bit** (`master-key-default.bin`) e la cifra tramite `safeStorage` del sistema operativo (**Windows DPAPI** su PC, **Portachiavi / Keychain** su macOS).
Quando un messaggio arriva e viene decifrato da `libsignal` in RAM, la chiave usa-e-getta Signal viene distrutta e il messaggio viene **ri-cifrato con la Master Key locale** (`AES-256-GCM`, formato `ASIG_ENC_V1`, con nonce casuale diverso per ogni riga) e salvato nelle tabelle:
- `app_config` (configurazione canale, account, preferenze)
- `messages` (cronologia messaggi cifrata)
- `attachments` (metadati e chiavi cifrate degli allegati locali)

All'avvio successivo, il sistema operativo sblocca la Master Key locale e l'app rilegge tutti i messaggi dal database. Anche lo store delle chiavi Signal (`signal-store-default.json`) è cifrato a riposo con la stessa Master Key.

### Livello 2 — Sincronizzazione Multi-Dispositivo Zero-Knowledge (`vault-sync`)
Se accedi con il tuo account da più dispositivi (es. PC + Mac), la cronologia viene impacchettata e cifrata **sul client** con una chiave derivata dalla **password del tuo account** tramite **`scrypt`** (`N=32768, r=8, p=1` + salt casuale) + `AES-256-GCM`, e salvata sul server come blocco opaco (`PUT /api/vault-sync`). Il server non conosce la password in chiaro e non può leggere la cronologia.

### Livello 3 — Archivio Persistente del Server Docker (`/data` volume)
Nel container Docker del server relay, tutti i dati persistenti vengono montati sul volume **`/data`**:
- `/data/relay-state.json` → bundle pubblici, dispositivi registrati, coda messaggi cifrati offline (`pendingQueue`, max 500 buste), ricevute di consegna/lettura offline, metadati allegati e blocchi `vault-sync` cifrati.
- `/data/attachments/` → file allegati già cifrati in streaming.
- `/data/tls/` → certificato X.509 HTTPS/TLS autogenerato (così l'Impronta SHA-256 resta stabile anche dopo i riavvii del container!).

### Tabella Riassuntiva: Dove finisce ogni dato, Metodo e Chiave

| Cosa | Dove viene salvato | Metodo di cifratura | Con quale chiave |
| :--- | :--- | :--- | :--- |
| **Messaggi in viaggio** | Solo di passaggio sul server (se l'altro è offline: in coda in `relay-state.json` / `/data/relay-state.json`) | **Signal `PQXDH` (X25519 + Kyber-1024) + `SPQR / Ratchet`** | **Chiave one-time usa-e-getta** diversa per ogni singolo messaggio (distrutta appena consegnato) |
| **Storico chat locale** | `vault-default.sqlite` *(cartella dati del sistema operativo)* | **AES-256-GCM** (nonce casuale 96 bit per ogni riga) | **Master Key locale a 256 bit** (`master-key-default.bin`, protetta da Windows DPAPI / macOS Keychain / Linux Keyring) |
| **Keystore Signal locale** | `signal-store-default.json` *(stessa cartella dati OS)* | **AES-256-GCM** | La stessa **Master Key locale** protetta dal sistema operativo |
| **Allegati (fino a 1 GB)** | Server: `/data/attachments` · Client: `vault-blobs-default/` | **AES-256-GCM** (blocchi 1 MiB + `SHA-256`) | **Chiave casuale 256 bit unica per quel file** (trasmessa nel messaggio Signal cifrato e salvata in `vault-default.sqlite`) |
| **Sync multi-dispositivo (`vault-sync`)** | Server: dentro `relay-state.json` / `/data/relay-state.json` | **AES-256-GCM** | Derivata dalla **password dell'account** tramite **`scrypt`** |
| **Backup portabile** | File `.asigbackup` nella cartella scelta da te | **AES-256-GCM** | Derivata dalla **password del backup** tramite **`scrypt`** |

### FAQ: Cambio dispositivo e confronto con WhatsApp / Telegram
- **Come riporto lo storico su un nuovo computer?**
  - **Se il server conserva i pacchetti `vault-sync` cifrati (default)**: basta accedere con **Accedi con Account** (URL, username, password, impronta TLS) e il nuovo dispositivo decifra e ripristina automaticamente lo storico nel proprio `vault-default.sqlite`.
  - **Se il server è un puro relay senza memoria**: esporti un **Backup Portabile Cifrato (`.asigbackup`)** dal vecchio computer (*Invito / Opzioni → Esporta Backup*) e lo importi sul nuovo (*Backup → Importa Backup*).
- **In cosa è simile o diverso da WhatsApp e Telegram?**
  - **WhatsApp** usa un modello simile (E2EE Signal classico di default + SQLite cifrato locale + eventuale backup cifrato), ma i server sono gestiti da Meta (che vede i metadati).
  - **Telegram** nelle chat normali **non** è E2EE (lo storico risiede nei server cloud di Telegram; solo le Chat Segrete opzionali sono E2EE su singolo dispositivo).
  - **Ferb's Signal** usa **E2EE post-quantistica di default** (`PQXDH + SPQR`), database SQLite cifrato locale e un **server 100% tuo**.

---

## 5. Quale Server usare: Port Forwarding vs Server Esterno Docker vs VPN

Hai **3 modi** per far parlare i due dispositivi anche su reti/città diverse:

### Opzione A — Server Docker su macchina esterna (Consigliata per 24/7)
Puoi installare l'immagine Docker ufficiale **`sladow324/ferbs-signal-relay:latest`** su:
- Una **VPS economica Linux** (Hetzner, DigitalOcean, Oracle Cloud Free Tier ARM, Aruba, OVH, ecc.)
- Un **Raspberry Pi** o mini-PC sempre acceso
- Un **NAS** con supporto Docker (Synology, QNAP, TrueNAS, Unraid)

**Vantaggi**: sempre acceso 24/7 anche quando entrambi i PC sono spenti, zero configurazione sul router se usi una VPS con IP pubblico diretto, volume `/data` persistente e isolato.
*(Se hai un dominio, puoi mettere davanti **Caddy** o **Nginx** con Let's Encrypt; se non hai un dominio, basta lasciare `TLS_ENABLED=true` e usare l'**Impronta TLS SHA-256** stampata nei log del container!)*

### Opzione B — Server integrato nel proprio PC + Port Forwarding
Se non vuoi usare nessun server esterno, uno dei due PC attiva la scheda **Ospita Server (PC)** direttamente dentro **Ferb's Signal**:
1. Apri la pagina di amministrazione del tuo router (es. `192.168.1.1`).
2. Crea una regola di **Port Forwarding** (inoltro porte / Virtual Server):
   - **Protocollo**: `TCP`
   - **Porta esterna e interna**: la porta scelta nell'app (es. `8787` o `6767`)
   - **IP di destinazione**: l'IP locale del tuo PC (consigliato fissare un IP statico DHCP per il PC nel router).
3. Consenti la porta nel **Firewall di Windows** se richiesto.
4. Se il tuo operatore cambia IP pubblico ogni giorno, configura un **DDNS gratuito** (es. DuckDNS o No-IP) per avere un indirizzo fisso (`https://tuonome.duckdns.org:8787`).
5. Attiva in **Invito / Opzioni** l'opzione **Avvia automaticamente all'accensione del PC** così il server gira silenziosamente in **System Tray** anche a finestra chiusa.

### Opzione C — Rete VPN privata (Tailscale / WireGuard)
Se non puoi o non vuoi aprire porte sul router (es. rete dietro CGNAT o SIM 4G/5G):
- Installi **Tailscale** o **WireGuard** sui dispositivi;
- Usi direttamente l'IP privato VPN (es. `https://100.x.y.z:8787`) senza toccare il router.

---

## 6. Tutte le funzionalità dell'applicazione

- **Canale chiuso a 2 persone**: il server accetta esclusivamente i 2 account configurati; qualsiasi altro utente o token viene rifiutato con `401`.
- **Multi-dispositivo simultaneo**: puoi essere connesso insieme da più PC/Mac; i messaggi vengono inviati in fan-out cifrato a tutti i dispositivi dell'amico + self-sync verso i tuoi altri dispositivi.
- **Messaggi lunghi e allegati pesanti**: messaggi di testo fino a **2 MB** e immagini/video/file di qualsiasi formato fino a **1 GB** con barra di avanzamento cifratura/upload/download, anteprima immagini con lightbox e player video integrato.
- **Stati messaggio in tempo reale**: spinner in invio, `✓` inviato al server, `✓✓` consegnato, `✓✓ blu` letto, `!` errore.
- **Comunicazione asincrona 24/7 + System Tray**: chiudendo con `X`, l'app resta nella System Tray (icona blu **F**); se l'altro è offline o ha il PC spento, i messaggi restano cifrati in coda sul server e arrivano appena si riconnette.
- **Notifiche native**: notifiche OS su Windows e macOS, con campanella rapida per silenziare, opzione per nascondere l'anteprima del testo e pulsante *Invia notifica di prova*.
- **Avvio automatico silenzioso**: opzione per far partire l'app nascosta in background all'accensione del PC.
- **Backup portabile cifrato (`.asigbackup`)**: esportazione/importazione di chiavi Signal, cronologia e allegati protetti da passphrase (`scrypt` + `AES-256-GCM`).
- **Auto-Updater integrato**: controllo automatico all'avvio e ogni 30 minuti, finestra popup immediata quando esce una nuova versione e aggiornamento in 1 clic (sia in modalità Git con riavvio automatico, sia via GitHub Releases per `.exe`/`.dmg`).

---

## 7. Tutte le difese e tecniche di sicurezza implementate

### Crittografia & Integrità
- **PQXDH (X25519 + Kyber-1024 / ML-KEM-1024)** + **SPQR / Triple Ratchet** tramite `@signalapp/libsignal-client` ufficiale in Rust.
- **TOFU stretto** anti-MITM + **Numero di Sicurezza a 60 cifre**.
- **Master Key a 256 bit** protetta da **Windows DPAPI / macOS Keychain** (`safeStorage`).
- **Database SQLite e keystore Signal cifrati a riposo** (`AES-256-GCM`, nonce casuale per ogni record).
- **Allegati streaming `AES-256-GCM`** a chunk da 1 MiB con nonce XOR, AAD per blocco e verifica integrità `SHA-256`.

### Rete & Server Relay (`apps/relay-server`)
- **HTTPS + WSS nativo** con **TLS Certificate Pinning SHA-256** (blocca attacchi MITM anche con certificati self-signed senza dominio).
- **Password salvate solo come hash `scrypt`** (`N=32768, r=8, p=1`, salt casuale 128 bit).
- **Confronto constant-time** (`SHA-256` + `crypto.timingSafeEqual`) per token e username.
- **Protezione anti-enumerazione timing su `/api/auth/login`**: anche su username inesistente viene eseguito un calcolo `scrypt` fittizio così i tempi di risposta restano identici.
- **Blocco password deboli/esempio in produzione**: in modalità Docker/produzione il server rifiuta l'avvio se le password sono più corte di 8 caratteri o contengono il placeholder di esempio.
- **Zero token negli URL**: HTTP accetta solo `Authorization: Bearer` (rifiuta `?token=`); WebSocket autentica solo tramite primo frame JSON entro 5 secondi.
- **Rate limiting anti-DoS & anti-bruteforce**: `15` login/minuto per IP, `120` richieste HTTP/minuto per IP, `120` messaggi WS/minuto per peer, limiti rigorosi su payload (`2 MB` testo, `1 GB` allegati, `500` buste in coda).
- **Security Headers HTTP**: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `Content-Security-Policy: default-src 'none'`, `Cross-Origin-Resource-Policy: same-origin`, `X-Permitted-Cross-Domain-Policies: none`, `Permissions-Policy`, `Strict-Transport-Security` (HSTS su HTTPS).
- **Container Docker hardened**: immagine Alpine minimale multi-stage, utente non-root `node`, volume `/data` isolato, `HEALTHCHECK` integrato.

### Hardening App Desktop (`apps/desktop`)
- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, `allowRunningInsecureContent: false`.
- **Content Security Policy (CSP)** rigorosa in produzione (`default-src 'self'`, `script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`).
- Blocco di `window.open` e navigazioni verso URL esterni (`will-navigate`).
- Validazione rigorosa di tutti i parametri IPC (`UUID`, `deviceId 1..127`, porta `1024..65535`, `base64`, limiti dimensione).
- `requestSingleInstanceLock` per evitare conflitti di istanze multiple sul database locale.

---

## 8. Guida completa all'installazione (Server Docker + Client Windows/Mac)

### A. Avvia il tuo Server Personale con Docker (da Docker Hub)

**Requisito**: Docker installato sulla tua macchina / VPS / NAS / Raspberry Pi.

#### Metodo 1 — `docker run` diretto (30 secondi)
Sostituisci nomi, username e password con i **tuoi**:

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
  -e PEER_A_PASSWORD="PasswordRobustaUtente1!" \
  -e PEER_B_NAME="Bob" \
  -e PEER_B_USERNAME="bob" \
  -e PEER_B_PASSWORD="PasswordRobustaUtente2!" \
  sladow324/ferbs-signal-relay:latest
```

#### Metodo 2 — `docker compose` (con file `.env`)
```bash
git clone https://github.com/Sladow324/Ferb-s-Signal.git
cd Ferb-s-Signal
cp apps/relay-server/.env.example .env
# Modifica .env inserendo nomi, username, password e porta desiderati
docker compose up -d
```

#### Leggi l'Impronta TLS SHA-256 del tuo server
```bash
docker logs ferbs-signal-relay
```
Troverai una riga simile a:
```text
[relay-server] Impronta TLS SHA-256: AA:BB:CC:DD:...
```
Copia questa impronta: servirà a entrambi gli utenti al primo accesso nell'app.

---

### B. Installa il Client su Windows
1. Installa **Node.js 22 LTS** da https://nodejs.org/.
2. Clona (o scarica lo ZIP) da `https://github.com/Sladow324/Ferb-s-Signal`.
3. Apri PowerShell nella cartella del progetto ed esegui:
   ```powershell
   npm.cmd install
   npm.cmd run build
   ```
4. Per avviare l'app: doppio clic su **`Ferb's Signal.vbs`** nella cartella principale.
   *(Per creare un installer `.exe` / portatile: `npm.cmd run dist:win` → i file appaiono in `apps/desktop/release/`.)*

### C. Installa il Client su macOS (Apple Silicon M1–M4 e Intel)
Segui la guida dedicata **[ISTRUZIONI-MAC.md](../ISTRUZIONI-MAC.md)**, oppure da Terminale nella cartella del progetto:
```bash
npm install
npm run dist:mac
open apps/desktop/release
```
Trascina **`Ferb's Signal`** in **Applicazioni**. Al primo avvio (se non firmato Apple Developer): tasto destro → **Apri** (oppure `xattr -cr "/Applications/Ferb's Signal.app"`).

### D. Primo accesso nella chat
1. Apri **Ferb's Signal** → scheda **Accedi con Account**.
2. Inserisci:
   - **URL Server**: `https://<IP-o-dominio-del-tuo-server>:<porta>`
   - **Nome dispositivo**: es. `PC Casa` o `MacBook`
   - **Username** e **Password** scelti nel server
   - **Impronta TLS SHA-256** copiata dai log Docker (o dal pannello host del PC)
3. Clicca **Accedi e Sincronizza**.
4. Clicca **Sicurezza** in alto a destra e confrontate a voce il **Numero di Sicurezza a 60 cifre**!
