// 同一销退单的原发运单与退货运单可能共用一张运单（常见于拒收后原路退回）。
// 这里只生成展示层的派生结果：数据库中的发货物流、退货记录及各自来源始终保持独立。

const clean = (value) => String(value ?? '').normalize('NFKC').trim();

// 只清理显示时常见的空白和零宽字符，不做前缀、后缀或模糊包含匹配；首尾零也必须保留。
export function normalizeWaybill(value) {
  return clean(value).replace(/[\s\u200B-\u200D\uFEFF]+/g, '').toUpperCase();
}

const CARRIER_GROUPS = [
  ['shentong', ['申通快递', '申通', 'stoexpress', 'sto']],
  ['zhongtong', ['中通快递', '中通', 'ztoexpress', 'zto']],
  ['yuantong', ['圆通速递', '圆通快递', '圆通', 'ytoexpress', 'yto']],
  ['yunda', ['韵达快递', '韵达速递', '韵达', 'yunda', 'yd']],
  ['jingdong', ['京东快递', '京东物流', '京东京配', '京东', 'jdlogistics', 'jd']],
  ['jitu', ['极兔速递', '极兔快递', '极兔', 'jtexpress', 'j&t']],
  ['shunfeng', ['顺丰速运', '顺丰快递', '顺丰', 'sfexpress', 'sf']],
  ['ems', ['中国邮政速递物流', '中国邮政', '邮政ems', '邮政快递包裹', '邮政速递', '邮政', 'ems']],
  ['debang', ['德邦快递', '德邦物流', '德邦', 'debang']],
  ['kuayue', ['跨越速运', '跨越', 'kuayue']],
  ['baishi', ['百世快递', '百世汇通', '百世', 'bestexpress', 'huitong']]
];

export function normalizeCarrier(value) {
  const raw = clean(value).toLowerCase().replace(/\s+/g, '');
  if (!raw) return '';
  for (const [canonical, aliases] of CARRIER_GROUPS) {
    for (const alias of aliases) {
      const ascii = /^[a-z0-9&]+$/.test(alias);
      if (ascii ? raw === alias : raw.includes(alias)) return canonical;
    }
  }
  return raw.replace(/[^a-z0-9\u4e00-\u9fff]/g, '');
}

export function analyzeWaybillMerge({ shippingTrackingNo = '', returnTrackingNo = '', shippingCarrier = '', returnCarrier = '' } = {}) {
  const shipping = clean(shippingTrackingNo);
  const returning = clean(returnTrackingNo);
  const shippingKey = normalizeWaybill(shipping);
  const returnKey = normalizeWaybill(returning);
  const shippingCarrierKey = normalizeCarrier(shippingCarrier);
  const returnCarrierKey = normalizeCarrier(returnCarrier);
  const carrierRelation = !shippingCarrierKey || !returnCarrierKey ? 'unknown' : shippingCarrierKey === returnCarrierKey ? 'same' : 'conflict';
  const base = {
    shippingTrackingNo: shipping,
    returnTrackingNo: returning,
    normalizedShippingNo: shippingKey,
    normalizedReturnNo: returnKey,
    normalizedTrackingNo: shippingKey && shippingKey === returnKey ? shippingKey : '',
    trackingNo: shipping || returning,
    shippingCarrier: clean(shippingCarrier),
    returnCarrier: clean(returnCarrier),
    carrier: clean(shippingCarrier) || clean(returnCarrier),
    carrierRelation
  };
  if (!shippingKey || !returnKey) return { ...base, state: 'separate', reason: !shippingKey && !returnKey ? 'missing_both' : !shippingKey ? 'missing_shipping' : 'missing_return' };
  if (shippingKey !== returnKey) return { ...base, state: 'separate', reason: 'different' };
  if (carrierRelation === 'conflict') return { ...base, state: 'carrier_conflict', reason: 'carrier_conflict' };
  return { ...base, state: 'merged', reason: carrierRelation === 'same' ? 'same_waybill_and_carrier' : 'same_waybill_carrier_missing' };
}

function timestampOf(value) {
  const text = clean(value);
  const match = text.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[T\s]+(\d{1,2}):(\d{1,2})(?::(\d{1,2})(?:\.\d+)?)?)?(?:\s*(Z|[+-]\d{2}:?\d{2}))?$/i);
  if (!match) return null;
  const [, year, month, day, hour = '0', minute = '0', second = '0', zone = ''] = match;
  if (zone) {
    const normalized = text.replace(/[年月/.]/g, '-').replace(/日/g, '').replace(' ', 'T');
    const parsed = Date.parse(zone.toUpperCase() === 'Z' ? normalized : `${normalized.slice(0, -zone.length)}${zone}`);
    return Number.isNaN(parsed) ? null : parsed;
  }
  // 菜鸟、聚水潭导出的无时区时间均按北京时间理解，转换为 UTC 毫秒后才能和 ISO 时间正确排序。
  return Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour) - 8, Number(minute), Number(second));
}

