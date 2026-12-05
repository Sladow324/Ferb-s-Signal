#!/bin/bash
set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$ROOT_DIR"

echo "=========================================="
echo "  Aggiornamento rapido Ferb's Signal (Mac)"
echo "=========================================="
echo ""

if [ -d ".git" ]; then
  echo "1/2 Scaricamento ultime modifiche da GitHub (git pull)..."
  git pull origin main
else
  echo "Nota: cartella scaricata come ZIP (non Git). Compilo la versione attuale."
fi

echo ""
echo "2/2 Compilazione rapida e avvio..."
npm run build
npm run start --workspace=@app/desktop
