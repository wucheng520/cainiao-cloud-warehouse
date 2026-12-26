import { buildJushuitanStatusNodes, buildMergedTimeline } from '../shared/waybill-merge.mjs';
import { hasUsableOriginalLogistics } from '../shared/policy.mjs';

const api = window.refundDesk;
if (api?.platform === 'fnos') {
  document.querySelectorAll('[data-desktop-only]').forEach(element => { element.hidden = true; });
  document.querySelectorAll('[data-nas-only]').forEach(element => { element.hidden = false; });
  document.getElementById('backToWarehouseBtn').addEventListener('click', () => api.openHome());
}

const state = {
  rows: [], dashboard: null, bootstrap: null, currentView: 'returns', currentId: null, drawerFocus: 'shipping',
  filters: { search: '', status: '', type: '', warehouse: '', quick: 'all' },
  columnFilters: { order: '', age: '', logistics: '', store: '', buyer: '', quantity: '' },
  automation: { running: false, mode: '', stage: '', message: '', step: 0, totalSteps: 6 }, overlay: false
};

const SYNC_STEPS = Object.freeze([
  '登录并导出销退单',
  '导入销退单',
  '导出订单管理',
  '核对平台单号和原发运单',
  '更新原发物流',
  '保存同步结果'
]);

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const first = (...values) => values.find((value) => value != null && String(value).trim() !== '') ?? '';

function toast(message, type = 'info', timeout = 3600) {
  const node = document.createElement('div');
  node.className = `toast ${type}`;
  node.textContent = message;
  $('#toastStack').append(node);
  setTimeout(() => node.remove(), timeout);
}

function formatDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(date).replace(/\//g, '-');
}

function splitCreated(value) {
  const text = String(value || '');
  const match = text.match(/^(\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?)\s*(.*)$/);
  return match ? { date: match[1].replace(/[年月/.]/g, '-').replace(/日$/, ''), time: match[2] } : { date: text || '创建时间未识别', time: '' };
}

function statusClass(status) {
  if (/已入库|已完成|已关闭|已取消/.test(status)) return 'green';
  if (/拦截|异常|拒签/.test(status)) return 'orange';
  if (/完成|成功/.test(status)) return 'green';
  return '';
}

function destinationClass(value) {
  if (value === '金华云仓') return 'jinhua';
  if (value === '上海仓') return '';
  if (value === '杭州仓') return 'hangzhou';
  return 'uncertain';
}

function logiState(row) {
  if (!row.logistics) {
    if (row.原发运单号) return `
      <div class="logi-card"><i class="logi-dot"></i><div><div class="logi-main mono">${esc(row.原发快递 || '承运商待读取')} · ${esc(row.原发运单号)}</div><div class="logi-trace">原发货运单已识别，等待读取物流轨迹</div></div></div>`;
    return '<span class="order-muted">尚未取得原发运单</span>';
  }
  const logistics = row.logistics;
  if (logistics.status === 'success' && logistics.verification?.status !== 'mismatch') {
    return `
      <div class="logi-card"><i class="logi-dot success"></i><div><div class="logi-main">${esc(logistics.carrier || row.原发快递 || '快递')} · <span class="mono">${esc(logistics.trackingNo || row.原发运单号 || '')}</span></div><div class="logi-trace">${esc(logistics.latestTrace || '已读取物流，暂无轨迹文字')}</div></div></div>`;
  }
  return `
    <div class="logi-card"><i class="logi-dot error"></i><div><div class="logi-main">${logistics.verification?.status === 'mismatch' ? '发货轨迹待核对' : logistics.status === 'not_found' ? '未读取到轨迹' : '物流读取失败'}</div><div class="logi-trace">${esc(logistics.verification?.status === 'mismatch' ? '返回的轨迹不属于当前原发运单，请刷新物流' : logistics.error || '可打开详情重试')}</div></div></div>`;
}

function mergedLogisticsCell(row) {
  const shippingMismatch = row.logistics?.verification?.status === 'mismatch';
  const trustedShippingLogistics = shippingMismatch ? null : row.logistics;
  const shippingCarrier = row.原发快递 || trustedShippingLogistics?.carrier || '';
  const shippingTracking = row.原发运单号 || trustedShippingLogistics?.trackingNo || '';
  if (row.waybillMerge?.state === 'merged') {
    const timeline = buildMergedTimeline({ merge: row.waybillMerge, logistics: row.logistics, returnLogistics: row.returnLogistics });
    const carrier = row.waybillMerge.carrier || shippingCarrier || row.退回快递 || '';
    const tracking = row.waybillMerge.trackingNo || shippingTracking || row.退货运单号 || '';
    const latest = timeline.latestTrace || (timeline.shippingMismatch ? '发货轨迹待核对，请刷新物流' : row.logistics && row.logistics.status !== 'success' ? row.logistics.error || '原发物流待读取' : '');
    return `<div class="parcel-link-list">
      <div class="parcel-link-row same-waybill-row" title="发货与退货为同一运单">
        <div class="parcel-link-info same-waybill-info">
          <span class="same-waybill-roles"><span class="parcel-color-title shipping">发货</span><span class="parcel-color-title return">退货</span></span>
          <span class="same-waybill-copy">
            <span class="parcel-link-waybill"><b title="${esc(carrier)}">${esc(carrier || '承运商待读取')}</b><em class="mono" title="${esc(tracking)}">${esc(tracking || '运单号待读取')}</em></span>
            ${latest ? `<span class="same-waybill-summary" title="${esc(latest)}">最新：${esc(latest)}</span>` : ''}
          </span>
        </div>
        <button class="parcel-logi-btn unified" data-action="detail" data-focus="same" data-id="${row.编号}" title="查看同一运单的发货与退货物流">看物流</button>
      </div>
    </div>`;
  }
  const carrierConflict = row.waybillMerge?.state === 'carrier_conflict';
  return `<div class="parcel-link-list">
    <div class="parcel-link-row return-row">
      <div class="parcel-link-info">
        <span class="parcel-color-title return">退货物流</span>
        <span class="parcel-link-waybill"><b title="${esc(row.退回快递 || '')}">${esc(row.退回快递 || '快递未登记')}</b><em class="mono" title="${esc(row.退货运单号 || '')}">${esc(row.退货运单号 || '无运单号')}</em></span>
      </div>
      <button class="parcel-logi-btn return" data-action="detail" data-focus="return" data-id="${row.编号}">看退货物流</button>
    </div>
    <div class="parcel-link-row shipping-row">
      <div class="parcel-link-info">
        <span class="parcel-color-title shipping">发货物流</span>
        <span class="parcel-link-waybill"><b title="${esc(shippingCarrier || '')}">${esc(shippingCarrier || '承运商待读取')}</b><em class="mono" title="${esc(shippingTracking || '')}">${esc(shippingTracking || '待补原发运单')}</em></span>
      </div>
      <button class="parcel-logi-btn shipping" data-action="detail" data-focus="shipping" data-id="${row.编号}">看发货物流</button>
    </div>
    ${carrierConflict ? `<span class="waybill-merge-warning" title="运单号相同，但发货与退货记录的承运商不一致">单号相同，承运商不一致，未合并</span>` : ''}
    ${shippingMismatch ? '<span class="waybill-merge-warning" title="已存发货轨迹的运单号与当前原发运单不一致">发货轨迹不属于本单，待刷新核对</span>' : ''}
  </div>`;
}

