# Ferb's Signal — App Mobile (Android & iOS)

Questa cartella riutilizza esattamente la stessa UI (`apps/ui/dist`) su **Android** e **iOS** tramite Capacitor, collegando un plugin nativo `CryptoBridge` (definito in `packages/shared/src/crypto-bridge.ts`) alle librerie ufficiali Signal e abilitando le notifiche native tramite `@capacitor/local-notifications`.

## Icone e Splash già pronti (`apps/mobile/resources/`)
Generati automaticamente da `node scripts/generate-icons.mjs` ("F" bianca su sfondo blu):
- `resources/icon.png` (1024×1024 pieno per iOS AppIcon)
- `resources/icon-foreground.png` + `resources/icon-background.png` (Adaptive Icon Android)
- `resources/splash.png` (schermata di avvio)

Usa `npx @capacitor/assets generate` dentro `apps/mobile` dopo aver aggiunto le piattaforme native per applicare automaticamente icone e splash su Android e iOS.

## Notifiche native
- `apps/ui/src/notifications.ts` configura automaticamente il canale Android ad alta priorità (`ferbs-signal-messages`) e invia notifiche native alla ricezione di nuovi messaggi.
- Su **Android**, mantenendo attivo un Foreground Service sulla connessione WebSocket al tuo server PC, le notifiche arrivano normalmente anche a schermo spento senza passare da Google FCM.
- Su **iOS**, quando l'app è in primo piano o appena risvegliata usa le notifiche locali; in background prolungato Apple richiede Apple Push Notification Service (APNs) tramite server autorizzato.

## 1. Preparazione progetti nativi

Dopo aver compilato la UI (`npm.cmd run build --workspace=@app/ui`):

```bash
cd apps/mobile
npx cap add android
npx cap add ios   # richiede macOS + Xcode
npx cap sync
```

## 2. Collegamento libreria Signal Post-Quantistica

### Android (`org.signal:libsignal-android`)
Nel file `android/app/build.gradle`:

```kotlin
repositories {
    maven {
        url = uri("https://build-artifacts.signal.org/libraries/maven/")
    }
    mavenCentral()
}

dependencies {
    implementation("org.signal:libsignal-android:0.108.8")
}
```

### iOS / Apple (`LibSignalClient` via Swift Package Manager)
In Xcode (`File -> Add Package Dependencies...`):
- URL repository: `https://github.com/signalapp/libsignal`
- Seleziona il package `LibSignalClient` (vedi guida ufficiale `swift/README.md` nel repo `signalapp/libsignal`).

## 3. Interfaccia da esporre alla WebView
Implementa un Capacitor Plugin chiamato `CryptoBridge` che esponga gli stessi 7 metodi di `CryptoBridge` (`init`, `createPreKeyBundle`, `hasSession`, `establishSession`, `encryptMessage`, `decryptMessage`, `getSafetyNumber`) così `apps/ui` funzionerà senza modifiche.
