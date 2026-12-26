import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/main/database.mjs';
import { analyzeWaybillMerge, buildJushuitanStatusNodes, buildMergedTimeline } from '../src/shared/waybill-merge.mjs';

const WAYBILL = '773458713885682';

test('同一销退单的两个运单号规范化后完全一致才合并，承运商冲突时不合并', () => {
  const merged = analyzeWaybillMerge({ shippingTrackingNo: ' 7734 5871 3885682 ', returnTrackingNo: WAYBILL, shippingCarrier: '申通快递', returnCarrier: 'STO' });
  assert.equal(merged.state, 'merged');
  assert.equal(merged.normalizedTrackingNo, WAYBILL);
  assert.equal(merged.reason, 'same_waybill_and_carrier');
  assert.equal(merged.carrier, '申通快递');

  assert.equal(analyzeWaybillMerge({ shippingTrackingNo: WAYBILL }).state, 'separate');
  assert.equal(analyzeWaybillMerge({ shippingTrackingNo: WAYBILL, returnTrackingNo: WAYBILL.slice(0, -1) }).state, 'separate');
  assert.equal(analyzeWaybillMerge({ shippingTrackingNo: WAYBILL, returnTrackingNo: WAYBILL, shippingCarrier: '申通快递' }).state, 'merged');
  const conflict = analyzeWaybillMerge({ shippingTrackingNo: WAYBILL, returnTrackingNo: WAYBILL, shippingCarrier: '申通快递', returnCarrier: '中通快递' });
  assert.equal(conflict.state, 'carrier_conflict');
  assert.equal(conflict.carrierRelation, 'conflict');
});

test('同一运单只合并匹配的包裹，轨迹去重并按实际时间倒序排列', () => {
  const merge = analyzeWaybillMerge({ shippingTrackingNo: WAYBILL, returnTrackingNo: WAYBILL, shippingCarrier: '申通快递', returnCarrier: '申通快递' });
  const repeated = { time: '2026-12-21 10:00:00', description: '快件已退回，运输中' };
  const logistics = {
    status: 'success', carrier: '申通快递', trackingNo: WAYBILL,
    packages: [
      { trackingNo: WAYBILL, carrier: '申通快递', traces: [
        { time: '2026-12-20 09:00:00', description: '快件已到达上海松江新城营业部，派送中' }, repeated, repeated,
        { time: '2026-12-20 08:00:00', description: '快件已由金华转运中心发出' },
        { time: '2026-12-20 08:00:00', description: '快件已由金华转运中心发出' }
      ] },
      { trackingNo: 'OTHER-PACKAGE-999', carrier: '申通快递', traces: [{ time: '2026-12-25 12:00:00', description: '其他包裹不应混入' }] }
    ]
  };
  const returnLogistics = { carrier: '申通快递', trackingNo: WAYBILL, logisticsStatus: '卖家已签收', goodsStatus: '已收货', signedAt: '2026-12-23 10:00:00', receiptTime: '2026-12-23 12:00:00', receivingWarehouse: '上海仓', registeredAt: '2026-12-20 09:00:00', queriedAt: '2026-12-24T02:00:00.000Z' };
  const timeline = buildMergedTimeline({ merge, logistics, returnLogistics });
  assert.deepEqual(timeline.events.map((event) => event.title), ['货物已进仓', '退货已签收', '快件已退回', '已收货', '快件已到达上海松江新城营业部', '物流动态']);
  assert.deepEqual(timeline.events.map((event) => event.source), ['return', 'return', 'shipping', 'return', 'shipping', 'shipping']);
  assert.equal(timeline.events.some((event) => event.summary.includes('其他包裹')), false);
  assert.equal(timeline.latestTitle, '货物已进仓');
  assert.equal(timeline.latest.summary, '聚水潭 · 货物已进仓（上海仓）');
  assert.equal(timeline.latestSource, 'return');
  assert.equal(timeline.hasShippingData, true);
  assert.equal(timeline.hasReturnData, true);
  assert.equal(timeline.statusConflict, false);
});

test('两路最新事件时间相同但状态不同时标为待核对', () => {
  const merge = analyzeWaybillMerge({ shippingTrackingNo: WAYBILL, returnTrackingNo: WAYBILL, shippingCarrier: '申通快递', returnCarrier: '申通快递' });
  const timeline = buildMergedTimeline({
    merge,
    logistics: { status: 'success', carrier: '申通快递', packages: [{ trackingNo: WAYBILL, traces: [{ time: '2026-12-23 10:00:00', description: '快件已签收，本人签收' }] }] },
    returnLogistics: { carrier: '申通快递', logisticsStatus: '运输中', signedAt: '2026-12-23 10:00:00', receiptTime: '' }
  });
  assert.equal(timeline.events.length, 3);
  assert.equal(timeline.statusConflict, true);
  assert.match(timeline.conflictMessage, /不同状态/);
});