function rowTemplate(row) {
  const created = splitCreated(row.创建时间);
  const compensation = row.tag?.compensationRequired;
  const dest = row.destination || {};
  const status = row.销退状态 || '状态未知';
  const statusCode = statusClass(status);
  const platformOrders = String(row.平台单号 || '').split(/[,，]/).map((value) => value.trim()).filter(Boolean);
  const platformText = platformOrders.length > 1 ? `${platformOrders[0]} 等${platformOrders.length}个` : (platformOrders[0] || '—');
  const ids = [
    row.菜鸟单号 ? `<b class="primary-id">菜鸟：${esc(row.菜鸟单号)}</b>` : '',
    row.仓储单号 ? `<span>仓储：${esc(row.仓储单号)}</span>` : '',
    row.ERP单号 ? `<span>ERP：${esc(row.ERP单号)}</span>` : '',
    `<span title="${esc(row.平台单号 || '')}">平台：${esc(platformText)}</span>`
  ].join('') || '<span class="order-muted">未识别入库单号</span>';
  return `<tr class="${compensation ? 'row-red' : ''} ${dest.anomaly ? 'row-anomaly' : ''}" data-id="${row.编号}">
    <td><button class="order-link" data-action="detail" data-id="${row.编号}" title="查看详情与物流">${ids}</button></td>
    <td><div class="time-main">${esc(created.date)}</div><div class="time-detail">${esc(created.time)}</div><span class="age-tag ${row.tag?.level || 'green'}">${esc(row.tag?.text || '创建时间不确定')}</span></td>
    <td>${mergedLogisticsCell(row)}</td>
    <td>
      <span class="dest-badge ${dest.anomaly ? 'anomaly' : destinationClass(dest.predicted)}">${dest.anomaly ? '⚠ ' : ''}${esc(dest.predicted || '不确定')}</span>
      ${dest.anomaly ? `<span class="anomaly-flag">实际物流与默认仓不一致</span>` : `<span class="dest-default">${esc(dest.defaultBasis || '')}</span>`}
    </td>
    <td><span class="status-pill ${statusCode}">${esc(status)}</span>${row.运输状态 && row.运输状态 !== '--' ? `<span class="cell-sub">${esc(row.运输状态)}</span>` : ''}</td>
    <td><div class="cell-strong">${esc(row.线上店铺 || '—')}</div>${row.退货仓 ? `<span class="cell-sub">入库仓：${esc(row.退货仓)}</span>` : ''}</td>
    <td><div class="buyer-text">${esc(row.买家信息 || '—')}</div></td>
    <td><span class="status-pill gray">${esc(row.销退类型 || '—')}</span></td>
    <td><div class="cell-strong">${esc(row.数量 || '—')}</div>${row.货品信息 ? `<div class="goods-info">${esc(row.货品信息)}</div>` : ''}</td>
    <td><div class="row-actions"><button class="row-link" data-action="detail" data-id="${row.编号}">查看详情</button><button class="row-link warn" data-action="page">打开菜鸟 ↗</button></div></td>
  </tr>`;
}

function filteredRows() {
  const { search, status, type, warehouse, quick } = state.filters;
  const query = search.trim().toLowerCase();
  const columns = state.columnFilters;
  const contains = (value, needle) => String(value || '').toLowerCase().includes(needle);
  const orderQuery = columns.order.trim().toLowerCase();
  const logisticsQuery = columns.logistics.trim().toLowerCase();
  const buyerQuery = columns.buyer.trim().toLowerCase();
  return state.rows.filter((row) => {
    if (orderQuery && ![row.菜鸟单号, row.仓储单号, row.ERP单号, row.平台单号, row.原发货单号, row.原交易单号].some((value) => contains(value, orderQuery))) return false;
    if (columns.age === 'red' && !row.tag?.compensationRequired) return false;
    if (columns.age === 'green' && row.tag?.level !== 'green') return false;
    if (columns.age === 'neutral' && row.tag?.level !== 'neutral') return false;
    if (logisticsQuery) {
      const trustedLogistics = row.logistics?.verification?.status === 'mismatch' ? null : row.logistics;
      const logisticsText = [row.退回快递, row.退货运单号, row.原发快递, row.原发运单号, trustedLogistics?.carrier, trustedLogistics?.trackingNo, trustedLogistics?.latestTrace, trustedLogistics?.status].join(' ');
      if (!contains(logisticsText, logisticsQuery)) return false;
    }
    if (columns.store && row.线上店铺 !== columns.store) return false;
    if (buyerQuery && !contains(row.买家信息, buyerQuery)) return false;
    if (columns.quantity && String(row.数量 ?? '') !== columns.quantity) return false;
    if (status && row.销退状态 !== status) return false;
    if (type && row.销退类型 !== type) return false;
    if (warehouse && (row.destination?.predicted || '不确定') !== warehouse) return false;
    if (quick === 'compensation' && !row.tag?.compensationRequired) return false;
    if (quick === 'anomaly' && !row.destination?.anomaly) return false;
    if (quick === 'pending' && hasUsableOriginalLogistics(row)) return false;
    if (quick === 'platform' && row.平台单号) return false;
    if (!query) return true;
    return [row.菜鸟单号, row.仓储单号, row.ERP单号, row.平台单号, row.退货运单号, row.原发运单号, row.原发货单号, row.线上店铺, row.退回快递, row.买家信息, row.货品信息, row.销退类型]
      .some((value) => String(value || '').toLowerCase().includes(query));
  });
}

function renderTable() {
  const rows = filteredRows();
  $('#returnsBody').innerHTML = rows.map(rowTemplate).join('');
  $('#emptyState').hidden = state.rows.length > 0;
  const dataLocation = api.platform === 'fnos' ? '飞牛数据库' : '本机数据库';
  $('#tableFootNote').textContent = rows.length
    ? `当前显示 ${rows.length} 项；所有金额、时间、商品与买家原始文字均保存在${dataLocation}`
    : `数据保存在${dataLocation}`;
}

