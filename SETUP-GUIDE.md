# Complete Setup Guide (Server + App) — Ferb's Signal

🌐 **English** | 🇮🇹 **[Italiano](GUIDA-AVVIO.md)**

Follow this step-by-step walkthrough to go from zero to a working, end-to-end post-quantum encrypted 2-person chat — **both on the server side and inside the desktop app**.

---

## Step 1 — Choose & Start Your Server

Pick **ONE** of the two server setups below:

### Option A — External Server with Docker (VPS, Raspberry Pi, NAS, Linux) *(Recommended for 24/7)*
1. On your server (Linux / VPS / Raspberry Pi 64-bit), install Docker if needed:
   ```bash
   curl -fsSL https://get.docker.com | sh
   ```
2. Start your private 2-person relay container (replace the example names, usernames, and **passwords >= 8 chars** with your own):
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
3. Open port `8787/TCP` in your server firewall (e.g., `sudo ufw allow 8787/tcp`).
4. Read the container logs to copy your **SHA-256 TLS Fingerprint**:
   ```bash
   docker logs ferbs-signal-relay
   ```
   Write down these **4 values**:
   - **Server URL**: `https://<YOUR-SERVER-IP-OR-DOMAIN>:8787`
   - **SHA-256 TLS Fingerprint**: `AA:BB:CC:...` (printed in the logs)
   - **User 1 credentials**: `alice` + your chosen password 1
   - **User 2 credentials**: `bob` + your chosen password 2

Now jump directly to **Step 2 → Scenario 1 (Using a Docker Server)**.

---

### Option B — Embedded Server on Your Own PC + Router Port Forwarding *(Zero external server)*
1. Install **Node.js 22 LTS** from https://nodejs.org/ and build the app on your PC:
   ```powershell
   npm.cmd install
   npm.cmd run build
   ```
2. Launch **Ferb's Signal** (double-click **`Ferb's Signal.vbs`** on Windows, or run `npm run start --workspace=@app/desktop` on Linux/macOS).
3. On your home router (`192.168.1.1` or similar), add a **Port Forwarding** rule:
   - **Protocol**: `TCP`
   - **External & Internal Port**: `8787` (or any port between `1024` and `65535`)
   - **Destination IP**: your host PC's local LAN IP (set a static DHCP reservation in your router).
4. Allow the port in **Windows Firewall** if prompted.
5. *(Optional)* If your ISP rotates your public IP, set up a free **DDNS** hostname (e.g., DuckDNS or No-IP) pointing to your home router.

Now jump directly to **Step 2 → Scenario 2 (Hosting from Your PC)**.

---

## Step 2 — Exact Steps Inside the Desktop App

> **Note**: The app UI labels are currently in Italian; English equivalents are shown in parentheses below so every button is unmistakable.

### Scenario 1 — Both Users Connecting to a Docker Server
Both **User 1** and **User 2** install the desktop app (Windows: `Ferb's Signal.vbs`, macOS: see [MAC-SETUP.md](MAC-SETUP.md), Linux: `npm run start --workspace=@app/desktop`), open **Ferb's Signal**, and do the exact same steps:

1. Click the **`Accedi con Account`** (*Sign in with Account*) tab at the top.
2. Fill in all **5 fields**:
   - **URL Server**: `https://<YOUR-SERVER-IP-OR-DOMAIN>:8787`
   - **Nome dispositivo** (*Device Name*): e.g., `My PC` or `MacBook`
   - **Username**: `alice` (for User 1) or `bob` (for User 2)
   - **Password**: the corresponding password you set in Docker
   - **Impronta TLS SHA-256** (*SHA-256 TLS Fingerprint*): paste the exact `AA:BB:CC:...` string from `docker logs ferbs-signal-relay`
3. Click **`Accedi e Sincronizza`** (*Sign in & Sync*).
4. You are now inside the encrypted chat!

---

### Scenario 2 — User 1 Hosting Directly on Their PC, User 2 Connecting Remotely

