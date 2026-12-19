'use strict';

/**
 * Bridge for the local (offline) Kiln window only. The hosted window keeps the
 * empty preload.js. The page can ask for status and send a conversation; the
 * model's port and key stay in the main process.
 */
const { contextBridge, ipcRenderer } = require('electron');

let nextId = 1;

contextBridge.exposeInMainWorld('kilnLocal', {
  status: () => ipcRenderer.invoke('kiln-local:status'),
  chat(messages, onToken) {
    const id = nextId++;
    const listener = (_event, replyId, text) => {
      if (replyId === id) onToken(text);
    };
    ipcRenderer.on('kiln-local:token', listener);
    return ipcRenderer.invoke('kiln-local:chat', id, messages).finally(() => {
      ipcRenderer.removeListener('kiln-local:token', listener);
    });
  },
  preview: (buildId) => ipcRenderer.invoke('kiln-local:preview', buildId),
  reveal: (buildId) => ipcRenderer.invoke('kiln-local:reveal', buildId),
  openOnline: () => ipcRenderer.invoke('kiln-local:open-online'),
});