function updateFilterOptions() {
  const statuses = [...new Set(state.rows.map((row) => row.销退状态).filter(Boolean))].sort();
  const types = [...new Set(state.rows.map((row) => row.销退类型).filter(Boolean))].sort();
  const stores = [...new Set(state.rows.map((row) => row.线上店铺).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const quantities = [...new Set(state.rows.map((row) => String(row.数量 ?? '').trim()).filter(Boolean))].sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));
  const currentStatus = $('#statusFilter').value;
  const currentType = $('#typeFilter').value;
  const currentStore = $('#storeFilter').value;
  const currentQuantity = $('#quantityFilter').value;
  $('#statusFilter').innerHTML = `<option value="">状态</option>${statuses.map((value) => `<option value="${esc(value)}">${esc(value)}</option>`).join('')}`;
  $('#typeFilter').innerHTML = `<option value="">销退类型</option>${types.map((value) => `<option value="${esc(value)}">${esc(value)}</option>`).join('')}`;
  $('#storeFilter').innerHTML = `<option value="">线上店铺</option>${stores.map((value) => `<option value="${esc(value)}">${esc(value)}</option>`).join('')}`;
  $('#quantityFilter').innerHTML = `<option value="">数量</option>${quantities.map((value) => `<option value="${esc(value)}">${esc(value)}</option>`).join('')}`;
  if (statuses.includes(currentStatus)) $('#statusFilter').value = currentStatus;
  if (types.includes(currentType)) $('#typeFilter').value = currentType;
  if (stores.includes(currentStore)) $('#storeFilter').value = currentStore;
  if (quantities.includes(currentQuantity)) $('#quantityFilter').value = currentQuantity;
}

function renderCounts() {
  const rows = state.rows;
  const data = state.dashboard || {};
  const compensation = data.compensation ?? rows.filter((row) => row.tag?.compensationRequired).length;
  const anomalies = data.anomalies ?? rows.filter((row) => row.destination?.anomaly).length;
  $('#countAll').textContent = rows.length;
  $('#countComp').textContent = compensation;
  $('#countAnomaly').textContent = anomalies;
  $('#countPending').textContent = data.pendingLogistics ?? rows.filter((row) => !hasUsableOriginalLogistics(row)).length;
  $('#countPlatform').textContent = rows.filter((row) => !row.平台单号).length;
}

async function loadData({ quiet = false } = {}) {
  try {
    const [dashboard, rows] = await Promise.all([api.dashboard(), api.listReturns()]);
    state.dashboard = dashboard;
    state.rows = rows;
    updateFilterOptions();
    renderCounts();
    renderTable();
  } catch (error) {
    if (!quiet) toast(`读取本机数据失败：${error.message}`, 'error', 6000);
  }
}

function syncText() {
  const button = $('#topSyncBtn');
  const automation = state.automation;
  const account = $('#accountState');
  if (automation.running) {
    button.disabled = true; button.classList.add('running'); button.querySelector('span:last-child').textContent = '正在运行';
    const step = Number(automation.step || 0); const total = Number(automation.totalSteps || SYNC_STEPS.length);
    const stepLabel = automation.stepLabel || SYNC_STEPS[Math.max(0, step - 1)] || '';
    const topText = step ? `步骤 ${step}/${total} · ${stepLabel}` : (automation.message || '正在运行');
    account.classList.add('running'); account.innerHTML = `<span class="dot amber"></span><span>${esc(topText)}</span>`;
  } else {
    button.disabled = false; button.classList.remove('running'); button.querySelector('span:last-child').textContent = '立即同步';
    account.classList.remove('running'); updateLoginState();
  }
  $('#busyOverlay').hidden = !state.overlay;
  if (!state.overlay) return;
  const isSync = automation.mode === 'sync';
  const total = Number(automation.totalSteps || SYNC_STEPS.length);
  const step = Math.max(1, Math.min(total, Number(automation.step || 1)));
  const progressWithinStep = automation.current && automation.total ? automation.current / automation.total : 0.12;
  const percent = Math.min(100, Math.max(4, ((step - 1 + progressWithinStep) / total) * 100));
  $('#busyTitle').textContent = isSync ? '正在同步菜鸟数据' : (automation.message || '正在运行');
  let detail = automation.message || '请保持程序运行';
  if (automation.current && automation.total && !detail.includes(`${automation.current}/${automation.total}`)) detail += `（${automation.current}/${automation.total}）`;
  $('#busyText').textContent = detail;
  $('#busyStepCount').textContent = isSync ? `当前步骤 ${step}/${total}` : '';
  $('#busyProgress').style.width = `${isSync ? percent : 35}%`;
  $('#busySteps').innerHTML = isSync ? SYNC_STEPS.map((label, index) => {
    const number = index + 1; const status = number < step ? 'done' : number === step ? 'current' : '';
    return `<li class="${status}"><b>${number < step ? '✓' : number}</b><span>${esc(label)}</span></li>`;
  }).join('') : '';
}

function updateLoginState() {
  const value = state.bootstrap?.settings?.loginState || '未登录';
  const node = $('#accountState');
  const ok = value === '已登录'; const waiting = /等待/.test(value); const failed = /失败/.test(value);
  node.innerHTML = `<span class="dot ${ok ? 'green' : waiting ? 'amber' : failed ? 'red' : 'gray'}"></span><span>${esc(value)}</span>`;
}

function showView(name) {
  state.currentView = name;
  $$('.nav-item').forEach((item) => item.classList.toggle('active', item.dataset.view === name));
  $$('.view').forEach((view) => view.classList.toggle('active', view.id === `view-${name}`));
  $('.main-area').scrollTop = 0;
  if (name === 'runs') loadRuns();
  if (name === 'settings') fillSettings();
}

async function loadRuns() {
  try {
    const runs = await api.listRuns();
    const kind = { 'full-sync': '每日同步', login: '登录' };
    const trigger = { scheduled: '定时任务', manual: '手动操作' };
    $('#runList').innerHTML = runs.length ? runs.map((run) => {
      const stats = run.stats || {};
      const detail = stats.returns ? `销退单 ${stats.returns.rows} 条，订单 ${stats.orders?.rows || 0} 条，物流成功 ${stats.logistics?.success || 0} 单` : '';
      return `<div class="run-item"><div class="run-symbol ${run.status}">${run.status === 'success' ? '✓' : run.status === 'failed' ? '!' : '↻'}</div><div><strong>${esc(kind[run.kind] || run.kind)} · ${esc(trigger[run.trigger_type] || run.trigger_type)}</strong><small>${esc(formatDateTime(run.started_at))}</small></div><div><strong>${run.status === 'success' ? '同步成功' : run.status === 'failed' ? '同步失败' : '正在运行'}</strong><small>${esc(run.finished_at ? formatDateTime(run.finished_at) : '—')}</small></div><div class="run-message">${esc(run.message || detail || '—')}</div><div class="run-message">${esc(detail || '')}</div></div>`;
    }).join('') : '<div class="empty-state" style="position:static;min-height:300px"><h3>还没有同步记录</h3><p>运行一次同步后，这里会显示结果。</p></div>';
  } catch (error) { toast(`读取同步记录失败：${error.message}`, 'error'); }
}

