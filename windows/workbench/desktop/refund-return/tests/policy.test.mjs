import test from 'node:test';
import assert from 'node:assert/strict';
import { ageInCalendarDays, compensationTag, compensationExemption, isTerminalStatus, needsDailyLogistics, baselineDestination, assessReturn, inferLogisticsDestination, WAREHOUSES } from '../src/shared/policy.mjs';

test('追赔天数按北京时间自然日计算，满 15 天标红', () => {
  const beforeMidnight = new Date('2026-12-15T15:59:59Z'); // 上海 23:59:59
  const afterMidnight = new Date('2026-12-15T16:00:01Z');  // 上海次日 00:00:01
  assert.equal(ageInCalendarDays('2026-12-01 23:30:00', beforeMidnight), 14);
  assert.equal(ageInCalendarDays('2026-12-01 23:30:00', afterMidnight), 15);
  assert.deepEqual(compensationTag('2026-12-01', beforeMidnight, 15, '待入库'), { ageDays: 14, level: 'green', compensationRequired: false, exempt: false, exemptionCode: '', exemptionReason: '', text: '第 14 天 · 无需追赔' });
  assert.deepEqual(compensationTag('2026-12-01', afterMidnight, 15, '待入库'), { ageDays: 15, level: 'red', compensationRequired: true, exempt: false, exemptionCode: '', exemptionReason: '', text: '已 15 天 · 需追赔' });
});

test('已入库、已拦截、已追赔的状态豁免优先于 15 天，不重复计入追赔', () => {
  const now = new Date('2026-12-24T04:00:00Z');
  const cases = [
    ['已入库', 'stocked', '已入库 · 无需追赔'],
    ['已拦截', 'intercepted', '已拦截 · 无需追赔'],
    ['已追赔', 'compensated', '已追赔 · 无需再追']
  ];
  for (const [status, code, text] of cases) {
    const tag = compensationTag('2026-12-01', now, 15, status);
    assert.equal(tag.ageDays, 23);
    assert.equal(tag.level, 'neutral');
    assert.equal(tag.compensationRequired, false);
    assert.equal(tag.exempt, true);
    assert.equal(tag.exemptionCode, code);
    assert.equal(tag.text, text);
    assert.equal(compensationExemption(status).code, code);
    // 追赔豁免与物流终结是两套判断：已拦截不追赔，但物流仍可能继续入库。
    assert.equal(isTerminalStatus(status), status !== '已拦截');
  }
  assert.equal(compensationTag('2026-12-01', now, 15, '待入库').compensationRequired, true);
  assert.equal(isTerminalStatus('待入库'), false);
  assert.equal(isTerminalStatus('已拦截'), false);
});

test('统一评估函数把状态传给追赔判断，旧已入库单不会标红', () => {
  const result = assessReturn({ 创建时间: '2026-12-01', 销退状态: '已入库', 销退类型: '客退', 退回快递: '京东快递' }, null, new Date('2026-12-24T04:00:00Z'), 15);
  assert.equal(result.level, 'neutral');
  assert.equal(result.compensationRequired, false);
  assert.equal(result.exempt, true);
  assert.equal(result.text, '已入库 · 无需追赔');
});

test('默认仓规则区分拦截、非申通退货和申通退货', () => {
  assert.deepEqual(baselineDestination({ 销退类型: '客退', 退回快递: '京东快递' }), { warehouse: WAREHOUSES.shanghai, basis: '非申通退货默认上海', kind: 'customer_return', known: true });
  assert.deepEqual(baselineDestination({ 销退类型: '拦截', 退回快递: '申通' }), { warehouse: WAREHOUSES.jinhua, basis: '拦截单默认金华', kind: 'intercept', known: true });
  assert.equal(baselineDestination({ 销退类型: '客退', 退回快递: '申通快递' }).warehouse, null);
});

test('实际签收物流可以修正默认仓并标记异常', () => {
  const row = { 创建时间: '2026-12-01', 销退类型: '拦截', 退回快递: '京东快递' };
  const logistics = { signedStatus: '已签收', receivingOutlet: '上海松江新城营业部', traces: [{ time: '2026-12-03 09:00:00', description: '已签收，签收人本人' }] };
  const result = assessReturn(row, logistics, new Date('2026-12-10T04:00:00Z'), 15);
  assert.equal(result.predictedWarehouse, WAREHOUSES.shanghai);
  assert.equal(result.defaultWarehouse, WAREHOUSES.jinhua);
  assert.equal(result.anomaly, true);
  assert.match(result.anomalyReason, /实际物流指向上海仓/);
});

test('运输轨迹以最终记录判断，多个城市时保留可信度和说明', () => {
  const result = inferLogisticsDestination({ traces: [
    { time: '2026-12-02 08:00:00', description: '包裹离开上海转运中心，发往杭州' },
    { time: '2026-12-03 08:00:00', description: '快件已到达杭州萧山营业部，派送中' }
  ] });
  assert.equal(result.warehouse, WAREHOUSES.hangzhou);
  assert.equal(result.hasConflict, true);
  assert.equal(result.confidence, 'medium');
});

test('申通退货没有物流证据时显示不确定，不套用上海默认仓', () => {
  const result = assessReturn({ 创建时间: '2026-12-20', 销退类型: '客退', 退回快递: '申通' }, null, new Date('2026-12-24T04:00:00Z'), 15);
  assert.equal(result.predictedWarehouse, WAREHOUSES.uncertain);
  assert.equal(result.destinationConfidence, 'uncertain');
});

test('原发货运单经过仓库城市不能当成退货目的仓', () => {
  const row = { 创建时间: '2026-12-20', 销退类型: '客退', 退回快递: '申通' };
  const originalShipment = { kind: 'original_shipment', receivingOutlet: '江苏丹阳丹东营业部', traces: [{ time: '2026-12-14 19:05:00', description: '浙江金华义乌转运中心已揽收' }, { time: '2026-12-16 20:17:00', description: '江苏丹阳已签收' }] };
  const result = assessReturn(row, originalShipment, new Date('2026-12-24T04:00:00Z'), 15);
  assert.equal(result.predictedWarehouse, WAREHOUSES.uncertain);
  assert.equal(result.observedWarehouse, null);
});

test('每日物流只刷新待处理单，缺失新单始终补齐', () => {
  assert.equal(needsDailyLogistics({ 销退状态: '待入库', 是否结束: 0, logistics: { status: 'success' } }), true);
  assert.equal(needsDailyLogistics({ 销退状态: '已拦截', 是否结束: 0, logistics: { status: 'success' } }), false);
  assert.equal(needsDailyLogistics({ 销退状态: '已入库', 是否结束: 1, logistics: { status: 'success' } }), false);
  assert.equal(needsDailyLogistics({ 销退状态: '已拦截', 是否结束: 0, logistics: null }), true);
  const mismatched = { status: 'success', verification: { status: 'mismatch' } };
  assert.equal(needsDailyLogistics({ 销退状态: '待入库', 是否结束: 0, logistics: mismatched }), true);
  assert.equal(needsDailyLogistics({ 销退状态: '已拦截', 是否结束: 0, logistics: mismatched }), true, '历史串单轨迹等同于缺失，已拦截也要重新读取');
  assert.equal(needsDailyLogistics({ 销退状态: '已入库', 是否结束: 1, logistics: mismatched }), true, '历史串单轨迹不能因已入库而跳过修复');
});
