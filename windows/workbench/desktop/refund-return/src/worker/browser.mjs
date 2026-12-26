import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { normalizeWaybill } from '../shared/waybill-merge.mjs';
import { extractLogistics } from '../shared/logistics-parser.mjs';

export const CAINIAO_URLS = Object.freeze({
  refunds: 'https://b.cainiao.com/business/dsc/oms/erp/refundnotify',
  orders: 'https://b.cainiao.com/business/dsc/oms/erp/osmain/ordermanage'
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function shiftDate(value, days) {
  const match = String(value || '').match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (!match) return '';
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days));
  return date.toISOString().slice(0, 10);
}

function authError(message) {
  const error = new Error(message);
  error.code = 'AUTH_REQUIRED';
  return error;
}

export async function launchBrowser({ dataDir, headless, storageStateFile = '' }) {
  const profile = path.join(dataDir, 'browser-profile');
  const downloads = path.join(dataDir, 'downloads');
  fs.mkdirSync(profile, { recursive: true });
  fs.mkdirSync(downloads, { recursive: true });
  const options = {
    headless,
    viewport: { width: 1600, height: 980 },
    acceptDownloads: true,
    downloadsPath: downloads,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    args: ['--disable-blink-features=AutomationControlled', '--no-first-run', '--no-default-browser-check', '--start-maximized']
  };
  if (storageStateFile) options.storageState = storageStateFile;
  let lastError;
  for (const channel of ['chrome', 'msedge', undefined]) {
    try {
      return await chromium.launchPersistentContext(profile, channel ? { ...options, channel } : options);
    } catch (error) {
      lastError = error;
      if (!/distribution|Executable doesn't exist|Chromium distribution/i.test(String(error.message))) throw error;
    }
  }
  throw lastError;
}

export class ResponseLedger {
  constructor(page) {
    this.page = page;
    this.payloads = [];
    this.onResponse = async (response) => {
      try {
        const url = response.url();
        if (!/cainiao\.com/.test(url)) return;
        const type = response.headers()['content-type'] || '';
        if (!/json|javascript/.test(type) || type.includes('javascript')) return;
        const length = Number(response.headers()['content-length'] || 0);
        if (length > 5_000_000) return;
        const body = await response.json();
        this.payloads.push({ url, body });
        if (this.payloads.length > 160) this.payloads.shift();
      } catch { /* redirects and streaming responses are not JSON */ }
    };
    page.on('response', this.onResponse);
  }

  clear() { this.payloads.length = 0; }
  close() { this.page.off('response', this.onResponse); }
}

function isAuthenticated(url) {
  try {
    const parsed = new URL(url);
    return parsed.hostname.endsWith('b.cainiao.com') && !/login|register|trust-login/i.test(parsed.pathname);
  } catch { return false; }
}

async function bodyText(page) {
  return (await page.locator('body').innerText({ timeout: 5000 }).catch(() => '')).slice(0, 12000);
}

async function fillCredentials(page, credentials) {
  if (!credentials?.account || !credentials?.password) return false;
  const username = page.locator('input[name="loginId"], input[name="username"], input[name="account"], input[placeholder*="账号"], input[autocomplete="username"]').filter({ visible: true }).first();
  const password = page.locator('input[name="password"], input[type="password"], input[placeholder*="密码"]').filter({ visible: true }).first();
  if (!await username.count() || !await password.count()) return false;
  await username.fill(credentials.account);
  await password.fill(credentials.password);
  const submit = page.locator('button:has-text("登录"), button:has-text("登 录"), input[type="submit"], button[type="submit"]').filter({ visible: true }).first();
  if (!await submit.count()) return false;
  await submit.click();
  return true;
}

async function waitForAuthentication(page, timeoutMs, emit, { manual = false } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastMessageAt = 0;
  let announcedManual = false;
  while (Date.now() < deadline) {
    if (isAuthenticated(page.url())) {
      await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
      await sleep(1200);
      if (isAuthenticated(page.url())) return;
    }
    const text = await bodyText(page);
    const needsHuman = /拖动滑块|请完成验证|安全验证|验证码|短信验证|扫码登录|账号登录/.test(text);
    if (needsHuman && !announcedManual) {
      announcedManual = true;
      emit({ type: 'auth', state: 'waiting_manual', message: manual ? '请在打开的浏览器中完成登录或安全验证' : '登录需要人工验证，请点击“打开登录窗口”' });
      if (!manual) throw authError('登录需要人工完成验证码或安全验证');
    }
    if (Date.now() - lastMessageAt > 15000) {
      lastMessageAt = Date.now();
      emit({ type: 'progress', stage: 'login', message: manual ? '等待人工登录完成' : '等待菜鸟登录结果' });
    }
    await sleep(700);
  }
  throw authError(manual ? '登录等待超时，请重新打开登录窗口' : '登录态已失效，请打开登录窗口人工登录');
}

export async function connect({ dataDir, headless = true, credentials = null, manual = false, emit = () => {}, storageStateFile = '', sessionSeedFile = '' }) {
  const context = await launchBrowser({ dataDir, headless, storageStateFile });
  if (sessionSeedFile) {
    const seed = JSON.parse(fs.readFileSync(sessionSeedFile, 'utf8'));
    await context.addInitScript(({ origin, sessionStorage: entries }) => {
      if (location.origin !== origin) return;
      for (const [name, value] of entries) sessionStorage.setItem(name, value);
    }, seed);
  }
  const page = context.pages()[0] || await context.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(CAINIAO_URLS.refunds, { waitUntil: 'domcontentloaded', timeout: 45000 });
  if (!isAuthenticated(page.url())) {
    if (!manual) emit({ type: 'progress', stage: 'login', message: credentials ? '正在自动填写菜鸟账号' : '正在检查菜鸟登录状态' });
    let submitted = false;
    if (!manual || credentials) submitted = await fillCredentials(page, credentials).catch(() => false);
    if (submitted) await sleep(2500);
    await waitForAuthentication(page, manual ? 10 * 60_000 : 15_000, emit, { manual });
  }
  emit({ type: 'progress', stage: 'login', message: '菜鸟登录状态正常' });
  return { context, page };
}

async function diagnose(page, dataDir, label) {
  const dir = path.join(dataDir, 'diagnostics');
  fs.mkdirSync(dir, { recursive: true });
  const base = path.join(dir, `${label}-${Date.now()}`);
  await page.screenshot({ path: `${base}.png`, fullPage: true }).catch(() => {});
  fs.writeFileSync(`${base}.txt`, `${await page.title().catch(() => '')}\n${page.url()}\n\n${await bodyText(page)}`, 'utf8');
  return base;
}

async function visible(locator) {
  return await locator.count() && await locator.first().isVisible().catch(() => false) ? locator.first() : null;
}

async function clickVisible(page, names) {
  for (const name of names) {
    const exact = page.getByText(name, { exact: true }).filter({ visible: true });
    const target = await visible(exact);
    if (target) {
      await target.click();
      return name;
    }
  }
  return '';
}

async function setRangeForLabel(page, labels, from, to) {
  for (const label of labels) {
    const labelNode = await visible(page.getByText(label, { exact: true }).filter({ visible: true }));
    if (!labelNode) continue;
    const formItem = labelNode.locator('xpath=ancestor::*[contains(@class,"ant-form-item") or contains(@class,"next-form-item") or contains(@class,"el-form-item")][1]');
    const scope = await formItem.count() ? formItem : labelNode.locator('xpath=..');
    const inputs = scope.locator('input').filter({ visible: true });
    const count = await inputs.count();
    if (count >= 2) {
      await inputs.nth(0).click();
      await inputs.nth(0).fill(from);
      await inputs.nth(0).press('Enter');
      await inputs.nth(1).click();
      await inputs.nth(1).fill(to);
      await inputs.nth(1).press('Enter');
      return label;
    }
    if (count === 1) {
      await inputs.first().click();
      await inputs.first().fill(`${from} ~ ${to}`);
      await inputs.first().press('Enter');
      return label;
    }
  }
  const start = await visible(page.locator('input[placeholder*="开始日期"], input[placeholder*="起始日期"]').filter({ visible: true }));
  const end = await visible(page.locator('input[placeholder*="结束日期"]').filter({ visible: true }));
  if (start && end) {
    await start.fill(from); await start.press('Enter');
    await end.fill(to); await end.press('Enter');
    return '起止日期';
  }
  return '';
}

async function waitSettled(page) {
  await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
  await sleep(2500);
  for (const text of ['加载中...', '加载中', '数据加载中']) {
    await page.getByText(text, { exact: true }).filter({ visible: true }).first().waitFor({ state: 'hidden', timeout: 20000 }).catch(() => {});
  }
}

async function waitUntil(check, timeoutMs, intervalMs = 750) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await sleep(intervalMs);
  }
  return false;
}

