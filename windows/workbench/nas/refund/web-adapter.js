(() => {
  const prefix = window.__CAINIAO_GATEWAY_PREFIX__;
  if (window.refundDesk || window.__CAINIAO_REFUND_AVAILABLE__ !== true ||
      typeof prefix !== 'string' || !/^\/app\/[A-Za-z0-9_-]+$/.test(prefix)) return;

  const apiPath = prefix + '/api/v1/refund/';
  const events = {
    'automation:event': new Set(),
    'data:changed': new Set()
  };
  const maximumFileSize = 8 * 1024 * 1024;
  let cursor;
  let ready = false;
  let active = false;
  let timer;

  async function request(url, options) {
    let response;
    try {
      response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options });
    } catch {
      throw new Error('无法连接飞牛，请检查连接后重试');
    }
    const result = await response.json().catch(() => null);
    if (response.status === 401) throw new Error('飞牛登录已失效，请重新打开应用');
    if (!response.ok || !result || result.ok === false) {
      throw new Error(result?.error?.message || '飞牛请求失败，请重试');
    }
    return result;
  }

  async function read(method, query) {
    const suffix = query ? '?' + new URLSearchParams(query).toString() : '';
    return (await request(apiPath + method + suffix)).value;
  }

  async function write(method, input = {}) {
    const { csrf } = await request(prefix + '/api/v1/session');
    if (typeof csrf !== 'string' || !csrf) throw new Error('无法确认飞牛会话，请重新打开应用');
    const response = await request(apiPath + method, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrf },
      body: JSON.stringify(input)
    });
    schedulePoll(0);
    return response.value;
  }

  function schedulePoll(delay = 1600) {
    clearTimeout(timer);
    if (!ready || active || document.hidden || !Object.values(events).some(listeners => listeners.size)) return;
    timer = setTimeout(poll, delay);
  }

  async function poll() {
    if (document.hidden || active) return;
    active = true;
    let delay = 1600;
    try {
      const page = await read('events', cursor === undefined ? null : { cursor });
      const previous = cursor;
      if (!Number.isSafeInteger(page?.cursor) || page.cursor < 0) return;
      cursor = page.cursor;
      if (previous !== undefined && Array.isArray(page.events)) {
        for (const event of page.events) {
          if (!Object.hasOwn(events, event?.type)) continue;
          for (const listen of events[event.type]) listen(event.data);
        }
      }
    } catch {
      delay = 5000;
    } finally {
      active = false;
      schedulePoll(delay);
    }
  }

  function subscribe(type, listen) {
    events[type].add(listen);
    schedulePoll();
    return () => {
      events[type].delete(listen);
      schedulePoll();
    };
  }

  function selectFile() {
    return new Promise((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.xlsx,.xls,.csv';
      input.hidden = true;
      const finish = (file) => { input.remove(); resolve(file); };
      input.addEventListener('change', () => finish(input.files?.[0] || null), { once: true });
      input.addEventListener('cancel', () => finish(null), { once: true });
      document.body.append(input);
      try { input.click(); } catch { input.remove(); reject(new Error('无法打开文件选择器')); }
    });
  }

  function encodeFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.addEventListener('load', () => resolve(String(reader.result).split(',')[1]), { once: true });
      reader.addEventListener('error', () => reject(new Error('无法读取已选择的文件')), { once: true });
      reader.readAsDataURL(file);
    });
  }

  async function importFile(kind = 'returns') {
    const file = await selectFile();
    if (!file) return { canceled: true };
    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) throw new Error('请选择 Excel 或 CSV 文件');
    if (!file.size || file.size > maximumFileSize) throw new Error('请选择不超过 8 MiB 的非空文件');
    const base64 = await encodeFile(file);
    return write('importFile', { kind, filename: file.name, base64 });
  }

  async function openLogin() {
    const popup = window.open('about:blank', '_blank');
    if (!popup) throw new Error('浏览器阻止了登录窗口，请允许弹出窗口后重试');
    popup.opener = null;
    try {
      const result = await write('openLogin');
      const target = new URL(result?.loginUrl, location.origin);
      if (target.origin !== location.origin || target.pathname !== prefix + '/browser/') {
        throw new Error('飞牛登录地址无效');
      }
      popup.location.replace(target.href);
      return result;
    } catch (error) {
      popup.close();
      throw error;
    }
  }

  document.addEventListener('visibilitychange', () => schedulePoll(0));
  window.addEventListener('pagehide', () => clearTimeout(timer));
  window.addEventListener('pageshow', () => schedulePoll(0));

  const pages = {
    returns: 'https://b.cainiao.com/business/dsc/oms/erp/refundnotify',
    orders: 'https://b.cainiao.com/business/dsc/oms/erp/osmain/ordermanage'
  };
  window.refundDesk = {
    platform: 'fnos',
    async bootstrap() {
      const value = await read('bootstrap');
      ready = true;
      schedulePoll(0);
      return value;
    },
    listReturns: () => read('listReturns'),
    getReturn: id => read('getReturn', { id }),
    dashboard: () => read('dashboard'),
    listRuns: () => read('listRuns'),
    saveSettings: input => write('saveSettings', input),
    openLogin,
    runSync: () => write('runSync'),
    stopSync: () => write('stopSync'),
    refreshLogistics: id => write('refreshLogistics', { id }),
    importFile,
    openHome: () => location.assign(prefix + '/'),
    openPage: kind => window.open(kind === 'orders' ? pages.orders : pages.returns, '_blank', 'noopener,noreferrer'),
    onAutomationEvent: listen => subscribe('automation:event', listen),
    onDataChanged: listen => subscribe('data:changed', listen)
  };
})();
