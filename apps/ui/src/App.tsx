import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEV_PAIR_DEFAULTS,
  MAX_PLAINTEXT_BYTES,
  decodeInviteCode,
  encodeInviteCode,
  isSafeTransportUrl,
  type AccountDeviceInfo,
  type AttachmentPointer,
  type AttachmentProgressEvent,
  type AttachmentState,
  type ChatMessage,
  type ClosedPairConfig,
  type DevicesListResponse,
  type EmbeddedRelayStatus,
  type EncryptedEnvelope,
  type MessageStatus,
  type PersistedAppState,
  type PickedFileInfo,
  type PreKeyBundleDTO,
  type RelayHostSettings,
  type SignalWirePayload,
  type UpdateCheckResult,
  type VaultStats,
  type WsClientEvent,
  type WsServerEvent,
} from '@app/shared';
import { getCryptoBridge, getDesktopBridge } from './bridge.js';
import {
  initNotifications,
  loadNotificationPrefs,
  notifyIncomingMessage,
  saveNotificationPrefs,
  type NotificationPrefs,
} from './notifications.js';

type OnboardingTab = 'host' | 'login' | 'join' | 'local' | 'restore';

const LOCAL_STORAGE_KEY = 'applicativo-signal-state-v1';
const AUTO_DOWNLOAD_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

