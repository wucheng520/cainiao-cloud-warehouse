import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as XLSX from 'xlsx';

const RETURN_HINTS = /退货入库单号|退货快递|退货入库仓|销退类型|线上店铺|单据运输状态|原发货单/;
const ORDER_HINTS = /万能单号|订单编号|订单号|平台单号|平台订单号|物流信息|发货仓储|店铺名称/;

function clean(value) {
  if (value == null) return '';
  if (value instanceof Date) {
    const shifted = new Date(value.getTime() + 8 * 60 * 60 * 1000);
    const p = (n) => String(n).padStart(2, '0');
    return `${shifted.getUTCFullYear()}-${p(shifted.getUTCMonth() + 1)}-${p(shifted.getUTCDate())} ${p(shifted.getUTCHours())}:${p(shifted.getUTCMinutes())}:${p(shifted.getUTCSeconds())}`;
  }
  return String(value).replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').trim();
}

function headerKey(value) {
  return clean(value).replace(/[\s:：()（）\-_/\\]/g, '');
}

function uniqueHeaders(row) {
  const counts = new Map();
  return row.map((cell, index) => {
    const base = clean(cell) || `未命名列${index + 1}`;
    const count = counts.get(base) || 0;
    counts.set(base, count + 1);
    return count ? `${base}_${count + 1}` : base;
  });
}

function rowScore(row, hints) {
  const text = row.map(clean).join(' ');
  const matches = text.match(new RegExp(hints.source, 'g'));
  return matches ? new Set(matches).size + Math.min(row.filter(Boolean).length, 20) * 0.05 : 0;
}

export function tableToRecords(matrix, kind = 'returns') {
  const rows = matrix.map((row) => row.map(clean));
  const hints = kind === 'orders' ? ORDER_HINTS : RETURN_HINTS;
  let headerIndex = -1;
  let best = 0;
  for (let i = 0; i < Math.min(rows.length, 30); i += 1) {
    const score = rowScore(rows[i], hints);
    if (score > best) {
      best = score;
      headerIndex = i;
    }
  }
  if (headerIndex < 0 || best < 1) {
    throw new Error('文件中没有识别到销退单表头，请确认选择的是菜鸟导出的销退单文件');
  }
  const headers = uniqueHeaders(rows[headerIndex]);
  const records = [];
  for (let i = headerIndex + 1; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row.some(Boolean)) continue;
    const cells = {};
    headers.forEach((header, index) => {
      cells[header] = clean(row[index]);
    });
    // Export footers such as “共 629 条” are not records.
    if (Object.values(cells).filter(Boolean).length <= 1) continue;
    records.push(cells);
  }
  return { headers, records };
}

function pick(cells, patterns, exclude = []) {
  for (const pattern of patterns) {
    for (const [header, value] of Object.entries(cells)) {
      const key = headerKey(header);
      if (pattern.test(key) && !exclude.some((rule) => rule.test(key)) && clean(value)) return clean(value);
    }
  }
  return '';
}

function labeled(text, names) {
  for (const name of names) {
    const match = String(text || '').match(new RegExp(`${name}\s*[:：]\s*([^\n]+)`, 'i'));
    if (match) return clean(match[1]);
  }
  return '';
}

function firstToken(text, patterns) {
  const value = String(text || '');
  for (const pattern of patterns) {
    const match = value.match(pattern);
    if (match) return match[0];
  }
  return '';
}

function extractCarrier(text) {
  const value = String(text || '');
  const known = value.match(/京东快递|极兔速递|极兔|韵达快递|韵达|申通快递|申通|圆通速递|圆通|中通快递|中通|顺丰速运|顺丰|邮政EMS|中国邮政|邮政快递包裹|德邦快递|德邦|菜鸟速递|丹鸟|跨越速运|安能物流|百世快递|丰网速运/);
  if (known) return known[0].replace(/快递|速递|速运/g, '') === '顺丰' ? '顺丰' : known[0];
  const beforeTracking = value.split('\n').map((line) => line.trim()).find((line) => line && !/^[A-Z0-9-]{8,}$/i.test(line));
  return beforeTracking || '';
}

function trackingFrom(text) {
  return firstToken(text, [/[A-Z]{2,5}\d{8,}[A-Z0-9-]*/i, /\d{12,}[A-Z0-9-]*/i]);
}