test('订单管理实际返回另一运单的轨迹时不混入同一运单，只标记待核对并保留退货节点', () => {
  const merge = analyzeWaybillMerge({ shippingTrackingNo: WAYBILL, returnTrackingNo: WAYBILL, shippingCarrier: '申通快递', returnCarrier: '申通快递' });
  const timeline = buildMergedTimeline({
    merge,
    logistics: { status: 'success', carrier: '申通快递', trackingNo: '773000000000082', packages: [{ trackingNo: '773000000000082', carrier: '申通快递', traces: [{ time: '2026-12-21 10:00:00', description: '另一张运单不应混入' }] }] },
    returnLogistics: { carrier: '申通快递', trackingNo: WAYBILL, logisticsStatus: '卖家已签收', goodsStatus: '已收货', signedAt: '2026-12-23 10:00:00', receiptTime: '' }
  });
  assert.equal(timeline.shippingMismatch, true);
  assert.equal(timeline.mismatchTrackingNo, '773000000000082');
  assert.equal(timeline.hasShippingData, false);
  assert.equal(timeline.hasReturnData, true);
  assert.deepEqual(timeline.events.map((event) => event.title), ['退货已签收', '已收货']);
});

test('聚水潭当前状态节点以货物状态为主标题，并分别标明物流、售后、线上和拦截状态', () => {
  const nodes = buildJushuitanStatusNodes({
    carrier: '申通', goodsStatus: '奇门收货中', logisticsStatus: '卖家未签收或未订阅', aftersaleStatus: '已确认',
    onlineStatus: '退款成功', interceptStatus: '线上拦截成功', lastModifiedAt: '2026/11/21 13:32:41',
    registeredAt: '2026/11/21 9:18:15', signedAt: '', receiptTime: ''
  });
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].title, '奇门收货中');
  assert.equal(nodes[0].detail, '退货物流状态：卖家未签收或未订阅；售后状态：已确认；线上状态：退款成功；快递拦截：线上拦截成功');
  assert.equal(nodes[0].time, '2026/11/21 13:32:41');
  assert.equal(nodes[0].timeLabel, '聚水潭记录更新：2026/11/21 13:32:41');
  assert.equal(nodes[0].summary, '聚水潭 · 奇门收货中（卖家未签收或未订阅）');
  assert.equal(nodes[0].kind, 'jushuitan_status');
  assert.equal(nodes[0].source, 'return');
});

