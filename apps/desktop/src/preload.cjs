const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cryptoBridge', {
  init: (params) => ipcRenderer.invoke('crypto:init', params),
  createPreKeyBundle: (params) =>
    ipcRenderer.invoke('crypto:createPreKeyBundle', params),
  hasSession: (peerId, peerDeviceId) =>
    ipcRenderer.invoke('crypto:hasSession', peerId, peerDeviceId),
  establishSession: (peerId, peerDeviceId, bundle) =>
    ipcRenderer.invoke('crypto:establishSession', peerId, peerDeviceId, bundle),
  encryptMessage: (peerId, peerDeviceId, plaintext) =>
    ipcRenderer.invoke('crypto:encryptMessage', peerId, peerDeviceId, plaintext),
  decryptMessage: (peerId, peerDeviceId, messageType, bodyBase64) =>
    ipcRenderer.invoke(
      'crypto:decryptMessage',
      peerId,
      peerDeviceId,
      messageType,
      bodyBase64
    ),
  getSafetyNumber: (peerId, peerDeviceId) =>
    ipcRenderer.invoke('crypto:getSafetyNumber', peerId, peerDeviceId),
});

contextBridge.exposeInMainWorld('desktopBridge', {
  getProfileInfo: () => ipcRenderer.invoke('desktop:getProfileInfo'),
  loadAppState: () => ipcRenderer.invoke('desktop:loadAppState'),
  saveAppState: (state) => ipcRenderer.invoke('desktop:saveAppState', state),
  clearAppState: () => ipcRenderer.invoke('desktop:clearAppState'),
  generateChannel: (params) =>
    ipcRenderer.invoke('desktop:generateChannel', params),
  startEmbeddedRelay: (params) =>
    ipcRenderer.invoke('desktop:startEmbeddedRelay', params),
  stopEmbeddedRelay: () => ipcRenderer.invoke('desktop:stopEmbeddedRelay'),
  getEmbeddedRelayStatus: () =>
    ipcRenderer.invoke('desktop:getEmbeddedRelayStatus'),
  pickAttachmentFile: () => ipcRenderer.invoke('desktop:pickAttachmentFile'),
  uploadAttachment: (params) =>
    ipcRenderer.invoke('desktop:uploadAttachment', params),
  downloadAttachment: (params) =>
    ipcRenderer.invoke('desktop:downloadAttachment', params),
  saveAttachmentAs: (attachmentId) =>
    ipcRenderer.invoke('desktop:saveAttachmentAs', attachmentId),
  getVaultStats: () => ipcRenderer.invoke('desktop:getVaultStats'),
  exportPortableBackup: (params) =>
    ipcRenderer.invoke('desktop:exportPortableBackup', params),
  importPortableBackup: (params) =>
    ipcRenderer.invoke('desktop:importPortableBackup', params),
  openDataFolder: () => ipcRenderer.invoke('desktop:openDataFolder'),
  setPinnedTlsFingerprint: (fingerprint) =>
    ipcRenderer.invoke('desktop:setPinnedTlsFingerprint', fingerprint),
  accountLogin: (params) => ipcRenderer.invoke('desktop:accountLogin', params),
  pushVaultSync: (params) => ipcRenderer.invoke('desktop:pushVaultSync', params),
  pullVaultSync: (params) => ipcRenderer.invoke('desktop:pullVaultSync', params),
  showNotification: (params) =>
    ipcRenderer.invoke('desktop:showNotification', params),
  checkForUpdates: (params) =>
    ipcRenderer.invoke('desktop:checkForUpdates', params),
  installUpdate: (params) =>
    ipcRenderer.invoke('desktop:installUpdate', params),
  getAppVersion: () => ipcRenderer.invoke('desktop:getAppVersion'),
  getAutoStart: () => ipcRenderer.invoke('desktop:getAutoStart'),
  setAutoStart: (enabled) => ipcRenderer.invoke('desktop:setAutoStart', enabled),
  onAttachmentProgress: (callback) => {
    const listener = (_evt, payload) => callback(payload);
    ipcRenderer.on('desktop:attachmentProgress', listener);
    return () => {
      ipcRenderer.removeListener('desktop:attachmentProgress', listener);
    };
  },
});