function fillSettings() {
  const settings = state.bootstrap?.settings || {};
  const credential = state.bootstrap?.credential || {};
  $('#scheduleEnabled').checked = Boolean(settings.scheduleEnabled);
  $('#scheduleTime').value = settings.scheduleTime || '21:00';
  $('#initialYear').value = settings.initialImportYear || new Date().getFullYear();
  $('#thresholdDays').value = settings.thresholdDays || 15;
  $('#thresholdEcho').textContent = settings.thresholdDays || 15;
  $('#accountInput').value = credential.account || '';
  $('#passwordInput').value = '';
  $('#credentialBanner').innerHTML = `<span class="dot ${credential.hasSaved ? 'green' : credential.available ? 'gray' : 'amber'}"></span><span>${esc(credential.message || '')}${credential.hasSaved ? '；已保存账号密码' : ''}</span>`;
  $('#appVersion').textContent = state.bootstrap?.appInfo?.version || '—';
  $('#appPlatform').textContent = state.bootstrap?.appInfo?.platform || '—';
  $('#dataFolder').textContent = state.bootstrap?.appInfo?.dataDir || '—';
}

async function saveSettings() {
  try {
    const result = await api.saveSettings({
      scheduleEnabled: $('#scheduleEnabled').checked, scheduleTime: $('#scheduleTime').value,
      initialImportYear: Number($('#initialYear').value), thresholdDays: Number($('#thresholdDays').value),
      ...(api.platform === 'fnos' ? {} : { account: $('#accountInput').value, password: $('#passwordInput').value })
    });
    state.bootstrap.credential = result.credential;
    state.bootstrap.settings.scheduleEnabled = $('#scheduleEnabled').checked;
    state.bootstrap.settings.scheduleTime = $('#scheduleTime').value;
    state.bootstrap.settings.initialImportYear = Number($('#initialYear').value);
    state.bootstrap.settings.thresholdDays = Number($('#thresholdDays').value);
    fillSettings(); await loadData({ quiet: true }); toast('设置已保存', 'success');
  } catch (error) { toast(error.message, 'error', 5000); }
}

async function clearCredentials() {
  try {
    const input = { ...state.bootstrap.settings, scheduleEnabled: $('#scheduleEnabled').checked, scheduleTime: $('#scheduleTime').value, initialImportYear: Number($('#initialYear').value), thresholdDays: Number($('#thresholdDays').value), clearCredentials: true };
    const result = await api.saveSettings(input); state.bootstrap.credential = result.credential; fillSettings(); toast('已清除保存的账号密码', 'success');
  } catch (error) { toast(error.message, 'error'); }
}

async function openLogin() {
  try { await api.openLogin(); toast('登录窗口正在打开，请在该窗口完成登录或验证', 'info'); }
  catch (error) { toast(error.message, 'error'); }
}

async function startSync() {
  try { state.overlay = true; state.automation = { running: true, mode: 'sync', stage: '', message: '正在准备同步' }; syncText(); await api.runSync(); }
  catch (error) { state.overlay = false; state.automation.running = false; syncText(); toast(error.message, 'error'); }
}

async function importFile(kind) {
  try {
    const result = await api.importFile(kind);
    if (result.canceled) return;
    const message = kind === 'jst-returns'
      ? `聚水潭退货物流已导入 ${result.stats.rows} 条，匹配 ${result.stats.matchedReturns} 张销退单`
      : `${kind === 'orders' ? '订单管理' : '销退单'}已导入 ${result.stats.rows} 条`;
    toast(message, 'success');
    await loadData({ quiet: true });
  } catch (error) { toast(`导入失败：${error.message}`, 'error', 6500); }
}

function renderDrawer(row, focus = 'shipping') { return renderWideDrawer(row, focus); }

const TRACK_SOURCE_META = Object.freeze({
  shipping: { label: '发货轨迹', className: 'shipping' },
  return: { label: '聚水潭', className: 'return' },
  both: { label: '两路一致', className: 'both' }
});

function trackSourceTag(source) {
  const meta = TRACK_SOURCE_META[source] || TRACK_SOURCE_META.shipping;
  return `<span class="track-source-tag ${meta.className}">${meta.label}</span>`;
}

function jushuitanStatusNodesHtml(returnLogistics) {
  return buildJushuitanStatusNodes(returnLogistics).map((event, index) => `<div class="track-event ${index === 0 ? 'latest' : ''} source-return"><i></i><div><h4>${esc(event.title)}${trackSourceTag('return')}</h4><p>${esc(event.detail)}</p><time>${esc(event.timeLabel || event.time || '时间未提供')}</time></div></div>`).join('');
}

