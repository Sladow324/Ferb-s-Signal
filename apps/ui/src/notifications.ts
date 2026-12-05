import type { DesktopBridge } from '@app/shared';

export interface NotificationPrefs {
  enabled: boolean;
  showPreview: boolean;
}

interface CapacitorLocalNotificationsPlugin {
  requestPermissions(): Promise<{ display?: string }>;
  createChannel?(options: {
    id: string;
    name: string;
    description?: string;
    importance?: number;
    visibility?: number;
    vibration?: boolean;
    lights?: boolean;
    lightColor?: string;
    sound?: string;
  }): Promise<void>;
  schedule(options: {
    notifications: Array<{
      id: number;
      title: string;
      body: string;
      channelId?: string;
      smallIcon?: string;
      iconColor?: string;
      sound?: string;
      schedule?: { at: Date };
    }>;
  }): Promise<void>;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  Plugins?: {
    LocalNotifications?: CapacitorLocalNotificationsPlugin;
  };
}

const NOTIF_PREFS_STORAGE_KEY = 'ferbs-signal-notif-prefs-v1';
const ANDROID_CHANNEL_ID = 'ferbs-signal-messages';

let nextMobileNotifId = 1000;
let initialized = false;

export function loadNotificationPrefs(): NotificationPrefs {
  try {
    const raw = localStorage.getItem(NOTIF_PREFS_STORAGE_KEY);
    if (!raw) {
      return { enabled: true, showPreview: true };
    }
    const parsed = JSON.parse(raw) as Partial<NotificationPrefs>;
    return {
      enabled: parsed.enabled !== false,
      showPreview: parsed.showPreview !== false,
    };
  } catch {
    return { enabled: true, showPreview: true };
  }
}

export function saveNotificationPrefs(prefs: NotificationPrefs): void {
  try {
    localStorage.setItem(NOTIF_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota issues
  }
}

function getCapacitorGlobal(): CapacitorGlobal | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  return cap ?? null;
}

export function isNativeMobilePlatform(): boolean {
  const cap = getCapacitorGlobal();
  return Boolean(cap?.isNativePlatform?.());
}

function getLocalNotificationsPlugin(): CapacitorLocalNotificationsPlugin | null {
  const cap = getCapacitorGlobal();
  if (!cap?.isNativePlatform?.()) return null;
  return cap.Plugins?.LocalNotifications ?? null;
}

export async function initNotifications(): Promise<void> {
  if (initialized) return;
  initialized = true;

  const capLocal = getLocalNotificationsPlugin();
  if (capLocal) {
    try {
      await capLocal.createChannel?.({
        id: ANDROID_CHANNEL_ID,
        name: "Messaggi Ferb's Signal",
        description: 'Notifiche in tempo reale per nuovi messaggi cifrati',
        importance: 4,
        visibility: 0,
        vibration: true,
        lights: true,
        lightColor: '#2563EB',
        sound: 'default',
      });
      await capLocal.requestPermissions();
    } catch {
      // Ignore mobile permission prompt cancellation
    }
    return;
  }

  if (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    window.Notification.permission === 'default'
  ) {
    try {
      await window.Notification.requestPermission();
    } catch {
      // Ignore blocked permission requests
    }
  }
}

export async function notifyIncomingMessage(params: {
  title: string;
  body: string;
  tag?: string;
  desktopBridge: DesktopBridge | null;
  force?: boolean;
}): Promise<boolean> {
  const prefs = loadNotificationPrefs();
  if (!prefs.enabled && !params.force) {
    return false;
  }

  const finalBody =
    prefs.showPreview || params.force
      ? params.body
      : 'Nuovo messaggio cifrato';

  // 1. Mobile Capacitor (Android / iOS)
  const capLocal = getLocalNotificationsPlugin();
  if (capLocal) {
    try {
      const notifId = nextMobileNotifId++;
      if (nextMobileNotifId > 2_000_000_000) nextMobileNotifId = 1000;
      await capLocal.schedule({
        notifications: [
          {
            id: notifId,
            title: params.title,
            body: finalBody,
            channelId: ANDROID_CHANNEL_ID,
            smallIcon: 'ic_stat_ferb',
            iconColor: '#2563EB',
            sound: 'default',
            schedule: { at: new Date(Date.now() + 80) },
          },
        ],
      });
      return true;
    } catch {
      return false;
    }
  }

  const isWindowFocused =
    typeof document !== 'undefined' &&
    document.visibilityState === 'visible' &&
    document.hasFocus();

  if (isWindowFocused && !params.force) {
    return false;
  }

  // 2. Desktop Electron native OS notification (Windows Toast / macOS Notification)
  if (params.desktopBridge) {
    try {
      await params.desktopBridge.showNotification({
        title: params.title,
        body: finalBody,
        tag: params.tag,
      });
      return true;
    } catch {
      // Fallback below if desktop IPC fails
    }
  }

  // 3. Browser Web Notification fallback
  if (typeof window !== 'undefined' && 'Notification' in window) {
    try {
      if (window.Notification.permission === 'default') {
        await window.Notification.requestPermission();
      }
      if (window.Notification.permission === 'granted') {
        new window.Notification(params.title, {
          body: finalBody,
          icon: './icon-192.png',
          tag: params.tag,
        });
        return true;
      }
    } catch {
      // Ignore browser notification failure
    }
  }

  return false;
}
