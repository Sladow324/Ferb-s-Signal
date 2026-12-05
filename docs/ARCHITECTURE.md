# Architecture & Languages Overview

For the full in-depth technical reference (including PQXDH/SPQR one-time key derivation, 3-tier encrypted database, and Docker vs. Port Forwarding hosting), see **[DOCUMENTATION.md](DOCUMENTATION.md)**.

## Languages & Core Components

1. **Rust** (`@signalapp/libsignal-client`):
   - Handles all end-to-end cryptography (X25519, **Kyber-1024 / ML-KEM**, Double Ratchet + SPQR) natively on Windows and macOS.
2. **TypeScript** (~95% of this repository):
   - React UI (`apps/ui`), Electron desktop shell (`apps/desktop`), zero-knowledge relay server (`apps/relay-server`), Rust crypto wrapper + SQLite vault (`packages/crypto-node`), and shared protocol (`packages/shared`).
3. **HTML + CSS** (`apps/ui/index.html`, `apps/ui/src/styles.css`):
   - Dark responsive two-pane messenger UI.
4. **VBScript (`Ferb's Signal.vbs`)**:
   - A tiny silent Windows shortcut that launches Electron without opening a black console window.
