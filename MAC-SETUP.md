# macOS Installation & Build Guide — Ferb's Signal

🌐 **English** | 🇮🇹 **[Italiano](ISTRUZIONI-MAC.md)**

Step-by-step guide to download **Ferb's Signal** from GitHub, build the clickable macOS `.dmg` application, and connect to your private server.

> Supports both **Apple Silicon Macs (M1 / M2 / M3 / M4)** and **Intel Macs**.

---

## Step 1 — Install Node.js (First Time Only)

1. Go to **https://nodejs.org/** and install the **LTS** version (**Node.js 22 or newer**).
2. Open **Terminal** (`Cmd + Space` → `Terminal`) and verify:
   ```bash
   node -v
   ```
   It should print `v22.x.x` or newer.

---

## Step 2 — Download the Project from GitHub

- **Option A — Without Git (easiest)**:
  1. Open `https://github.com/Sladow324/Ferb-s-Signal`.
  2. Click the green **`<> Code`** button → **`Download ZIP`**.
  3. Double-click the downloaded `.zip` file to extract it.
- **Option B — With Git**:
  ```bash
  git clone https://github.com/Sladow324/Ferb-s-Signal.git
  cd Ferb-s-Signal
  ```

---

## Step 3 — Build the macOS `.dmg` Installer

1. Open **Terminal** and enter the project folder (`cd ` + drag the folder into Terminal + press Enter).
2. Run:
   ```bash
   npm install
   npm run dist:mac
   ```
   *(The first build takes 2–4 minutes to download Electron and Signal's native macOS Rust library.)*
3. Open the generated installer folder:
   ```bash
   open apps/desktop/release
   ```

---

## Step 4 — Install in Applications

1. Double-click **`Ferb's Signal-....dmg`** inside `apps/desktop/release/`.
2. Drag the blue **"F"** icon (**Ferb's Signal**) into **Applications**.
3. Eject the `.dmg` volume from Finder.

---

## Step 5 — First Launch (macOS Gatekeeper)

Because the app is built locally without a paid Apple Developer certificate, macOS may prompt you on the first launch:

1. Open **Applications**, **right-click (or Control + click)** **Ferb's Signal** → **Open** → confirm **Open**.
2. If macOS says *"Apple could not verify..."*, go to **System Settings → Privacy & Security** → scroll down → click **Open Anyway**.
3. If an Apple Silicon Mac reports *"Ferb's Signal is damaged and can't be opened"* (macOS quarantine flag on locally signed apps), run once in Terminal:
   ```bash
   xattr -cr "/Applications/Ferb's Signal.app"
   ```
   Then open **Ferb's Signal** normally from Applications.

---

## Step 6 — Sign In to Your Private Server

1. Open **Ferb's Signal** and select **Sign in with Account**.
2. Enter the 4 details from your server (Docker logs or host PC):
   - **Server URL** (e.g., `https://<server-IP-or-domain>:<port>`)
   - **SHA-256 TLS Fingerprint** (`AA:BB:CC:...`)
   - **Username** and **Password**
3. Click **Sign in & Sync**, then open **Security** in the chat header to compare the **60-digit Safety Number** with your contact.

---

## Updating Later

**Ferb's Signal** includes a built-in **Auto-Updater** (automatic popup when a new version is released). Your encrypted chat database and Keychain keys are stored separately in `~/Library/Application Support/Ferb's Signal/` and are **never erased** during updates.
