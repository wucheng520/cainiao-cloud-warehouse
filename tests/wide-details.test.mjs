import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { Store } from '../src/main/database.mjs';
import { readExportFile } from '../src/main/importer.mjs';
import { ORDER_DETAIL_COLUMNS, RETURN_DETAIL_COLUMNS } from '../src/main/schema.mjs';

function write(file, rows) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'sheet1');
  fs.writeFileSync(file, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
}

test('真实订单导出按 21 个原始字段保存为宽表明细，多货品行保留并在重复导出时原位更新', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refund-order-wide-'));
  const store = await Store.open(path.join(dir, 'data'));
  const headers = [...ORDER_DETAIL_COLUMNS];
  const common = ['FB-WIDE-1', '5127912648582009999', '测试店铺', '已签收', '菜鸟金华测试仓', '申通快递-金华', '773457026559937', '江苏省 / 测试市', ' buyer***', '35.90', '0.00', '0.00', '35.90'];
  const first = [
    ['平台订单导出'],
    headers,
    [...common, 'SKU-A', '测试螺丝包 A', '1', '10.00', '否', '收件人甲', '138****0001', '测试地址甲'],
    [...common, 'SKU-B', '测试螺丝包 B', '2', '12.95', '否', '收件人甲', '138****0001', '测试地址甲']
  ];
  const file1 = path.join(dir, 'orders-1.xlsx');
  write(file1, first);
  const parsed1 = readExportFile(file1, 'orders');
  const stats1 = store.importParsed(parsed1, file1, '2026-12-25T01:00:00.000Z');
  assert.equal(stats1.inserted, 1);
  assert.equal(store.get('SELECT COUNT(*) AS 数量 FROM 平台订单').数量, 1);
  const orderId = store.get('SELECT 编号 FROM 平台订单').编号;
  let details = store.all('SELECT * FROM 平台订单明细 WHERE 平台订单编号 = ? ORDER BY 行号', [orderId]);
  assert.equal(details.length, 2);
  assert.deepEqual(details.map((row) => [row.行号, row.货品编码, row.货品名称, row.数量, row.价格]), [
    [1, 'SKU-A', '测试螺丝包 A', '1', '10.00'],
    [2, 'SKU-B', '测试螺丝包 B', '2', '12.95']
  ]);
  assert.equal(details[0].系统单号, 'FB-WIDE-1');
  assert.equal(details[0].订单状态, '已签收');
  assert.equal(details[0].商品总价, '35.90');
  assert.equal(details[0].实付金额, '35.90');
  assert.equal(details[0].收件人手机, '138****0001');
  assert.equal(details[0].详细地址, '测试地址甲');
  assert.equal(details.every((row) => ORDER_DETAIL_COLUMNS.every((column) => Object.hasOwn(row, column))), true);

  const file2 = path.join(dir, 'orders-2.xlsx');
  write(file2, [
    ['平台订单导出'],
    headers,
    [...common, 'SKU-C', '更新后的螺丝包', '3', '11.65', '否', '收件人乙', '139****0002', '测试地址乙']
  ]);
  store.importParsed(readExportFile(file2, 'orders'), file2, '2026-12-25T02:00:00.000Z');
  details = store.all('SELECT * FROM 平台订单明细 WHERE 平台订单编号 = ? ORDER BY 行号', [orderId]);
  assert.equal(store.get('SELECT COUNT(*) AS 数量 FROM 平台订单').数量, 1);
  assert.equal(details.length, 1);
  assert.equal(details[0].货品编码, 'SKU-C');
  assert.equal(details[0].行号, 1);
  assert.equal(store.get('SELECT COUNT(*) AS 数量 FROM 来源文件').数量, 2);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('真实销退单导出按 35 个原始字段保存为宽表明细，同一销退单多货品行逐行保留', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refund-return-wide-'));
  const store = await Store.open(path.join(dir, 'data'));
  const headers = [...RETURN_DETAIL_COLUMNS];
  const row = (code, name) => [
    'FB-WIDE-RETURN-1', '待入库', '菜鸟金华M2C_测试仓', '客退', 'LBX05904326314848999', 'TH13900043999', '业务单1',
    '申通快递', '777475142999888', '测试店铺', 'LBX03904326295369999', 'FB311601002231859999', '261218-479797000569999', '24999',
    '2', '2026-12-21 18:36:34', '', '接口下发', '138****1234', '测**', '测试地址', '2026-12-18 15:32:17', '--',
    code, name, '良品', '2', '0', '0', '0', '2', '', '', '18.80', 'SN-TEST'
  ];
  const file = path.join(dir, 'returns.xlsx');
  write(file, [['销退单导出'], headers, row('CODE-1', '测试商品一'), row('CODE-2', '测试商品二')]);
  const parsed = readExportFile(file, 'returns');
  const stats = store.importParsed(parsed, file, '2026-12-25T01:00:00.000Z');
  assert.equal(stats.inserted, 1);
  assert.equal(stats.rawRows, 2);
  const returnId = store.get('SELECT 编号 FROM 销退单').编号;
  const details = store.all('SELECT * FROM 销退单明细 WHERE 销退单编号 = ? ORDER BY 行号', [returnId]);
  assert.equal(details.length, 2);
  assert.deepEqual(details.map((item) => [item.行号, item.货品编码, item.货品名称, item.计划退货数量, item.购买数量, item.售价]), [
    [1, 'CODE-1', '测试商品一', '2', '2', '18.80'],
    [2, 'CODE-2', '测试商品二', '2', '2', '18.80']
  ]);
  assert.equal(details[0].状态, '待入库');
  assert.equal(details[0].退货快递公司, '申通快递');
  assert.equal(details[0].退货快递单号, '777475142999888');
  assert.equal(details[0].实际到货时间, '');
  assert.equal(details[0].单据运输状态, '--');
  assert.equal(details.every((item) => RETURN_DETAIL_COLUMNS.every((column) => Object.hasOwn(item, column))), true);
  assert.match(store.get('SELECT 货品信息 FROM 销退单 WHERE 编号 = ?', [returnId]).货品信息, /CODE-1 · 测试商品一；CODE-2 · 测试商品二/);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

