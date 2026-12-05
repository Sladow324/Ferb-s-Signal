import type { CryptoBridge, DesktopBridge } from '@app/shared';

declare global {
  interface Window {
    cryptoBridge?: CryptoBridge;
    desktopBridge?: DesktopBridge;
  }
}

export function getCryptoBridge(): CryptoBridge {
  if (!window.cryptoBridge) {
    throw new Error(
      "Motore crittografico libsignal non disponibile. Apri Ferb's Signal tramite l’app desktop o mobile."
    );
  }
  return window.cryptoBridge;
}

export function getDesktopBridge(): DesktopBridge | null {
  return window.desktopBridge ?? null;
}
