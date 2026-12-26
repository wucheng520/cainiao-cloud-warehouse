import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as XLSX from 'xlsx';

const clean = (value) => value == null ? '' : String(value).trim();
const key = (value) => clean(value).normalize('NFKC').replace(/\s+/g, '');
const normalizeTracking = (value) => clean(value).normalize('NFKC').replace(/\s+/g, '').toUpperCase();

function pick(row, headers, names) {
  for (const wanted of names) {
    const header = headers.find((item) => key(item) === key(wanted));
    if (header && clean(row[header])) return clean(row[header]);
  }
  return '';
}

export function mapJstReturnRecords(matrix) {
  let headerIndex = -1;
  let headers = [];
  for (let i = 0; i < Math.min(matrix.length, 20); i += 1) {
    const candidate = matrix[i].map(clean);
    const keys = new Set(candidate.map(key));
    const score = ['售后单号', '退回快递单号(运单号)', '退货物流状态', '货物状态'].filter((name) => keys.has(key(name))).length;
    if (score >= 3) { headerIndex = i; headers = candidate; break; }
  }
  if (headerIndex < 0) throw new Error('没有识别到聚水潭售后(退货退款)导出表头');
  const records = [];
  for (let i = headerIndex + 1; i < matrix.length; i += 1) {
    const row = Object.fromEntries(headers.map((header, index) => [header, clean(matrix[i][index])]));
    const aftersaleNo = pick(row, headers, ['售后单号']);
    const trackingNo = normalizeTracking(pick(row, headers, ['退回快递单号(运单号)', '退回快递单号']));
    if (!aftersaleNo || !trackingNo) continue;
    records.push({
      售后单号: aftersaleNo,
      退货运单号: trackingNo,
      退回快递: pick(row, headers, ['退回快递公司', '退回物流商渠道']),
      退货物流状态: pick(row, headers, ['退货物流状态']),
      退货签收时间: pick(row, headers, ['退货签收时间']),
      货物状态: pick(row, headers, ['货物状态']),
      售后状态: pick(row, headers, ['状态', '售后状态']),
      收货仓: pick(row, headers, ['收货仓']),
      登记时间: pick(row, headers, ['登记时间']),
      进仓时间: pick(row, headers, ['进仓时间']),
      原始记录: row
    });
  }
  return { headers, records };
}

export function readJstReturnFile(filePath) {
  const buffer = fs.readFileSync(filePath);
  const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  const candidates = [];
  for (const sheetName of workbook.SheetNames) {
    const matrix = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: '', raw: false, dateNF: 'yyyy-mm-dd hh:mm:ss' });
    try {
      const table = mapJstReturnRecords(matrix);
      if (table.records.length) candidates.push({ sheetName, ...table });
    } catch { /* Try the next sheet. */ }
  }
  const chosen = candidates.sort((a, b) => b.records.length - a.records.length)[0];
  if (!chosen) throw new Error('聚水潭售后表里没有识别到带退回运单号的记录');
  // 同一退货单可能有多条商品行；保留最新登记的一条作为当前物流状态，原始行仍完整进入数据库的原始数据字段。
  const byTracking = new Map();
  for (const row of chosen.records) {
    const previous = byTracking.get(row.退货运单号);
    if (!previous || String(row.登记时间).localeCompare(String(previous.登记时间)) >= 0) byTracking.set(row.退货运单号, row);
  }
  return {
    kind: 'jst-returns', filename: path.basename(filePath), sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
    sheetName: chosen.sheetName, headers: chosen.headers, rows: [...byTracking.values()]
  };
}
