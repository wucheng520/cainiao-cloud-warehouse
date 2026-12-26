import test from 'node:test';
import assert from 'node:assert/strict';
import { extractLogistics } from '../src/shared/logistics-parser.mjs';

test('从不同层级和多个响应中合并原发货运单物流', () => {
  const first = { data: { order: { logistics: { cpName: '申通快递', mailNo: '77740311718051', signedStatusName: '已签收', signTime: '2026-12-08 15:22:00', receivingSiteName: '上海松江新城营业部' } } } };
  const second = { result: { traceList: [
    { operateTime: '2026-12-08 15:22:00', remark: '本人已签收', location: '上海松江新城营业部' },
    { operateTime: '2026-12-07 19:10:00', remark: '到达上海转运中心', areaName: '上海' }
  ], waybillCode: '77740311718051', expressCompanyName: '申通快递' } };
  const result = extractLogistics([{ unrelated: true }, first, second], '77740311718051');
  assert.equal(result.carrier, '申通快递');
  assert.equal(result.trackingNo, '77740311718051');
  assert.equal(result.signedStatus, '已签收');
  assert.equal(result.signedAt, '2026-12-08 15:22:00');
  assert.equal(result.receivingOutlet, '上海松江新城营业部');
  assert.equal(result.traces.length, 2);
  assert.equal(result.traces[0].time, '2026-12-08 15:22:00');
  assert.match(result.latestTrace, /本人已签收/);
});

test('优先使用预期原发运单，避免误取退货入库运单', () => {
  const payload = { list: [
    { mailNo: 'RETURN123456789', cpName: '极兔', traceList: [{ time: '2026-12-03', desc: '退货已入库' }] },
    { mailNo: 'ORIGINAL987654321', cpName: '申通', traceList: [{ time: '2026-12-01', desc: '原单已签收' }] }
  ] };
  const result = extractLogistics([payload], 'ORIGINAL987654321');
  assert.equal(result.trackingNo, 'ORIGINAL987654321');
  assert.equal(result.carrier, '申通');
  assert.match(result.latestTrace, /原单已签收/);
});
