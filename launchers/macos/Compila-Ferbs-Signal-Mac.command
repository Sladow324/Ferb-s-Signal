#!/bin/bash
set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$ROOT_DIR"

echo "=========================================="
echo "  Compilazione Ferb's Signal per macOS"
echo "=========================================="
echo ""

if ! command -v node >/dev/null 2>&1; then
  echo "ERRORE: Node.js non trovato."
  echo "Installa Node.js 22 LTS da https://nodejs.org/ e poi riprova."
  read -r -p "Premi Invio per chiudere..."
  exit 1
fi

echo "Versione Node rilevata: $(node -v)"
echo ""
echo "1/2 Installazione dipendenze (npm install)..."
npm install

echo ""
echo "2/2 Compilazione e creazione pacchetto .dmg (npm run dist:mac)..."
npm run dist:mac

echo ""
echo "Fatto! Apro la cartella con il file .dmg pronto da installare..."
open "$ROOT_DIR/apps/desktop/release"
read -r -p "Premi Invio per chiudere..."
