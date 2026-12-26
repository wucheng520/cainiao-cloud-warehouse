const keyOf = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, '');

const TRACKING_KEYS = ['mailNo', 'mailno', 'waybillCode', 'waybillNo', 'trackingNo', 'trackingNumber', 'logisticsNo', 'expressNo', 'cnMailNo'];
const CARRIER_KEYS = ['carrierName', 'cpName', 'logisticsCompanyName', 'expressCompanyName', 'companyName', 'carrier', 'expressName'];
const LATEST_KEYS = ['latestTrace', 'latestDesc', 'newestTrace', 'lastTrace', 'latestStatusDesc', 'newestDesc'];
const SIGNED_KEYS = ['signedStatusName', 'signStatusName', 'signedStatus', 'signStatus', 'deliveryStatus', 'logisticsStatusDesc', 'statusDesc'];
const SIGN_TIME_KEYS = ['signedTime', 'signTime', 'gmtSign', 'signDate', 'deliveryTime'];
const OUTLET_KEYS = ['receivingOutlet', 'receivingBranch', 'receiverSite', 'signSite', 'signSiteName', 'receivingSiteName', 'stationName', 'branchName', 'outletName', 'endStationName', 'destinationStation', 'receiveStationName', 'deliveryStationName'];
const TRACE_KEYS = ['traces', 'traceList', 'details', 'logisticsDetailList', 'logisticsTraceList', 'logisticsDetails', 'nodeList', 'tracks', 'traceInfoList', 'routeList', 'nodes', 'trackList'];
const TRACE_TIME_KEYS = ['time', 'timeDesc', 'operateTime', 'statusTime', 'gmtCreate', 'gmtModified', 'occurTime', 'eventTime', 'trackTime', 'acceptTime'];
const TRACE_DESC_KEYS = ['desc', 'description', 'remark', 'content', 'statusDesc', 'context', 'operationDesc', 'trackDesc', 'traceDesc', 'info', 'message', 'actionDesc', 'eventDesc'];
const TRACE_LOC_KEYS = ['location', 'areaName', 'siteName', 'stationName', 'city', 'cityName', 'address', 'operateCity', 'nodeName'];

function getAny(object, names) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) return '';
  const entries = Object.entries(object);
  for (const wanted of names) {
    const found = entries.find(([key]) => keyOf(key) === keyOf(wanted));
    if (found && found[1] != null && ['string', 'number'].includes(typeof found[1])) {
      const value = String(found[1]).trim();
      if (value) return value;
    }
  }
  return '';
}

function arrayAny(object, names) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) return [];
  const entries = Object.entries(object);
  for (const wanted of names) {
    const found = entries.find(([key, value]) => keyOf(key) === keyOf(wanted) && Array.isArray(value));
    if (found) return found[1];
  }
  return [];
}

function normalizeTrace(trace) {
  if (typeof trace === 'string') {
    const split = trace.match(/^(\d{4}[-/]\d{1,2}[-/]\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?)\s+(.*)$/);
    return { time: split?.[1] || '', description: split?.[2] || trace, location: '', raw: trace };
  }
  if (!trace || typeof trace !== 'object') return null;
  const time = getAny(trace, TRACE_TIME_KEYS);
  const description = getAny(trace, TRACE_DESC_KEYS);
  const location = getAny(trace, TRACE_LOC_KEYS);
  if (!time && !description && !location) return null;
  return { time, description: description || [location, time].filter(Boolean).join(' '), location, raw: trace };
}

