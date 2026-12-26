import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRefundRuntime } from '../../desktop/refund-return/src/main/runtime.mjs';

export const MAX_REFUND_FILE = 8 * 1024 * 1024;

const importKinds = new Set(['returns', 'orders', 'jst-returns']);

export async function createNasRefundDesk({ dataDir, version, credentials, canStartBrowser, pauseAutoSync, createAutomation, sanitizeMessage }) {
  const events = [];
  let cursor = Date.now();
  await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
  const runtime = await createRefundRuntime({
    dataDir, executablePath: process.execPath, version, platform: 'fnos',
    defaultSchedule: false, pauseAutoSync, startAllowed: canStartBrowser, createAutomation, sanitizeMessage,
    secrets: {
      load: credentials,
      status: () => ({ available: false, backend: 'nas', hasSaved: false })
    },
    publish(type, data) {
      events.push({ cursor: ++cursor, type, data });
      if (events.length > 128) events.shift();
    }
  });

  async function importFile({ kind, filename, base64 }) {
    if (!importKinds.has(kind) || typeof filename !== 'string' || filename.length > 180 ||
        /[\\/:\u0000-\u001f]/.test(filename) || !/\.(xlsx|xls|csv)$/i.test(filename)) {
      throw Object.assign(new Error('请选择 Excel 或 CSV 导出文件'), { statusCode: 400 });
    }
    if (typeof base64 !== 'string' || !base64 || base64.length > 4 * Math.ceil(MAX_REFUND_FILE / 3) ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 !== 0) {
      throw Object.assign(new Error('文件无效或超过 8 MB'), { statusCode: 400 });
    }
    const contents = Buffer.from(base64, 'base64');
    if (contents.length > MAX_REFUND_FILE || contents.toString('base64') !== base64) {
      throw Object.assign(new Error('文件无效或超过 8 MB'), { statusCode: 400 });
    }
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'refund-import-'));
    try {
      const file = path.join(temporary, filename);
      await fs.writeFile(file, contents, { mode: 0o600, flag: 'wx' });
      if (runtime.isBusy()) throw Object.assign(new Error('销退单同步中，请稍后导入'), { statusCode: 409 });
      return runtime.importFile(kind, file);
    } finally {
      await fs.rm(temporary, { recursive: true, force: true });
    }
  }

  return {
    bootstrap() {
      const result = runtime.bootstrap();
      const { dataDir: _serverDataDir, ...appInfo } = result.appInfo;
      return { ...result, appInfo };
    },
    listReturns: runtime.listReturns,
    getReturn: runtime.getReturn,
    dashboard: runtime.dashboard,
    listRuns: runtime.listRuns,
    events(after) {
      const last = Number(after);
      return { cursor, events: Number.isSafeInteger(last) && last > 0 ? events.filter(event => event.cursor > last) : [] };
    },
    saveSettings: runtime.saveSettings,
    openLogin: runtime.openLogin,
    runSync: runtime.runSync,
    stopSync: runtime.stopSync,
    refreshLogistics: runtime.refreshLogistics,
    importFile,
    isBusy: runtime.isBusy,
    close: runtime.close
  };
}
