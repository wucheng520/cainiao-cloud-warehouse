import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { Store } from '../src/main/database.mjs';
import { readExportFile } from '../src/main/importer.mjs';

function workbook(file, rows) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), '数据');
  fs.writeFileSync(file, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
}

test('销退单与订单以宽表明细入库，订单管理补平台单号与原发运单，物流只保留当前结果', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refund-desk-test-'));
  const returnsFile = path.join(dir, 'returns.xlsx');
  const ordersFile = path.join(dir, 'orders.xlsx');
  workbook(returnsFile, [
    ['菜鸟销退单导出'],
    ['退货入库单号','退货快递','退货入库仓','状态','单据运输状态','线上店铺','退货买家信息','销退类型','数量','原发货单','创建时间','客户备注'],
    ['菜鸟：FB3677010022283482047\n仓储：LBX0590432633928955\nERP：TH1390004379','京东快递\nJDVA50184709404','菜鸟金华M2C_JB孝顺专项联营2364','待入库','--','聚水潭接口京东店口五金工作室','*** *********7','客退','计划入库：1','菜鸟：FB213809999\n发货仓储：LBX039043\n发货ERP：25999','2026-12-06 10:35:39','原样保留备注A'],
    ['菜鸟：FB1052010022377446242\n仓储：LBX05904326329786481\nERP：TH1390004372','极兔速递\nJT0028107680901','菜鸟金华M2C_JB孝顺专项联营2364','已拦截','--','聚水潭接口淘宝店口五金','*** *********8','拦截','计划入库：1','菜鸟：FB213801010\n发货仓储：LBX039044\n发货ERP：25049\n发货交易：512791264','2026-12-01 09:00:00','原样保留备注B'],
    ['菜鸟：FB1052010022377446242\n仓储：LBX05904326329786481\nERP：TH1390004372','极兔速递\nJT0028107680901','菜鸟金华M2C_JB孝顺专项联营2364','已拦截','--','聚水潭接口淘宝店口五金','*** *********8','拦截','计划入库：1','菜鸟：FB213801010\n发货仓储：LBX039044\n发货ERP：25049\n发货交易：512791264','2026-12-01 09:00:00','同一销退单的第二条货品行']
  ]);
  workbook(ordersFile, [
    ['订单管理导出'],
    ['万能单号','订单时间','物流信息','店铺名称','订单备注'],
    ['系统：FB213801010\nLBX：LBX039043\nERP：25048\n平台：261206-391370576303051\n支付：NO-ID-8584050823273358006','2026-12-01 08:00:00','申通快递-金华\n77740311718051','聚水潭接口京东店口五金工作室','订单原样备注']
  ]);
  const store = await Store.open(path.join(dir, 'data'));
  const returns = readExportFile(returnsFile, 'returns');
  assert.equal(returns.rows.length, 3);
  const returnStats = store.importParsed(returns, returnsFile, '2026-12-24T01:00:00.000Z');
  assert.equal(returnStats.rawRows, 3);
  assert.deepEqual({ inserted: returnStats.inserted, updated: returnStats.updated }, { inserted: 2, updated: 0 });
  let rows = store.listReturns(new Date('2026-12-24T04:00:00Z'));
  assert.equal(rows.length, 2);
  const inbound = rows.find((row) => row.菜鸟单号 === 'FB1052010022377446242');
  assert.equal(inbound.平台单号, '');
  assert.match(inbound.平台单号风险, /缺少平台单号/);
  assert.equal(inbound.tag.level, 'neutral');
  assert.equal(inbound.tag.compensationRequired, false);
  assert.equal(inbound.tag.text, '已拦截 · 无需追赔');
  const pending = rows.find((row) => row.菜鸟单号 === 'FB3677010022283482047');
  assert.equal(pending.tag.level, 'red');
  assert.equal(pending.tag.compensationRequired, true);
  const detail = store.getReturn(inbound.编号);
  assert.equal(detail.fields, undefined);
  assert.equal(detail.rawRows, undefined);
  assert.equal(store.get("SELECT COUNT(*) AS 数量 FROM sqlite_master WHERE type = 'table' AND name = '销退单原始字段'").数量, 0);
  assert.equal(store.all('PRAGMA table_info(销退单)').some((column) => column.name === '原始数据'), false);
  assert.equal(store.get('SELECT COUNT(*) AS 数量 FROM 销退单').数量, 2);
  const returnDetails = store.all('SELECT 行号, 状态, 退货快递, 退货入库单号, 客户备注 FROM 销退单明细 WHERE 销退单编号 = ? ORDER BY 行号', [inbound.编号]);
  assert.equal(returnDetails.length, 2);
  assert.deepEqual(returnDetails.map((row) => row.行号), [1, 2]);
  assert.equal(returnDetails[0].状态, '已拦截');
  assert.equal(returnDetails[0].退货快递, '极兔速递\nJT0028107680901');
  assert.match(returnDetails[0].退货入库单号, /FB1052010022377446242/);
  assert.equal(returnDetails[0].客户备注, '原样保留备注B');
  assert.equal(returnDetails[1].客户备注, '同一销退单的第二条货品行');
  assert.equal(store.get('SELECT COUNT(*) AS 数量 FROM 销退单明细').数量, 3);

  const orders = readExportFile(ordersFile, 'orders');
  const orderStats = store.importParsed(orders, ordersFile, '2026-12-24T01:05:00.000Z');
  assert.equal(orderStats.matchedReturns, 1);
  assert.equal(store.get("SELECT COUNT(*) AS 数量 FROM sqlite_master WHERE type = 'table' AND name = '平台订单原始字段'").数量, 0);
  assert.equal(store.all('PRAGMA table_info(平台订单)').some((column) => column.name === '原始数据'), false);
  assert.equal(store.get('SELECT COUNT(*) AS 数量 FROM 平台订单').数量, 1);
  const orderId = store.get('SELECT 编号 FROM 平台订单').编号;
  const orderDetails = store.all('SELECT 行号, 万能单号, 订单时间, 店铺名称, 订单备注 FROM 平台订单明细 WHERE 平台订单编号 = ? ORDER BY 行号', [orderId]);
  assert.equal(orderDetails.length, 1);
  assert.equal(orderDetails[0].行号, 1);
  assert.match(orderDetails[0].万能单号, /FB213801010/);
  assert.equal(orderDetails[0].订单时间, '2026-12-01 08:00:00');
  assert.equal(orderDetails[0].店铺名称, '聚水潭接口京东店口五金工作室');
  assert.equal(orderDetails[0].订单备注, '订单原样备注');
  rows = store.listReturns(new Date('2026-12-24T04:00:00Z'));
  const matched = rows.find((row) => row.编号 === inbound.编号);
  assert.equal(matched.平台单号, '261206-391370576303051');
  assert.equal(matched.平台单号来源, 'order_management');
  assert.equal(matched.原发运单号, '77740311718051');
  assert.equal(matched.原发快递, '申通快递');

  store.saveLogistics(matched.编号, { kind: 'return_shipment', lookupStatus: 'success', carrier: '申通快递', trackingNo: '77740311718051', latestTrace: '本人已签收', traces: [{ time: '2026-12-08 15:22:00', description: '本人已签收' }], signedStatus: '已签收', signedAt: '2026-12-08 15:22:00', receivingOutlet: '上海松江新城营业部', raw: { version: 1 } }, '2026-12-24T01:10:00.000Z');
  let after = store.getReturn(inbound.编号);
  assert.equal(after.logistics.status, 'success');
  assert.equal(after.destination.predicted, '上海仓');
  assert.equal(after.destination.anomaly, true);

  store.saveLogistics(matched.编号, { kind: 'return_shipment', lookupStatus: 'success', carrier: '申通快递', trackingNo: '77740311718051', latestTrace: '已签收', traces: [{ time: '2026-12-09 10:00:00', description: '已签收' }], signedStatus: '已签收', raw: { version: 2 } }, '2026-12-25T01:10:00.000Z');
  after = store.getReturn(inbound.编号);
  assert.equal(after.logistics.latestTrace, '已签收');
  assert.equal(store.get('SELECT COUNT(*) AS 数量 FROM 原发物流 WHERE 销退单编号 = ?', [matched.编号]).数量, 1);
  assert.equal(store.get("SELECT COUNT(*) AS 数量 FROM sqlite_master WHERE type='table' AND name LIKE '%logistics%history%'").数量, 0);
  store.close();

  const reopened = await Store.open(path.join(dir, 'data'));
  const persisted = reopened.getReturn(inbound.编号);
  assert.equal(persisted.菜鸟单号, 'FB1052010022377446242');
  assert.equal(persisted.logistics.latestTrace, '已签收');
  assert.equal(reopened.get('SELECT COUNT(*) AS 数量 FROM 销退单明细').数量, 3);
  assert.equal(reopened.get('SELECT COUNT(*) AS 数量 FROM 平台订单明细').数量, 1);
  reopened.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