function downloadWaiter(context, page) {
  let resolveDownload;
  const found = new Promise((resolve) => { resolveDownload = resolve; });
  const onDownload = (download) => resolveDownload(download);
  const onPage = (popup) => popup.on('download', onDownload);
  page.on('download', onDownload);
  context.on('page', onPage);
  return {
    async save(target, timeoutMs = 120_000) {
      const download = await Promise.race([found, sleep(timeoutMs).then(() => null)]);
      if (!download) return null;
      const failure = await download.failure().catch(() => null);
      if (failure) throw new Error(`下载失败：${failure}`);
      await download.saveAs(target);
      return { filename: download.suggestedFilename(), direct: true };
    },
    dispose() {
      page.off('download', onDownload);
      context.off('page', onPage);
    }
  };
}

async function exportRefundReturns(page, context, target, emit) {
  const waiter = downloadWaiter(context, page);
  try {
    const main = page.getByText('导出销退单', { exact: true }).filter({ visible: true }).first();
    await main.waitFor({ state: 'visible', timeout: 20_000 });
    await main.click();
    await page.getByText('查询结果导出', { exact: true }).filter({ visible: true }).first().click();
    emit({ type: 'progress', stage: 'export', message: '菜鸟正在生成销退单文件，导出完成后会自动下载' });
    const completed = await waitUntil(async () => (await page.getByText('数据导出成功', { exact: true }).filter({ visible: true }).count()) > 0, 300_000);
    if (!completed) {
      const text = await bodyText(page);
      if (/导出失败|数据导出失败/.test(text)) throw new Error('菜鸟提示销退单导出失败，请稍后重试');
      throw new Error('菜鸟在五分钟内没有完成销退单导出');
    }
    const downloadButton = page.getByRole('button', { name: '下载', exact: true }).filter({ visible: true }).last();
    await downloadButton.click();
    const result = await waiter.save(target);
    if (!result) throw new Error('菜鸟提示导出成功，但浏览器没有收到下载文件');
    return result;
  } finally {
    waiter.dispose();
  }
}

