function parseDateKey(value) {
  const [year, month, day] = String(value).split('-').map(Number);
  return { year, month, day };
}

/** 按自然月回退，遇到目标月份天数不足时落在该月最后一天。 */
export function shiftCalendarMonths(dateKey, deltaMonths) {
  const { year, month, day } = parseDateKey(dateKey);
  const total = year * 12 + (month - 1) + deltaMonths;
  const targetYear = Math.floor(total / 12);
  const targetMonthIndex = ((total % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonthIndex + 1, 0)).getUTCDate();
  return `${String(targetYear).padStart(4, '0')}-${String(targetMonthIndex + 1).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
}

/**
 * 完成首次年度基线后，订单管理固定回看最近 3 个自然月。
 * 销退单页面没有创建时间筛选，仍导出全部状态结果，由数据库按设置年份留存。
 */
export function buildSyncScope({ today, initialYear, baselineCompleted }) {
  const returnsFrom = `${String(initialYear).padStart(4, '0')}-01-01`;
  if (!baselineCompleted) {
    return { mode: 'baseline', orderFrom: returnsFrom, orderTo: today, returnsFrom, returnsTo: today };
  }
  return { mode: 'incremental', orderFrom: shiftCalendarMonths(today, -3), orderTo: today, returnsFrom, returnsTo: today };
}
