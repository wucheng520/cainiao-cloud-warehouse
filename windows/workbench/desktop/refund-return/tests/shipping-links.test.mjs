import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { Store } from '../src/main/database.mjs';
import { needsDailyLogistics } from '../src/shared/policy.mjs';
import { chooseShippingRow } from '../src/worker/browser.mjs';

const parsed = (kind, records) => ({
  kind, filename: kind, sha256: kind, sheetName: '数据', headers: ['系统单号', '物流信息'],
  rows: records.map((canonical) => ({
    canonical, cells: { 系统单号: canonical.原始组合单号, 物流信息: canonical.原始物流信息 }
  }))
});
const shipping = (order, waybill) => ({
  订单号: order, 平台单号: 'PLATFORM-100', 原发运单号: waybill,
  原始组合单号: `系统：${order}\n平台：PLATFORM-100`,
  原始物流信息: `申通快递\n${waybill}`
});
const refund = (id, order, extra = {}) => ({
  菜鸟单号: id, 原发货单号: order, 平台单号: 'PLATFORM-100', ...extra
});
const date = '2026-12-26T12:00:00Z';

async function openStore(t) {
  fs.mkdirSync('.local/tests', { recursive: true });
  const dir = fs.mkdtempSync('.local/tests/shipping-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return Store.open(dir);
}

test('同平台拆单分别保存和匹配，平台号独查不选择任意运单', async (t) => {
  const store = await openStore(t);
  const orders = parsed('orders', [shipping('FB10000001', 'ST12345678'), shipping('FB10000002', 'ST87654321')]);
  store.importParsed(parsed('returns', [refund('RETURN-1', 'FB10000001'), refund('RETURN-2', 'FB10000002'), refund('RETURN-3', '')]), 'returns', date);
  store.importParsed(orders, 'orders', date);
  store.importParsed(orders, 'orders', date);
  const rows = new Map(store.listReturns().map((row) => [row.菜鸟单号, row]));
  assert.equal(store.get('SELECT COUNT(*) AS n FROM 平台订单').n, 2);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM 平台订单明细').n, 2);
  assert.equal(rows.get('RETURN-1').原发运单号, 'ST12345678');
  assert.equal(rows.get('RETURN-2').原发运单号, 'ST87654321');
  assert.equal(rows.get('RETURN-3').原发运单号, '');
  assert.equal(store.saveLogistics(rows.get('RETURN-1').编号, { trackingNo: 'ST87654321' }).rejected, true);
  assert.equal(store.saveLogistics(rows.get('RETURN-1').编号, { trackingNo: 'ST12345678' }).saved, true);
  assert.equal(store.saveLogistics(rows.get('RETURN-3').编号, { trackingNo: 'ST87654321' }).rejected, true);
  store.close();
});

test('从旧版宽表恢复拆单，纠正派生运单并拦截原有串单轨迹', async (t) => {
  const store = await openStore(t);
  const orders = [shipping('FB10000001', 'ST12345678'), shipping('FB10000002', 'ST87654321')];
  store.importParsed(parsed('orders', orders), 'orders', date);
  store.importParsed(parsed('returns', [refund('RETURN-1', 'FB10000001')]), 'returns', date);
  const [first, last] = store.all('SELECT 编号 FROM 平台订单 ORDER BY 编号');
  store.run('UPDATE 平台订单明细 SET 平台订单编号 = ?, 行号 = 2 WHERE 平台订单编号 = ?', [last.编号, first.编号]);
  store.run('DELETE FROM 平台订单 WHERE 编号 = ?', [first.编号]);
  store.run('UPDATE 平台订单 SET 记录键 = 平台单号');
  store.run("UPDATE 销退单 SET 原发运单号 = 'ST87654321'");
  const id = store.get('SELECT 编号 FROM 销退单').编号;
  store.run("INSERT INTO 原发物流(销退单编号, 运单类型, 查询状态, 运单号, 查询时间) VALUES(?, 'original_shipment', 'success', 'ST87654321', ?)", [id, date]);
  store.run('ALTER TABLE 销退单 DROP COLUMN 导出原发运单号');
  store.run('ALTER TABLE 销退单 DROP COLUMN 导出原发快递');
  store.setSetting('shippingLinksV2', false, false);
  store.migrateShippingLinks();
  store.migrateShippingLinks();
  assert.equal(store.get('SELECT COUNT(*) AS n FROM 平台订单').n, 2);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM 平台订单明细').n, 2);
  assert.equal(store.getReturn(id).原发运单号, 'ST12345678');
  assert.equal(store.getReturn(id).logistics.verification.status, 'mismatch');
  store.close();
});

test('浏览器准确选择原发货单，拒绝平台拆单歧义及单号子串', () => {
  const rows = ['PLATFORM-100 FB10000001 ST12345678', 'PLATFORM-100 FB10000002 ST87654321'];
  assert.equal(chooseShippingRow(rows, ['FB10000002']), 1);
  assert.equal(chooseShippingRow(rows, ['PLATFORM-100']), -1);
  assert.equal(chooseShippingRow(rows, ['FB1000000']), -1);
});

test('共用退货运单的销退单均关联物流，换单号后隐藏原快照', async (t) => {
  const store = await openStore(t);
  store.importParsed(parsed('returns', [
    refund('RETURN-1', '', { 退货运单号: ' ＳＴ１２３４５６７８ ' }),
    refund('RETURN-2', '', { 退货运单号: 'ST12345678' })
  ]), 'returns', date);
  const row = {
    售后单号: 'AS1', 退货运单号: 'ST12345678', 退回快递: '申通', 退货物流状态: '已签收', 货物状态: '',
    售后状态: '', 退货签收时间: '', 进仓时间: '', 收货仓: '', 登记时间: ''
  };
  const stats = store.importJstReturnLogistics({ ...parsed('jst-returns', []), rows: [row] }, 'jst', date);
  assert.equal(stats.matchedReturns, 2);
  assert.ok(store.listReturns().every((item) => item.returnLogistics?.trackingNo === 'ST12345678'));
  store.run('DELETE FROM 退回物流 WHERE 销退单编号 = (SELECT 编号 FROM 销退单 WHERE 菜鸟单号 = ?)', ['RETURN-2']);
  store.backfillSharedReturnLogistics();
  assert.ok(store.listReturns().every((item) => item.returnLogistics?.trackingNo === 'ST12345678'));
  store.importParsed(parsed('returns', [refund('RETURN-1', '', { 退货运单号: 'ST87654321' })]), 'returns', date);
  assert.equal(store.listReturns().find((item) => item.菜鸟单号 === 'RETURN-1').returnLogistics, null);
  store.close();
});

test('已入库及已拦截单读取失败仍待查，明确入库仓可独立判断', async (t) => {
  const store = await openStore(t);
  store.importParsed(parsed('returns', [
    refund('ARRIVED', '', { 销退状态: '已入库', 销退类型: '客退', 退回快递: '申通', 退货仓: '上海仓' }),
    refund('INTERCEPTED', '', { 销退状态: '已拦截' })
  ]), 'returns', date);
  const rows = store.listReturns();
  assert.equal(rows.find((row) => row.菜鸟单号 === 'ARRIVED').destination.predicted, '上海仓');
  for (const [index, row] of rows.entries()) {
    store.saveLogistics(row.编号, { lookupStatus: index ? 'error' : 'not_found' }, date);
    assert.equal(needsDailyLogistics(store.getReturn(row.编号)), true);
  }
  assert.equal(store.dashboard().pendingLogistics, 2);
  assert.equal(store.listReturns().find((row) => row.菜鸟单号 === 'ARRIVED').destination.predicted, '上海仓');
  store.close();
});
