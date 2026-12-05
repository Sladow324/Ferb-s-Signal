# Guida Completa all'Avvio (Server + Applicativo) — Ferb's Signal

🌐 **[English](SETUP-GUIDE.md)** | 🇮🇹 **Italiano**

Questa guida pratica ti accompagna passo dopo passo da zero fino alla chat cifrata post-quantistica funzionante — spiegando esattamente **cosa configurare sul server** e **cosa cliccare dentro l'applicazione**.

---

## Passo 1 — Scegli e Avvia il tuo Server

Scegli **UNA** di queste due modalità:

### Opzione A — Server Esterno con Docker (VPS, Raspberry Pi, NAS, Linux) *(Consigliata per 24/7)*
1. Sulla tua macchina Linux / VPS / Raspberry Pi 64-bit, installa Docker (se non c'è già):
   ```bash
   curl -fsSL https://get.docker.com | sh
   ```
2. Avvia il tuo server privato chiuso a 2 utenti (sostituisci nomi, username e **password di almeno 8 caratteri** con i tuoi):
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
3. Apri la porta `8787/TCP` sul firewall del server (es. `sudo ufw allow 8787/tcp`).
4. Leggi i log del container per copiare l'**Impronta TLS SHA-256**:
   ```bash
   docker logs ferbs-signal-relay
   ```
   Segnati questi **4 dati**:
   - **URL Server**: `https://<IP-O-DOMINIO-DEL-SERVER>:8787`
   - **Impronta TLS SHA-256**: `AA:BB:CC:...` (stampata nei log)
   - **Credenziali Utente 1**: `alice` + la tua password 1
   - **Credenziali Utente 2**: `bob` + la tua password 2

Vai subito al **Passo 2 → Scenario 1 (Con Server Docker)**.

---

### Opzione B — Server Integrato sul tuo PC + Port Forwarding sul Router *(Nessun server esterno)*
1. Installa **Node.js 22 LTS** da https://nodejs.org/ e compila l'app sul tuo PC:
   ```powershell
   npm.cmd install
   npm.cmd run build
   ```
2. Avvia **Ferb's Signal** (doppio clic su **`Ferb's Signal.vbs`** su Windows, oppure `npm run start --workspace=@app/desktop` su Linux/Mac).
3. Sul router di casa (`192.168.1.1` o simile), crea una regola di **Port Forwarding**:
   - **Protocollo**: `TCP`
   - **Porta esterna e interna**: `8787` (o qualsiasi porta scelta tra `1024` e `65535`)
   - **IP destinazione**: l'IP locale del tuo PC (consigliato fissarlo come IP statico DHCP nel router).
4. Consenti la porta nel **Firewall di Windows** se compare il popup.
5. *(Opzionale)* Se il tuo operatore cambia IP pubblico, imposta un **DDNS gratuito** (es. DuckDNS o No-IP).

Vai subito al **Passo 2 → Scenario 2 (Server Ospitato sul tuo PC)**.

---

## Passo 2 — Cosa Cliccare Esattamente Dentro l'Applicazione

### Scenario 1 — Entrambi gli Utenti si Collegano a un Server Docker
Sia **Utente 1** sia **Utente 2** avviano **Ferb's Signal** sul proprio computer (Windows: `Ferb's Signal.vbs`, Mac: vedi [ISTRUZIONI-MAC.md](ISTRUZIONI-MAC.md), Linux: `npm run start --workspace=@app/desktop`) e fanno gli stessi 3 clic:

1. Clicca in alto sulla scheda **`Accedi con Account`**.
2. Compila tutti e **5 i campi**:
   - **URL Server**: `https://<IP-O-DOMINIO-DEL-SERVER>:8787`
   - **Nome dispositivo**: es. `PC Casa` o `MacBook`
   - **Username**: `alice` (per Utente 1) oppure `bob` (per Utente 2)
   - **Password**: la password scelta nel server Docker
   - **Impronta TLS SHA-256**: incolla il codice `AA:BB:CC:...` copiato da `docker logs ferbs-signal-relay`
3. Clicca **`Accedi e Sincronizza`**.
4. Sei subito dentro la chat cifrata!

---

### Scenario 2 — Utente 1 Ospita il Server sul proprio PC, Utente 2 si Collega da Remoto

#### Sul PC dell'Utente 1 (Host):
1. Apri **Ferb's Signal** e resta nella prima scheda: **`Ospita Server (PC)`**.
2. Compila i campi:
   - **Il tuo nome** e **Nome contatto**
   - **Tuo username** e **Tua password** (credenziali Utente 1)
   - **Username amico** e **Password amico** (credenziali Utente 2)
   - **Porta TCP**: `8787` (deve combaciare con il Port Forwarding del router!)
   - **Indirizzo pubblico / DDNS** *(opzionale)*: es. `https://tuonome.duckdns.org:8787`
   - Lascia spuntato **HTTPS / TLS** ✅.
3. Clicca **`Avvia Server & Accedi`**.
4. Nella barra laterale sinistra, sotto **Server & Port Forwarding**:
   - Verifica che risulti `HTTPS (porta 8787)` con pallino verde.
   - Clicca **`Copia Impronta TLS (SHA-256)`**.
5. Passa in privato questi **4 dati** all'Utente 2:
   - **URL Server**: `https://<tuo-IP-pubblico-o-DDNS>:8787`
   - **Impronta TLS SHA-256** (appena copiata)
   - **Username e Password dell'Utente 2**

#### Sul Computer dell'Utente 2 (Windows / macOS / Linux):
1. Apri **Ferb's Signal** e clicca sulla scheda **`Accedi con Account`**.
2. Inserisci i **4 dati** ricevuti dall'Utente 1 + un **Nome dispositivo** (es. `MacBook`).
3. Clicca **`Accedi e Sincronizza`**.

---

## Passo 3 — Verifica Sicurezza (una sola volta, 30 secondi)

1. In alto a destra nella chat, entrambi cliccano **`Sicurezza`**.
2. Confrontate a voce o di persona il **Numero di Sicurezza a 60 cifre**.
3. Se combaciano tutte le 60 cifre, cliccate **`Segna come Verificato`**: avete la prova matematica che nessuno sia in mezzo al vostro canale post-quantistico (`PQXDH + SPQR`).

---

## Passo 4 — Impostazioni Consigliate per l'Uso Quotidiano

Apri **`Invito / Opzioni`** (in basso a sinistra):
- **Modalità background 24/7 (System Tray)**: chiudendo la finestra con la `X`, **Ferb's Signal** resta attivo nell'icona blu **"F"** vicino all'orologio così notifiche e server continuano a funzionare. Per chiuderlo davvero: tasto destro sull'icona blu **F** → **`Esci completamente`**.
- **Avvio automatico silenzioso**: attiva **`Avvia automaticamente all'accensione del PC`** per far partire server e notifiche in background appena accendi il computer.
- **Notifiche**: puoi nascondere l'anteprima del testo e testarle con **`Invia notifica di prova`**.
- **Secondo computer**: installa **Ferb's Signal** sul secondo PC/Mac e accedi da **`Accedi con Account`** con gli stessi dati — lo storico cifrato si sincronizza da solo tramite `vault-sync`.
- **Backup Portabile Cifrato**: usa **`Esporta Backup (.asigbackup)`** se vuoi una copia cifrata offline delle chiavi, chat e allegati.

---

## Passo 5 — Guida Completa a Ogni Scheda, Campo e Pulsante dell'App

### A. Schermata Iniziale (le 5 Schede)

| Scheda | A cosa serve | Campi e significato di ciascuno |
| :--- | :--- | :--- |
| **`Ospita Server (PC)`** | Trasforma il tuo PC nel server HTTPS privato per entrambi gli utenti e ti fa entrare subito in chat. | • **Il tuo nome / Nome contatto**: i nomi visualizzati nella chat.<br>• **Tuo username / Tua password**: credenziali dell'Utente 1 (servono per accedere da tutti i tuoi dispositivi e per la chiave zero-knowledge di `vault-sync`).<br>• **Username amico / Password amico**: credenziali dell'Utente 2.<br>• **Porta TCP**: porta su cui ascolta il server (default `8787`, deve combaciare con il Port Forwarding del router).<br>• **Indirizzo pubblico / DDNS** *(opzionale)*: il tuo URL pubblico (`https://...`) inserito automaticamente nei codici invito.<br>• **HTTPS / TLS**: attiva la cifratura TLS integrata e genera l'Impronta SHA-256 (lascia spuntato). |
| **`Accedi con Account`** | Serve per collegarsi a un server Docker già avviato oppure al PC Host dell'amico (o per collegare un tuo 2°/3° computer). | • **URL Server**: indirizzo completo del server (`https://<IP-o-dominio>:<porta>`).<br>• **Nome dispositivo**: etichetta libera per riconoscere questo computer (es. `PC Casa`, `MacBook`) nella lista dispositivi.<br>• **Username / Password**: le tue credenziali configurate sul server.<br>• **Impronta TLS SHA-256**: impronta del certificato server (`AA:BB:CC:...`) bloccata localmente per impedire attacchi MITM anche senza dominio/CA. |
| **`Codice Invito`** | Accesso rapido alternativo tramite stringa `ASIG1:...` (usa token statico, senza creare username/password). | • **Codice Invito**: incolla il codice `ASIG1:...` copiato dal PC Host per compilare automaticamente URL, ID, token e Impronta TLS. |
| **`Test Locale`** | Modalità di prova rapida sullo stesso PC (`127.0.0.1:8787`) aprendo due finestre affiancate senza rete esterna. | • **1. Avvia come Alice**: avvia un relay locale su `127.0.0.1:8787` e si collega come Utente 1.<br>• **2. Avvia come Bob**: si collega a `127.0.0.1:8787` come Utente 2. |
| **`Backup`** | Ripristina tutta la tua identità cifrata (chiavi Signal, storico messaggi e allegati) su un computer nuovo senza dipendere dal server. | • **Password del backup**: la password (min 8 caratteri) usata quando hai esportato il file `.asigbackup`.<br>• **Importa Backup**: apre la finestra per selezionare e decifrare il file `.asigbackup`. |

---

### B. Schermata Chat Principale (Barra Laterale, Testata e Barra Messaggi)

- **Barra Laterale Sinistra**:
  - **Intestazione brand**: logo blu **"F"**, nome **Ferb's Signal** e targhetta versione (`v0.1.7`).
  - **Stato connessione**: pallino verde (`Canale attivo`), giallo (riconnessione) o rosso (`Disconnesso`).
  - **Scheda contatto**: nome del contatto, anello verde se online e anteprima ultimo messaggio.
  - **Schede Sicurezza & Database**:
    - **`PQXDH + SPQR`**: apre il **Numero di Sicurezza a 60 cifre** per verificare l'identità del contatto.
    - **Riquadro SQLite**: mostra quanti messaggi e file sono salvati nel database locale cifrato.
    - **Riquadro Dispositivi**: mostra quanti dispositivi sono collegati per te e per il contatto.
    - **Riquadro TLS Pinning**: conferma che il pinning SHA-256 del certificato HTTPS è attivo.
  - **`Server & Port Forwarding`** *(visibile solo sul PC che ospita il server)*: stato del server, tasto **`Ferma / Avvia`**, menu indirizzi rilevati, **`Copia Impronta TLS (SHA-256)`** e **`Copia Codice Invito`**.
  - **Tasti in basso**: **`Invito / Opzioni`** (apre le impostazioni) e **`Riconnetti`** (forza la riconnessione immediata).
- **Testata della Chat**:
  - **Campanella**: attiva o silenzia al volo le notifiche di sistema.
  - **`Copia Invito`** *(solo Host)*: copia il codice `ASIG1:...` negli appunti.
  - **`Sicurezza`**: apre la finestra di confronto del Numero di Sicurezza a 60 cifre.
- **Barra Messaggi e Icone di Stato**:
  - **Graffetta**: seleziona immagini, video o qualsiasi file fino a **1 GB** (cifrato in streaming a blocchi da 1 MiB).
  - **Casella testo**: messaggi fino a **2 MB** (`Invio` spedisce, `Shift + Invio` va a capo).
  - **Icone stato**: rotellina = in invio · `✓` = arrivato al server · `✓✓` = consegnato al destinatario · `✓✓ blu` = letto · `!` = errore.

---

### C. Finestra Impostazioni (`Invito / Opzioni`)

- **`Notifiche (Windows & macOS)`**: attiva/disattiva notifiche, scegli se mostrare l'anteprima del testo sulla schermata di blocco e clicca **`Invia notifica di prova`** per testarle subito.
- **`Avvio & Background`**: attiva **`Avvia automaticamente all'accensione del PC`** per far partire l'app silenziosamente nella System Tray all'accensione.
- **`Aggiornamenti Automatici (Windows & macOS)`**: mostra versione e modalità (`Git diretto` o `GitHub Releases`), campo opzionale **Token GitHub** (solo per repo private in modalità Releases), **`Controlla aggiornamenti`** e **`Scarica e Aggiorna`**.
- **`Database & Backup Portabile`**: mostra il percorso esatto di `vault-default.sqlite`, tasto **`Apri Cartella Dati`**, campo password backup, spunta per includere gli allegati (fino a 50 MB ciascuno), **`Importa Backup`** ed **`Esporta Backup (.asigbackup)`**.
- **`URL Relay` / `Porta Server Integrato` / Nomi**: consente di cambiare l'URL del server, cambiare la porta TCP del server integrato (riavvia automaticamente HTTPS sulla nuova porta), modificare i nomi visualizzati, fare **`Reset / Cambia Profilo`** (pulisce il profilo locale per tornare alla schermata iniziale) e **`Salva e Riconnetti`**.

---

## Passo 6 — Risoluzione Rapida Problemi

- **`Impossibile raggiungere il relay`**:
  - Verifica che il container Docker o l'app sul PC Host sia accesa.
  - Controlla che la porta nell'URL (`:8787`) coincida con la porta del server, la regola Port Forwarding TCP del router e il firewall.
- **Errore TLS / Certificato**:
  - Controlla di aver copiato tutta l'**Impronta TLS SHA-256** senza spazi in più.
- **Credenziali non valide (`401`)**:
  - Gli username non distinguono maiuscole/minuscole; le password sì (e in Docker produzione devono essere lunghe almeno 8 caratteri).
- **macOS dice "app danneggiata" o bloccata**:
  - Esegui una volta nel Terminale: `xattr -cr "/Applications/Ferb's Signal.app"` e poi aprila normalmente (vedi [ISTRUZIONI-MAC.md](ISTRUZIONI-MAC.md)).