function traceEvent(trace, packageCarrier, fallbackCarrier) {
  const description = clean(typeof trace === 'string' ? trace : trace?.description || trace?.desc || trace?.content || trace?.raw || '');
  if (!description) return null;
  const time = typeof trace === 'object' ? clean(trace?.time || trace?.timeDesc || trace?.operateTime || '') : '';
  const matched = description.match(/^([^，,。]{1,22})[，,]\s*(.*)$/);
  const title = matched ? matched[1] : '物流动态';
  const detail = matched ? matched[2] : description;
  return {
    time,
    timeOrder: timestampOf(time),
    title,
    detail,
    description,
    summary: description,
    source: 'shipping',
    carrier: clean(packageCarrier || fallbackCarrier)
  };
}

// 聚水潭导出的是售后单当前状态快照，不是逐条快递扫描记录。
// “货物状态（如奇门收货中）”“退货物流状态”“售后状态”“线上状态”“快递拦截状态”必须标明各自含义，
// 不能把“卖家未签收或未订阅”误当成快递公司的实时轨迹；导出有签收/进仓时间时才生成对应时间节点。
export function buildJushuitanStatusNodes(returnLogistics) {
  if (!returnLogistics) return [];
  const goodsStatus = clean(returnLogistics.goodsStatus);
  const logisticsStatus = clean(returnLogistics.logisticsStatus);
  const aftersaleStatus = clean(returnLogistics.aftersaleStatus);
  const onlineStatus = clean(returnLogistics.onlineStatus);
  const interceptStatus = clean(returnLogistics.interceptStatus);
  const interceptReason = clean(returnLogistics.interceptReason);
  const receivingWarehouse = clean(returnLogistics.receivingWarehouse);
  const events = [];

  if (goodsStatus || logisticsStatus || aftersaleStatus || onlineStatus || interceptStatus) {
    const title = goodsStatus || aftersaleStatus || logisticsStatus || '聚水潭退货状态';
    const facts = [];
    if (goodsStatus && goodsStatus !== title) facts.push(`货物状态：${goodsStatus}`);
    if (logisticsStatus && logisticsStatus !== title) facts.push(`退货物流状态：${logisticsStatus}`);
    if (aftersaleStatus && aftersaleStatus !== title) facts.push(`售后状态：${aftersaleStatus}`);
    if (onlineStatus) facts.push(`线上状态：${onlineStatus}`);
    if (interceptStatus) facts.push(`快递拦截：${interceptStatus}${interceptReason ? `（${interceptReason}）` : ''}`);
    if (!facts.length) facts.push('聚水潭售后单当前记录');
    const snapshotTime = clean(returnLogistics.lastModifiedAt || returnLogistics.lastConfirmedAt || returnLogistics.registeredAt || returnLogistics.queriedAt || '');
    events.push({
      time: snapshotTime,
      timeLabel: snapshotTime ? `聚水潭记录更新：${snapshotTime}` : '聚水潭未提供更新时间',
      title,
      detail: facts.join('；'),
      source: 'return',
      kind: 'jushuitan_status'
    });
  }

  if (clean(returnLogistics.signedAt)) {
    const facts = [];
    if (logisticsStatus) facts.push(`退货物流状态：${logisticsStatus}`);
    if (aftersaleStatus) facts.push(`售后状态：${aftersaleStatus}`);
    events.push({ time: returnLogistics.signedAt, title: '退货已签收', detail: facts.join('；') || '聚水潭记录退货已签收', source: 'return', kind: 'jushuitan_signed' });
  }
  if (clean(returnLogistics.receiptTime)) {
    events.push({ time: returnLogistics.receiptTime, title: '货物已进仓', detail: `收货仓：${receivingWarehouse || '聚水潭已记录进仓时间'}`, source: 'return', kind: 'jushuitan_receipt' });
  }

  return events.map((event) => {
    let summary = `聚水潭 · ${event.title}`;
    if (event.kind === 'jushuitan_status' && logisticsStatus && event.title !== logisticsStatus) summary += `（${logisticsStatus}）`;
    if (event.kind === 'jushuitan_signed' && logisticsStatus) summary += `（${logisticsStatus}）`;
    if (event.kind === 'jushuitan_receipt' && receivingWarehouse) summary += `（${receivingWarehouse}）`;
    return {
      ...event,
      time: clean(event.time),
      timeOrder: timestampOf(event.time),
      summary,
      carrier: clean(returnLogistics.carrier)
    };
  });
}