function sameWaybillTimelineHtml(merge, timeline, logistics, returnLogistics) {
  const notices = [];
  if (logistics && logistics.status !== 'success') {
    notices.push(`<div class="alert-box warn merged-track-alert"><b>原发物流待读取</b><span>${esc(logistics.error || '暂未读取到原发物流轨迹，可以点击刷新物流重试。')}</span></div>`);
  } else if (!logistics && timeline.hasReturnData) {
    notices.push('<div class="alert-box warn merged-track-alert"><b>原发物流待读取</b><span>尚未读取原发物流，当前展示已取得的退货节点，可点击刷新物流读取。</span></div>');
  }
  if (timeline.shippingMismatch) {
    notices.push(`<div class="alert-box warn merged-track-alert"><b>发货轨迹待核对</b><span>订单管理返回的轨迹运单号为 ${esc(timeline.mismatchTrackingNo || '另一单号')}，与当前同一运单号不一致，这段轨迹没有混入全程物流，可刷新物流重新读取。</span></div>`);
  }
  if (!timeline.hasReturnData && timeline.hasShippingData) {
    notices.push('<div class="alert-box warn merged-track-alert"><b>退货节点待补充</b><span>聚水潭售后表中暂无这张销退单的退货签收或进仓记录，当前展示发货物流轨迹。</span></div>');
  }
  if (timeline.statusConflict) {
    notices.push(`<div class="alert-box danger merged-track-alert"><b>物流状态待核对</b><span>${esc(timeline.conflictMessage || '两个来源的最新物流状态不一致，请核对实际物流。')}</span></div>`);
  }
  const latest = timeline.latest;
  const summary = `<div class="track-summary-grid unified-summary-grid">
    <div><span>承运商</span><strong>${esc(merge.carrier || '—')}</strong></div>
    <div><span>同一运单号</span><strong class="mono">${esc(merge.trackingNo || '—')}</strong></div>
    <div><span>当前状态</span><strong>${esc(latest?.title || '暂无轨迹')}</strong></div>
    <div><span>最新动态时间</span><strong>${esc(latest?.time || '—')}</strong></div>
  </div>`;
  const events = timeline.events.map((event, index) => `<div class="track-event ${index === 0 ? 'latest' : ''} source-${event.source}"><i></i><div><h4>${esc(event.title)}${trackSourceTag(event.source)}</h4><p>${esc(event.detail)}</p><time>${esc(event.timeLabel || event.time || '时间未提供')}</time></div></div>`).join('');
  const empty = '<div class="track-empty"><strong>同一运单已识别，暂无可用物流轨迹</strong><p>可以点击上方“刷新物流”重新读取，或导入最新的聚水潭售后表补充退货节点。</p></div>';
  return `${notices.join('')}${summary}${events ? `<div class="track-events unified-events">${events}</div>` : empty}`;
}

