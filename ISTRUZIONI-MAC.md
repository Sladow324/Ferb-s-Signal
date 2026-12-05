# Guida di installazione su Mac — Ferb's Signal

🌐 **[English](MAC-SETUP.md)** | 🇮🇹 **Italiano**

Ciao! Questa guida spiega passo per passo come scaricare **Ferb's Signal** da GitHub, creare l'applicazione cliccabile per Mac (`.dmg`) e collegarti alla chat privata.

> Funziona sia su **Mac con chip Apple Silicon (M1 / M2 / M3 / M4)** sia su **Mac Intel**.

---

## Passo 1 — Installa Node.js sul Mac (solo la prima volta)

1. Vai su **https://nodejs.org/**
2. Scarica e installa la versione **LTS** (deve essere **Node.js 22 o superiore**, es. `22.x` o `24.x`).
3. Apri l'app **Terminale** (premi `Cmd + Spazio`, scrivi `Terminale` e premi Invio) e verifica che sia installato:
   ```bash
   node -v
   ```
   Deve apparire qualcosa come `v22.x.x` (o superiore).

---

## Passo 2 — Scarica il progetto da GitHub

Puoi farlo in **uno** di questi due modi:

### Modo A — Senza usare Git (più semplice)
1. Apri la pagina GitHub del progetto che ti ha mandato il tuo amico.
2. Clicca sul pulsante verde **`<> Code`** → **`Download ZIP`**.
3. Fai doppio clic sul file `.zip` scaricato (di solito nella cartella **Download**) per estrarre la cartella.

### Modo B — Con Git da Terminale
```bash
git clone <URL-DEL-REPOSITORY-GITHUB>
cd <NOME-CARTELLA>
```

---

## Passo 3 — Compila e crea l'applicazione `.dmg` per Mac

1. Apri **Terminale** (`Cmd + Spazio` → `Terminale`).
2. Entra nella cartella del progetto.
   *(Trucco rapido: scrivi `cd ` con uno spazio alla fine, trascina la cartella estratta dentro la finestra del Terminale e premi Invio!)*
3. Esegui questi **2 comandi** uno dopo l'altro (la prima volta può richiedere 2–4 minuti perché scarica Electron e il motore crittografico Signal per Mac):

   ```bash
   npm install
   npm run dist:mac
   ```

4. Al termine, troverai il file di installazione pronto dentro:
   ```text
   apps/desktop/release/
   ```
   Per aprire subito quella cartella nel Finder, esegui:
   ```bash
   open apps/desktop/release
   ```

> **In alternativa (avvio rapido senza creare il `.dmg`)**: se vuoi solo provare l'app al volo da Terminale, puoi eseguire:
> ```bash
> npm run dev:desktop
> ```

---

## Passo 4 — Installa Ferb's Signal in Applicazioni

1. Nella cartella `apps/desktop/release/`, fai doppio clic sul file **`Ferb's Signal-0.1.0-....dmg`**.
2. Trascina l'icona blu con la **"F" bianca** (**Ferb's Signal**) dentro la cartella **Applicazioni**.
3. Espelli il disco `.dmg` dal Finder.

---

## Passo 5 — Primo avvio su Mac (sblocco macOS Gatekeeper)

Poiché l'app è compilata in locale senza un certificato Apple Developer a pagamento, **solo la prima volta** macOS potrebbe bloccarla per sicurezza. Ecco come sbloccarla:

1. Apri **Applicazioni**, fai **tasto destro (o Control + clic)** su **Ferb's Signal** → **Apri** → conferma **Apri**.
2. Se macOS mostra *"Impossibile aprire Ferb's Signal perché Apple non può verificare..."*:
   - Apri **Impostazioni di Sistema** → **Privacy e sicurezza** → scorri in basso → clicca **Apri comunque** accanto a *Ferb's Signal*.
3. Se su Mac M1/M2/M3/M4 macOS dovesse scrivere *"Ferb's Signal è danneggiato e non può essere aperto"* (è solo il flag di quarantena di macOS sui file non notarizzati):
   - Apri il **Terminale** ed esegui questo comando:
     ```bash
     xattr -cr "/Applications/Ferb's Signal.app"
     ```
   - Poi apri normalmente **Ferb's Signal** da Applicazioni!

---

## Passo 6 — Accesso alla chat privata

Quando apri **Ferb's Signal** vedrai l'icona blu con la **F**:

1. Scegli la scheda **Accedi con Account** (oppure **Codice Invito** se ti ha mandato un codice `ASIG1:...`).
2. Inserisci i **4 dati** che ti ha passato il tuo amico:
   - **URL del server** (es. `https://<indirizzo>:<porta>`)
   - **Impronta TLS (SHA-256)** (per verificare che ti stai collegando davvero al suo server e non a un impostore)
   - **Username** del tuo account
   - **Password** del tuo account
   - *(Opzionale)* Nome dispositivo: es. `MacBook`
3. Clicca **Accedi e Sincronizza**.
4. **Verifica consigliata (una sola volta)**: clicca il pulsante **Sicurezza** in alto a destra nella chat e confronta a voce/di persona il **Numero di Sicurezza a 60 cifre** con quello sul PC del tuo amico. Se coincidono, la crittografia end-to-end post-quantistica (`PQXDH + SPQR`) è verificata al 100%.

---

## Come aggiornare l'app in futuro (Auto-Updater integrato!)

**Ferb's Signal** include l'**Auto-Updater integrato** per Windows e Mac:
- All'avvio controlla automaticamente se ci sono nuove versioni su GitHub e mostra un banner blu in alto **"Nuovo aggiornamento disponibile — Aggiorna ora"** (puoi anche controllarlo manualmente in **Invito / Opzioni → Aggiornamenti Automatici**).
- **Se usi l'app installata dal `.dmg` (GitHub Releases)**: cliccando **Aggiorna ora** scarica automaticamente il nuovo `.dmg` e lo apre; ti basta trascinare **Ferb's Signal** in **Applicazioni → Sostituisci**.
- **Se invece hai clonato la repo con `git clone`** (consigliato se modifichi anche la grafica): cliccando **Aggiorna ora** l'app esegue da sola `git pull` + ricompilazione e si **riavvia già aggiornata** in pochi secondi! (In alternativa puoi anche usare `launchers/macos/Aggiorna-e-Avvia-Mac.command`.)

*(In entrambi i casi le tue chat cifrate e le tue chiavi salvate nel Portachiavi macOS restano al sicuro e non vengono mai cancellate!)*

---

## Risoluzione rapida problemi su Mac

- **`node: command not found` o `npm: command not found`**:
  Chiudi e riapri il Terminale dopo aver installato Node.js 22+ da https://nodejs.org/.
- **Errore `node:sqlite` non trovato**:
  La tua versione di Node.js è troppo vecchia (< 22.12). Aggiorna Node.js alla versione LTS più recente (`node -v` deve mostrare `v22` o superiore).
- **Errore durante `npm install` sugli script di Electron**:
  Assicurati di avere connessione internet attiva e riesegui `npm install`. Se usi npm 12+ e vedi un avviso sugli script bloccati, esegui `npm install-scripts approve esbuild electron` e riprova.
- **Non riesce a collegarsi al server**:
  Verifica con il tuo amico che:
  1. Il suo PC sia acceso e **Ferb's Signal** sia aperto in modalità server;
  2. L'URL HTTPS (IP/DDNS + porta) e l'impronta TLS SHA-256 siano copiati senza spazi extra;
  3. Il port forwarding sul suo router sia attivo sulla porta indicata.
