import { contextBridge, ipcRenderer } from 'electron';
import { installNimiElectronRuntimeBridge } from '@nimiplatform/kit/shell/electron/preload-cjs';

installNimiElectronRuntimeBridge({ contextBridge, ipcRenderer });

contextBridge.exposeInMainWorld('octoprintNimiHost', {
  getConnection: () => ipcRenderer.invoke('octoprint:get-connection'),
  getReconnectHint: () => ipcRenderer.invoke('octoprint:get-reconnect-hint'),
  testConnection: (input: { serverUrl: string; apiKey: string }) =>
    ipcRenderer.invoke('octoprint:test-connection', input),
  saveConnection: (input: { serverUrl: string; apiKey: string; label?: string }) =>
    ipcRenderer.invoke('octoprint:save-connection', input),
  disconnect: () => ipcRenderer.invoke('octoprint:disconnect'),
});