function renderWideDrawer(row, focus = 'shipping') {
  if (!row) return;
  const merge = row.waybillMerge || {};
  const isSameMode = focus === 'same' && merge.state === 'merged';
  const mode = isSameMode ? 'same' : focus === 'return' ? 'return' : 'shipping';
  const isReturnMode = mode === 'return';
  const tag = row.tag || {}; const dest = row.destination || {}; const logistics = row.logistics; const returnLogistics = row.returnLogistics;
  $('#drawerTitle').textContent = row.菜鸟单号 || row.仓储单号 || row.ERP单号 || '销退单详情';
  $('#drawerHeadStatus').innerHTML = `<span class="age-tag ${tag.level || 'green'}">${esc(tag.text || '')}</span><span class="status-pill ${statusClass(row.销退状态)}">${esc(row.销退状态 || '状态未知')}</span>${row.销退类型 ? `<span class="status-pill gray">${esc(row.销退类型)}</span>` : ''}<span class="status-pill green">${esc(row.退回快递 || '快递未登记')}</span>`;

  const fact = (label, value, className = '') => `<div class="detail-fact ${className}"><dt>${esc(label)}</dt><dd>${value || '—'}</dd></div>`;
  let timelineHtml = '';
  if (isSameMode) {
    const mergedTimeline = buildMergedTimeline({ merge, logistics, returnLogistics });
    timelineHtml = sameWaybillTimelineHtml(merge, mergedTimeline, logistics, returnLogistics);
  } else if (isReturnMode) {
    if (returnLogistics) {
      const statusNodes = jushuitanStatusNodesHtml(returnLogistics);
      timelineHtml = `
        <div class="track-summary-grid return-summary-grid">
          <div><span>退货快递</span><strong>${esc(returnLogistics.carrier || row.退回快递 || '快递未登记')}</strong></div>
          <div><span>退货运单号</span><strong class="mono">${esc(returnLogistics.trackingNo || row.退货运单号 || '—')}</strong></div>
          <div><span>退货物流状态</span><strong>${esc(returnLogistics.logisticsStatus || '暂无')}</strong></div>
          <div><span>货物状态</span><strong>${esc(returnLogistics.goodsStatus || '暂无')}</strong></div>
          <div><span>退货签收时间</span><strong>${esc(returnLogistics.signedAt || '—')}</strong></div>
          <div><span>进仓时间</span><strong>${esc(returnLogistics.receiptTime || '—')}</strong></div>
          <div class="span-2"><span>收货仓</span><strong>${esc(returnLogistics.receivingWarehouse || '—')}</strong></div>
        </div>
        <div class="return-track-notice sourced"><span>聚水潭</span><h4>退货状态节点</h4><p>售后单号 ${esc(returnLogistics.aftersaleNo || '—')} · 售后状态 ${esc(returnLogistics.aftersaleStatus || '—')} · 以下为聚水潭导出记录的状态，不替代快递逐条扫描轨迹。</p></div>
        ${statusNodes ? `<div class="track-events return-events">${statusNodes}</div>` : '<div class="track-empty"><p>聚水潭售后单暂未提供状态信息。</p></div>'}`;
    } else timelineHtml = `
      <div class="track-summary-grid return-summary-grid">
        <div><span>退货快递</span><strong>${esc(row.退回快递 || '快递未登记')}</strong></div>
        <div><span>退货运单号</span><strong class="mono">${esc(row.退货运单号 || '未登记运单号')}</strong></div>
        <div><span>当前销退状态</span><strong>${esc(row.销退状态 || '未知')}</strong></div>
        <div><span>预计退货仓</span><strong>${esc(dest.predicted || '不确定')}</strong></div>
        <div class="span-2"><span>仓库判断依据</span><strong>${esc(dest.basis || '暂无')}</strong></div>
      </div>
      <div class="return-track-notice">
        <span>退货包裹</span>
        <h4>退货物流轨迹待读取</h4>
        <p>当前已从销退单取得退货快递、退货运单号和预计退货仓。这里只展示退货包裹，不会混用原发货包裹的轨迹。</p>
      </div>`;
  } else if (!logistics) {
    timelineHtml = `<div class="track-empty"><strong>尚未读取原发物流</strong><p>${row.原发运单号 ? `已识别原发运单 ${esc(row.原发运单号)}，点击上方“刷新物流”读取。` : '先核对平台单号和原发货单，再刷新原发物流。'}</p></div>`;
  } else if (logistics.status === 'success' && logistics.verification?.status === 'mismatch') {
    const verification = logistics.verification;
    const actual = verification.actualTrackingNos?.join('、') || logistics.trackingNo || '未知';
    const expected = verification.expectedTrackingNos?.join('、') || row.原发运单号 || '未知';
    timelineHtml = `<div class="alert-box warn merged-track-alert"><b>发货轨迹待核对</b><span>已存轨迹的运单号为 ${esc(actual)}，与当前销退单的原发运单 ${esc(expected)} 不一致，这段轨迹属于其他订单，已拦截，不显示为有效物流，也不参与仓库判断。请点击“刷新物流”重新读取。</span></div><div class="track-empty"><strong>原发轨迹不属于本单</strong><p>错误轨迹已隐藏，刷新后会按当前原发货单重新读取。</p></div>`;
  } else if (logistics.status !== 'success') {
    timelineHtml = `<div class="track-empty"><strong>${logistics.status === 'not_found' ? '暂未读取到物流轨迹' : '物流读取失败'}</strong><p>${esc(logistics.error || '可以核对原发货单后重试。')}</p></div>`;
  } else {
    const packageList = Array.isArray(logistics.packages) && logistics.packages.length ? logistics.packages : [logistics];
    timelineHtml = packageList.map((pkg, packageIndex) => {
      const traces = Array.isArray(pkg.traces) ? pkg.traces : [];
      const events = traces.map((trace, index) => {
        const text = String(trace.description || trace.desc || trace.content || trace || '').trim();
        const matched = text.match(/^([^，,。]{1,22})[，,]\s*(.*)$/);
        const title = matched ? matched[1] : '物流动态';
        const detail = matched ? matched[2] : text;
        return `<div class="track-event ${index === 0 ? 'latest' : ''}"><i></i><div><h4>${esc(title)}</h4><p>${esc(detail)}</p><time>${esc(trace.time || '时间未提供')}</time></div></div>`;
      }).join('');
      return `${packageList.length > 1 ? `<div class="track-package-title">包裹 ${packageIndex + 1}/${packageList.length}</div>` : ''}
        <div class="track-summary-grid">
          <div><span>承运商</span><strong>${esc(pkg.carrier || row.原发快递 || '—')}</strong></div>
          <div><span>原发运单</span><strong class="mono">${esc(pkg.trackingNo || row.原发运单号 || '—')}</strong></div>
          <div><span>签收状态</span><strong>${esc(pkg.signedStatus || pkg.packageStatus || '运输中')}</strong></div>
          <div><span>签收时间</span><strong>${esc(pkg.signedAt || '—')}</strong></div>
          <div class="span-2"><span>收货网点</span><strong>${esc(pkg.receivingOutlet || '物流未给出明确收货网点')}</strong></div>
        </div>
        ${events ? `<div class="track-events">${events}</div>` : '<div class="track-empty"><p>接口返回了运单信息，但暂无轨迹节点。</p></div>'}`;
    }).join('');
  }
  if (merge.state === 'carrier_conflict') {
    timelineHtml = `<div class="alert-box warn merged-track-alert"><b>未合并</b><span>运单号相同，但发货记录为“${esc(merge.shippingCarrier || '承运商缺失')}”，退货记录为“${esc(merge.returnCarrier || '承运商缺失')}”，两边承运商不一致，请核对后再处理。</span></div>${timelineHtml}`;
  }

  const compensationReason = tag.exemptionReason || (tag.compensationRequired ? '创建日期已满追赔阈值，仍需跟进' : tag.ageDays == null ? '创建时间未识别' : '未达到追赔条件');
  const tabsHtml = isSameMode
    ? '<div class="track-tabs same-waybill-tabs" aria-label="发货与退货同一运单"><div class="track-same-title"><span class="track-role-pill shipping">发货</span><span class="track-role-pill return">退货</span></div></div>'
    : `<div class="track-tabs"><button class="track-tab return ${isReturnMode ? 'active' : ''}" data-drawer-action="mode" data-mode="return">退货物流</button><button class="track-tab shipping ${isReturnMode ? '' : 'active'}" data-drawer-action="mode" data-mode="shipping">发货物流</button></div>`;
  const titleHtml = isSameMode
    ? '<div><span class="track-color-title both">同一运单</span><h3>全程物流</h3></div>'
    : `<div><span class="track-color-title ${isReturnMode ? 'return' : 'shipping'}">${isReturnMode ? '退货物流' : '发货物流'}</span><h3>${isReturnMode ? '退货包裹' : '原发货包裹'}</h3></div>`;
  const refreshHtml = isReturnMode ? '' : '<button class="btn blue-soft small" data-drawer-action="refresh">↻ 刷新物流</button>';
  const shippingQueried = logistics?.status === 'success'
    ? `原发物流读取：${esc(formatDateTime(logistics.queriedAt))}`
    : logistics?.queriedAt ? `原发物流${logistics.status === 'not_found' ? '未读取到轨迹' : '读取失败'}：${esc(formatDateTime(logistics.queriedAt))}` : '原发物流尚未读取';
  const queriedHtml = isSameMode
    ? `<div class="track-queried">${shippingQueried}${returnLogistics?.queriedAt ? `；退货记录导入：${esc(formatDateTime(returnLogistics.queriedAt))}` : '；尚未导入退货记录'}；只保留当前结果</div>`
    : (!isReturnMode && logistics?.queriedAt ? `<div class="track-queried">本次读取：${esc(formatDateTime(logistics.queriedAt))}；只保留当前结果</div>` : '');
  $('#drawerBody').innerHTML = `
    <div class="detail-workspace">
      <div class="detail-sheet">
        <section class="detail-section">
          <h3 class="detail-section-title">基本信息</h3>
          <dl class="detail-facts">
            ${fact('菜鸟入库单号', `<span class="mono value-blue">${esc(row.菜鸟单号 || '—')}</span>`, 'span-2')}
            ${fact('仓储单号', `<span class="mono">${esc(row.仓储单号 || '—')}</span>`, 'span-1')}
            ${fact('退货 ERP 单号', `<span class="mono">${esc(row.ERP单号 || '—')}</span>`)}
            ${fact('销退类型', esc(row.销退类型 || '—'))}
            ${fact('创建时间', esc(row.创建时间 || '—'))}
            ${fact('单据状态', `<span class="value-status ${statusClass(row.销退状态)}">${esc(row.销退状态 || '未知')}</span>`)}
            ${fact('运输状态', esc(row.运输状态 || '—'))}
            ${fact('线上店铺', esc(row.线上店铺 || '—'), 'span-2')}
            ${fact('退货快递', esc(row.退回快递 || '—'))}
            ${fact('退货运单号', `<span class="mono value-blue">${esc(row.退货运单号 || '—')}</span>`)}
          </dl>
        </section>

        <section class="detail-section">
          <h3 class="detail-section-title">退货去向与追赔</h3>
          <div class="decision-grid">
            <div class="decision-box destination-box"><span>预计退货仓</span><strong>${esc(dest.predicted || '不确定')}</strong><small>${dest.anomaly ? '实际依据已修正默认判断' : dest.confidence === 'default' ? '当前按默认规则判断' : dest.confidence === 'uncertain' ? '物流证据不足，等待确认' : '根据已取得的实际依据判断'}</small></div>
            <div class="decision-box compensation-box"><span>追赔判断</span><strong class="${tag.level || 'green'}">${esc(tag.text || '创建时间不确定')}</strong><small>${esc(compensationReason)}</small></div>
          </div>
          <div class="decision-basis-grid">
            <div><span>判断依据</span><p>${esc(dest.basis || '暂无')}</p></div>
            <div><span>默认规则</span><p>${esc(dest.defaultWarehouse || '不确定')} · ${esc(dest.defaultBasis || '暂无')}</p></div>
            ${dest.observed ? `<div><span>实际依据指向</span><p>${esc(dest.observed)}</p></div>` : ''}
          </div>
          ${dest.anomaly ? `<div class="alert-box warn"><b>去向异常</b><span>${esc(dest.anomalyReason || '实际依据与默认仓不一致')}</span></div>` : ''}${dest.anomalyReason && !dest.anomaly ? `<div class="alert-box warn"><b>提示</b><span>${esc(dest.anomalyReason)}</span></div>` : ''}
        </section>

        <section class="detail-section">
          <h3 class="detail-section-title">订单关联</h3>
          <dl class="detail-facts">
            ${fact('平台单号', `<span class="mono value-blue">${esc(row.平台单号 || '—')}</span>`, 'span-2')}
            ${fact('平台单号来源', esc(row.平台单号来源 === 'order_management' ? '订单管理匹配' : row.平台单号来源 === 'return_export' ? '销退单导出字段' : '尚未取得'))}
            ${fact('原发承运商', esc(row.原发快递 || '—'))}
            ${fact('原发货菜鸟单号', `<span class="mono">${esc(row.原发货单号 || '—')}</span>`, 'span-2')}
            ${fact('原发货仓储单号', `<span class="mono">${esc(row.原发货仓 || '—')}</span>`, 'span-2')}
            ${fact('原发货 ERP 单号', `<span class="mono">${esc(row.原发货ERP单号 || '—')}</span>`)}
            ${fact('原发货交易单号', `<span class="mono">${esc(row.原交易单号 || '—')}</span>`)}
            ${fact('原发运单号', `<span class="mono value-blue">${esc(row.原发运单号 || '—')}</span>`, 'span-2')}
          </dl>
          ${row.平台单号风险 ? `<div class="risk-flag relation-risk">⚠ ${esc(row.平台单号风险)}</div>` : ''}
        </section>

      </div>

      <aside class="track-panel mode-${mode}" id="drawerTimelinePanel">
        ${tabsHtml}
        <div class="track-title-row">
          ${titleHtml}
          ${refreshHtml}
        </div>
        <div class="track-panel-body">${timelineHtml}${queriedHtml}</div>
      </aside>
    </div>
    <div class="drawer-bottom-actions"><button class="btn ghost" data-drawer-action="page-returns">打开销退单网页 ↗</button><button class="btn ghost" data-drawer-action="page-orders">打开订单管理 ↗</button></div>`;
}

