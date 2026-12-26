const { contextBridge, ipcRenderer } = require('electron');
const invoke = (channel, ...args) => ipcRenderer.invoke(`refund-desk:${channel}`, ...args);

const listen = (channel) => (callback) => {
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(`refund-desk:${channel}`, handler);
  return () => ipcRenderer.removeListener(`refund-desk:${channel}`, handler);
};

contextBridge.exposeInMainWorld('refundDesk', {
  bootstrap: () => invoke('app:bootstrap'),
  listReturns: () => invoke('returns:list'),
  getReturn: (id) => invoke('returns:get', id),
  dashboard: () => invoke('dashboard:get'),
  listRuns: () => invoke('runs:list'),
  saveSettings: (input) => invoke('settings:save', input),
  openLogin: () => invoke('login:open'),
  runSync: () => invoke('sync:run'),
  stopSync: () => invoke('sync:stop'),
  refreshLogistics: (id) => invoke('logistics:refresh', id),
  importFile: (kind) => invoke('import:choose', kind),
  openPage: (kind) => invoke('page:open', kind),
  openDataFolder: () => invoke('data:openFolder'),
  onAutomationEvent: listen('automation:event'),
  onDataChanged: listen('data:changed')
});