test('数据库分别保存发货物流和退货记录，合并视图随字段自动派生，刷新失败保留上次成功结果', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refund-waybill-merge-'));
  const store = await Store.open(path.join(dir, 'data'));
  const returnRows = [
    ['FB-SAME-001', WAYBILL, '申通快递', WAYBILL, '申通快递'],
    ['FB-DIFFERENT-002', 'YD111111111111', '韵达快递', 'SF222222222222', '顺丰速运'],
    ['FB-CONFLICT-003', 'JT333333333333', '申通快递', 'JT333333333333', '中通快递']
  ].map(([cainiao, returnTracking, returnCarrier, originalTracking, originalCarrier]) => ({
    canonical: { 菜鸟单号: cainiao, 退回快递: returnCarrier, 退货运单号: returnTracking, 销退状态: '待入库', 创建时间: '2026-12-10 08:00:00', 原发运单号: originalTracking, 原发快递: originalCarrier, 销退类型: '客退' },
    cells: { x: cainiao }
  }));
  returnRows.push({ canonical: { 菜鸟单号: 'FB-NOEXPECTED-004', 退回快递: '申通快递', 退货运单号: '773999999999999', 销退状态: '待入库', 创建时间: '2026-12-10 08:00:00', 原发运单号: '', 原发货单号: 'FB-OWN-NOT-IN-ORDERS', 平台单号: 'P-OWN-NOT-IN-ORDERS', 原发快递: '申通', 销退类型: '客退' }, cells: { x: 'FB-NOEXPECTED-004' } });
  store.importParsed({ kind: 'returns', filename: 'returns.xlsx', sha256: 'returns-sha', sheetName: '数据', headers: ['x'], rows: returnRows }, path.join(dir, 'returns.xlsx'), '2026-12-24T00:00:00.000Z');
  store.importParsed({ kind: 'orders', filename: 'orders.xlsx', sha256: 'orders-sha', sheetName: '数据', headers: ['x'], rows: [{ canonical: { 平台单号: 'P-OTHER-ORDER', 订单号: 'FB-OTHER-ORDER', 原发运单号: '777000000000777', 快递公司: '申通快递', 线上店铺: '测试店铺' }, cells: { x: 'other' } }] }, path.join(dir, 'orders.xlsx'), '2026-12-24T00:01:00.000Z');
  let rows = store.listReturns(new Date('2026-12-24T04:00:00Z'));
  const same = rows.find((row) => row.菜鸟单号 === 'FB-SAME-001');
  assert.equal(same.waybillMerge.state, 'merged');
  assert.equal(rows.find((row) => row.菜鸟单号 === 'FB-DIFFERENT-002').waybillMerge.state, 'separate');
  assert.equal(rows.find((row) => row.菜鸟单号 === 'FB-CONFLICT-003').waybillMerge.state, 'carrier_conflict');

  const success = store.saveLogistics(same.编号, {
    kind: 'original_shipment', lookupStatus: 'success', carrier: '申通快递', trackingNo: WAYBILL, latestTrace: '快件已退回，运输中',
    signedStatus: '运输中', packages: [{ carrier: '申通快递', trackingNo: WAYBILL, signedStatus: '运输中', traces: [{ time: '2026-12-21 10:00:00', description: '快件已退回，运输中' }] }],
    traces: [{ time: '2026-12-21 10:00:00', description: '快件已退回，运输中' }], raw: { page: 'orders' }
  }, '2026-12-24T01:00:00.000Z');
  assert.deepEqual({ saved: success.saved, preservedPrevious: success.preservedPrevious }, { saved: true, preservedPrevious: false });
  const contaminated = store.saveLogistics(same.编号, {
    kind: 'original_shipment', lookupStatus: 'success', carrier: '申通快递', trackingNo: '777000000000777',
    packages: [{ carrier: '申通快递', trackingNo: '777000000000777', traces: [{ time: '2026-12-22 10:00:00', description: '其他订单的轨迹' }] }],
    traces: [{ time: '2026-12-22 10:00:00', description: '其他订单的轨迹' }], raw: {}
  }, '2026-12-24T01:05:00.000Z');
  assert.equal(contaminated.saved, false);
  assert.equal(contaminated.rejected, true);
  assert.equal(contaminated.code, 'TRACKING_MISMATCH');
  assert.equal(contaminated.preservedPrevious, true);
  assert.equal(contaminated.verification.actualTrackingNos[0], '777000000000777');
  assert.equal(store.getReturn(same.编号).logistics.trackingNo, WAYBILL, '串单结果不能覆盖本单已经核实正确的轨迹');
  const differentRow = rows.find((row) => row.菜鸟单号 === 'FB-DIFFERENT-002');
  const rejectedFirst = store.saveLogistics(differentRow.编号, { kind: 'original_shipment', lookupStatus: 'success', carrier: '申通快递', trackingNo: '777000000000777', packages: [{ trackingNo: '777000000000777', traces: [] }], traces: [], raw: {} }, '2026-12-24T01:06:00.000Z');
  assert.deepEqual({ saved: rejectedFirst.saved, rejected: rejectedFirst.rejected, preservedPrevious: rejectedFirst.preservedPrevious }, { saved: false, rejected: true, preservedPrevious: false });
  assert.equal(store.getReturn(differentRow.编号).logistics, null, '首次读取就串单时不能写入假成功结果');
  const noExpectedRow = rows.find((row) => row.菜鸟单号 === 'FB-NOEXPECTED-004');
  const rejectedByOwner = store.saveLogistics(noExpectedRow.编号, { kind: 'original_shipment', lookupStatus: 'success', carrier: '申通快递', trackingNo: '777000000000777', packages: [{ trackingNo: '777000000000777', traces: [] }], traces: [], raw: {} }, '2026-12-24T01:07:00.000Z');
  assert.equal(rejectedByOwner.rejected, true);
  assert.equal(rejectedByOwner.verification.reason, 'belongs_to_other_order');
  const jst = store.importJstReturnLogistics({
    kind: 'jst-returns', filename: 'jst.xlsx', sha256: 'jst-sha', sheetName: '售后', headers: ['售后单号'],
    rows: [{ aftersale_no: 'AS-SAME-1', tracking_no: WAYBILL, carrier: '申通快递', logistics_status: '卖家已签收', goods_status: '已收货', aftersale_status: '已完成', signed_at: '2026-12-23 10:00:00', receipt_time: '2026-12-23 12:00:00', receiving_warehouse: '上海仓', registered_at: '2026-12-20 09:00:00', raw: { source: 'jst', '最后修改日期': '2026-12-23 12:05:00', '最后确认日期': '2026-12-23 12:04:00', '线上状态': '退款成功', '快递拦截状态': '线上拦截成功' } }]
  }, path.join(dir, 'jst.xlsx'), '2026-12-24T02:00:00.000Z');
  assert.equal(jst.matchedReturns, 1);

  let row = store.getReturn(same.编号);
  assert.equal(row.waybillMerge.state, 'merged');
  assert.equal(row.waybillMerge.trackingNo, WAYBILL);
  assert.equal(row.waybillMerge.latestTrace, '聚水潭 · 已收货（卖家已签收）');
  assert.equal(row.waybillMerge.latestTitle, '已收货');
  assert.equal(row.waybillMerge.latestSource, 'return');
  assert.equal(row.waybillMerge.shippingMismatch, false);
  assert.equal(row.logistics.kind, 'original_shipment');
  assert.equal(row.logistics.latestTrace, '快件已退回，运输中');
  assert.equal(row.returnLogistics.source, 'jushuitan');
  assert.equal(row.returnLogistics.trackingNo, WAYBILL);
  assert.equal(row.returnLogistics.lastModifiedAt, '2026-12-23 12:05:00');
  assert.equal(row.returnLogistics.onlineStatus, '退款成功');
  assert.equal(row.returnLogistics.interceptStatus, '线上拦截成功');
  assert.equal(row.原发运单号, WAYBILL);
  assert.equal(row.退货运单号, WAYBILL);
  assert.equal(row.fields, undefined);
  const timeline = buildMergedTimeline({ merge: row.waybillMerge, logistics: row.logistics, returnLogistics: row.returnLogistics });
  assert.deepEqual(timeline.events.map((event) => event.title), ['已收货', '货物已进仓', '退货已签收', '快件已退回']);
  assert.equal(timeline.events[0].timeLabel, '聚水潭记录更新：2026-12-23 12:05:00');

  const failure = store.saveLogistics(same.编号, { kind: 'original_shipment', lookupStatus: 'error', carrier: '申通快递', trackingNo: WAYBILL, error: '网络超时', traces: [], packages: [], raw: {} }, '2026-12-25T01:00:00.000Z');
  assert.deepEqual({ saved: failure.saved, preservedPrevious: failure.preservedPrevious, error: failure.error }, { saved: false, preservedPrevious: true, error: '网络超时' });
  row = store.getReturn(same.编号);
  assert.equal(row.logistics.status, 'success');
  assert.equal(row.logistics.latestTrace, '快件已退回，运输中');
  assert.equal(row.logistics.queriedAt, '2026-12-24T01:00:00.000Z');
  assert.equal(row.returnLogistics.logisticsStatus, '卖家已签收');
  assert.equal(row.waybillMerge.latestTrace, '聚水潭 · 已收货（卖家已签收）');
  store.run("INSERT INTO 原发物流(销退单编号, 运单类型, 查询状态, 快递公司, 运单号, 最新轨迹, 轨迹明细, 包裹明细, 原始数据, 查询时间) VALUES(?,?,?,?,?,?,?,?,?,?)", [differentRow.编号, 'original_shipment', 'success', '申通快递', '777000000000777', '历史串单轨迹', JSON.stringify([{ time: '2026-12-22 10:00:00', description: '历史串单轨迹' }]), JSON.stringify([{ trackingNo: '777000000000777', traces: [] }]), '{}', '2026-12-24T01:06:00.000Z']);
  assert.equal(store.getReturn(differentRow.编号).logistics.verification.status, 'mismatch');
  const overwriteWrong = store.saveLogistics(differentRow.编号, { kind: 'original_shipment', lookupStatus: 'not_found', carrier: '顺丰速运', trackingNo: 'SF222222222222', error: '未找到原发物流', traces: [], packages: [], raw: {} }, '2026-12-25T01:00:00.000Z');
  assert.equal(overwriteWrong.saved, true, '历史错误成功结果不能被当作可信旧结果保留');
  assert.equal(store.getReturn(differentRow.编号).logistics.status, 'not_found');
  assert.equal(store.getReturn(differentRow.编号).logistics.trackingNo, 'SF222222222222');
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