async function openDrawer(id, focus = '') {
  state.currentId = Number(id);
  state.drawerFocus = ['return', 'shipping', 'same'].includes(focus) ? focus : '';
  try {
    const row = await api.getReturn(state.currentId);
    if (!row) throw new Error('销退单不存在');
    if (!state.drawerFocus) state.drawerFocus = row.waybillMerge?.state === 'merged' ? 'same' : 'shipping';
    renderDrawer(row, state.drawerFocus);
    $('#drawerBackdrop').hidden = false;
    $('#detailDrawer').setAttribute('aria-hidden', 'false');
    requestAnimationFrame(() => {
      $('#detailDrawer').classList.add('open');
      if (['logistics', 'return', 'shipping', 'same'].includes(focus)) {
        const body = $('#drawerBody'); const target = $('#drawerTimelinePanel');
        if (body && target) body.scrollTop = Math.max(0, target.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 12);
      }
    });
  } catch (error) { toast(error.message, 'error'); }
}

function closeDrawer() {
  $('#detailDrawer').classList.remove('open');
  $('#detailDrawer').setAttribute('aria-hidden', 'true');
  setTimeout(() => { if (!$('#detailDrawer').classList.contains('open')) $('#drawerBackdrop').hidden = true; }, 260);
  state.currentId = null;
  state.drawerFocus = 'shipping';
}

async function refreshLogistics(id, triggerButton = null) {
  if (state.automation.running) { toast('已有浏览器任务正在运行，请稍后', 'warn'); return; }
  const original = triggerButton?.textContent;
  if (triggerButton) { triggerButton.disabled = true; triggerButton.textContent = '正在读取…'; }
  state.automation = { running: true, mode: 'logistics', stage: 'logistics', message: '正在读取原发货运单物流' }; syncText();
  try {
    const row = await api.refreshLogistics(id);
    if (state.currentId === Number(id)) {
      if (state.drawerFocus === 'same' && row.waybillMerge?.state !== 'merged') state.drawerFocus = 'shipping';
      renderDrawer(row, state.drawerFocus);
    }
    await loadData({ quiet: true });
    const ok = row.logistics?.status === 'success';
    const outcome = row.refreshOutcome || {};
    if (outcome.rejected) toast(`已拦截本次写入：${outcome.error || '返回的轨迹不属于当前销退单'}`, 'warn', 6500);
    else if (outcome.preservedPrevious) toast(`本次刷新未成功，已保留上次物流结果${outcome.error ? `：${outcome.error}` : ''}`, 'warn', 6000);
    else toast(ok ? '原发货运单物流已刷新' : row.logistics?.error || '暂未读取到物流', ok ? 'success' : 'warn', 4500);
  } catch (error) { toast(`刷新物流失败：${error.message}`, 'error', 6000); }
  finally { if (triggerButton?.isConnected) { triggerButton.disabled = false; triggerButton.textContent = original || '↻ 刷新物流'; } state.automation.running = false; state.automation.message = ''; syncText(); }
}

