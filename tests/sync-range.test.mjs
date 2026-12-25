import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSyncScope, shiftCalendarMonths } from '../src/shared/sync-range.mjs';

test('最近 3 个自然月按上海日期回退并处理跨年', () => {
  assert.equal(shiftCalendarMonths('2026-12-24', -3), '2026-09-24');
  assert.equal(shiftCalendarMonths('2026-02-15', -3), '2025-11-15');
  assert.equal(shiftCalendarMonths('2026-05-31', -3), '2026-02-28');
  assert.equal(shiftCalendarMonths('2028-05-31', -3), '2028-02-29');
});

test('首次仅按年度做基线，完成后订单管理改为最近 3 个月增量', () => {
  assert.deepEqual(buildSyncScope({ today: '2026-12-24', initialYear: 2026, baselineCompleted: false }), {
    mode: 'baseline', orderFrom: '2026-01-01', orderTo: '2026-12-24', returnsFrom: '2026-01-01', returnsTo: '2026-12-24'
  });
  assert.deepEqual(buildSyncScope({ today: '2026-12-24', initialYear: 2026, baselineCompleted: true }), {
    mode: 'incremental', orderFrom: '2026-09-24', orderTo: '2026-12-24', returnsFrom: '2026-01-01', returnsTo: '2026-12-24'
  });
});