function canonicalReturn(cells) {
  const idText = pick(cells, [/^销退入库单$/, /^退货入库单号$/, /^销退入库单号$/, /退货.*入库单号/, /^单号$/]);
  const courierCell = pick(cells, [/^退货快递公司$/, /^退货快递$/, /退货.*快递(?:公司)?$/, /退货承运商/, /^快递公司$/]);
  const directTracking = pick(cells, [/退货.*运单号/, /退货.*快递单号/, /退货.*物流单号/, /^退货运单号$/], [/原发|发货|出库/]);
  const originalComposite = pick(cells, [/^原发货单$/, /原发.*单号/, /原发货.*信息/]);
  const platformDirect = pick(cells, [/^平台单号$/, /^平台订单号$/, /^平台交易号$/, /平台.*交易(?:单号|编号)$/]);
  const originalTrackingCell = pick(cells, [/原发.*运单号/, /发货.*运单号/, /原发.*快递单号/, /发货.*快递单号/, /原发.*物流单号/, /发货.*物流单号/], [/退货/]);
  const originalCarrierCell = pick(cells, [/原发.*快递$/, /原发.*承运/, /发货.*快递$/, /发货.*承运/], [/退货/]);
  const createdRaw = pick(cells, [/^创建时间$/, /^建单时间$/, /销退.*创建时间/, /入库单.*创建时间/, /^订单创建时间$/]);
  const rawStatus = pick(cells, [/^状态$/, /^入库状态$/, /销退.*状态$/], [/运输|物流|签收/]);
  const contact = pick(cells, [/^联系人$/]);
  const phone = pick(cells, [/^联系人电话$/, /^收件人手机$/]);
  const address = pick(cells, [/^联系人详细地址$/]);
  const readable = (value) => {
    if (!value || /^[$~#]/.test(value) || value.length > 120 || value.includes('==*') || value.includes('##')) return '';
    return value.split('\n').map((line) => line.replace(/^(?:\d{2,4}:)+/, '').trim()).filter(Boolean).join(' ');
  };
  const buyer = pick(cells, [/退货买家信息/, /^买家信息$/, /^买家$/])
    || [readable(phone), readable(contact), readable(address)].filter(Boolean).join(' ')
    || (contact || phone || address ? '联系人信息为平台加密字段' : '');
  const quantityCell = pick(cells, [/^计划入库总数$/, /^数量$/, /计划入库数量/, /^计划退货数量$/, /^退货数量$/]);
  const quantity = (quantityCell.match(/计划入库\s*[:：]\s*([^\n]+)/)?.[1] || quantityCell).trim();
  const goodsCode = pick(cells, [/^货品编码$/]);
  const goodsName = pick(cells, [/^货品名称$/]);
  const goodsInfo = pick(cells, [/^货品信息$/, /^商品信息$/]) || [goodsCode, goodsName].filter(Boolean).join(' · ');
  const original = originalComposite || '';
  const originalOrder = pick(cells, [/^发货单系统单号$/, /原发.*菜鸟.*单号/, /^原发货单号$/, /^原系统单号$/], [/仓储|ERP|交易|平台/]) || labeled(original, ['菜鸟', '系统']);
  const warehouseNo = pick(cells, [/^仓储单号$/, /^仓储编号$/, /^LBX$/]);
  const erpNo = pick(cells, [/^外部单号$/, /^ERP单号$/, /^ERP编号$/, /^ERP$/]);
  return {
    菜鸟单号: firstToken(idText, [/FB\d{8,}/i]) || (idText && !/LBX|TH/i.test(idText) ? idText.split('\n')[0] : ''),
    仓储单号: labeled(idText, ['仓储']) || labeled(original, ['仓储', '发货仓储']) || warehouseNo || firstToken(idText, [/LBX\w+/i]),
    ERP单号: labeled(idText, ['ERP']) || erpNo || firstToken(idText, [/TH\w+/i]),
    创建时间: createdRaw,
    创建时间原文: createdRaw,
    销退状态: rawStatus,
    运输状态: pick(cells, [/^单据运输状态$/, /^运输状态$/, /^物流状态$/]),
    退回快递: extractCarrier(courierCell) || courierCell.split('\n')[0],
    退货运单号: directTracking || trackingFrom(courierCell),
    退货仓: pick(cells, [/^退货入库仓$/, /^入库仓$/, /^退货仓$/]),
    线上店铺: pick(cells, [/^线上店铺$/, /^店铺名称$/, /^店铺$/]),
    买家信息: buyer,
    销退类型: pick(cells, [/^销退类型$/, /^退货类型$/, /^售后类型$/]),
    数量: quantity || labeled(originalComposite, []) || '',
    货品信息: goodsInfo,
    原发货单号: originalOrder,
    原发货仓: pick(cells, [/^原发货单仓储单号$/, /^发货仓储$/, /^原发货仓$/]) || labeled(original, ['发货仓储', '原发仓']),
    原发货ERP单号: pick(cells, [/^发货单ERP单号$/, /^原发ERP单号$/, /^发货ERP单号$/]) || labeled(original, ['发货ERP', '原发ERP']),
    原交易单号: pick(cells, [/^发货单平台单号$/, /^原发交易单号$/, /^交易单号$/]) || labeled(original, ['发货交易', '交易', '交易单号']),
    平台单号: platformDirect || pick(cells, [/^发货单平台单号$/]) || labeled(idText, ['平台']) || labeled(original, ['平台']),
    原发快递: extractCarrier(originalCarrierCell) || originalCarrierCell.split('\n')[0] || '',
    原发运单号: trackingFrom(originalTrackingCell) || originalTrackingCell || ''
  };
}

function canonicalOrder(cells) {
  const composite = pick(cells, [/^系统单号$/, /^万能单号$/, /^订单编号$/, /^订单号$/, /^单号$/]);
  const logistics = pick(cells, [/^物流信息$/, /^物流单号$/, /^运单号$/]);
  const platform = pick(cells, [/^平台单号$/, /^平台订单号$/, /^平台买卖家订单号$/]) || labeled(composite, ['平台']);
  const carrier = pick(cells, [/^快递公司$/, /^承运商$/]);
  const originalTracking = trackingFrom(pick(cells, [/^原发运单号$/, /^发货运单号$/, /^出库运单号$/, /^快递单号$/])) || trackingFrom(logistics);
  return {
    平台单号: platform,
    订单号: labeled(composite, ['菜鸟', '系统']) || firstToken(composite, [/FB\d{8,}/i]) || composite,
    仓储单号: labeled(composite, ['仓储']) || firstToken(composite, [/LBX\w+/i]),
    ERP单号: labeled(composite, ['ERP']) || firstToken(composite, [/TH\w+/i]),
    交易单号: labeled(composite, ['交易', '支付']) || pick(cells, [/^交易单号$/, /^支付单号$/]),
    原发运单号: originalTracking,
    快递公司: extractCarrier(carrier || logistics) || carrier,
    线上店铺: pick(cells, [/^店铺名称$/, /^线上店铺$/, /^店铺$/]),
    下单时间: pick(cells, [/^订单时间$/, /^下单时间$/, /^创建时间$/]),
    原始组合单号: composite,
    原始物流信息: logistics || [carrier, originalTracking].filter(Boolean).join('\n')
  };
}

export function mapRecords(records, kind = 'returns') {
  const rows = [];
  for (const cells of records) {
    const canonical = kind === 'orders' ? canonicalOrder(cells) : canonicalReturn(cells);
    if (kind === 'returns') {
      const identity = canonical.菜鸟单号 || canonical.仓储单号 || canonical.ERP单号;
      if (!identity) continue;
    } else {
      const identity = canonical.平台单号 || canonical.订单号 || canonical.仓储单号 || canonical.ERP单号 || canonical.原发运单号;
      if (!identity) continue;
    }
    rows.push({ canonical, cells });
  }
  return rows;
}

export function readExportFile(filePath, kind = 'returns') {
  const buffer = fs.readFileSync(filePath);
  const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true, dense: false });
  const candidates = [];
  for (const sheetName of workbook.SheetNames) {
    const matrix = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], {
      header: 1,
      defval: '',
      raw: false,
      dateNF: 'yyyy-mm-dd hh:mm:ss'
    });
    try {
      const table = tableToRecords(matrix, kind);
      const rows = mapRecords(table.records, kind);
      candidates.push({ sheetName, ...table, rows });
    } catch {
      // Workbooks often include a readme or summary sheet before the data sheet.
    }
  }
  const chosen = candidates.sort((a, b) => b.rows.length - a.rows.length)[0];
  if (!chosen || !chosen.rows.length) {
    throw new Error(kind === 'orders' ? '订单管理导出中没有识别到可匹配的订单' : '销退单导出中没有识别到有效单号');
  }
  return {
    kind,
    filename: path.basename(filePath),
    sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
    sheetName: chosen.sheetName,
    headers: chosen.headers,
    rows: chosen.rows
  };
}
