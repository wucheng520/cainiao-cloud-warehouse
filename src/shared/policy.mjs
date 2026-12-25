const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const WAREHOUSES = Object.freeze({
  jinhua: '金华云仓',
  shanghai: '上海仓',
  hangzhou: '杭州仓',
  uncertain: '不确定'
});

function pad(value) {
  return String(value).padStart(2, '0');
}

export function shanghaiDateKey(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'string') {
    const text = value.trim();
    const match = text.match(/^(\d{4})[年\-/.]?(\d{1,2})[月\-/.]?(\d{1,2})/);
    if (match) return `${match[1]}-${pad(match[2])}-${pad(match[3])}`;
  }
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  const shifted = new Date(parsed.getTime() + SHANGHAI_OFFSET_MS);
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`;
}

function dateKeyToUtc(value) {
  const [year, month, day] = value.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
}

export function ageInCalendarDays(createdAt, now = new Date()) {
  const created = shanghaiDateKey(createdAt);
  const today = shanghaiDateKey(now);
  if (!created || !today) return null;
  return Math.round((dateKeyToUtc(today) - dateKeyToUtc(created)) / DAY_MS);
}

/**
 * 追赔状态的统一业务规则（列表、快捷筛选、数量统计和详情标签都只调用这里）。
 *
 * 背景：有些销退单创建时间已经超过 15 天，但业务上已经结束，不能继续算作“需追赔”。
 * 状态豁免必须优先于创建天数判断，顺序如下：
 * 1. “已追赔”：已经处理过追赔，不再重复计算。
 * 2. “已拦截”：可能是已从 ERP 拉回，或已经追赔后由人工拦截；继续标红会重复追赔。
 * 3. “已入库”及其他明确完结状态：货已入库或单据已关闭，不再追赔。
 * 4. 只有未被上述状态豁免、且创建日期距今天满阈值天数的待处理单据才需要追赔。
 *
 * 返回对象的 compensationRequired 是唯一判赔结果；页面不得再自行用天数或状态推导。
 */
export function compensationExemption(status = '') {
  const text = String(status || '').trim();
  if (!text) return null;
  if (/已追赔/.test(text)) {
    return { code: 'compensated', label: '已追赔', text: '已追赔 · 无需再追', reason: '该单已经追赔过，不重复计入需追赔' };
  }
  if (/已拦截/.test(text)) {
    return { code: 'intercepted', label: '已拦截', text: '已拦截 · 无需追赔', reason: '已拦截可能表示已从 ERP 拉回或追赔后人工拦截，不再追赔' };
  }
  if (/已入库/.test(text)) {
    return { code: 'stocked', label: '已入库', text: '已入库 · 无需追赔', reason: '货物已经入库，不再计入需追赔' };
  }
  const closed = text.match(/已完结|已完成|已关闭|已取消|已作废|已退回|已退款成功/);
  if (closed) {
    return { code: 'closed', label: closed[0], text: `${closed[0]} · 无需追赔`, reason: `单据状态为${closed[0]}，不再追赔` };
  }
  return null;
}

export function compensationTag(createdAt, now = new Date(), thresholdDays = 15, status = '') {
  const ageDays = ageInCalendarDays(createdAt, now);
  const exemption = compensationExemption(status);
  // 状态豁免优先于天数：不能因为旧的已入库、已拦截或已追赔单超过 15 天又把它标红。
  if (exemption) {
    return {
      ageDays,
      level: 'neutral',
      compensationRequired: false,
      exempt: true,
      exemptionCode: exemption.code,
      exemptionReason: exemption.reason,
      text: exemption.text
    };
  }
  if (ageDays == null) {
    return {
      ageDays: null,
      level: 'green',
      compensationRequired: false,
      exempt: false,
      exemptionCode: '',
      exemptionReason: '',
      text: '创建时间不确定'
    };
  }
  const required = ageDays >= thresholdDays;
  return {
    ageDays,
    level: required ? 'red' : 'green',
    compensationRequired: required,
    exempt: false,
    exemptionCode: '',
    exemptionReason: '',
    text: required ? `已 ${ageDays} 天 · 需追赔` : `第 ${ageDays} 天 · 无需追赔`
  };
}

export function normalizeCarrier(value = '') {
  const text = String(value).trim();
  if (/申通|sto/i.test(text)) return '申通';
  return text || '未知快递';
}

function contains(text, pattern) {
  return pattern.test(String(text || ''));
}

export function classifyReturnKind(returnType = '') {
  const text = String(returnType || '');
  if (contains(text, /拦截|拦截拒收|召回/)) return 'intercept';
  if (contains(text, /拒签|拒收/)) return 'reject';
  if (contains(text, /客退|退货|退款退货|退货退款/)) return 'customer_return';
  return 'unknown';
}

export function baselineDestination({ returnType, return_type, returnCourier, return_courier, 销退类型, 退回快递 }) {
  const kind = classifyReturnKind(returnType ?? return_type ?? 销退类型);
  const carrier = normalizeCarrier(returnCourier ?? return_courier ?? 退回快递);
  if (kind === 'intercept') {
    return { warehouse: WAREHOUSES.jinhua, basis: '拦截单默认金华', kind, known: true };
  }
  if ((kind === 'customer_return' || kind === 'reject') && carrier !== '申通') {
    return { warehouse: WAREHOUSES.shanghai, basis: '非申通退货默认上海', kind, known: true };
  }
  if (kind === 'reject' && carrier === '申通') {
    return { warehouse: WAREHOUSES.shanghai, basis: '拒签单默认上海，申通需核物流', kind, known: true };
  }
  if (kind === 'customer_return' && carrier === '申通') {
    return { warehouse: null, basis: '申通退货需根据物流判断', kind, known: false };
  }
  return { warehouse: null, basis: '销退类型或快递不在默认规则内', kind, known: false };
}

const WAREHOUSE_PATTERNS = [
  {
    warehouse: WAREHOUSES.hangzhou,
    pattern: /杭州|萧山|余杭|钱塘|菜鸟杭州|下沙|临平|富阳/,
    label: '杭州'
  },
  {
    warehouse: WAREHOUSES.jinhua,
    pattern: /金华|义乌|金义|永康|兰溪|东阳|浦江|武义|磐安|菜鸟金华/,
    label: '金华'
  },
  {
    warehouse: WAREHOUSES.shanghai,
    pattern: /上海|松江|青浦|嘉定|闵行|宝山|金山|奉贤|浦东|菜鸟上海/,
    label: '上海'
  }
];

const DISTRACTOR_CITIES = /北京|天津|重庆|广州|深圳|东莞|佛山|中山|珠海|惠州|成都|武汉|西安|南京|苏州|无锡|常州|南通|宁波|温州|嘉兴|湖州|绍兴|台州|合肥|福州|厦门|泉州|南昌|长沙|郑州|济南|青岛|沈阳|大连|哈尔滨|长春|昆明|贵阳|南宁|海口|太原|石家庄|兰州|银川|西宁|乌鲁木齐|拉萨|呼和浩特/;

function warehouseMentions(text) {
  const value = String(text || '');
  const found = [];
  for (const item of WAREHOUSE_PATTERNS) {
    if (item.pattern.test(value)) found.push(item);
  }
  return found;
}

function evidence(text, stage, order) {
  const mentions = warehouseMentions(text);
  const distinct = [...new Set(mentions.map((item) => item.warehouse))];
  if (distinct.length !== 1) {
    return {
      ambiguous: distinct.length > 1,
      order,
      stage,
      text: String(text || ''),
      warehouse: null
    };
  }
  return { ambiguous: false, order, stage, text: String(text || ''), warehouse: distinct[0] };
}

export function inferLogisticsDestination(logistics) {
  if (!logistics) return null;
  const strong = [];
  const route = [];

  const outletTexts = [
    logistics.receivingOutlet,
    logistics.receivingBranch,
    logistics.signSite,
    logistics.destinationStation,
    logistics.deliveryStation
  ].filter(Boolean);
  for (const text of outletTexts) strong.push(evidence(text, '收货网点', 3));

  if (logistics.signedAt || /已签收|签收/.test(String(logistics.signedStatus || ''))) {
    const signedText = [logistics.signedStatus, logistics.signedAddress, logistics.latestTrace]
      .filter(Boolean)
      .join(' ');
    strong.push(evidence(signedText, '签收信息', 4));
  }

  const traces = Array.isArray(logistics.traces)
    ? logistics.traces
    : Array.isArray(logistics.allEvents)
      ? logistics.allEvents
      : [];
  traces.forEach((trace, index) => {
    const text = typeof trace === 'string'
      ? trace
      : [trace.description, trace.desc, trace.content, trace.statusDesc, trace.remark, trace.location, trace.city, trace.siteName]
          .filter(Boolean)
          .join(' ');
    if (text) route.push(evidence(text, '物流轨迹', 100 + index));
  });
  if (logistics.latestTrace) route.push(evidence(logistics.latestTrace, '最新轨迹', 10000));

  const all = [...strong, ...route].filter((item) => item.text);
  const decisiveStrong = strong.filter((item) => item.warehouse);
  const decisiveRoute = route.filter((item) => item.warehouse);
  const ambiguousStrong = strong.find((item) => item.ambiguous);

  if (decisiveStrong.length) {
    const latest = decisiveStrong.sort((a, b) => a.order - b.order).at(-1);
    return {
      warehouse: latest.warehouse,
      source: latest.stage,
      confidence: 'high',
      evidence: latest.text,
      hasConflict: new Set(decisiveStrong.map((item) => item.warehouse)).size > 1
    };
  }
  if (ambiguousStrong) {
    return { warehouse: null, source: '收货信息', confidence: 'uncertain', evidence: ambiguousStrong.text, hasConflict: true };
  }
  if (decisiveRoute.length) {
    const latest = decisiveRoute.sort((a, b) => a.order - b.order).at(-1);
    const distinct = new Set(decisiveRoute.map((item) => item.warehouse));
    const onlyDistractorAtLatest = DISTRACTOR_CITIES.test(latest.text) && !/发往|到达|派送|签收|入库|退回|转出/.test(latest.text);
    if (onlyDistractorAtLatest) {
      return { warehouse: null, source: latest.stage, confidence: 'uncertain', evidence: latest.text, hasConflict: distinct.size > 1 };
    }
    return {
      warehouse: latest.warehouse,
      source: latest.stage,
      confidence: 'medium',
      evidence: latest.text,
      hasConflict: distinct.size > 1 || all.some((item) => item.ambiguous)
    };
  }
  if (all.some((item) => item.ambiguous)) {
    return { warehouse: null, source: '物流信息', confidence: 'uncertain', evidence: '物流同时出现多个仓库城市', hasConflict: true };
  }
  return null;
}

export function assessReturn(returnRow, logistics, now = new Date(), thresholdDays = 15) {
  const createdAt = returnRow.created_at ?? returnRow.创建时间 ?? returnRow.created_date_raw ?? returnRow.创建时间原文;
  const status = returnRow.status ?? returnRow.销退状态;
  const returnWarehouse = returnRow.return_warehouse ?? returnRow.退货仓;
  const tag = compensationTag(createdAt, now, thresholdDays, status);
  const baseline = baselineDestination({
    returnType: returnRow.returnType ?? returnRow.return_type ?? returnRow.销退类型,
    returnCourier: returnRow.returnCourier ?? returnRow.return_courier ?? returnRow.退回快递
  });
  // 原发货运单的轨迹到达的是买家地址，不能拿来推断退货入哪个仓。
  // 只有明确标记为退货包裹的物流，或已经确认入库的菜鸟记录，才作为实际去向证据。
  let observed = null;
  if (!logistics?.kind || logistics.kind === 'return_shipment') {
    observed = inferLogisticsDestination(logistics);
  } else if (logistics.kind === 'original_shipment' && /已拦截/.test(String(status || ''))) {
    // 已拦截的原发包裹仍是同一运单，拦截后的最终轨迹可能改道回仓，可用来修正金华默认仓。
    observed = inferLogisticsDestination(logistics);
  } else if (logistics.kind === 'original_shipment' && /已入库|已完成/.test(String(status || '')) && returnWarehouse) {
    const confirmed = inferLogisticsDestination({ receivingOutlet: returnWarehouse, traces: [] });
    if (confirmed?.warehouse) observed = { ...confirmed, source: '已入库记录' };
  }
  let predicted = observed?.warehouse || baseline.warehouse || WAREHOUSES.uncertain;
  let basis = observed
    ? `物流判断（${observed.source}${observed.confidence === 'high' ? '，高可信' : observed.confidence === 'medium' ? '，待签收确认' : '，存在冲突'}）：${observed.evidence}`
    : baseline.basis;
  let confidence = observed ? observed.confidence : baseline.known ? 'default' : 'uncertain';
  let anomaly = false;
  const reasons = [];

  if (observed?.warehouse && baseline.known && observed.warehouse !== baseline.warehouse) {
    anomaly = true;
    reasons.push(`${baseline.basis}，实际物流指向${observed.warehouse}`);
  }
  if (observed?.hasConflict && !anomaly) reasons.push('物流经过或提到了多个仓库城市，当前按最终记录判断');
  if (observed?.confidence === 'uncertain') reasons.push('物流信息存在冲突，暂按不确定处理');
  if (!observed && !baseline.known) reasons.push('缺少足以判断仓库的物流记录');
  if (!createdAt) reasons.push('创建时间未识别，无法计算追赔天数');

  return {
    ...tag,
    predictedWarehouse: predicted,
    destinationBasis: basis,
    destinationConfidence: confidence,
    defaultWarehouse: baseline.warehouse || WAREHOUSES.uncertain,
    defaultBasis: baseline.basis,
    observedWarehouse: observed?.warehouse || null,
    anomaly,
    anomalyReason: reasons.join('；')
  };
}

export function isTerminalStatus(status = '') {
  // 追赔豁免不等于物流已经读取。已拦截仍可能转为已入库，需要继续更新物流；
  // 已入库、已追赔及明确关闭的单据才视为物流跟踪终结。
  const text = String(status || '').trim();
  if (/已追赔/.test(text)) return true;
  return /已入库|已完结|已完成|已关闭|已取消|已作废|已退回|已退款成功/.test(text) && !/待入库|待处理/.test(text);
}

/**
 * 每日自动刷新物流的范围：缺失的新单始终补齐；
 * 已有结果的单据只刷新仍需人工跟进、未被追赔状态豁免的待处理单。
 * 已拦截、已入库、已追赔不参与每日自动刷新，但用户仍可在详情中手动刷新。
 */
export function needsDailyLogistics(row) {
  // 历史串单轨迹虽有 success 状态，但对本单等同于缺失，必须重新读取，且不受已入库/已拦截豁免。
  if (!row?.logistics || row.logistics.verification?.status === 'mismatch') return true;
  if (row.是否结束) return false;
  return compensationExemption(row.销退状态) == null;
}
