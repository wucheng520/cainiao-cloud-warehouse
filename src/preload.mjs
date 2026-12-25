import { contextBridge, ipcRenderer } from 'electron';

const listen = (channel) => (callback) => {
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('refundDesk', {
  bootstrap: () => ipcRenderer.invoke('app:bootstrap'),
  listReturns: () => ipcRenderer.invoke('returns:list'),
  getReturn: (id) => ipcRenderer.invoke('returns:get', id),
  dashboard: () => ipcRenderer.invoke('dashboard:get'),
  listRuns: () => ipcRenderer.invoke('runs:list'),
  saveSettings: (input) => ipcRenderer.invoke('settings:save', input),
  openLogin: () => ipcRenderer.invoke('login:open'),
  runSync: () => ipcRenderer.invoke('sync:run'),
  stopSync: () => ipcRenderer.invoke('sync:stop'),
  refreshLogistics: (id) => ipcRenderer.invoke('logistics:refresh', id),
  importFile: (kind) => ipcRenderer.invoke('import:choose', kind),
  openPage: (kind) => ipcRenderer.invoke('page:open', kind),
  openDataFolder: () => ipcRenderer.invoke('data:openFolder'),
  onAutomationEvent: listen('automation:event'),
  onDataChanged: listen('data:changed')
});
