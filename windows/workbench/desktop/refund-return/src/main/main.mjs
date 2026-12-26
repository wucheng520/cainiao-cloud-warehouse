import { WebContentsView, ipcMain, dialog, safeStorage, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Secrets } from './secrets.mjs';
import { createRefundRuntime } from './runtime.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '..', '..');
const CAINIAO_PAGES = {
  returns: 'https://b.cainiao.com/business/dsc/oms/erp/refundnotify',
  orders: 'https://b.cainiao.com/business/dsc/oms/erp/osmain/ordermanage'
};

export async function createRefundDesk({ dataDir, electronPath, version }) {
  const channels = [];
  let hostWindow;
  let view;
  let viewLoaded;
  const runtime = await createRefundRuntime({
    dataDir, executablePath: electronPath, version, secrets: new Secrets(safeStorage, dataDir),
    pauseAutoSync: process.env.REFUND_RETURN_PAUSE_AUTO_SYNC === '1',
    publish(channel, payload) {
      if (view && !view.webContents.isDestroyed()) view.webContents.send(`refund-desk:${channel}`, payload);
    }
  });

  function detach() {
    if (!view) return;
    if (hostWindow && !hostWindow.isDestroyed()) hostWindow.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
    view = undefined;
    viewLoaded = undefined;
    hostWindow = undefined;
  }

  function attach(parent) {
    hostWindow = parent;
    view = new WebContentsView({
      webPreferences: {
        preload: path.join(appRoot, 'src', 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true
      }
    });
    view.webContents.on('will-navigate', event => event.preventDefault());
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    parent.contentView.addChildView(view);
    viewLoaded = view.webContents.loadFile(path.join(appRoot, 'src', 'renderer', 'index.html'));
  }

  function registerIpc() {
    const handle = (channel, handler) => {
      const name = `refund-desk:${channel}`;
      ipcMain.handle(name, (event, ...args) => {
        const contents = view?.webContents;
        if (!contents || event.sender !== contents || event.senderFrame !== contents.mainFrame) {
          throw new Error('无权访问销退单工作台');
        }
        return handler(event, ...args);
      });
      channels.push(name);
    };
    handle('app:bootstrap', runtime.bootstrap);
    handle('returns:list', runtime.listReturns);
    handle('returns:get', (_event, id) => runtime.getReturn(id));
    handle('dashboard:get', runtime.dashboard);
    handle('runs:list', runtime.listRuns);
    handle('settings:save', (_event, input) => runtime.saveSettings(input));
    handle('login:open', runtime.openLogin);
    handle('sync:run', runtime.runSync);
    handle('sync:stop', runtime.stopSync);
    handle('logistics:refresh', (_event, id) => runtime.refreshLogistics(id));
    handle('import:choose', async (_event, kind = 'returns') => {
      const titles = { returns: '选择销退单导出文件', orders: '选择订单管理导出文件', 'jst-returns': '选择聚水潭售后(退货退款)导出文件' };
      const result = await dialog.showOpenDialog(hostWindow, {
        title: titles[kind] || titles.returns, properties: ['openFile'],
        filters: [{ name: 'Excel 或 CSV', extensions: ['xlsx', 'xls', 'csv'] }]
      });
      if (result.canceled || !result.filePaths.length) return { canceled: true };
      return runtime.importFile(kind, result.filePaths[0]);
    });
    handle('page:open', (_event, kind) => shell.openExternal(CAINIAO_PAGES[kind] || CAINIAO_PAGES.returns));
    handle('data:openFolder', () => shell.openPath(dataDir));
  }

  registerIpc();
  return {
    async show(parent, bounds) {
      if (view && (hostWindow !== parent || view.webContents.isDestroyed() || view.webContents.isCrashed())) detach();
      if (!view) attach(parent);
      const displayed = view;
      displayed.setBounds(bounds);
      displayed.setVisible(true);
      try {
        await viewLoaded;
      } catch (error) {
        if (view === displayed) detach();
        throw error;
      }
    },
    hide() { view?.setVisible(false); },
    detach,
    close() {
      detach();
      for (const channel of channels) ipcMain.removeHandler(channel);
      runtime.close();
    }
  };
}