async function setOrderCreatedRange(page, from, to) {
  // 真实页面的创建时间条件渲染为带 role 的弹层触发器，并非原生 button。
  const trigger = page.getByText(/创建时间\s*[:：]/).filter({ visible: true }).first();
  await trigger.waitFor({ state: 'visible', timeout: 20_000 });
  await trigger.click();
  await page.getByRole('button', { name: '选择时间', exact: true }).filter({ visible: true }).first().click();
  const dates = page.locator('input[placeholder="YYYY-MM-DD"]').filter({ visible: true });
  const times = page.locator('input[placeholder="HH:mm:ss"]').filter({ visible: true });
  if (await dates.count() < 2 || await times.count() < 2) throw new Error('订单管理的创建时间范围控件与预期不一致');
  await dates.nth(0).fill(from);
  await dates.nth(1).fill(to);
  await times.nth(0).fill('00:00:00');
  await times.nth(1).fill('23:59:59');
  await page.getByRole('button', { name: '确定', exact: true }).filter({ visible: true }).last().click();
  await sleep(700);
}

async function exportPlatformOrders(page, context, target, from, to, emit) {
  const waiter = downloadWaiter(context, page);
  try {
    await setOrderCreatedRange(page, from, to);
    emit({ type: 'progress', stage: 'orders', message: `正在按创建时间查询 ${from} 至 ${to} 的订单` });
    await page.locator('button.cn-next-search-btn').filter({ visible: true }).first().click();
    await sleep(8000);
    const body = await bodyText(page);
    if (!new RegExp(from.replace(/[-/]/g, '\\-')).test(body)) throw new Error('订单创建时间筛选未生效，已停止导出以防范围错误');
    const main = page.getByText('导出订单', { exact: true }).filter({ visible: true }).first();
    await main.waitFor({ state: 'visible', timeout: 20_000 });
    await main.click();
    await page.getByText('全部导出', { exact: true }).filter({ visible: true }).first().click();
    emit({ type: 'progress', stage: 'export', message: '菜鸟正在生成订单文件，完成后会从通知中心自动下载' });
    const notice = page.getByText(/您的导出任务已完成/).filter({ visible: true });
    const completed = await waitUntil(async () => (await notice.count()) > 0, 300_000);
    if (!completed) {
      const text = await bodyText(page);
      if (/导出.*失败|任务失败/.test(text)) throw new Error('菜鸟提示订单导出任务失败');
      throw new Error('菜鸟在五分钟内没有完成订单导出');
    }
    // 完成通知会出现在任务进度弹窗后方；普通鼠标点击会被遮罩拦截，直接触发通知卡片自身的跳转。
    await notice.first().evaluate((element) => element.click());
    const link = page.getByRole('link', { name: '点击此处立即下载' });
    await link.waitFor({ state: 'visible', timeout: 30_000 });
    await link.click();
    const result = await waiter.save(target);
    if (!result) throw new Error('订单导出消息已出现，但浏览器没有收到下载文件');
    return result;
  } finally {
    waiter.dispose();
  }
}