#### On User 1's PC (the Host):
1. Open **Ferb's Signal** and stay on the first tab: **`Ospita Server (PC)`** (*Host Server (PC)*).
2. Fill in the form:
   - **Il tuo nome** (*Your Name*) & **Nome contatto** (*Contact Name*)
   - **Tuo username** & **Tua password** (User 1 credentials)
   - **Username amico** & **Password amico** (User 2 credentials)
   - **Porta TCP**: `8787` (must match your router's Port Forwarding rule!)
   - **Indirizzo pubblico / DDNS** *(optional)*: e.g., `https://myhome.duckdns.org:8787`
   - Keep **HTTPS / TLS** checked ✅.
3. Click **`Avvia Server & Accedi`** (*Start Server & Sign In*).
4. Once inside the chat, look at the left sidebar under **Server & Port Forwarding**:
   - Confirm it shows `HTTPS (porta 8787)` with a green dot.
   - Click **`Copia Impronta TLS (SHA-256)`** (*Copy TLS Fingerprint*).
5. Share these **4 items** privately with User 2:
   - **Server URL**: `https://<your-public-IP-or-DDNS>:8787`
   - **SHA-256 TLS Fingerprint** (copied above)
   - **User 2's Username & Password**

#### On User 2's Computer (Windows / macOS / Linux):
1. Open **Ferb's Signal** and click the **`Accedi con Account`** (*Sign in with Account*) tab.
2. Enter the **4 items** received from User 1 + a **Device Name** (e.g., `MacBook`).
3. Click **`Accedi e Sincronizza`** (*Sign in & Sync*).

---

## Step 3 — Verify End-to-End Security (Once, 30 Seconds)

1. In the top-right corner of the chat, both users click **`Sicurezza`** (*Security*).
2. Compare the **60-digit Safety Number** out-of-band (by voice or in person).
3. If all 60 digits match, click **`Segna come Verificato`** (*Mark as Verified*): you now have mathematical proof that no third party is intercepting your post-quantum (`PQXDH + SPQR`) channel.

---

## Step 4 — Recommended Settings for Daily Use

Open **`Invito / Opzioni`** (*Settings*, bottom-left of the sidebar):
- **Always-on background mode (System Tray)**: closing the window with `X` hides **Ferb's Signal** to the blue **"F"** tray icon so notifications and your server stay active 24/7. Right-click the tray icon → **`Esci completamente`** (*Exit completely*) to truly close it.
- **Silent Auto-Start at boot**: check **`Avvia automaticamente all'accensione del PC`** so the server & notifications launch silently in the background whenever your PC boots.
- **Notifications**: enable/disable message previews on lock screens and click **`Invia notifica di prova`** (*Send test notification*) to test OS alerts.
- **Adding a second computer**: simply install **Ferb's Signal** on your second PC/Mac and sign in via **`Accedi con Account`** with the same username & password — history syncs automatically via zero-knowledge `vault-sync`.
- **Portable Encrypted Backup**: use **`Esporta Backup (.asigbackup)`** if you want an offline encrypted copy of your keys, messages, and attachments.

---

## Step 5 — Complete Reference: Every Tab, Field & Button in the App

### A. Initial Setup Screen (5 Tabs)

| Tab | What It Does | Fields & What Each One Is For |
| :--- | :--- | :--- |
| **`Ospita Server (PC)`** *(Host Server)* | Turns your PC into the private HTTPS relay server for both users and logs you in immediately. | • **Il tuo nome / Nome contatto**: display names shown in the chat.<br>• **Tuo username / Tua password**: login credentials for User 1 (used on all your devices and to derive the zero-knowledge `vault-sync` key).<br>• **Username amico / Password amico**: login credentials for User 2.<br>• **Porta TCP**: port the server listens on (default `8787`, must match router Port Forwarding).<br>• **Indirizzo pubblico / DDNS** *(optional)*: your public URL (`https://...`) embedded automatically in invite codes.<br>• **HTTPS / TLS**: enables built-in TLS encryption and generates a SHA-256 certificate fingerprint (keep checked). |
| **`Accedi con Account`** *(Sign in with Account)* | Connects to an existing Docker server or to your contact's Host PC (also used to add a 2nd/3rd computer to your own account). | • **URL Server**: full server address (`https://<IP-or-domain>:<port>`).<br>• **Nome dispositivo**: friendly label for this computer (e.g., `Home PC`, `MacBook`) shown in the active devices list.<br>• **Username / Password**: your account credentials configured on the server.<br>• **Impronta TLS SHA-256**: server certificate fingerprint (`AA:BB:CC:...`) pinned locally to block MITM attacks when using self-signed HTTPS without a CA domain. |
| **`Codice Invito`** *(Invite Code)* | Quick legacy join mode using a single `ASIG1:...` invite string (static token, no account password required). | • **Codice Invito**: paste the full `ASIG1:...` code generated by the Host PC to pre-fill URL, IDs, token, and TLS fingerprint automatically. |
| **`Test Locale`** *(Local Test)* | Instant offline demo mode on `127.0.0.1:8787` to test two windows side-by-side on the same computer. | • **1. Avvia come Alice**: starts a local HTTP relay on `127.0.0.1:8787` and connects as User 1.<br>• **2. Avvia come Bob**: connects to `127.0.0.1:8787` as User 2. |
| **`Backup`** | Restores your entire encrypted identity (Signal keys, chat history, and attachments) on a new computer without relying on server storage. | • **Password del backup**: passphrase (min 8 chars) used when the `.asigbackup` file was exported.<br>• **Importa Backup**: opens a file picker to select and decrypt your `.asigbackup` file. |

---

### B. Main Chat Screen (Sidebar, Header & Composer)

- **Left Sidebar**:
  - **Brand header**: blue **"F"** logo, app name, and current version badge (`v0.1.7`).
  - **Connection status**: live status dot (`Canale attivo` = green, reconnecting = amber, offline = red).
  - **Contact card**: shows your contact's name, online/offline indicator ring, and latest message preview.
  - **Security & Database cards**:
    - **`PQXDH + SPQR`**: opens the **60-digit Safety Number** modal to verify your contact's identity.
    - **SQLite pill**: shows encrypted local database message & attachment counts.
    - **Dispositivi pill**: shows how many devices are registered for you and your contact.
    - **TLS Pinning pill**: confirms SHA-256 HTTPS certificate pinning is active.
  - **`Server & Port Forwarding`** *(shown only when hosting from your PC)*: live server status, **`Ferma / Avvia`** toggle, detected LAN/public address selector, **`Copia Impronta TLS (SHA-256)`**, and **`Copia Codice Invito`**.
  - **Footer buttons**: **`Invito / Opzioni`** (opens Settings) and **`Riconnetti`** (forces immediate WebSocket reconnect).
- **Chat Header**:
  - **Bell icon**: quick mute/unmute toggle for OS notifications.
  - **`Copia Invito`** *(Host only)*: copies the `ASIG1:...` code to clipboard.
  - **`Sicurezza`**: opens the 60-digit Safety Number verification dialog.
- **Message Composer & Status Icons**:
  - **Paperclip icon**: pick any image, video, or file up to **1 GB** (encrypted in 1 MiB streaming chunks).
  - **Text box**: write messages up to **2 MB** (`Enter` sends, `Shift + Enter` inserts a new line).
  - **Status icons**: spinner = encrypting/sending · `✓` = stored on relay · `✓✓` = delivered to recipient · blue `✓✓` = read · `!` = error.

---

### C. Settings Modal (`Invito / Opzioni`)

- **`Notifiche (Windows & macOS)`**: enable/disable OS notifications, toggle whether message text preview is shown on lock screens, and **`Invia notifica di prova`** to test alerts immediately.
- **`Avvio & Background`**: toggle **`Avvia automaticamente all'accensione del PC`** to launch silently into the System Tray at OS login.
- **`Aggiornamenti Automatici (Windows & macOS)`**: shows current version & updater mode (`Git diretto` vs. `GitHub Releases`), optional **Token GitHub** (needed only for private repos in Releases mode), **`Controlla aggiornamenti`**, and **`Scarica e Aggiorna`**.
- **`Database & Backup Portabile`**: displays the exact `vault-default.sqlite` path, **`Apri Cartella Dati`** (opens the OS folder), backup passphrase field, checkbox to include downloaded files (up to 50 MB each), **`Importa Backup`**, and **`Esporta Backup (.asigbackup)`**.
- **`URL Relay` / `Porta Server Integrato` / Names**: lets you change the relay URL, change the embedded server TCP port (restarts HTTPS server automatically), edit display names, **`Reset / Cambia Profilo`** (wipes local profile to return to onboarding), and **`Salva e Riconnetti`**.

---

## Step 6 — Quick Troubleshooting

- **Cannot reach the server (`Impossibile raggiungere il relay`)**:
  - Verify the Docker container or Host PC app is running.
  - Check that the port in your URL (`:8787`) matches the server port, router Port Forwarding rule (TCP), and OS firewall.
- **TLS / Certificate error**:
  - Make sure the **SHA-256 TLS Fingerprint** was copied completely with no extra spaces or missing characters.
- **Wrong credentials (`401`)**:
  - Usernames are case-insensitive; passwords are case-sensitive and must be at least 8 characters in Docker production mode.
- **macOS says "app is damaged" or blocked**:
  - Run once in Terminal: `xattr -cr "/Applications/Ferb's Signal.app"`, then open normally (see [MAC-SETUP.md](MAC-SETUP.md)).