function formatSafetyNumber(digits: string): string[] {
  const blocks: string[] = [];
  for (let i = 0; i < digits.length; i += 5) {
    blocks.push(digits.slice(i, i + 5));
  }
  return blocks;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function getFileExtensionBadge(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  if (idx === -1 || idx === fileName.length - 1) return 'FILE';
  return fileName.slice(idx + 1, idx + 6).toUpperCase();
}

function encodeWireMessage(
  text: string,
  attachment?: AttachmentPointer,
  syncDirection?: 'out',
  originalMessageId?: string
): string {
  const payload: SignalWirePayload = {
    v: 2,
    text,
    attachment,
    syncDirection,
    originalMessageId,
  };
  return JSON.stringify(payload);
}

function decodeWireMessage(raw: string): {
  text: string;
  attachment?: AttachmentPointer;
  syncDirection?: 'out';
  originalMessageId?: string;
} {
  try {
    const parsed = JSON.parse(raw) as Partial<SignalWirePayload>;
    if (parsed && parsed.v === 2 && typeof parsed.text === 'string') {
      return {
        text: parsed.text,
        attachment: parsed.attachment,
        syncDirection: parsed.syncDirection,
        originalMessageId: parsed.originalMessageId,
      };
    }
  } catch {
    // Legacy plain-text message
  }
  return { text: raw };
}

function toWsUrl(httpUrl: string): string {
  const normalized = httpUrl.replace(/\/+$/, '');
  const wsBase = normalized.startsWith('https://')
    ? `wss://${normalized.slice('https://'.length)}`
    : normalized.startsWith('http://')
      ? `ws://${normalized.slice('http://'.length)}`
      : normalized;
  return `${wsBase}/ws`;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function formatDayLabel(timestamp: number): string {
  const date = new Date(timestamp);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);

  if (date.toDateString() === today.toDateString()) return 'Oggi';
  if (date.toDateString() === yesterday.toDateString()) return 'Ieri';
  return date.toLocaleDateString('it-IT', {
    day: 'numeric',
    month: 'short',
    year: date.getFullYear() !== today.getFullYear() ? 'numeric' : undefined,
  });
}

function formatAddressLabel(url: string): string {
  try {
    const u = new URL(url);
    const ip = u.hostname;
    if (ip === '127.0.0.1' || ip === 'localhost') {
      return `${url} (Solo questo PC)`;
    }
    const parts = ip.split('.').map(Number);
    if (parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) {
      return `${url} (Tailscale — Reti diverse)`;
    }
    if (ip.startsWith('192.168.') || ip.startsWith('10.') || ip.startsWith('172.')) {
      return `${url} (Wi-Fi / LAN locale)`;
    }
    return url;
  } catch {
    return url;
  }
}

const STATUS_RANK: Record<MessageStatus, number> = {
  failed: 0,
  sending: 1,
  sent: 2,
  delivered: 3,
  read: 4,
};

export default function App() {
  const desktopBridge = useMemo(() => getDesktopBridge(), []);

  // Loaded persistent state
  const [booting, setBooting] = useState(true);
  const [appState, setAppState] = useState<PersistedAppState | null>(null);
  const [vaultStats, setVaultStats] = useState<VaultStats | null>(null);

  // Onboarding state
  const [tab, setTab] = useState<OnboardingTab>('host');
  const [presetHint, setPresetHint] = useState<'alice' | 'bob' | undefined>();
  const [hostSelfName, setHostSelfName] = useState('Alice');
  const [hostSelfUser, setHostSelfUser] = useState('alice');
  const [hostSelfPass, setHostSelfPass] = useState('');
  const [hostPeerName, setHostPeerName] = useState('Bob');
  const [hostPeerUser, setHostPeerUser] = useState('bob');
  const [hostPeerPass, setHostPeerPass] = useState('');
  const [hostPort, setHostPort] = useState('8787');
  const [hostPublicUrl, setHostPublicUrl] = useState('');
  const [hostEnableTls, setHostEnableTls] = useState(true);

  const [loginUrl, setLoginUrl] = useState('https://');
  const [loginUser, setLoginUser] = useState('');
  const [loginPass, setLoginPass] = useState('');
  const [loginDeviceName, setLoginDeviceName] = useState('PC Windows');
  const [loginTlsFingerprint, setLoginTlsFingerprint] = useState('');

  const [inviteInput, setInviteInput] = useState('');
  const [busyAction, setBusyAction] = useState(false);

  // Connection & chat state
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [peerOnline, setPeerOnline] = useState(false);
  const [devicesInfo, setDevicesInfo] = useState<DevicesListResponse | null>(null);
  const [statusLabel, setStatusLabel] = useState('Disconnesso');
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Relay, security, media modals
  const [relayStatus, setRelayStatus] = useState<EmbeddedRelayStatus | null>(null);
  const [selectedInviteUrl, setSelectedInviteUrl] = useState<string>('');
  const [safetyNumber, setSafetyNumber] = useState<string | null>(null);
  const [showSafetyModal, setShowSafetyModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{
    id: string;
    fileName: string;
  } | null>(null);

  // Settings form scratchpad
  const [editRelayUrl, setEditRelayUrl] = useState('');
  const [editHostPort, setEditHostPort] = useState('8787');
  const [editSelfName, setEditSelfName] = useState('');
  const [editPeerName, setEditPeerName] = useState('');

  // Backup / Restore scratchpad
  const [backupPassphrase, setBackupPassphrase] = useState('');
  const [includeAttachmentsInBackup, setIncludeAttachmentsInBackup] = useState(true);
  const [backupNotice, setBackupNotice] = useState<string | null>(null);

  // Composer & attachments
  const [draft, setDraft] = useState('');
  const [pendingFile, setPendingFile] = useState<PickedFileInfo | null>(null);
  const [progressMap, setProgressMap] = useState<
    Record<string, AttachmentProgressEvent>
  >({});
  const [notifPrefs, setNotifPrefs] = useState<NotificationPrefs>(() =>
    loadNotificationPrefs()
  );
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateNotice, setUpdateNotice] = useState<string | null>(null);
  const [githubToken, setGithubToken] = useState(
    () => localStorage.getItem('ferbs-signal-gh-token-v1') ?? ''
  );
  const [appVersion, setAppVersion] = useState('0.1.4');
  const [autoStartEnabled, setAutoStartEnabled] = useState(false);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const promptedUpdateRef = useRef<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const stateRef = useRef<PersistedAppState | null>(null);
  stateRef.current = appState;
  const chatBottomRef = useRef<HTMLDivElement | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const intentionalCloseRef = useRef(false);
  const connectEpochRef = useRef(0);
  const reconnectAttemptRef = useRef(0);
  const sentReadIdsRef = useRef<Set<string>>(new Set());
  const syncTimerRef = useRef<number | null>(null);
  const unreadCountRef = useRef(0);

  const scheduleVaultSync = useCallback(() => {
    if (!desktopBridge) return;
    if (syncTimerRef.current !== null) {
      window.clearTimeout(syncTimerRef.current);
    }
    syncTimerRef.current = window.setTimeout(() => {
      syncTimerRef.current = null;
      const latest = stateRef.current;
      if (!latest?.account?.syncKeyBase64) return;
      void desktopBridge
        .pushVaultSync({
          relayUrl: latest.config.relayUrl,
          authToken: latest.config.authToken,
          syncKeyBase64: latest.account.syncKeyBase64,
          messages: latest.messages,
          tlsFingerprint: latest.config.tlsFingerprint,
        })
        .catch(() => {
          // Ignore transient background sync error
        });
    }, 1500);
  }, [desktopBridge]);

  const refreshDevices = useCallback(async (cfg: ClosedPairConfig) => {
    try {
      const baseUrl = cfg.relayUrl.replace(/\/+$/, '');
      const res = await fetch(`${baseUrl}/api/devices`, {
        headers: { Authorization: `Bearer ${cfg.authToken}` },
      });
      if (res.ok) {
        const data = (await res.json()) as DevicesListResponse;
        setDevicesInfo(data);
      }
    } catch {
      // Ignore
    }
  }, []);

  const closeCurrentSocket = useCallback((reason = 'closing') => {
    const oldWs = wsRef.current;
    wsRef.current = null;
    if (!oldWs) return;
    oldWs.onopen = null;
    oldWs.onmessage = null;
    oldWs.onerror = null;
    oldWs.onclose = null;
    if (
      oldWs.readyState === WebSocket.OPEN ||
      oldWs.readyState === WebSocket.CONNECTING
    ) {
      try {
        oldWs.close(1000, reason);
      } catch {
        // Ignore close errors
      }
    }
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 3200);
  }, []);

  const refreshVaultStats = useCallback(async () => {
    if (!desktopBridge) return;
    try {
      const stats = await desktopBridge.getVaultStats();
      setVaultStats(stats);
    } catch {
      // Ignore
    }
  }, [desktopBridge]);

  const persistState = useCallback(
    async (next: PersistedAppState) => {
      setAppState(next);
      stateRef.current = next;
      if (desktopBridge) {
        await desktopBridge.saveAppState(next);
        void refreshVaultStats();
      } else {
        localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(next));
      }
    },
    [desktopBridge, refreshVaultStats]
  );

  const refreshSafetyNumber = useCallback(async (cfg: ClosedPairConfig) => {
    try {
      const bridge = getCryptoBridge();
      const fp = await bridge.getSafetyNumber(cfg.peerId, cfg.peerDeviceId);
      setSafetyNumber(fp);
    } catch {
      // Ignore until peer identity is known
    }
  }, []);

  const refreshRelayStatus = useCallback(async () => {
    if (!desktopBridge) return;
    try {
      const status = await desktopBridge.getEmbeddedRelayStatus();
      setRelayStatus(status);
      setSelectedInviteUrl((prev) => {
        if (prev && status.addresses.includes(prev)) return prev;
        return status.addresses[0] ?? `http://127.0.0.1:${status.port}`;
      });
    } catch {
      // Ignore
    }
  }, [desktopBridge]);

  const flushReadReceipts = useCallback(() => {
    const ws = wsRef.current;
    const current = stateRef.current;
    if (
      !ws ||
      ws.readyState !== WebSocket.OPEN ||
      !current ||
      document.visibilityState !== 'visible'
    ) {
      return;
    }

    const unreadIds = current.messages
      .filter(
        (m) => m.direction === 'in' && !sentReadIdsRef.current.has(m.id)
      )
      .map((m) => m.id);

    if (unreadIds.length === 0) return;
    for (const id of unreadIds) {
      sentReadIdsRef.current.add(id);
    }
    const evt: WsClientEvent = { type: 'read', ids: unreadIds.slice(-100) };
    ws.send(JSON.stringify(evt));
  }, []);

  const handleDownloadAttachment = useCallback(
    async (messageId: string, pointer: AttachmentPointer) => {
      const current = stateRef.current;
      if (!desktopBridge || !current) return;

      const setAttachmentState = async (
        patch: Partial<AttachmentState>
      ) => {
        const latest = stateRef.current;
        if (!latest) return;
        const updatedMsgs = latest.messages.map((m) =>
          m.id === messageId && m.attachment
            ? { ...m, attachment: { ...m.attachment, ...patch } }
            : m
        );
        await persistState({ ...latest, messages: updatedMsgs });
      };

      await setAttachmentState({
        transferState: 'downloading',
        progress: 0,
        errorMessage: undefined,
      });

      try {
        await desktopBridge.downloadAttachment({
          pointer,
          relayUrl: current.config.relayUrl,
          authToken: current.config.authToken,
          tlsFingerprint: current.config.tlsFingerprint,
        });
        await setAttachmentState({
          transferState: 'downloaded',
          progress: 100,
          errorMessage: undefined,
        });
      } catch (err) {
        await setAttachmentState({
          transferState: 'error',
          errorMessage: err instanceof Error ? err.message : 'Errore download',
        });
      }
    },
    [desktopBridge, persistState]
  );

  // Subscribe to streaming encryption/upload/download progress events
  useEffect(() => {
    if (!desktopBridge) return;
    return desktopBridge.onAttachmentProgress((evt) => {
      setProgressMap((prev) => ({ ...prev, [evt.attachmentId]: evt }));
    });
  }, [desktopBridge]);

  // Send read receipts and clear unread badge whenever window gains focus
  useEffect(() => {
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible' && document.hasFocus()) {
        unreadCountRef.current = 0;
        document.title = "Ferb's Signal";
      }
      flushReadReceipts();
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [flushReadReceipts]);

  const connectSession = useCallback(
    async (targetState: PersistedAppState) => {
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      const epoch = ++connectEpochRef.current;
      intentionalCloseRef.current = false;
      setConnecting(true);
      setErrorBanner(null);
      setStatusLabel('Avvio crittografia PQXDH...');

      const scheduleReconnect = () => {
        if (
          intentionalCloseRef.current ||
          !stateRef.current ||
          connectEpochRef.current !== epoch
        ) {
          return;
        }
        const attempt = reconnectAttemptRef.current++;
        const delayMs = Math.min(30_000, 2000 * Math.pow(2, attempt));
        setStatusLabel(`Riconnessione tra ${Math.round(delayMs / 1000)}s...`);
        reconnectTimerRef.current = window.setTimeout(() => {
          reconnectTimerRef.current = null;
          if (stateRef.current && connectEpochRef.current === epoch) {
            void connectSession(stateRef.current);
          }
        }, delayMs);
      };

      try {
        const cfg = targetState.config;
        if (desktopBridge) {
          await desktopBridge.setPinnedTlsFingerprint(
            cfg.tlsFingerprint ?? null
          );
        }

        if (targetState.host?.enabled && desktopBridge) {
          setStatusLabel('Avvio relay privato...');
          const st = await desktopBridge.startEmbeddedRelay({
            port: targetState.host.port,
            selfId: cfg.selfId,
            selfName: cfg.selfName,
            selfToken: cfg.authToken,
            peerId: cfg.peerId,
            peerName: cfg.peerName,
            peerToken: targetState.host.peerToken,
            selfDeviceId: cfg.selfDeviceId,
            peerDeviceId: cfg.peerDeviceId,
            enableTls: targetState.host.enableTls,
            accounts: targetState.host.accounts,
          });
          if (connectEpochRef.current !== epoch) return;
          setRelayStatus(st);
          if (st.tlsFingerprint && desktopBridge) {
            await desktopBridge.setPinnedTlsFingerprint(st.tlsFingerprint);
          }
          setSelectedInviteUrl(
            targetState.host.customPublicUrl?.trim() ||
              st.addresses[0] ||
              `${st.protocol}://127.0.0.1:${st.port}`
          );
        }

        const bridge = getCryptoBridge();
        await bridge.init({
          selfId: cfg.selfId,
          deviceId: cfg.selfDeviceId,
        });
        if (connectEpochRef.current !== epoch) return;

        const bundle = await bridge.createPreKeyBundle({
          includeOneTimePreKey: true,
        });
        if (connectEpochRef.current !== epoch) return;

        const baseUrl = cfg.relayUrl.replace(/\/+$/, '');
        const uploadRes = await fetch(`${baseUrl}/api/bundle`, {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${cfg.authToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(bundle),
        });
        if (connectEpochRef.current !== epoch) return;

        if (!uploadRes.ok) {
          const body = (await uploadRes.json().catch(() => ({}))) as {
            error?: string;
          };
          throw new Error(
            body.error ?? `Errore connessione relay (${uploadRes.status})`
          );
        }

        closeCurrentSocket('reconnecting');

        const ws = new WebSocket(toWsUrl(baseUrl));
        wsRef.current = ws;

        ws.onopen = () => {
          if (wsRef.current !== ws || connectEpochRef.current !== epoch) return;
          setStatusLabel('Autenticazione canale...');
          const authEvt: WsClientEvent = { type: 'auth', token: cfg.authToken };
          ws.send(JSON.stringify(authEvt));
        };

        ws.onclose = (ev) => {
          if (wsRef.current !== ws || connectEpochRef.current !== epoch) return;
          wsRef.current = null;
          setConnecting(false);
          setConnected(false);
          setPeerOnline(false);

          if (ev.code === 4001) {
            setStatusLabel('Autenticazione rifiutata');
            setErrorBanner(
              'Autenticazione rifiutata dal relay (token non valido). Controlla le impostazioni.'
            );
            return;
          }
          if (ev.code === 4000) {
            setStatusLabel('Sessione sostituita');
            setErrorBanner(
              'Connessione sostituita da un’altra finestra con lo stesso profilo.'
            );
            return;
          }

          setStatusLabel('Disconnesso');
          scheduleReconnect();
        };

        ws.onerror = () => {
          if (wsRef.current !== ws || connectEpochRef.current !== epoch) return;
          setConnecting(false);
          setErrorBanner(
            'Impossibile raggiungere il relay. Controlla l’URL o verifica che il server sia acceso.'
          );
        };

        ws.onmessage = async (event) => {
          if (wsRef.current !== ws || connectEpochRef.current !== epoch) return;
          const parsed = JSON.parse(String(event.data)) as WsServerEvent;
          const current = stateRef.current;
          if (!current) return;

          if (parsed.type === 'authenticated') {
            reconnectAttemptRef.current = 0;
            setErrorBanner(null);
            setConnecting(false);
            setConnected(true);
            setStatusLabel('Canale attivo');
            void initNotifications();
            await refreshSafetyNumber(cfg);
            void refreshDevices(cfg);
            flushReadReceipts();
            return;
          }

          if (parsed.type === 'peer_status') {
            if (parsed.peerId === current.config.peerId) {
              setPeerOnline(parsed.online);
            }
            void refreshDevices(current.config);
            return;
          }

          if (parsed.type === 'error') {
            setErrorBanner(parsed.message);
            return;
          }

          if (parsed.type === 'ack') {
            const latest = stateRef.current;
            if (!latest) return;
            const nextMsgs = latest.messages.map((m) =>
              m.id === parsed.id &&
              STATUS_RANK[m.status ?? 'sending'] < STATUS_RANK.sent
                ? { ...m, status: 'sent' as const }
                : m
            );
            await persistState({ ...latest, messages: nextMsgs });
            return;
          }

          if (parsed.type === 'receipt') {
            const latest = stateRef.current;
            if (!latest) return;
            const targetRank = STATUS_RANK[parsed.status];
            const nextMsgs = latest.messages.map((m) => {
              if (m.id !== parsed.id) return m;
              const currRank = STATUS_RANK[m.status ?? 'sent'];
              return currRank < targetRank ? { ...m, status: parsed.status } : m;
            });
            await persistState({ ...latest, messages: nextMsgs });
            return;
          }

          if (parsed.type === 'envelope') {
            try {
              const dec = await bridge.decryptMessage(
                parsed.envelope.from,
                parsed.envelope.fromDeviceId,
                parsed.envelope.messageType,
                parsed.envelope.bodyBase64
              );
              const ack: WsClientEvent = { type: 'ack', id: parsed.envelope.id };
              ws.send(JSON.stringify(ack));

              const wire = decodeWireMessage(dec.plaintext);
              const isSelfSyncOut =
                parsed.envelope.from === current.config.selfId &&
                wire.syncDirection === 'out';
              const logicalId =
                (isSelfSyncOut && wire.originalMessageId) ||
                parsed.envelope.id;

              const incomingAttachment: AttachmentState | undefined =
                wire.attachment
                  ? {
                      ...wire.attachment,
                      transferState: 'remote',
                      progress: 0,
                    }
                  : undefined;

              const incomingMsg: ChatMessage = {
                id: logicalId,
                sender: parsed.envelope.from,
                text: wire.text,
                timestamp: parsed.envelope.timestamp,
                direction: isSelfSyncOut ? 'out' : 'in',
                pqProtected: true,
                status: isSelfSyncOut ? 'sent' : 'delivered',
                attachment: incomingAttachment,
              };

              const latest = stateRef.current;
              if (!latest) return;
              const isNewMessage = !latest.messages.some(
                (m) => m.id === incomingMsg.id
              );
              if (isNewMessage) {
                await persistState({
                  ...latest,
                  messages: [...latest.messages, incomingMsg],
                });
                scheduleVaultSync();
              }

              if (!isSelfSyncOut) {
                flushReadReceipts();
                if (isNewMessage) {
                  if (
                    document.visibilityState !== 'visible' ||
                    !document.hasFocus()
                  ) {
                    unreadCountRef.current += 1;
                    document.title = `(${unreadCountRef.current}) Ferb's Signal`;
                  }
                  let previewText = wire.text.trim();
                  if (!previewText && wire.attachment) {
                    if (wire.attachment.kind === 'image') previewText = '📷 Foto';
                    else if (wire.attachment.kind === 'video') previewText = '🎬 Video';
                    else previewText = `📎 ${wire.attachment.fileName}`;
                  }
                  void notifyIncomingMessage({
                    title: `${latest.config.peerName} · Ferb's Signal`,
                    body: previewText || 'Nuovo messaggio cifrato',
                    tag: incomingMsg.id,
                    desktopBridge,
                  });
                }
              }
              await refreshSafetyNumber(latest.config);

              if (
                desktopBridge &&
                wire.attachment &&
                wire.attachment.kind === 'image' &&
                wire.attachment.sizeBytes <= AUTO_DOWNLOAD_IMAGE_MAX_BYTES
              ) {
                void handleDownloadAttachment(incomingMsg.id, wire.attachment);
              }
            } catch (err) {
              setErrorBanner(
                err instanceof Error
                  ? `Decifratura fallita: ${err.message}`
                  : 'Decifratura fallita'
              );
            }
          }
        };
      } catch (err) {
        if (connectEpochRef.current !== epoch) return;
        setConnecting(false);
        setConnected(false);
        setStatusLabel('Errore connessione');
        const msg = err instanceof Error ? err.message : String(err);
        setErrorBanner(msg);
        if (!msg.includes('401') && !msg.includes('Non autorizzato')) {
          scheduleReconnect();
        }
      }
    },
    [
      closeCurrentSocket,
      desktopBridge,
      flushReadReceipts,
      handleDownloadAttachment,
      persistState,
      refreshDevices,
      refreshSafetyNumber,
      scheduleVaultSync,
    ]
  );

  // Initial boot
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        if (desktopBridge) {
          const info = await desktopBridge.getProfileInfo();
          if (mounted && info.presetHint) {
            setPresetHint(info.presetHint);
            setTab('local');
          }
          const saved = await desktopBridge.loadAppState();
          if (mounted && saved) {
            setAppState(saved);
            stateRef.current = saved;
            setBooting(false);
            void refreshVaultStats();
            void connectSession(saved);
            return;
          }
        } else {
          setTab('join');
          const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
          if (raw) {
            const saved = JSON.parse(raw) as PersistedAppState;
            if (mounted) {
              setAppState(saved);
              stateRef.current = saved;
              setBooting(false);
              void connectSession(saved);
              return;
            }
          }
        }
      } catch {
        // Fallback to onboarding
      } finally {
        if (mounted) {
          setBooting(false);
        }
      }
    })();

    return () => {
      mounted = false;
      connectEpochRef.current++;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      intentionalCloseRef.current = true;
      closeCurrentSocket('unmount');
    };
  }, [closeCurrentSocket, connectSession, desktopBridge, refreshVaultStats]);

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [appState?.messages.length]);

  function buildCurrentInviteCode(state: PersistedAppState): string | null {
    if (!state.host) return null;
    const proto = state.host.enableTls ? 'https' : 'http';
    const urlToShare =
      state.host.customPublicUrl?.trim() ||
      selectedInviteUrl ||
      relayStatus?.addresses[0] ||
      `${proto}://127.0.0.1:${state.host.port}`;

    return encodeInviteCode({
      v: 1,
      relayUrl: urlToShare,
      selfId: state.config.peerId,
      selfName: state.config.peerName,
      selfDeviceId: state.config.peerDeviceId,
      authToken: state.host.peerToken,
      peerId: state.config.selfId,
      peerName: state.config.selfName,
      peerDeviceId: state.config.selfDeviceId,
      tlsFingerprint: relayStatus?.tlsFingerprint ?? state.host.tlsFingerprint,
    });
  }

  async function handleCopyInvite(state: PersistedAppState) {
    const code = buildCurrentInviteCode(state);
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      showToast('Codice invito copiato! Mandalo al tuo amico.');
    } catch {
      setShowSettingsModal(true);
    }
  }

  async function handleCreateAndHost(e: React.FormEvent) {
    e.preventDefault();
    if (!desktopBridge) return;
    setBusyAction(true);
    setErrorBanner(null);

    try {
      const portNum = Math.max(1024, Math.min(65535, Number(hostPort) || 8787));
      const generated = await desktopBridge.generateChannel({
        selfName: hostSelfName,
        peerName: hostPeerName,
        port: portNum,
        publicUrl: hostPublicUrl.trim() || undefined,
        enableTls: hostEnableTls,
      });

      const accounts =
        hostSelfUser.trim() &&
        hostSelfPass.length >= 6 &&
        hostPeerUser.trim() &&
        hostPeerPass.length >= 6
          ? {
              selfUsername: hostSelfUser.trim(),
              selfPassword: hostSelfPass,
              peerUsername: hostPeerUser.trim(),
              peerPassword: hostPeerPass,
            }
          : undefined;

      const relaySt = await desktopBridge.startEmbeddedRelay({
        port: portNum,
        selfId: generated.hostConfig.selfId,
        selfName: generated.hostConfig.selfName,
        selfToken: generated.hostConfig.authToken,
        peerId: generated.hostConfig.peerId,
        peerName: generated.hostConfig.peerName,
        peerToken: generated.peerToken,
        enableTls: hostEnableTls,
        accounts,
      });
      setRelayStatus(relaySt);

      let finalConfig: ClosedPairConfig = {
        ...generated.hostConfig,
        tlsFingerprint: relaySt.tlsFingerprint,
      };
      let accountMeta = undefined;

      if (accounts) {
        const localUrl = `${relaySt.protocol}://127.0.0.1:${relaySt.port}`;
        const loginRes = await desktopBridge.accountLogin({
          relayUrl: localUrl,
          username: accounts.selfUsername,
          password: accounts.selfPassword,
          deviceName: 'PC Host',
          tlsFingerprint: relaySt.tlsFingerprint,
        });
        finalConfig = loginRes.config;
        accountMeta = loginRes.account;
      }

      const hostSettings: RelayHostSettings = {
        enabled: true,
        port: portNum,
        peerToken: generated.peerToken,
        customPublicUrl: hostPublicUrl.trim() || undefined,
        enableTls: hostEnableTls,
        tlsFingerprint: relaySt.tlsFingerprint,
        accounts,
      };

      const nextState: PersistedAppState = {
        config: finalConfig,
        host: hostSettings,
        account: accountMeta,
        messages: [],
        verifiedSafetyNumber: null,
      };

      await persistState(nextState);
      await connectSession(nextState);

      const invite = buildCurrentInviteCode(nextState);
      if (invite) {
        try {
          await navigator.clipboard.writeText(invite);
          showToast('Server avviato! Codice invito copiato negli appunti.');
        } catch {
          setShowSettingsModal(true);
        }
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(false);
    }
  }

  async function handleAccountLogin(e: React.FormEvent) {
    e.preventDefault();
    if (!desktopBridge) return;
    setBusyAction(true);
    setErrorBanner(null);

    try {
      const res = await desktopBridge.accountLogin({
        relayUrl: loginUrl.trim(),
        username: loginUser.trim(),
        password: loginPass,
        deviceName: loginDeviceName.trim() || 'Dispositivo',
        tlsFingerprint: loginTlsFingerprint.trim() || undefined,
      });

      const nextState: PersistedAppState = {
        config: res.config,
        account: res.account,
        messages: res.restoredMessages,
        verifiedSafetyNumber: null,
      };
      await persistState(nextState);
      await connectSession(nextState);
      if (res.restoredMessages.length > 0) {
        showToast(
          `Accesso riuscito! Ripristinati ${res.restoredMessages.length} messaggi cifrati.`
        );
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(false);
    }
  }

  async function handleJoinByInvite(e: React.FormEvent) {
    e.preventDefault();
    setBusyAction(true);
    setErrorBanner(null);

    try {
      const payload = decodeInviteCode(inviteInput);
      const nextState: PersistedAppState = {
        config: {
          relayUrl: payload.relayUrl,
          selfId: payload.selfId,
          selfName: payload.selfName,
          selfDeviceId: payload.selfDeviceId,
          authToken: payload.authToken,
          peerId: payload.peerId,
          peerName: payload.peerName,
          peerDeviceId: payload.peerDeviceId,
          tlsFingerprint: payload.tlsFingerprint,
        },
        messages: [],
        verifiedSafetyNumber: null,
      };
      await persistState(nextState);
      await connectSession(nextState);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(false);
    }
  }

  async function handleStartLocalPreset(role: 'alice' | 'bob') {
    setBusyAction(true);
    setErrorBanner(null);

    try {
      const isAlice = role === 'alice';
      const nextState: PersistedAppState = {
        config: {
          relayUrl: DEV_PAIR_DEFAULTS.defaultRelayUrl,
          selfId: isAlice ? DEV_PAIR_DEFAULTS.aliceId : DEV_PAIR_DEFAULTS.bobId,
          selfName: isAlice
            ? DEV_PAIR_DEFAULTS.aliceName
            : DEV_PAIR_DEFAULTS.bobName,
          selfDeviceId: DEV_PAIR_DEFAULTS.defaultDeviceId,
          authToken: isAlice
            ? DEV_PAIR_DEFAULTS.aliceToken
            : DEV_PAIR_DEFAULTS.bobToken,
          peerId: isAlice ? DEV_PAIR_DEFAULTS.bobId : DEV_PAIR_DEFAULTS.aliceId,
          peerName: isAlice
            ? DEV_PAIR_DEFAULTS.bobName
            : DEV_PAIR_DEFAULTS.aliceName,
          peerDeviceId: DEV_PAIR_DEFAULTS.defaultDeviceId,
        },
        host: isAlice
          ? {
              enabled: true,
              port: 8787,
              peerToken: DEV_PAIR_DEFAULTS.bobToken,
            }
          : undefined,
        messages: [],
        verifiedSafetyNumber: null,
      };
      await persistState(nextState);
      await connectSession(nextState);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(false);
    }
  }

  async function handlePickAttachment() {
    if (!desktopBridge) return;
    setErrorBanner(null);
    try {
      const picked = await desktopBridge.pickAttachmentFile();
      if (picked) {
        setPendingFile(picked);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleSend() {
    const current = stateRef.current;
    const text = draft.trim();
    const fileToSend = pendingFile;

    if (
      !current ||
      (!text && !fileToSend) ||
      !wsRef.current ||
      wsRef.current.readyState !== WebSocket.OPEN
    ) {
      return;
    }

    const textBytes = new TextEncoder().encode(text).length;
    if (textBytes > MAX_PLAINTEXT_BYTES - 2048) {
      setErrorBanner('Il testo supera il limite massimo di 2 MB.');
      return;
    }

    setErrorBanner(null);
    const msgId = crypto.randomUUID();
    const attId = fileToSend ? crypto.randomUUID() : undefined;
    const timestamp = Date.now();

    const optimisticAttachment: AttachmentState | undefined =
      fileToSend && attId
        ? {
            id: attId,
            fileName: fileToSend.fileName,
            mimeType: fileToSend.mimeType,
            kind: fileToSend.kind,
            sizeBytes: fileToSend.sizeBytes,
            encryptedSizeBytes: fileToSend.sizeBytes,
            keyBase64: '',
            nonceBase64: '',
            ciphertextSha256: '',
            transferState: 'uploading',
            progress: 0,
          }
        : undefined;

    const optimisticMsg: ChatMessage = {
      id: msgId,
      sender: current.config.selfId,
      text,
      timestamp,
      direction: 'out',
      pqProtected: true,
      status: 'sending',
      attachment: optimisticAttachment,
    };

    setDraft('');
    setPendingFile(null);

    await persistState({
      ...current,
      messages: [...current.messages, optimisticMsg],
    });

    try {
      const cfg = current.config;
      let uploadedPointer: AttachmentPointer | undefined;

      if (fileToSend && attId && desktopBridge) {
        uploadedPointer = await desktopBridge.uploadAttachment({
          filePath: fileToSend.filePath,
          relayUrl: cfg.relayUrl,
          authToken: cfg.authToken,
          attachmentId: attId,
          tlsFingerprint: cfg.tlsFingerprint,
        });
      }

      const bridge = getCryptoBridge();
      const baseUrl = cfg.relayUrl.replace(/\/+$/, '');

      // Discover all active devices for the friend + our own other devices (self-sync)
      let peerTargets: AccountDeviceInfo[] = [];
      let selfSyncTargets: AccountDeviceInfo[] = [];

      const devRes = await fetch(`${baseUrl}/api/devices`, {
        headers: { Authorization: `Bearer ${cfg.authToken}` },
      });
      if (devRes.ok) {
        const devData = (await devRes.json()) as DevicesListResponse;
        setDevicesInfo(devData);
        peerTargets = devData.peerDevices.filter((d) => Boolean(d.bundle));
        selfSyncTargets = devData.selfDevices.filter(
          (d) => d.deviceId !== cfg.selfDeviceId && Boolean(d.bundle)
        );
      }

      if (peerTargets.length === 0) {
        const bundleRes = await fetch(`${baseUrl}/api/bundle/${cfg.peerId}`, {
          headers: { Authorization: `Bearer ${cfg.authToken}` },
        });
        if (!bundleRes.ok) {
          const body = (await bundleRes.json().catch(() => ({}))) as {
            error?: string;
          };
          throw new Error(
            body.error ??
              `${cfg.peerName} non si è ancora connesso almeno una volta per pubblicare le sue chiavi.`
          );
        }
        const peerBundle = (await bundleRes.json()) as PreKeyBundleDTO;
        peerTargets = [
          {
            peerId: cfg.peerId,
            deviceId: cfg.peerDeviceId,
            deviceName: cfg.peerName,
            bundle: peerBundle,
            online: peerOnline,
            lastSeen: Date.now(),
          },
        ];
      }

      const sendToDevice = async (
        target: AccountDeviceInfo,
        envelopeId: string,
        wireBody: string
      ) => {
        const hasSess = await bridge.hasSession(target.peerId, target.deviceId);
        if (!hasSess) {
          if (!target.bundle) {
            throw new Error(
              `Bundle mancante per ${target.deviceName} (#${target.deviceId})`
            );
          }
          await bridge.establishSession(
            target.peerId,
            target.deviceId,
            target.bundle
          );
          if (target.peerId === cfg.peerId) {
            await refreshSafetyNumber(cfg);
          }
        }

        const encrypted = await bridge.encryptMessage(
          target.peerId,
          target.deviceId,
          wireBody
        );

        const envelope: EncryptedEnvelope = {
          id: envelopeId,
          from: cfg.selfId,
          fromDeviceId: cfg.selfDeviceId,
          to: target.peerId,
          toDeviceId: target.deviceId,
          messageType: encrypted.messageType,
          bodyBase64: encrypted.bodyBase64,
          timestamp,
        };

        const payload: WsClientEvent = { type: 'send', envelope };
        wsRef.current?.send(JSON.stringify(payload));
      };

      const peerWireBody = encodeWireMessage(text, uploadedPointer);
      for (let i = 0; i < peerTargets.length; i++) {
        const target = peerTargets[i];
        const envId = i === 0 ? msgId : `${msgId}:d:${target.deviceId}`;
        await sendToDevice(target, envId, peerWireBody);
      }

      if (selfSyncTargets.length > 0) {
        const syncWireBody = encodeWireMessage(
          text,
          uploadedPointer,
          'out',
          msgId
        );
        for (const ownDev of selfSyncTargets) {
          await sendToDevice(
            ownDev,
            `${msgId}:sync:${ownDev.deviceId}`,
            syncWireBody
          );
        }
      }

      const latest = stateRef.current;
      if (latest) {
        const finalizedMsgs = latest.messages.map((m) => {
          if (m.id !== msgId) return m;
          return {
            ...m,
            attachment: uploadedPointer
              ? {
                  ...uploadedPointer,
                  transferState: 'downloaded' as const,
                  progress: 100,
                }
              : undefined,
          };
        });
        await persistState({ ...latest, messages: finalizedMsgs });
        scheduleVaultSync();
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      setErrorBanner(errMsg);
      const latest = stateRef.current;
      if (latest) {
        const failedMsgs = latest.messages.map((m) =>
          m.id === msgId
            ? {
                ...m,
                status: 'failed' as const,
                attachment: m.attachment
                  ? {
                      ...m.attachment,
                      transferState: 'error' as const,
                      errorMessage: errMsg,
                    }
                  : undefined,
              }
            : m
        );
        await persistState({ ...latest, messages: failedMsgs });
      }
    }
  }

  async function handleSaveAttachment(attId: string) {
    if (!desktopBridge) return;
    try {
      const res = await desktopBridge.saveAttachmentAs(attId);
      if (res.saved) {
        showToast('File decifrato salvato sul computer.');
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleToggleRelay() {
    if (!desktopBridge || !appState?.host) return;
    if (relayStatus?.running) {
      await desktopBridge.stopEmbeddedRelay();
      await refreshRelayStatus();
      showToast('Relay integrato messo in pausa.');
    } else {
      const st = await desktopBridge.startEmbeddedRelay({
        port: appState.host.port,
        selfId: appState.config.selfId,
        selfName: appState.config.selfName,
        selfToken: appState.config.authToken,
        peerId: appState.config.peerId,
        peerName: appState.config.peerName,
        peerToken: appState.host.peerToken,
        enableTls: appState.host.enableTls,
        accounts: appState.host.accounts,
      });
      setRelayStatus(st);
      void connectSession(appState);
    }
  }

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!appState) return;

    let nextRelayUrl = editRelayUrl.trim() || appState.config.relayUrl;
    let nextHost = appState.host;

    if (appState.host?.enabled) {
      const parsedPort = Math.max(
        1024,
        Math.min(65535, Number(editHostPort) || appState.host.port)
      );
      nextHost = { ...appState.host, port: parsedPort };
      try {
        const u = new URL(nextRelayUrl);
        if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') {
          u.port = String(parsedPort);
          nextRelayUrl = u.toString().replace(/\/+$/, '');
        }
      } catch {
        // Keep user-entered URL if non-standard
      }
    }

    const updated: PersistedAppState = {
      ...appState,
      host: nextHost,
      config: {
        ...appState.config,
        relayUrl: nextRelayUrl,
        selfName: editSelfName.trim() || appState.config.selfName,
        peerName: editPeerName.trim() || appState.config.peerName,
      },
    };
    await persistState(updated);
    setShowSettingsModal(false);
    showToast('Impostazioni salvate.');
    void connectSession(updated);
  }

  async function handleResetApp() {
    connectEpochRef.current++;
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    intentionalCloseRef.current = true;
    closeCurrentSocket('reset');
    reconnectAttemptRef.current = 0;
    if (desktopBridge) {
      await desktopBridge.stopEmbeddedRelay();
      await desktopBridge.clearAppState();
    } else {
      localStorage.removeItem(LOCAL_STORAGE_KEY);
    }
    setAppState(null);
    setVaultStats(null);
    setConnected(false);
    setPeerOnline(false);
    setSafetyNumber(null);
    setConfirmReset(false);
    setShowSettingsModal(false);
  }

  function updateNotifPrefs(next: NotificationPrefs) {
    setNotifPrefs(next);
    saveNotificationPrefs(next);
    if (next.enabled) {
      void initNotifications();
    }
  }

  const handleCheckUpdates = useCallback(
    async (silent = false) => {
      if (!desktopBridge) return;
      if (!silent) {
        setCheckingUpdate(true);
        setUpdateNotice(null);
      }
      try {
        const res = await desktopBridge.checkForUpdates({
          githubToken: githubToken.trim() || undefined,
        });
        setUpdateInfo(res);
        if (res.available) {
          const updateKey =
            res.latestVersion ?? String(res.commitsBehind ?? 'new');
          if (!silent || promptedUpdateRef.current !== updateKey) {
            promptedUpdateRef.current = updateKey;
            setShowUpdateModal(true);
            if (silent && desktopBridge) {
              void desktopBridge.showNotification({
                title: "Aggiornamento Ferb's Signal disponibile",
                body: `È uscita la nuova versione ${res.latestVersion ?? ''}! Clicca per aggiornare subito.`,
                tag: 'update-available',
              });
            }
          }
        }
        if (!silent) {
          if (res.available) {
            setUpdateNotice(
              `Nuova versione disponibile: ${res.latestVersion ?? 'aggiornamento pronto'}!`
            );
          } else if (res.error) {
            setUpdateNotice(res.error);
          } else {
            setUpdateNotice(`Ferb's Signal è già aggiornato (v${res.currentVersion}).`);
          }
        }
      } catch (err) {
        if (!silent) {
          setUpdateNotice(
            err instanceof Error ? err.message : 'Errore controllo aggiornamenti'
          );
        }
      } finally {
        if (!silent) {
          setCheckingUpdate(false);
        }
      }
    },
    [desktopBridge, githubToken]
  );

  async function handleInstallUpdate() {
    if (!desktopBridge) return;
    setInstallingUpdate(true);
    setUpdateNotice('Download e installazione aggiornamento in corso...');
    try {
      const res = await desktopBridge.installUpdate({
        downloadUrl: updateInfo?.downloadUrl,
        assetName: updateInfo?.assetName,
        githubToken: githubToken.trim() || undefined,
      });
      setUpdateNotice(res.message);
      showToast(res.message);
      if (res.ok && !res.restarting) {
        setUpdateInfo((prev) => (prev ? { ...prev, available: false } : prev));
        setShowUpdateModal(false);
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Errore installazione aggiornamento';
      setUpdateNotice(msg);
      showToast(msg);
    } finally {
      setInstallingUpdate(false);
    }
  }

  useEffect(() => {
    if (!desktopBridge) return;
    void desktopBridge
      .getAppVersion()
      .then((v) => setAppVersion(v))
      .catch(() => {});
    void desktopBridge
      .getAutoStart()
      .then((en) => setAutoStartEnabled(en))
      .catch(() => {});
    const timer = window.setTimeout(() => {
      void handleCheckUpdates(true);
    }, 3500);
    const interval = window.setInterval(
      () => {
        void handleCheckUpdates(true);
      },
      30 * 60 * 1000
    );
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(interval);
    };
  }, [desktopBridge, handleCheckUpdates]);

  function openSettings() {
    if (!appState) return;
    setEditRelayUrl(appState.config.relayUrl);
    setEditHostPort(String(appState.host?.port ?? 8787));
    setEditSelfName(appState.config.selfName);
    setEditPeerName(appState.config.peerName);
    setBackupPassphrase('');
    setBackupNotice(null);
    setConfirmReset(false);
    void refreshRelayStatus();
    void refreshVaultStats();
    setShowSettingsModal(true);
  }

  async function handleExportBackup() {
    if (!desktopBridge) return;
    setErrorBanner(null);
    setBackupNotice(null);
    try {
      const res = await desktopBridge.exportPortableBackup({
        passphrase: backupPassphrase,
        includeAttachments: includeAttachmentsInBackup,
      });
      if (res.exported) {
        setBackupPassphrase('');
        setBackupNotice(
          `Backup salvato (${res.embeddedAttachments} file inclusi): ${res.filePath}`
        );
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleImportBackup(e?: React.FormEvent) {
    e?.preventDefault();
    if (!desktopBridge) return;
    setBusyAction(true);
    setErrorBanner(null);
    setBackupNotice(null);
    try {
      const res = await desktopBridge.importPortableBackup({
        passphrase: backupPassphrase,
      });
      if (res.imported && res.state) {
        setBackupPassphrase('');
        setAppState(res.state);
        stateRef.current = res.state;
        setShowSettingsModal(false);
        await refreshVaultStats();
        showToast('Backup ripristinato con successo!');
        void connectSession(res.state);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(false);
    }
  }

  if (booting) {
    return (
      <div className="boot-screen">
        <div className="shield-pulse">
          <FerbLogoIcon size={54} />
        </div>
        <p>Avvio Ferb&apos;s Signal — motore Signal PQXDH e Vault SQLite...</p>
      </div>
    );
  }

  // ONBOARDING VIEW
  if (!appState) {
    return (
      <div className="onboarding-page">
        <div className="onboarding-card">
          <div className="brand-header">
            <div className="brand-icon">
              <FerbLogoIcon size={48} />
            </div>
            <div>
              <h1>Ferb&apos;s Signal</h1>
              <p>
                Chat privata chiusa tra 2 persone · Crittografia Signal
                Post-Quantistica (<strong>PQXDH + SPQR</strong>)
              </p>
            </div>
          </div>

          {updateInfo?.available && (
          <div className="update-banner" role="alert">
            <div className="update-banner-left">
              <span className="update-pill-badge">NUOVO</span>
              <div className="update-banner-text">
                <strong>
                  Aggiornamento disponibile ({updateInfo.latestVersion})
                </strong>
                <span>
                  {updateInfo.mode === 'git'
                    ? 'Clicca "Aggiorna ora" per scaricare le novità e riavviare subito.'
                    : 'Clicca "Aggiorna ora" per scaricare e installare la nuova versione.'}
                </span>
              </div>
            </div>
            <button
              type="button"
              className="update-cta-btn"
              disabled={installingUpdate}
              onClick={() => void handleInstallUpdate()}
            >
              {installingUpdate ? 'Aggiornamento...' : 'Aggiorna ora'}
            </button>
          </div>
        )}
        {errorBanner && <div className="alert-error">{errorBanner}</div>}

          <div className="tab-bar">
            {desktopBridge && (
              <button
                type="button"
                className={`tab-btn ${tab === 'host' ? 'active' : ''}`}
                onClick={() => setTab('host')}
              >
                Ospita Server (PC)
              </button>
            )}
            {desktopBridge && (
              <button
                type="button"
                className={`tab-btn ${tab === 'login' ? 'active' : ''}`}
                onClick={() => setTab('login')}
              >
                Accedi con Account
              </button>
            )}
            <button
              type="button"
              className={`tab-btn ${tab === 'join' ? 'active' : ''}`}
              onClick={() => setTab('join')}
            >
              Codice Invito
            </button>
            <button
              type="button"
              className={`tab-btn ${tab === 'local' ? 'active' : ''}`}
              onClick={() => setTab('local')}
            >
              Test Locale
            </button>
            {desktopBridge && (
              <button
                type="button"
                className={`tab-btn ${tab === 'restore' ? 'active' : ''}`}
                onClick={() => setTab('restore')}
              >
                Backup
              </button>
            )}
          </div>

          {tab === 'host' && desktopBridge && (
            <form className="tab-body" onSubmit={handleCreateAndHost}>
              <p className="hint-text">
                Avvia il server privato direttamente sul tuo PC (con{' '}
                <strong>Account + HTTPS/TLS</strong> per Port Forwarding diretto
                senza servizi esterni).
              </p>

              <div className="field-row">
                <label>
                  Il tuo nome
                  <input
                    required
                    value={hostSelfName}
                    onChange={(e) => setHostSelfName(e.target.value)}
                    placeholder="Es. Alice"
                  />
                </label>
                <label>
                  Nome contatto
                  <input
                    required
                    value={hostPeerName}
                    onChange={(e) => setHostPeerName(e.target.value)}
                    placeholder="Es. Bob"
                  />
                </label>
              </div>

              <div className="field-row">
                <label>
                  Tuo username
                  <input
                    required
                    value={hostSelfUser}
                    onChange={(e) => setHostSelfUser(e.target.value)}
                    placeholder="alice"
                  />
                </label>
                <label>
                  Tua password (min 6 caratteri)
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={hostSelfPass}
                    onChange={(e) => setHostSelfPass(e.target.value)}
                    placeholder="Password del tuo account"
                  />
                </label>
              </div>

              <div className="field-row">
                <label>
                  Username amico
                  <input
                    required
                    value={hostPeerUser}
                    onChange={(e) => setHostPeerUser(e.target.value)}
                    placeholder="bob"
                  />
                </label>
                <label>
                  Password amico (min 6 caratteri)
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={hostPeerPass}
                    onChange={(e) => setHostPeerPass(e.target.value)}
                    placeholder="Password per amico"
                  />
                </label>
              </div>

              <div className="field-row">
                <label>
                  Porta TCP (Router Port Forwarding)
                  <input
                    type="number"
                    min={1024}
                    max={65535}
                    value={hostPort}
                    onChange={(e) => setHostPort(e.target.value)}
                  />
                </label>
                <label>
                  Tuo IP Pubblico o dominio (opzionale)
                  <input
                    value={hostPublicUrl}
                    onChange={(e) => setHostPublicUrl(e.target.value)}
                    placeholder="Es. https://93.x.x.x:8787"
                  />
                </label>
              </div>

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={hostEnableTls}
                  onChange={(e) => setHostEnableTls(e.target.checked)}
                />
                <span>
                  Attiva HTTPS/WSS integrato con Certificate Pinning SHA-256
                  (consigliato per Port Forwarding)
                </span>
              </label>

              <button
                type="submit"
                className="btn-primary large"
                disabled={busyAction}
              >
                {busyAction ? 'Avvio server...' : 'Avvia Server & Accedi'}
              </button>
            </form>
          )}

          {tab === 'login' && desktopBridge && (
            <form className="tab-body" onSubmit={handleAccountLogin}>
              <p className="hint-text">
                Accedi da un altro PC, da un secondo dispositivo o come amico
                usando <strong>URL Server + Username + Password</strong> (la
                cronologia cifrata si sincronizza automaticamente).
              </p>
              <div className="field-row">
                <label>
                  URL Server
                  <input
                    required
                    value={loginUrl}
                    onChange={(e) => setLoginUrl(e.target.value)}
                    placeholder="https://93.x.x.x:8787"
                  />
                </label>
                <label>
                  Nome dispositivo
                  <input
                    required
                    value={loginDeviceName}
                    onChange={(e) => setLoginDeviceName(e.target.value)}
                    placeholder="Es. PC Casa / MacBook"
                  />
                </label>
              </div>
              <div className="field-row">
                <label>
                  Username
                  <input
                    required
                    value={loginUser}
                    onChange={(e) => setLoginUser(e.target.value)}
                    placeholder="alice o bob"
                  />
                </label>
                <label>
                  Password
                  <input
                    type="password"
                    required
                    value={loginPass}
                    onChange={(e) => setLoginPass(e.target.value)}
                    placeholder="La tua password"
                  />
                </label>
              </div>
              <label>
                Impronta TLS SHA-256 (richiesta per HTTPS diretto senza dominio)
                <input
                  value={loginTlsFingerprint}
                  onChange={(e) => setLoginTlsFingerprint(e.target.value)}
                  placeholder="AA:BB:CC:... (copiata dal PC server)"
                />
              </label>
              <button
                type="submit"
                className="btn-primary large"
                disabled={busyAction}
              >
                {busyAction ? 'Accesso in corso...' : 'Accedi e Sincronizza'}
              </button>
            </form>
          )}

          {tab === 'join' && (
            <form className="tab-body" onSubmit={handleJoinByInvite}>
              <p className="hint-text">
                Incolla il codice invito (inizia con <code>ASIG1:</code>) che
                ti ha inviato il tuo amico.
              </p>
              <label>
                Codice Invito
                <textarea
                  required
                  rows={4}
                  value={inviteInput}
                  onChange={(e) => setInviteInput(e.target.value)}
                  placeholder="ASIG1:eyJ2IjoxLC..."
                />
              </label>
              <button
                type="submit"
                className="btn-primary large"
                disabled={busyAction || !inviteInput.trim()}
              >
                {busyAction ? 'Connessione...' : 'Connetti al Canale'}
              </button>
            </form>
          )}

          {tab === 'local' && (
            <div className="tab-body">
              <p className="hint-text">
                Ideale per provare subito sullo stesso PC con due finestre
                affiancate (senza terminale).
              </p>
              <div className="preset-cards">
                <button
                  type="button"
                  className={`preset-card ${presetHint === 'alice' ? 'recommended' : ''}`}
                  disabled={busyAction}
                  onClick={() => handleStartLocalPreset('alice')}
                >
                  <span className="preset-title">
                    1. Avvia come Alice{' '}
                    {presetHint === 'alice' ? '(Questa finestra)' : ''}
                  </span>
                  <span className="preset-desc">
                    Avvia automaticamente il relay locale sulla porta 8787 e si
                    connette.
                  </span>
                </button>
                <button
                  type="button"
                  className={`preset-card ${presetHint === 'bob' ? 'recommended' : ''}`}
                  disabled={busyAction}
                  onClick={() => handleStartLocalPreset('bob')}
                >
                  <span className="preset-title">
                    2. Avvia come Bob{' '}
                    {presetHint === 'bob' ? '(Questa finestra)' : ''}
                  </span>
                  <span className="preset-desc">
                    Si collega al relay locale su 127.0.0.1:8787.
                  </span>
                </button>
              </div>
            </div>
          )}

          {tab === 'restore' && desktopBridge && (
            <form className="tab-body" onSubmit={(e) => void handleImportBackup(e)}>
              <p className="hint-text">
                Hai già usato l’app su un altro computer? Seleziona il tuo file{' '}
                <code>.asigbackup</code> per trasferire chiavi Signal, chat e
                file su questo dispositivo.
              </p>
              <label>
                Password del backup (min 8 caratteri)
                <input
                  type="password"
                  required
                  minLength={8}
                  value={backupPassphrase}
                  onChange={(e) => setBackupPassphrase(e.target.value)}
                  placeholder="Inserisci la password scelta in esportazione"
                />
              </label>
              <button
                type="submit"
                className="btn-primary large"
                disabled={busyAction || backupPassphrase.length < 8}
              >
                {busyAction
                  ? 'Ripristino in corso...'
                  : 'Scegli file .asigbackup e Ripristina'}
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  // MAIN MESSENGER VIEW
  const { config, messages, host, verifiedSafetyNumber } = appState;
  const lastMsg = messages[messages.length - 1];
  const isVerified = Boolean(
    safetyNumber && verifiedSafetyNumber && verifiedSafetyNumber === safetyNumber
  );
  const currentInviteCode = buildCurrentInviteCode(appState);
  const draftBytes = new TextEncoder().encode(draft).length;

  return (
    <div className="messenger-layout">
      {/* SIDEBAR */}
      <aside className="sidebar">
        <div className="sidebar-brand">
          <FerbLogoIcon size={28} />
          <span className="sidebar-brand-title">Ferb&apos;s Signal</span>
          <span className="version-chip">v{appVersion}</span>
        </div>

        <div className="self-header">
          <div className="avatar self">{getInitials(config.selfName)}</div>
          <div className="self-meta">
            <div className="self-name">{config.selfName}</div>
            <div className="conn-pill">
              <span
                className={`status-dot ${connected ? 'ok' : connecting ? 'warn' : 'off'}`}
              />
              <span>{statusLabel}</span>
            </div>
          </div>
        </div>

        <div className="sidebar-section">
          <div className="section-label">Chat Chiusa</div>
          <div className="contact-card active">
            <div className="avatar peer">
              {getInitials(config.peerName)}
              <span className={`presence-ring ${peerOnline ? 'online' : ''}`} />
            </div>
            <div className="contact-info">
              <div className="contact-top">
                <span className="contact-name">{config.peerName}</span>
                {lastMsg && (
                  <span className="contact-time">
                    {new Date(lastMsg.timestamp).toLocaleTimeString('it-IT', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                )}
              </div>
              <div className="contact-preview">
                {lastMsg
                  ? lastMsg.attachment
                    ? `📎 ${lastMsg.attachment.fileName}${lastMsg.text ? ` · ${lastMsg.text}` : ''}`
                    : lastMsg.text
                  : 'Canale pronto · Scrivi un messaggio'}
              </div>
            </div>
          </div>
        </div>

        <div className="sidebar-section">
          <div className="section-label">Sicurezza &amp; Database</div>
          <button
            type="button"
            className="info-card clickable"
            onClick={async () => {
              await refreshSafetyNumber(config);
              setShowSafetyModal(true);
            }}
          >
            <div className="info-card-row">
              <span className="pq-badge">PQXDH + SPQR</span>
              <span className={`verify-pill ${isVerified ? 'verified' : 'pending'}`}>
                {isVerified ? 'Verificato' : 'Da verificare'}
              </span>
            </div>
            <div className="info-card-sub">
              Clicca per confrontare il Numero di Sicurezza a 60 cifre
            </div>
          </button>

          {vaultStats && (
            <div className="vault-pill">
              <LockMiniIcon />
              <span>
                SQLite cifrato AES-256-GCM · {vaultStats.messageCount} msg ·{' '}
                {vaultStats.attachmentCount} file
              </span>
            </div>
          )}

          {devicesInfo && (
            <div className="vault-pill">
              <span>
                Dispositivi: Tu ({devicesInfo.selfDevices.length}) ·{' '}
                {config.peerName} ({devicesInfo.peerDevices.length})
              </span>
            </div>
          )}

          {config.tlsFingerprint && (
            <div className="vault-pill">
              <span>HTTPS TLS Pinning SHA-256 attivo</span>
            </div>
          )}
        </div>

        {host?.enabled && desktopBridge && (
          <div className="sidebar-section">
            <div className="section-label">Server &amp; Port Forwarding</div>
            <div className="info-card">
              <div className="info-card-row">
                <span className="relay-state">
                  <span
                    className={`status-dot ${relayStatus?.running ? 'ok' : 'off'}`}
                  />
                  {relayStatus?.running
                    ? `${relayStatus.protocol.toUpperCase()} (porta ${relayStatus.port})`
                    : 'In pausa'}
                </span>
                <button
                  type="button"
                  className="mini-btn"
                  onClick={handleToggleRelay}
                >
                  {relayStatus?.running ? 'Ferma' : 'Avvia'}
                </button>
              </div>
              {relayStatus && relayStatus.addresses.length > 0 && (
                <select
                  className="addr-select"
                  value={selectedInviteUrl}
                  onChange={(e) => setSelectedInviteUrl(e.target.value)}
                >
                  {relayStatus.addresses.map((addr) => (
                    <option key={addr} value={addr}>
                      {formatAddressLabel(addr)}
                    </option>
                  ))}
                </select>
              )}
              {relayStatus?.tlsFingerprint && (
                <button
                  type="button"
                  className="btn-secondary full"
                  onClick={async () => {
                    await navigator.clipboard.writeText(
                      relayStatus.tlsFingerprint!
                    );
                    showToast('Impronta TLS SHA-256 copiata!');
                  }}
                >
                  Copia Impronta TLS (SHA-256)
                </button>
              )}
              <button
                type="button"
                className="btn-secondary full"
                onClick={() => handleCopyInvite(appState)}
              >
                Copia Codice Invito per {config.peerName}
              </button>
            </div>
          </div>
        )}

        <div className="sidebar-footer">
          <button type="button" className="btn-secondary" onClick={openSettings}>
            Invito / Opzioni
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => void connectSession(appState)}
          >
            Riconnetti
          </button>
        </div>
      </aside>

      {/* CHAT CANVAS */}
      <section className="chat-pane">
        <header className="chat-header">
          <div className="chat-peer">
            <div className="avatar peer small">
              {getInitials(config.peerName)}
            </div>
            <div>
              <h2>{config.peerName}</h2>
              <div className="chat-subtitle">
                {peerOnline
                  ? 'Online · Cifrato end-to-end (PQXDH + SPQR)'
                  : 'Offline · I messaggi restano in coda cifrata'}
              </div>
            </div>
          </div>
          <div className="chat-actions">
            <button
              type="button"
              className={`btn-secondary icon-toggle-btn ${notifPrefs.enabled ? 'active' : 'muted'}`}
              title={
                notifPrefs.enabled
                  ? 'Notifiche attive (clicca per silenziare)'
                  : 'Notifiche silenziate (clicca per attivare)'
              }
              onClick={() => {
                const nextEnabled = !notifPrefs.enabled;
                updateNotifPrefs({ ...notifPrefs, enabled: nextEnabled });
                showToast(
                  nextEnabled
                    ? 'Notifiche messaggi attivate!'
                    : 'Notifiche messaggi silenziate.'
                );
              }}
            >
              <BellIcon muted={!notifPrefs.enabled} />
            </button>
            {host?.enabled && (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => handleCopyInvite(appState)}
              >
                Copia Invito
              </button>
            )}
            <button
              type="button"
              className="btn-secondary"
              onClick={async () => {
                await refreshSafetyNumber(config);
                setShowSafetyModal(true);
              }}
            >
              Sicurezza
            </button>
          </div>
        </header>

        {!isSafeTransportUrl(config.relayUrl) && (
          <div className="alert-warn">
            Connessione su <code>http://</code> non cifrato fuori da
            Tailscale/localhost: i messaggi e i file restano cifrati E2EE da
            Signal, ma usa <code>https://</code> o Tailscale per proteggere
            anche il token di accesso e i metadati.
          </div>
        )}
        {updateInfo?.available && (
          <div className="update-banner" role="alert">
            <div className="update-banner-left">
              <span className="update-pill-badge">NUOVO</span>
              <div className="update-banner-text">
                <strong>
                  Aggiornamento disponibile ({updateInfo.latestVersion})
                </strong>
                <span>
                  {updateInfo.mode === 'git'
                    ? 'Clicca "Aggiorna ora" per scaricare le novità e riavviare subito.'
                    : 'Clicca "Aggiorna ora" per scaricare e installare la nuova versione.'}
                </span>
              </div>
            </div>
            <button
              type="button"
              className="update-cta-btn"
              disabled={installingUpdate}
              onClick={() => void handleInstallUpdate()}
            >
              {installingUpdate ? 'Aggiornamento...' : 'Aggiorna ora'}
            </button>
          </div>
        )}
        {errorBanner && <div className="alert-error">{errorBanner}</div>}
        {toast && <div className="toast-banner">{toast}</div>}

        <main className="messages-scroll">
          <div className="e2ee-notice">
            <ShieldIcon />
            <span>
              Conversazione privata protetta da <strong>libsignal</strong>{' '}
              (PQXDH Kyber-1024 + Ratchet). Messaggi fino a <strong>2 MB</strong>{' '}
              e file/immagini/video in streaming fino a <strong>1 GB</strong>,
              tutto salvato in <strong>SQLite cifrato</strong>.
            </span>
          </div>

          {messages.map((msg, idx) => {
            const prev = messages[idx - 1];
            const showDateSep =
              !prev ||
              new Date(prev.timestamp).toDateString() !==
                new Date(msg.timestamp).toDateString();

            const liveProg = msg.attachment
              ? progressMap[msg.attachment.id]
              : undefined;

            return (
              <div key={msg.id} className="msg-group">
                {showDateSep && (
                  <div className="date-pill">{formatDayLabel(msg.timestamp)}</div>
                )}
                <div className={`msg-row ${msg.direction}`}>
                  <div className={`bubble ${msg.direction}`}>
                    {msg.attachment && (
                      <AttachmentBubbleCard
                        attachment={msg.attachment}
                        progressEvt={liveProg}
                        onDownload={() =>
                          void handleDownloadAttachment(msg.id, msg.attachment!)
                        }
                        onSave={() => void handleSaveAttachment(msg.attachment!.id)}
                        onOpenImage={() =>
                          setLightboxImage({
                            id: msg.attachment!.id,
                            fileName: msg.attachment!.fileName,
                          })
                        }
                      />
                    )}
                    {msg.text && <div className="bubble-text">{msg.text}</div>}
                    <div className="bubble-meta">
                      <span>
                        {new Date(msg.timestamp).toLocaleTimeString('it-IT', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                      <span className="lock-tag">PQ</span>
                      {msg.direction === 'out' && (
                        <MessageStatusIcon status={msg.status ?? 'sent'} />
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
          <div ref={chatBottomRef} />
        </main>

        {/* COMPOSER AREA */}
        <footer className="composer-wrapper">
          {pendingFile && (
            <div className="pending-attachment-bar">
              <div className="pending-file-info">
                <span className="ext-badge">
                  {getFileExtensionBadge(pendingFile.fileName)}
                </span>
                <div className="pending-file-meta">
                  <strong>{pendingFile.fileName}</strong>
                  <span>{formatBytes(pendingFile.sizeBytes)} · Cifratura AES-256-GCM</span>
                </div>
              </div>
              <button
                type="button"
                className="mini-btn"
                onClick={() => setPendingFile(null)}
              >
                Rimuovi
              </button>
            </div>
          )}

          {draftBytes > 10 * 1024 && (
            <div className="size-counter">
              Dimensione testo: {formatBytes(draftBytes)} / 2.0 MB
            </div>
          )}

          <div className="composer-bar">
            {desktopBridge && (
              <button
                type="button"
                className="attach-btn"
                disabled={!connected}
                onClick={() => void handlePickAttachment()}
                title="Allega immagine, video o file (qualsiasi formato, max 1 GB)"
              >
                <PaperclipIcon />
              </button>
            )}
            <textarea
              rows={1}
              placeholder={
                connected
                  ? `Scrivi a ${config.peerName} (max 2 MB) o allega un file fino a 1 GB...`
                  : 'Connessione al relay in corso...'
              }
              value={draft}
              disabled={!connected}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
            />
            <button
              type="button"
              className="send-btn"
              disabled={!connected || (!draft.trim() && !pendingFile)}
              onClick={() => void handleSend()}
              title="Invia messaggio"
            >
              <SendIcon />
            </button>
          </div>
        </footer>
      </section>

      {/* IMAGE LIGHTBOX MODAL */}
      {lightboxImage && (
        <div
          className="modal-backdrop"
          onClick={() => setLightboxImage(null)}
        >
          <div className="lightbox-card" onClick={(e) => e.stopPropagation()}>
            <div className="lightbox-header">
              <span>{lightboxImage.fileName}</span>
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void handleSaveAttachment(lightboxImage.id)}
                >
                  Salva file
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => setLightboxImage(null)}
                >
                  Chiudi
                </button>
              </div>
            </div>
            <img
              src={`asig-media://attachment/${lightboxImage.id}`}
              alt={lightboxImage.fileName}
              className="lightbox-img"
            />
          </div>
        </div>
      )}

      {/* SAFETY NUMBER MODAL */}
      {showSafetyModal && (
        <div
          className="modal-backdrop"
          onClick={() => setShowSafetyModal(false)}
        >
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>Numero di Sicurezza ({config.peerName})</h3>
            <p className="modal-desc">
              Confronta queste 60 cifre con {config.peerName} (a voce o via
              videochiamata) per confermare che non ci siano intermediari.
            </p>
            {safetyNumber ? (
              <>
                <div className="fingerprint-grid">
                  {formatSafetyNumber(safetyNumber).map((block, i) => (
                    <span key={i}>{block}</span>
                  ))}
                </div>
                <div className="modal-actions">
                  <button
                    type="button"
                    className={isVerified ? 'btn-secondary' : 'btn-primary'}
                    onClick={async () => {
                      await persistState({
                        ...appState,
                        verifiedSafetyNumber: isVerified ? null : safetyNumber,
                      });
                      showToast(
                        isVerified
                          ? 'Verifica rimossa.'
                          : 'Numero di sicurezza segnato come verificato!'
                      );
                    }}
                  >
                    {isVerified
                      ? 'Rimuovi verifica'
                      : 'Segna come Verificato'}
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => setShowSafetyModal(false)}
                  >
                    Chiudi
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="muted">
                  Invia o ricevi almeno un messaggio per generare il numero di
                  sicurezza della sessione crittografica.
                </p>
                <div className="modal-actions">
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => setShowSafetyModal(false)}
                  >
                    Chiudi
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* SETTINGS & INVITE MODAL */}
      {showSettingsModal && (
        <div
          className="modal-backdrop"
          onClick={() => setShowSettingsModal(false)}
        >
          <div className="modal wide" onClick={(e) => e.stopPropagation()}>
            <h3>Invito e Impostazioni Canale</h3>

            {currentInviteCode && (
              <div className="invite-box">
                <div className="invite-header">
                  <strong>Codice Invito per {config.peerName}</strong>
                  <button
                    type="button"
                    className="mini-btn"
                    onClick={() => handleCopyInvite(appState)}
                  >
                    Copia Codice
                  </button>
                </div>
                {relayStatus && relayStatus.addresses.length > 0 && (
                  <select
                    className="addr-select"
                    value={selectedInviteUrl}
                    onChange={(e) => setSelectedInviteUrl(e.target.value)}
                  >
                    {relayStatus.addresses.map((addr) => (
                      <option key={addr} value={addr}>
                        {formatAddressLabel(addr)}
                      </option>
                    ))}
                  </select>
                )}
                <textarea readOnly rows={3} value={currentInviteCode} />
                <span className="hint-small">
                  Il Codice Invito non è la chiave dei messaggi: serve per far
                  trovare il relay e autenticare solo voi due. Le vere chiavi
                  PQXDH restano sempre dentro i vostri dispositivi.
                </span>
              </div>
            )}

            <div className="invite-box">
              <div className="invite-header">
                <strong>Notifiche (Windows &amp; macOS)</strong>
              </div>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={notifPrefs.enabled}
                  onChange={(e) =>
                    updateNotifPrefs({
                      ...notifPrefs,
                      enabled: e.target.checked,
                    })
                  }
                />
                <span>Abilita notifiche messaggi</span>
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={notifPrefs.showPreview}
                  disabled={!notifPrefs.enabled}
                  onChange={(e) =>
                    updateNotifPrefs({
                      ...notifPrefs,
                      showPreview: e.target.checked,
                    })
                  }
                />
                <span>Mostra anteprima del messaggio nella notifica</span>
              </label>
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={async () => {
                    await initNotifications();
                    const sent = await notifyIncomingMessage({
                      title: "Ferb's Signal",
                      body: 'Notifiche attive! I nuovi messaggi appariranno così.',
                      tag: 'test-notif',
                      desktopBridge,
                      force: true,
                    });
                    showToast(
                      sent
                        ? 'Notifica di prova inviata!'
                        : 'Permesso notifiche non concesso dal sistema.'
                    );
                  }}
                >
                  Invia notifica di prova
                </button>
              </div>
            </div>

            {desktopBridge && (
              <div className="invite-box">
                <div className="invite-header">
                  <strong>Avvio &amp; Background (Messaggi sempre attivi)</strong>
                </div>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={autoStartEnabled}
                    onChange={async (e) => {
                      const next = e.target.checked;
                      const applied = await desktopBridge.setAutoStart(next);
                      setAutoStartEnabled(applied);
                      showToast(
                        applied
                          ? "Avvio automatico in background attivato all'accensione del PC!"
                          : 'Avvio automatico disattivato.'
                      );
                    }}
                  />
                  <span>
                    Avvia automaticamente all&apos;accensione del PC (silenzioso
                    in background per server e notifiche)
                  </span>
                </label>
              </div>
            )}

            {desktopBridge && (
              <div className="invite-box">
                <div className="invite-header">
                  <strong>Aggiornamenti Automatici (Windows &amp; Mac)</strong>
                  <span className="hint-small">
                    v{updateInfo?.currentVersion ?? appVersion} ·{' '}
                    {updateInfo?.mode === 'git'
                      ? 'Git diretto'
                      : 'GitHub Releases'}
                  </span>
                </div>
                {updateInfo?.releaseNotes && (
                  <pre className="update-notes">{updateInfo.releaseNotes}</pre>
                )}
                {updateInfo?.mode !== 'git' && (
                  <label className="inline-label">
                    Token GitHub (opzionale, solo se la repo è Privata)
                    <input
                      type="password"
                      value={githubToken}
                      onChange={(e) => {
                        setGithubToken(e.target.value);
                        localStorage.setItem(
                          'ferbs-signal-gh-token-v1',
                          e.target.value
                        );
                      }}
                      placeholder="ghp_... (vuoto se repo pubblica o modalità Git)"
                    />
                  </label>
                )}
                <div className="modal-actions between">
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={checkingUpdate || installingUpdate}
                    onClick={() => void handleCheckUpdates(false)}
                  >
                    {checkingUpdate
                      ? 'Controllo...'
                      : 'Controlla aggiornamenti'}
                  </button>
                  {updateInfo?.available && (
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={installingUpdate}
                      onClick={() => void handleInstallUpdate()}
                    >
                      {installingUpdate
                        ? 'Installazione...'
                        : 'Scarica e Aggiorna'}
                    </button>
                  )}
                </div>
                {updateNotice && (
                  <span className="hint-small ok-text">{updateNotice}</span>
                )}
              </div>
            )}

            {desktopBridge && (
              <div className="invite-box">
                <div className="invite-header">
                  <strong>Database &amp; Backup Portabile (Windows &amp; macOS)</strong>
                  <button
                    type="button"
                    className="mini-btn"
                    onClick={() => void desktopBridge.openDataFolder()}
                  >
                    Apri Cartella Dati
                  </button>
                </div>
                {vaultStats && (
                  <code className="db-path-line">{vaultStats.dbPath}</code>
                )}
                <label className="inline-label">
                  Password backup (min 8 caratteri, per esportare/importare)
                  <input
                    type="password"
                    value={backupPassphrase}
                    onChange={(e) => setBackupPassphrase(e.target.value)}
                    placeholder="Scegli una password robusta..."
                  />
                </label>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={includeAttachmentsInBackup}
                    onChange={(e) =>
                      setIncludeAttachmentsInBackup(e.target.checked)
                    }
                  />
                  <span>Includi immagini e file salvati (fino a 50 MB cad.)</span>
                </label>
                <div className="modal-actions between">
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={backupPassphrase.length < 8}
                    onClick={() => void handleImportBackup()}
                  >
                    Importa Backup
                  </button>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={backupPassphrase.length < 8}
                    onClick={() => void handleExportBackup()}
                  >
                    Esporta Backup (.asigbackup)
                  </button>
                </div>
                {backupNotice && (
                  <span className="hint-small ok-text">{backupNotice}</span>
                )}
              </div>
            )}

            <form className="modal-form" onSubmit={handleSaveSettings}>
              <label>
                URL Relay
                <input
                  value={editRelayUrl}
                  onChange={(e) => setEditRelayUrl(e.target.value)}
                />
              </label>
              {appState.host?.enabled && (
                <label>
                  Porta Server Integrato (Port Forwarding)
                  <input
                    type="number"
                    min={1024}
                    max={65535}
                    value={editHostPort}
                    onChange={(e) => setEditHostPort(e.target.value)}
                  />
                </label>
              )}
              <div className="field-row">
                <label>
                  Il tuo nome
                  <input
                    value={editSelfName}
                    onChange={(e) => setEditSelfName(e.target.value)}
                  />
                </label>
                <label>
                  Nome contatto
                  <input
                    value={editPeerName}
                    onChange={(e) => setEditPeerName(e.target.value)}
                  />
                </label>
              </div>
              <div className="modal-actions between">
                {!confirmReset ? (
                  <button
                    type="button"
                    className="btn-danger"
                    onClick={() => setConfirmReset(true)}
                  >
                    Reset / Cambia Profilo
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn-danger solid"
                    onClick={handleResetApp}
                  >
                    Conferma Reset Completo
                  </button>
                )}
                <div className="modal-actions">
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => setShowSettingsModal(false)}
                  >
                    Annulla
                  </button>
                  <button type="submit" className="btn-primary">
                    Salva e Riconnetti
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* UPDATE POPUP MODAL */}
      {showUpdateModal && updateInfo?.available && (
        <div
          className="modal-backdrop update-modal-backdrop"
          onClick={() => {
            if (!installingUpdate) setShowUpdateModal(false);
          }}
        >
          <div
            className="modal update-popup-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="update-popup-header">
              <FerbLogoIcon size={44} />
              <div>
                <span className="update-pill-badge dark">
                  NUOVO AGGIORNAMENTO
                </span>
                <h3>
                  È uscita la versione {updateInfo.latestVersion ?? 'nuova'}!
                </h3>
              </div>
            </div>
            <p className="modal-desc">
              Stai usando <strong>v{updateInfo.currentVersion}</strong>. Vuoi
              aggiornare subito <strong>Ferb&apos;s Signal</strong>? Le tue chat
              cifrate e i tuoi account resteranno intatti.
            </p>
            {updateInfo.releaseNotes && (
              <pre className="update-notes">{updateInfo.releaseNotes}</pre>
            )}
            {updateNotice && (
              <div className="update-popup-status">{updateNotice}</div>
            )}
            <div className="modal-actions between">
              <button
                type="button"
                className="btn-secondary"
                disabled={installingUpdate}
                onClick={() => setShowUpdateModal(false)}
              >
                Più tardi
              </button>
              <button
                type="button"
                className="btn-primary large"
                disabled={installingUpdate}
                onClick={() => void handleInstallUpdate()}
              >
                {installingUpdate
                  ? 'Aggiornamento in corso...'
                  : 'Aggiorna ora'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function AttachmentBubbleCard({
  attachment,
  progressEvt,
  onDownload,
  onSave,
  onOpenImage,
}: {
  attachment: AttachmentState;
  progressEvt?: AttachmentProgressEvent;
  onDownload: () => void;
  onSave: () => void;
  onOpenImage: () => void;
}) {
  const isTransferring =
    attachment.transferState === 'uploading' ||
    attachment.transferState === 'downloading';
  const pct = progressEvt ? progressEvt.percent : attachment.progress;
  const phaseLabel =
    progressEvt?.phase === 'encrypting'
      ? `Cifratura ${pct}%`
      : progressEvt?.phase === 'uploading'
        ? `Caricamento ${pct}%`
        : progressEvt?.phase === 'verifying'
          ? 'Verifica SHA-256...'
          : progressEvt?.phase === 'downloading'
            ? `Scaricamento ${pct}%`
            : attachment.transferState === 'uploading'
              ? 'Caricamento...'
              : 'Scaricamento...';

  if (attachment.transferState === 'downloaded') {
    if (attachment.kind === 'image') {
      return (
        <div className="media-preview-box">
          <img
            src={`asig-media://attachment/${attachment.id}`}
            alt={attachment.fileName}
            className="chat-image"
            onClick={onOpenImage}
          />
          <div className="media-caption-row">
            <span>
              {attachment.fileName} · {formatBytes(attachment.sizeBytes)}
            </span>
            <button type="button" className="mini-btn" onClick={onSave}>
              Salva
            </button>
          </div>
        </div>
      );
    }

    if (attachment.kind === 'video') {
      return (
        <div className="media-preview-box">
          <video
            controls
            preload="metadata"
            src={`asig-media://attachment/${attachment.id}`}
            className="chat-video"
          />
          <div className="media-caption-row">
            <span>
              {attachment.fileName} · {formatBytes(attachment.sizeBytes)}
            </span>
            <button type="button" className="mini-btn" onClick={onSave}>
              Salva file
            </button>
          </div>
        </div>
      );
    }

    return (
      <div className="att-card">
        <div className="att-card-main">
          <span className="ext-badge">
            {getFileExtensionBadge(attachment.fileName)}
          </span>
          <div className="att-card-meta">
            <strong>{attachment.fileName}</strong>
            <span>{formatBytes(attachment.sizeBytes)} · Pronto (cifrato)</span>
          </div>
          <button type="button" className="mini-btn" onClick={onSave}>
            Salva file
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="att-card">
      <div className="att-card-main">
        <span className="ext-badge">
          {getFileExtensionBadge(attachment.fileName)}
        </span>
        <div className="att-card-meta">
          <strong>{attachment.fileName}</strong>
          <span>
            {formatBytes(attachment.sizeBytes)}
            {isTransferring ? ` · ${phaseLabel}` : ''}
            {attachment.transferState === 'error'
              ? ` · ${attachment.errorMessage ?? 'Errore'}`
              : ''}
          </span>
        </div>

        {isTransferring ? (
          <span className="transfer-spin" title={phaseLabel}>
            <SpinnerIcon />
          </span>
        ) : (
          <button
            type="button"
            className="mini-btn icon-text"
            onClick={onDownload}
            title="Scarica e verifica integrità"
          >
            <DownloadCloudIcon />
            <span>Scarica</span>
          </button>
        )}
      </div>

      {isTransferring && (
        <div className="progress-track">
          <div className="progress-fill" style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}

function MessageStatusIcon({ status }: { status: MessageStatus }) {
  if (status === 'sending') {
    return (
      <span className="status-icon sending" title="In invio...">
        <SpinnerIcon />
      </span>
    );
  }
  if (status === 'sent') {
    return (
      <span className="status-icon sent" title="Inviato al relay">
        <SingleCheckIcon />
      </span>
    );
  }
  if (status === 'delivered') {
    return (
      <span className="status-icon delivered" title="Consegnato">
        <DoubleCheckIcon />
      </span>
    );
  }
  if (status === 'read') {
    return (
      <span className="status-icon read" title="Letto">
        <DoubleCheckIcon />
      </span>
    );
  }
  return (
    <span className="status-icon failed" title="Errore di invio">
      !
    </span>
  );
}

function FerbLogoIcon({ size = 24 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="ferbUiBlue" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#3B82F6" />
          <stop offset="52%" stopColor="#2563EB" />
          <stop offset="100%" stopColor="#1D4ED8" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="512" height="512" rx="112" fill="url(#ferbUiBlue)" />
      <g fill="#FFFFFF">
        <rect x="166" y="116" width="66" height="280" rx="18" />
        <rect x="166" y="116" width="200" height="62" rx="18" />
        <rect x="166" y="228" width="166" height="58" rx="18" />
      </g>
    </svg>
  );
}

function BellIcon({ muted = false }: { muted?: boolean }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
      {muted && <line x1="2" y1="2" x2="22" y2="22" />}
    </svg>
  );
}

function ShieldIcon() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <line x1="22" y1="2" x2="11" y2="13" />
      <polygon points="22 2 15 22 11 13 2 9 22 2" />
    </svg>
  );
}

function PaperclipIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  );
}

function DownloadCloudIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  );
}

function LockMiniIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  );
}

function SpinnerIcon() {
  return (
    <svg
      className="spin-svg"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
    >
      <path d="M21 12a9 9 0 1 1-6.219-8.56" />
    </svg>
  );
}

function SingleCheckIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function DoubleCheckIcon() {
  return (
    <svg
      width="17"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M18 6 7 17l-5-5" />
      <path d="m22 10-7.5 7.5L13 16" />
    </svg>
  );
}
