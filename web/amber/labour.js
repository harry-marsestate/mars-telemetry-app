// Labour summary figures (pure; unit-tested in tests/amber-ui.test.mjs), from
// classic's labour source rows (labour_actuals_by_category for operators,
// labour_hours for customers). Same rules as classic's cost strip: blended rate
// = labour cost / crew hours (labour only; expenses have no hours); vintages
// with no expenses on file (LABOUR_ONLY) have no expense figure and their total
// is the labour cost. Missing figures are null (shown "–"); nothing estimated.
export function labourSummary(rows, labourOnly = false) {
  if (!rows || !rows.length) return null;
  const sum = (k) => rows.reduce((s, r) => s + (r[k] == null ? 0 : Number(r[k])), 0);
  const has = (k) => rows.some((r) => r[k] != null);
  const hours = sum('labor_hours');
  const labour = has('labor_cost') ? sum('labor_cost') : null;
  const expense = labourOnly || !has('expense_cost') ? null : sum('expense_cost');
  const total = labour == null ? null : labour + (expense || 0);
  const rate = labour != null && hours > 0 ? labour / hours : null;
  return { hours, labour, expense, total, rate };
}