function candidateFrom(object) {
  const trackingNo = getAny(object, TRACKING_KEYS);
  const carrier = getAny(object, CARRIER_KEYS);
  const traceArray = arrayAny(object, TRACE_KEYS);
  const traces = traceArray.map(normalizeTrace).filter(Boolean);
  const signedStatus = getAny(object, SIGNED_KEYS);
  const signedAt = getAny(object, SIGN_TIME_KEYS);
  const receivingOutlet = getAny(object, OUTLET_KEYS);
  const latestTrace = getAny(object, LATEST_KEYS) || traces[0]?.description || '';
  const evidence = [trackingNo, carrier, signedAt, receivingOutlet, latestTrace, traces.length ? 'traces' : ''].filter(Boolean).length;
  if (!trackingNo && evidence < 2) return null;
  if (!carrier && !traces.length && !signedStatus && !receivingOutlet && !signedAt) return null;
  return { trackingNo, carrier, traces, signedStatus, signedAt, receivingOutlet, latestTrace, raw: object, score: evidence + (traces.length ? 2 : 0) };
}

export function collectLogisticsCandidates(payload, limit = 50000) {
  const out = [];
  const stack = [payload];
  let visited = 0;
  while (stack.length && visited < limit) {
    const current = stack.pop();
    visited += 1;
    if (!current || typeof current !== 'object') continue;
    if (!Array.isArray(current)) {
      const candidate = candidateFrom(current);
      if (candidate) out.push(candidate);
    }
    if (Array.isArray(current)) {
      for (let i = current.length - 1; i >= 0; i -= 1) stack.push(current[i]);
    } else {
      const values = Object.values(current);
      for (let i = values.length - 1; i >= 0; i -= 1) {
        if (values[i] && typeof values[i] === 'object') stack.push(values[i]);
      }
    }
  }
  return out;
}

function meaningful(value) {
  return value && !['-', '--', 'null', 'undefined', '暂无', '未知'].includes(String(value).trim());
}

export function mergeLogisticsCandidates(candidates, expectedTrackingNo = '') {
  if (!Array.isArray(candidates) || !candidates.length) return null;
  const expected = String(expectedTrackingNo || '').trim().toLowerCase();
  let pool = candidates;
  if (expected) {
    const exact = candidates.filter((item) => String(item.trackingNo || '').trim().toLowerCase() === expected);
    if (exact.length) pool = exact;
  }
  const trackingNo = pool.map((item) => item.trackingNo).find(meaningful) || expectedTrackingNo || '';
  const sameTracking = pool.filter((item) => !expected || !item.trackingNo || item.trackingNo.toLowerCase() === trackingNo.toLowerCase());
  const ranked = [...sameTracking].sort((a, b) => b.score - a.score);
  const best = ranked[0];
  const traceMap = new Map();
  for (const item of sameTracking) {
    for (const trace of item.traces || []) {
      const key = `${trace.time}|${trace.description}`;
      if (!traceMap.has(key) || traceMap.get(key).location.length < trace.location.length) traceMap.set(key, trace);
    }
  }
  const traces = [...traceMap.values()].sort((a, b) => String(b.time || '').localeCompare(String(a.time || '')));
  const signedStatus = sameTracking.map((item) => item.signedStatus).find(meaningful) || (traces.some((trace) => /已签收|签收成功/.test(trace.description)) ? '已签收' : '');
  const signedAt = sameTracking.map((item) => item.signedAt).find(meaningful) || traces.find((trace) => /已签收|签收成功/.test(trace.description))?.time || '';
  const receivingOutlet = sameTracking.map((item) => item.receivingOutlet).find(meaningful)
    || traces.map((trace) => trace.location).find((value) => meaningful(value) && /网点|营业部|驿站|分部|站点|营业厅/.test(value)) || '';
  const latestTrace = sameTracking.map((item) => item.latestTrace).find(meaningful) || traces[0]?.description || '';
  const carrier = sameTracking.map((item) => item.carrier).find(meaningful) || '';
  if (!trackingNo && !traces.length && !latestTrace && !signedStatus) return null;
  return { lookupStatus: 'success', carrier, trackingNo, latestTrace, traces, signedStatus, signedAt, receivingOutlet, raw: { candidates: ranked.slice(0, 5).map((item) => item.raw) } };
}

export function extractLogistics(payloads, expectedTrackingNo = '') {
  const candidates = payloads.flatMap((payload) => collectLogisticsCandidates(payload));
  return mergeLogisticsCandidates(candidates, expectedTrackingNo);
}