export async function exportList({ context, page, dataDir, emit, kind, from, to }) {
  const returns = kind === 'returns';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = path.join(dataDir, 'downloads', `${returns ? 'refund-returns' : 'platform-orders'}-${stamp}.xlsx`);
  try {
    await page.goto(returns ? CAINIAO_URLS.refunds : CAINIAO_URLS.orders, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await waitSettled(page);
    if (!isAuthenticated(page.url()) || /统一登录|扫码登录/.test(await bodyText(page))) throw authError('菜鸟登录已失效');
    let result;
    if (returns) {
      // 真实销退单页面没有“创建时间”筛选。每次都导出全部状态的全部查询结果，再在本地按创建年份筛选。
      emit({ type: 'progress', stage: 'query', message: '销退单页面按全部状态导出，入库时再按创建年份筛选' });
      result = await exportRefundReturns(page, context, target, emit);
    } else {
      result = await exportPlatformOrders(page, context, target, from, to, emit);
    }
    return { kind, file: target, ...result };
  } catch (error) {
    await diagnose(page, dataDir, `${kind}-export-failed`).catch(() => {});
    throw error;
  }
}

export function chooseShippingRow(rowTexts, identifiers) {
  const tokens = rowTexts.map((text) => new Set(text.normalize('NFKC').toUpperCase().match(/[A-Z0-9_-]+/g) || []));
  for (const identifier of identifiers.filter(Boolean)) {
    const matches = tokens.flatMap((values, index) => values.has(normalizeWaybill(identifier)) ? [index] : []);
    if (matches.length === 1) return matches[0];
  }
  return -1;
}

export async function refreshLogistics({ page, dataDir, emit, record }) {
  try {
    const preciseIds = [record.matchedShippingOrderNo || record.原发货单号, record.原发运单号].map((value) => String(value || '').trim()).filter(Boolean);
    const platform = String(record.平台单号 || '').trim();
    const identifiers = [...new Set([...preciseIds, platform].filter(Boolean))];
    const rowIds = preciseIds.length ? preciseIds : [platform].filter(Boolean);
    if (!identifiers.length) {
      return { returnId: record.编号, kind: 'original_shipment', lookupStatus: 'not_found', carrier: record.原发快递 || '', trackingNo: record.原发运单号 || '', latestTrace: '', traces: [], packages: [], signedStatus: '', signedAt: '', receivingOutlet: '', error: '缺少原发货单号和原发运单号，无法查询原发物流', raw: {} };
    }
    if (!isAuthenticated(page.url()) || !page.url().includes('/osmain/ordermanage')) {
      await page.goto(CAINIAO_URLS.orders, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await waitSettled(page);
    }
    if (!isAuthenticated(page.url())) throw authError('菜鸟登录已失效');
    const openedHeading = page.getByRole('heading', { name: /查看详情/ }).filter({ visible: true });
    if (await openedHeading.count()) {
      const close = page.getByRole('button', { name: '关闭', exact: true }).filter({ visible: true }).last();
      if (await close.count()) await close.click();
      await sleep(500);
    }
    // 页面默认的“近3个月订单”范围不会稳定应用到单号检索；按销退单创建日显式设置近90天范围，临近创建日前下的原订单也能查到。
    const rangeFrom = shiftDate(record.创建时间, -89);
    const rangeTo = shiftDate(record.创建时间, 1);
    if (rangeFrom && rangeTo) await setOrderCreatedRange(page, rangeFrom, rangeTo);
    const search = page.getByRole('searchbox');
    const resultTable = page.locator('.order-manage-table').filter({ visible: true }).first();
    let targetRow = null;
    for (const identifier of identifiers) {
      emit({ type: 'progress', stage: 'logistics', returnId: record.编号, message: `正在读取 ${record.菜鸟单号 || record.原发运单号 || '销退单'} 的原发货运单` });
      await search.fill(identifier);
      await page.getByRole('button', { name: '搜索', exact: true }).filter({ visible: true }).click();
      // 搜索会原地刷新同一张表。必须先等旧结果被替换，否则旧表里可能仍有目标单号，
      // 之前的逻辑会过早通过并点了旧表第一条记录的“查看”，把其他订单的运单轨迹存到当前销退单。
      await waitSettled(page);
      const visibleRows = resultTable.locator('tbody tr').filter({ visible: true })
        .filter({ has: page.getByRole('button', { name: /^查看(?:,|$)/ }).filter({ visible: true }) });
      let candidateIndex = -1;
      const hasRow = await waitUntil(async () => {
        candidateIndex = chooseShippingRow(await visibleRows.allInnerTexts(), rowIds);
        return candidateIndex >= 0;
      }, 2_500, 500);
      if (hasRow) { targetRow = visibleRows.nth(candidateIndex); break; }
    }
    if (!targetRow) {
      return { returnId: record.编号, kind: 'original_shipment', lookupStatus: 'not_found', carrier: record.原发快递 || '', trackingNo: record.原发运单号 || '', latestTrace: '', traces: [], packages: [], signedStatus: '', signedAt: '', receivingOutlet: '', error: '订单管理中按原发货单号、原发运单号和平台单号均未找到对应订单', sourceUrl: page.url(), raw: {} };
    }
    const viewButton = targetRow.getByRole('button', { name: /^查看(?:,|$)/ }).filter({ visible: true }).first();
    await viewButton.click();
    const heading = page.getByRole('heading', { name: /查看详情/ }).filter({ visible: true });
    await heading.waitFor({ state: 'visible', timeout: 20_000 });
    const packageTab = page.getByRole('tab', { name: /^包裹/ }).filter({ visible: true }).first();
    if (!await packageTab.count()) {
      const byText = page.getByText(/^包裹\(\d+\)$/).filter({ visible: true }).last();
      if (await byText.count()) await byText.click();
      else return { returnId: record.编号, kind: 'original_shipment', lookupStatus: 'not_found', carrier: record.原发快递 || '', trackingNo: record.原发运单号 || '', latestTrace: '', traces: [], packages: [], signedStatus: '', signedAt: '', receivingOutlet: '', error: '订单详情中没有包裹物流标签', sourceUrl: page.url(), raw: {} };
    } else {
      await packageTab.click();
    }
    const packagePage = page.locator('.package-page').filter({ visible: true }).first();
    await packagePage.waitFor({ state: 'visible', timeout: 20_000 });
    await sleep(1200);
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const expand = packagePage.getByRole('button', { name: /^展开$/ }).filter({ visible: true });
      if (!await expand.count()) break;
      await expand.first().click().catch(() => {});
      await sleep(450);
    }
    const packages = await packagePage.evaluate((root) => {
      const compact = (value) => String(value || '').replace(/\s+/g, ' ').trim();
      const outletFrom = (traces) => {
        for (const trace of traces) {
          const text = trace.description;
          const afterBracket = text.match(/】\s*([^的，,。]{2,40}?(?:营业部|网点|分部|站点|营业厅))/);
          if (afterBracket) return afterBracket[1].trim();
          const arrived = text.match(/(?:到达|发往|派送至|派往)\s*([^，,。【】]{2,40}?(?:营业部|网点|分部|站点|营业厅))/);
          if (arrived) return arrived[1].trim();
        }
        return '';
      };
      return [...root.querySelectorAll('.cn-next-collapse-panel')].map((panel) => {
        const text = compact(panel.innerText);
        const carrier = text.match(/快递公司：\s*(.*?)\s*运单号：/)?.[1] || '';
        const trackingNo = text.match(/运单号：\s*([A-Za-z0-9-]+)/)?.[1] || '';
        const packageStatus = text.match(/包裹状态：\s*(.*?)(?:包裹拦截来源|包裹重量|包裹总件数|$)/)?.[1]?.trim() || '';
        const traces = [...panel.querySelectorAll('.cn-next-timeline-item')].map((item) => {
          const time = compact(item.querySelector('.cn-next-timeline-item-time')?.innerText || '');
          const content = compact(item.querySelector('.cn-next-timeline-item-content')?.innerText || '');
          const description = time && content.endsWith(time) ? content.slice(0, -time.length).trim() : content;
          return { time, description };
        }).filter((trace) => trace.time || trace.description);
        const signedTrace = traces.find((trace) => /已签收|签收成功|签收人/.test(trace.description));
        const signedStatus = /签收/.test(packageStatus) || signedTrace ? '已签收' : packageStatus;
        return { carrier, trackingNo, packageStatus, signedStatus, signedAt: signedTrace?.time || '', receivingOutlet: outletFrom(traces), latestTrace: traces[0]?.description || '', traces };
      }).filter((item) => item.trackingNo || item.carrier || item.traces.length);
    });
    if (!packages.length) {
      return { returnId: record.编号, kind: 'original_shipment', lookupStatus: 'not_found', carrier: record.原发快递 || '', trackingNo: record.原发运单号 || '', latestTrace: '', traces: [], packages: [], signedStatus: '', signedAt: '', receivingOutlet: '', error: '该原发货订单还没有原发运单或物流轨迹', sourceUrl: page.url(), raw: {} };
    }
    const expected = normalizeWaybill(record.原发运单号);
    const primary = packages.find((pkg) => expected && normalizeWaybill(pkg.trackingNo) === expected) || packages[0];
    return {
      returnId: record.编号, kind: 'original_shipment', lookupStatus: 'success', carrier: primary.carrier, trackingNo: primary.trackingNo,
      latestTrace: primary.latestTrace, traces: primary.traces, packages, signedStatus: primary.signedStatus, signedAt: primary.signedAt,
      receivingOutlet: primary.receivingOutlet, sourceUrl: page.url(), raw: { packages }
    };
  } catch (error) {
    if (error.code === 'AUTH_REQUIRED') throw error;
    return { returnId: record.编号, kind: 'original_shipment', lookupStatus: 'error', carrier: record.原发快递 || '', trackingNo: record.原发运单号 || '', error: error.message, traces: [], packages: [], raw: {} };
  }
}
