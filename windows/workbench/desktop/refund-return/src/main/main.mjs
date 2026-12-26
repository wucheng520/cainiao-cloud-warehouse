import { WebContentsView, ipcMain, dialog, safeStorage, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './database.mjs';
import { Secrets } from './secrets.mjs';
import { AutomationService } from './automation-service.mjs';
import { readExportFile } from './importer.mjs';
import { readJstReturnFile } from './jst-importer.mjs';
import { needsDailyLogistics, shanghaiDateKey } from '../shared/policy.mjs';
import { buildSyncScope } from '../shared/sync-range.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '..', '..');
const CAINIAO_PAGES = {
  returns: 'https://b.cainiao.com/business/dsc/oms/erp/refundnotify',
  orders: 'https://b.cainiao.com/business/dsc/oms/erp/osmain/ordermanage'
};

const SYNC_STEPS = Object.freeze([
  { key: 'returns', label: '登录并导出销退单' },
  { key: 'import-returns', label: '导入销退单' },
  { key: 'orders', label: '导出订单管理' },
  { key: 'match-orders', label: '核对平台单号和原发运单' },
  { key: 'logistics', label: '更新原发物流' },
  { key: 'save', label: '保存同步结果' }
]);

export async function createRefundDesk({ dataDir, electronPath, version }) {
  const store = await Store.open(dataDir);
  const secrets = new Secrets(safeStorage, dataDir);
  const service = new AutomationService({ appRoot, electronPath, dataDir, onEvent: applyAutomationEvent });
  const channels = [];
  let hostWindow;
  let view;
  let viewLoaded;
  let closing = false;
  let fullSyncRunning = false;
  let lastBrowserState = { running: false, mode: '', stage: '', message: '' };
  let activeSyncStep = null;

  function send(channel, payload) {
    if (view && !view.webContents.isDestroyed()) view.webContents.send(`refund-desk:${channel}`, payload);
  }

  function shanghaiTime(now = new Date()) {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(now);
    return Object.fromEntries(parts.map((part) => [part.type, part.value]));
  }

  function sanitizeSettingsInput(input = {}) {
    const scheduleTime = String(input.scheduleTime || '21:00');
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(scheduleTime)) throw new Error('同步时间格式应为 HH:mm');
    const thresholdDays = Number(input.thresholdDays);
    if (!Number.isInteger(thresholdDays) || thresholdDays < 1 || thresholdDays > 365) throw new Error('追赔天数应为 1 至 365 的整数');
    const initialImportYear = Number(input.initialImportYear);
    if (!Number.isInteger(initialImportYear) || initialImportYear < 2000 || initialImportYear > 2100) throw new Error('导入年份无效');
    return { scheduleEnabled: Boolean(input.scheduleEnabled), scheduleTime, thresholdDays, initialImportYear };
  }

  function credentialsForWorker() {
    try { return secrets.load(); } catch { return null; }
  }

  function emitSyncStep(step, message, extra = {}) {
    const definition = SYNC_STEPS[step - 1];
    if (!definition) return;
    activeSyncStep = {
      step,
      totalSteps: SYNC_STEPS.length,
      stepKey: definition.key,
      stepLabel: definition.label
    };
    lastBrowserState = {
      running: true,
      mode: 'sync',
      stage: definition.key,
      message,
      ...activeSyncStep,
      current: Number(extra.current || 0),
      total: Number(extra.total || 0)
    };
    send('automation:event', { type: 'progress', ...lastBrowserState });
  }

  function applyAutomationEvent(event) {
    if (closing) return;
    if (event.type === 'result') return;
    const stepContext = fullSyncRunning && activeSyncStep ? activeSyncStep : {};
    if (event.type === 'progress') {
      const progress = { current: Number(event.current || 0), total: Number(event.total || 0) };
      lastBrowserState = { ...lastBrowserState, running: true, stage: event.stage, message: event.message, ...stepContext, ...progress };
      send('automation:event', { ...event, ...stepContext, ...progress });
      return;
    } else if (event.type === 'auth') {
      lastBrowserState = { ...lastBrowserState, running: true, stage: 'login', message: event.message, ...stepContext };
      store.setSetting('loginState', event.state === 'waiting_manual' ? '等待人工登录或验证' : '已登录');
      send('automation:event', { ...event, ...stepContext });
      return;
    }
    send('automation:event', event);
  }

  function browserState() {
    return { ...lastBrowserState, running: service?.isRunning() || fullSyncRunning, mode: service?.busy || (fullSyncRunning ? 'sync' : '') };
  }

  async function loginManual() {
    if (service.isRunning()) throw new Error('当前有浏览器任务正在运行');
    const credentials = credentialsForWorker();
    lastBrowserState = { running: true, mode: 'login', stage: 'login', message: '正在打开菜鸟登录窗口' };
    send('automation:event', { type: 'progress', ...lastBrowserState });
    const task = service.run({ mode: 'login', credentials });
    void task.then(() => {
      if (closing) return;
      store.setSetting('loginState', '已登录');
      store.setSetting('lastSyncStatus', '登录状态已就绪');
      send('automation:event', { type: 'done', message: '菜鸟登录成功' });
    }).catch((error) => {
      if (closing) return;
      store.setSetting('loginState', error.code === 'AUTH_REQUIRED' ? '等待人工登录或验证' : '登录失败');
      send('automation:event', { type: 'error', code: error.code, message: error.message });
    }).finally(() => {
      lastBrowserState.running = false;
      send('automation:event', { type: 'idle' });
    });
    return { started: true };
  }

  async function fullSync(trigger = 'manual') {
    if (fullSyncRunning || service.isRunning()) throw new Error('已有同步任务正在运行');
    fullSyncRunning = true;
    const runId = store.startRun('full-sync', trigger);
    const today = shanghaiDateKey(new Date());
    store.setSetting('lastSyncStatus', '正在同步');
    send('automation:event', { type: 'sync-start', trigger });
    activeSyncStep = null;
    const stats = {};
    try {
      const year = Number(store.getSetting('initialImportYear', new Date().getFullYear()));
      // 老版本已经成功完成过年度基线，升级后直接进入最近 3 个月增量，不再重复全年导出。
      let baselineCompleted = Boolean(store.getSetting('baselineCompleted', false));
      if (!baselineCompleted) {
        const priorSuccess = store.get("SELECT COUNT(*) AS count FROM 同步记录 WHERE 类型 = 'full-sync' AND 任务状态 = 'success'")?.count || 0;
        if (priorSuccess > 0) {
          baselineCompleted = true;
          store.setSetting('baselineCompleted', true);
        }
      }
      const scope = buildSyncScope({ today, initialYear: year, baselineCompleted });
      stats.scope = scope;
      const credentials = credentialsForWorker();

      emitSyncStep(1, scope.mode === 'baseline' ? '正在检查菜鸟登录并导出今年销退单' : '正在检查菜鸟登录并导出销退单');
      const returnsExport = await service.run({ mode: 'export-returns', credentials, from: scope.returnsFrom, to: scope.returnsTo });
      emitSyncStep(2, '正在把销退单结构化字段写入数据库');
      stats.returns = store.importParsed(readExportFile(returnsExport.file, 'returns'), returnsExport.file);
      send('automation:event', { type: 'imported', kind: 'returns', stats: stats.returns });

      emitSyncStep(3, scope.mode === 'baseline' ? '正在查询并导出今年订单管理数据' : `正在查询并导出最近 3 个月订单管理数据（${scope.orderFrom} 至 ${scope.orderTo}）`);
      const ordersExport = await service.run({ mode: 'export-orders', credentials, from: scope.orderFrom, to: scope.orderTo });
      emitSyncStep(4, '正在核对平台单号、原发承运商和运单号');
      stats.orders = store.importParsed(readExportFile(ordersExport.file, 'orders'), ordersExport.file);
      send('automation:event', { type: 'imported', kind: 'orders', stats: stats.orders });

      // 缺失的新单始终补齐；已有物流结果后，每日只刷新仍待处理且未被追赔状态豁免的单据。
      const candidates = store.listReturns(new Date()).filter(needsDailyLogistics);
      stats.logistics = { requested: candidates.length, success: 0, notFound: 0, error: 0 };
      if (candidates.length) {
        emitSyncStep(5, `正在更新 ${candidates.length} 张待处理单据的原发物流`, { current: 0, total: candidates.length });
        const batchSize = 20;
        for (let processed = 0; processed < candidates.length; processed += batchSize) {
          const batch = candidates.slice(processed, processed + batchSize);
          const result = await service.run({ mode: 'refresh-logistics', credentials, records: batch, progressOffset: processed, totalRecords: candidates.length });
          for (const item of result.results || []) {
            const outcome = store.saveLogistics(item.returnId, item);
            if (outcome?.rejected) stats.logistics.error += 1;
            else if (item.lookupStatus === 'success') stats.logistics.success += 1;
            else if (item.lookupStatus === 'not_found') stats.logistics.notFound += 1;
            else stats.logistics.error += 1;
          }
        }
      } else {
        emitSyncStep(5, '没有需要更新原发物流的单据');
      }
      emitSyncStep(6, '正在保存追赔判断、仓库判断和同步统计');
      store.setSetting('loginState', '已登录');
      store.setSetting('baselineCompleted', true);
      store.setSetting('lastSyncMode', scope.mode);
      store.setSetting('lastOrderFrom', scope.orderFrom);
      store.setSetting('lastSyncStatus', '同步成功');
      store.setSetting('lastSyncAt', new Date().toISOString());
      store.setSetting('lastScheduledDate', today);
      store.finishRun(runId, 'success', '同步完成', stats);
      send('automation:event', { type: 'sync-done', ok: true, stats });
      return stats;
    } catch (error) {
      if (closing) return;
      store.setSetting('lastSyncStatus', error.code === 'AUTH_REQUIRED' ? '等待人工登录' : '同步失败');
      if (error.code === 'AUTH_REQUIRED') store.setSetting('loginState', '等待人工登录或验证');
      store.finishRun(runId, 'failed', error.message, stats);
      send('automation:event', { type: 'sync-done', ok: false, error: { code: error.code || '', message: error.message } });
      throw error;
    } finally {
      fullSyncRunning = false;
      activeSyncStep = null;
      lastBrowserState = { running: false, mode: '', stage: '', message: '' };
      send('automation:event', { type: 'idle' });
    }
  }

  async function refreshOneLogistics(id) {
    const record = store.getReturn(Number(id));
    if (!record) throw new Error('销退单不存在');
    if (service.isRunning()) throw new Error('已有浏览器任务正在运行');
    const result = await service.run({ mode: 'refresh-logistics', credentials: credentialsForWorker(), records: [record] });
    if (closing) return null;
    const item = result.results?.[0];
    if (!item) throw new Error('没有返回物流结果');
    const refreshOutcome = store.saveLogistics(record.编号, item);
    const row = store.getReturn(record.编号);
    return { ...row, refreshOutcome };
  }

  async function scheduleCheck() {
    if (fullSyncRunning || service.isRunning()) return;
    if (process.env.REFUND_RETURN_PAUSE_AUTO_SYNC === '1' || !store.getSetting('scheduleEnabled', true)) return;
    const now = new Date();
    const today = shanghaiDateKey(now);
    if (store.getSetting('lastScheduledDate', '') === today) return;
    const time = shanghaiTime(now);
    if (`${time.hour}:${time.minute}` < String(store.getSetting('scheduleTime', '21:00'))) return;
    // Mark the attempt before launching so a platform outage does not cause a launch loop.
    store.setSetting('lastScheduledDate', today);
    fullSync('scheduled').catch(() => {});
  }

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
    handle('app:bootstrap', () => ({
      settings: store.allSettings(),
      credential: { ...secrets.status(), account: (() => { try { return secrets.load()?.account || ''; } catch { return ''; } })() },
      automation: browserState(),
      appInfo: { version: version, platform: process.platform, dataDir: store.file.replace(/[\\/]refund-returns\.sqlite$/, '') }
    }));
    handle('returns:list', () => store.listReturns(new Date()));
    handle('returns:get', (_event, id) => store.getReturn(Number(id)));
    handle('dashboard:get', () => store.dashboard(new Date()));
    handle('runs:list', () => store.listRuns(30));
    handle('settings:save', async (_event, input) => {
      const clean = sanitizeSettingsInput(input);
      for (const [key, value] of Object.entries(clean)) store.setSetting(key, value, false);
      if (input.clearCredentials) secrets.clear();
      else if (typeof input.password === 'string' && input.password.length) {
        const account = String(input.account || '').trim();
        if (!account) throw new Error('请输入菜鸟账号');
        secrets.save(account, input.password);
      }
      store.persist();
      return { ok: true, credential: { ...secrets.status(), account: (() => { try { return secrets.load()?.account || ''; } catch { return ''; } })() } };
    });
    handle('login:open', loginManual);
    handle('sync:run', async () => { void fullSync('manual').catch(() => {}); return { started: true }; });
    handle('sync:stop', () => { service.stop(); return { stopped: true }; });
    handle('logistics:refresh', (_event, id) => refreshOneLogistics(id));
    handle('import:choose', async (_event, kind = 'returns') => {
      const titles = { returns: '选择销退单导出文件', orders: '选择订单管理导出文件', 'jst-returns': '选择聚水潭售后(退货退款)导出文件' };
      const result = await dialog.showOpenDialog(hostWindow, {
        title: titles[kind] || titles.returns, properties: ['openFile'],
        filters: [{ name: 'Excel 或 CSV', extensions: ['xlsx', 'xls', 'csv'] }]
      });
      if (result.canceled || !result.filePaths.length) return { canceled: true };
      if (kind === 'jst-returns') {
        const parsed = readJstReturnFile(result.filePaths[0]);
        const stats = store.importJstReturnLogistics(parsed, result.filePaths[0]);
        send('data:changed', { kind });
        return { canceled: false, stats };
      }
      const parsed = readExportFile(result.filePaths[0], kind === 'orders' ? 'orders' : 'returns');
      const stats = store.importParsed(parsed, result.filePaths[0]);
      send('data:changed', { kind });
      return { canceled: false, stats };
    });
    handle('page:open', (_event, kind) => shell.openExternal(CAINIAO_PAGES[kind] || CAINIAO_PAGES.returns));
    handle('data:openFolder', () => shell.openPath(path.dirname(store.file)));
  }

  registerIpc();
  let scheduleTimer;
  let initialSchedule;
  if (process.env.REFUND_RETURN_PAUSE_AUTO_SYNC !== '1') {
    scheduleTimer = setInterval(() => { void scheduleCheck(); }, 30_000);
    initialSchedule = setTimeout(() => { void scheduleCheck(); }, 5_000);
  }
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
      closing = true;
      detach();
      clearInterval(scheduleTimer);
      clearTimeout(initialSchedule);
      service.stop();
      for (const channel of channels) ipcMain.removeHandler(channel);
      store.close();
    }
  };
}