// 同一张小运单的全程轨迹 = 原发物流节点 + 聚水潭退货售后节点。
// 相同时间且相同事件的记录只保留一条；两路在完全相同的最新时间给出不同事件时，不替用户猜测哪条为准。
export function buildMergedTimeline({ merge, logistics = null, returnLogistics = null } = {}) {
  const expected = merge?.normalizedTrackingNo || '';
  const rawEvents = [];
  let shippingMismatch = false;
  let mismatchTrackingNo = '';
  if (logistics?.status === 'success') {
    const packages = Array.isArray(logistics.packages) && logistics.packages.length ? logistics.packages : [logistics];
    const returnedNumbers = packages.map((pkg) => clean(pkg.trackingNo)).filter(Boolean);
    if (!returnedNumbers.length && clean(logistics.trackingNo)) returnedNumbers.push(clean(logistics.trackingNo));
    if (expected && returnedNumbers.length && !returnedNumbers.some((number) => normalizeWaybill(number) === expected)) {
      shippingMismatch = true;
      mismatchTrackingNo = returnedNumbers[0];
    }
    const matched = packages.filter((pkg) => {
      const key = normalizeWaybill(pkg.trackingNo);
      if (!expected) return true;
      if (key) return key === expected;
      return packages.length === 1;
    });
    const pool = matched.length ? matched : normalizeWaybill(logistics.trackingNo) === expected ? [logistics] : [];
    for (const pkg of pool) {
      const traces = Array.isArray(pkg.traces) ? pkg.traces : [];
      let added = 0;
      for (const trace of traces) {
        const event = traceEvent(trace, pkg.carrier, logistics.carrier || merge?.carrier);
        if (event) { rawEvents.push(event); added += 1; }
      }
      if (!added && clean(pkg.latestTrace)) {
        const event = traceEvent({ time: pkg.signedAt || logistics.queriedAt || '', description: pkg.latestTrace }, pkg.carrier, logistics.carrier || merge?.carrier);
        if (event) rawEvents.push(event);
      }
    }
  }
  rawEvents.push(...buildJushuitanStatusNodes(returnLogistics));

  const unique = new Map();
  for (const event of rawEvents) {
    const identity = `${event.timeOrder ?? event.time}|${String(event.title + event.detail).toLowerCase().replace(/[\s，,。.:：;；·\-]+/g, '')}`;
    const existing = unique.get(identity);
    if (!existing) { unique.set(identity, { ...event }); continue; }
    if (existing.source !== event.source) existing.source = 'both';
    if (event.detail.length > existing.detail.length) { existing.detail = event.detail; existing.summary = event.summary; }
  }
  const events = [...unique.values()].sort((a, b) => {
    if (a.timeOrder != null && b.timeOrder != null && a.timeOrder !== b.timeOrder) return b.timeOrder - a.timeOrder;
    if (a.timeOrder == null && b.timeOrder != null) return 1;
    if (a.timeOrder != null && b.timeOrder == null) return -1;
    const rank = (item) => item.source === 'both' ? 2 : item.source === 'return' ? 1 : 0;
    return rank(b) - rank(a);
  });

  const latestShipping = events.find((event) => event.source === 'shipping' || event.source === 'both');
  const latestReturn = events.find((event) => event.source === 'return' || event.source === 'both');
  const statusConflict = Boolean(latestShipping && latestReturn && latestShipping !== latestReturn && latestShipping.timeOrder != null && latestShipping.timeOrder === latestReturn.timeOrder && latestShipping.summary !== latestReturn.summary);
  const latest = events[0] || null;
  return {
    events,
    latest,
    latestTrace: latest?.summary || '',
    latestTitle: latest?.title || '',
    latestTime: latest?.time || '',
    latestSource: latest?.source || '',
    hasShippingData: events.some((event) => event.source === 'shipping' || event.source === 'both'),
    hasReturnData: events.some((event) => event.source === 'return' || event.source === 'both'),
    shippingMismatch,
    mismatchTrackingNo: shippingMismatch ? mismatchTrackingNo : '',
    statusConflict,
    conflictMessage: statusConflict ? '发货物流与退货记录在同一时间给出了不同状态，请核对实际物流。' : ''
  };
}
