import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { Store } from '../src/main/database.mjs';
import { readJstReturnFile } from '../src/main/jst-importer.mjs';

test('聚水潭售后表按退回运单号补充退货物流状态、签收和进仓信息', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jst-return-logistics-'));
  const file = path.join(dir, 'jst-aftersales.xlsx');
  const headers = ['售后单号','退回快递公司','退回快递单号(运单号)','退货物流状态','退货签收时间','货物状态','状态','收货仓','登记时间','进仓时间','原订单快递单号'];
  const rows = [
    headers,
    ['AS-1','申通快递','JT0028107680901','卖家已签收','2026-12-23 10:00:00','已收货','已完成','上海仓','2026-12-20 09:00:00','2026-12-23 12:00:00','ORIGINAL-1'],
    ['AS-1','申通快递','JT0028107680901','卖家已签收','2026-12-23 10:00:00','已收货','已完成','上海仓','2026-12-20 09:00:00','2026-12-23 12:00:00','ORIGINAL-1'],
    ['AS-2','韵达快递','YD9999999999999','运输中','','未收货','待处理','','2026-12-22 09:00:00','','ORIGINAL-2']
  ];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), '售后');
  fs.writeFileSync(file, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
  const parsed = readJstReturnFile(file);
  assert.equal(parsed.rows.length, 2);
  const store = await Store.open(path.join(dir, 'data'));
  store.importParsed({ kind: 'returns', filename: 'cainiao.xlsx', sha256: 'abc', sheetName: 's', headers: ['x'], rows: [
    { canonical: { 菜鸟单号: 'FB-JST-1', 退回快递: '申通', 退货运单号: 'JT0028107680901', 销退状态: '待入库', 创建时间: '2026-12-20 08:00:00' }, cells: { x: '1' } }
  ] }, path.join(dir, 'cainiao.xlsx'), '2026-12-24T01:00:00.000Z');
  const stats = store.importJstReturnLogistics(parsed, file, '2026-12-24T02:00:00.000Z');
  assert.deepEqual({ rows: stats.rows, matchedReturns: stats.matchedReturns, unmatched: stats.unmatched }, { rows: 2, matchedReturns: 1, unmatched: 1 });
  const row = store.listReturns(new Date('2026-12-24T04:00:00Z'))[0];
  assert.equal(row.编号, store.getReturn(row.编号).编号);
  assert.deepEqual({ source: row.returnLogistics.source, status: row.returnLogistics.logisticsStatus, signedAt: row.returnLogistics.signedAt, receiptTime: row.returnLogistics.receiptTime, warehouse: row.returnLogistics.receivingWarehouse }, {
    source: 'jushuitan', status: '卖家已签收', signedAt: '2026-12-23 10:00:00', receiptTime: '2026-12-23 12:00:00', warehouse: '上海仓'
  });
  assert.equal(row.logistics, null, '退货来源不能覆盖发货物流');
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