function bindEvents() {
  $$('.nav-item').forEach((item) => item.addEventListener('click', () => showView(item.dataset.view)));
  $('#searchInput').addEventListener('input', (event) => { state.filters.search = event.target.value; renderTable(); });
  $('#statusFilter').addEventListener('change', (event) => { state.filters.status = event.target.value; renderTable(); });
  $('#typeFilter').addEventListener('change', (event) => { state.filters.type = event.target.value; renderTable(); });
  $('#warehouseFilter').addEventListener('change', (event) => { state.filters.warehouse = event.target.value; renderTable(); });
  const textColumnFilters = { order: 'orderColumnFilter', logistics: 'logisticsColumnFilter', buyer: 'buyerColumnFilter' };
  for (const [key, id] of Object.entries(textColumnFilters)) $('#' + id).addEventListener('input', (event) => { state.columnFilters[key] = event.target.value; renderTable(); });
  $('#ageFilter').addEventListener('change', (event) => { state.columnFilters.age = event.target.value; renderTable(); });
  $('#storeFilter').addEventListener('change', (event) => { state.columnFilters.store = event.target.value; renderTable(); });
  $('#quantityFilter').addEventListener('change', (event) => { state.columnFilters.quantity = event.target.value; renderTable(); });
  $('#resetFilters').addEventListener('click', () => {
    state.filters = { search: '', status: '', type: '', warehouse: '', quick: 'all' };
    state.columnFilters = { order: '', age: '', logistics: '', store: '', buyer: '', quantity: '' };
    for (const id of ['searchInput', 'orderColumnFilter', 'logisticsColumnFilter', 'buyerColumnFilter', 'ageFilter', 'storeFilter', 'quantityFilter', 'statusFilter', 'typeFilter', 'warehouseFilter']) $('#' + id).value = '';
    $$('.pill-filter').forEach((pill) => pill.classList.toggle('active', pill.dataset.filter === 'all'));
    renderTable();
  });
  $('#quickFilters').addEventListener('click', (event) => { const button = event.target.closest('[data-filter]'); if (!button) return; state.filters.quick = button.dataset.filter; $$('.pill-filter').forEach((pill) => pill.classList.toggle('active', pill === button)); renderTable(); });
  $('#returnsBody').addEventListener('click', (event) => {
    const action = event.target.closest('[data-action]'); if (!action) return;
    if (action.dataset.action === 'detail') openDrawer(action.dataset.id, action.dataset.focus || '');
    else if (action.dataset.action === 'refresh') refreshLogistics(action.dataset.id, action);
    else if (action.dataset.action === 'page') api.openPage('returns');
  });
  $('#drawerBody').addEventListener('click', (event) => {
    const action = event.target.closest('[data-drawer-action]'); if (!action) return;
    if (action.dataset.drawerAction === 'refresh') refreshLogistics(state.currentId, action);
    else if (action.dataset.drawerAction === 'mode') openDrawer(state.currentId, action.dataset.mode);
    else if (action.dataset.drawerAction === 'page-returns') api.openPage('returns');
    else if (action.dataset.drawerAction === 'page-orders') api.openPage('orders');
  });
  $('#closeDrawer').addEventListener('click', closeDrawer); $('#drawerBackdrop').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && $('#detailDrawer').classList.contains('open')) closeDrawer(); });
  ['topLoginBtn', 'emptyLoginBtn', 'openLoginBtn'].forEach((id) => { const button = $('#' + id); if (button) button.addEventListener('click', openLogin); });
  ['topSyncBtn'].forEach((id) => $('#' + id).addEventListener('click', startSync));
  ['importReturnsBtn', 'emptyImportBtn'].forEach((id) => { const button = $('#' + id); if (button) button.addEventListener('click', () => importFile('returns')); });
  const importOrdersButton = $('#importOrdersBtn'); if (importOrdersButton) importOrdersButton.addEventListener('click', () => importFile('orders'));
  $('#importJstReturnsBtn')?.addEventListener('click', () => importFile('jst-returns'));
  const openCainiaoButton = $('#openCainiaoBtn'); if (openCainiaoButton) openCainiaoButton.addEventListener('click', () => api.openPage('returns'));
  $('#refreshRunsBtn').addEventListener('click', loadRuns);
  $('#saveSettingsBtn').addEventListener('click', saveSettings); $('#clearCredentialBtn').addEventListener('click', clearCredentials);
  if (api.openDataFolder) $('#openFolderBtn').addEventListener('click', () => api.openDataFolder());
  $('#thresholdDays').addEventListener('input', (event) => { $('#thresholdEcho').textContent = event.target.value || '15'; });
}

function bindAutomationEvents() {
  api.onAutomationEvent((event) => {
    if (event.type === 'sync-start') { state.automation = { running: true, mode: 'sync', stage: 'returns', message: '正在准备同步', step: 1, totalSteps: SYNC_STEPS.length, stepLabel: SYNC_STEPS[0], current: 0, total: 0 }; state.overlay = event.trigger === 'manual'; syncText(); return; }
    if (event.type === 'progress') {
      const next = { ...state.automation, running: true, stage: event.stage || state.automation.stage, message: event.message || state.automation.message };
      for (const key of ['step', 'totalSteps', 'stepKey', 'stepLabel', 'current', 'total']) if (event[key] !== undefined) next[key] = event[key];
      state.automation = next; syncText(); return;
    }
    if (event.type === 'auth') {
      state.automation.running = true; state.automation.message = event.message;
      for (const key of ['step', 'totalSteps', 'stepKey', 'stepLabel', 'current', 'total']) if (event[key] !== undefined) state.automation[key] = event[key];
      state.bootstrap.settings.loginState = event.state === 'waiting_manual' ? '等待人工登录或验证' : '已登录'; syncText(); toast(event.message, 'warn', 6000); return;
    }
    if (event.type === 'imported') { loadData({ quiet: true }); return; }
    if (event.type === 'done') { state.bootstrap.settings.loginState = '已登录'; storeLoginBootstrap('已登录'); updateLoginState(); toast(event.message || '菜鸟登录成功', 'success'); return; }
    if (event.type === 'error') { state.automation.running = false; state.overlay = false; syncText(); toast(event.message, 'error', 7000); return; }
    if (event.type === 'sync-done') {
      state.automation.running = false; state.overlay = false;
      state.bootstrap.settings.lastSyncAt = new Date().toISOString(); state.bootstrap.settings.lastSyncStatus = event.ok ? '同步成功' : event.error?.code === 'AUTH_REQUIRED' ? '等待人工登录' : '同步失败';
      if (!event.ok) toast(`同步未完成：${event.error?.message || '未知错误'}`, 'error', 7500); else toast('今日销退单、订单与物流已同步', 'success', 5000);
      syncText(); loadData({ quiet: true }); if (state.currentView === 'runs') loadRuns(); return;
    }
    if (event.type === 'idle') { state.automation.running = false; state.automation.mode = ''; state.overlay = false; syncText(); }
  });
  api.onDataChanged(() => loadData({ quiet: true }));
}

function storeLoginBootstrap(value) { if (state.bootstrap?.settings) state.bootstrap.settings.loginState = value; }

async function init() {
  try {
    state.bootstrap = await api.bootstrap();
    state.automation = state.bootstrap.automation || state.automation;
    const settings = state.bootstrap.settings || {};
    updateLoginState(); fillSettings(); syncText(); await loadData();
  } catch (error) { toast(`程序初始化失败：${error.message}`, 'error', 8000); }
}

bindEvents(); bindAutomationEvents(); init();
