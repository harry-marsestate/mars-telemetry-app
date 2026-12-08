// Vintages whose labour records carry NO expenses (docs/SECURITY.md, "Labour
// 2022 and 2025"): 2023/2024 came from hours-only workbooks and 2022 is loaded
// labour only; 2025/2026 include invoice expenses. For these vintages an
// expense_cost of 0 means "not on file", not zero spend, and total_cost is
// labour only -- so total cost is never comparable with 2025/2026.
// web/index.html's LABOUR_ONLY_VINTAGES must equal this set
// (tests/labour-2022-2025.test.mjs).
export const LABOUR_ONLY_VINTAGES: ReadonlySet<number> = new Set([2022, 2023, 2024]);

export function labourBasisNote(vintages: number[]): string {
  const only = vintages.filter((v) => LABOUR_ONLY_VINTAGES.has(v)).sort();
  if (!only.length) return "";
  return `\n\nCost basis: ${only.join(", ")} ${only.length === 1 ? "is" : "are"} labour only -- no expenses are on file for ${only.length === 1 ? "it" : "them"}, so expense_cost 0 there means not recorded (not zero spend) and total_cost is labour cost only. Across vintages compare labor_cost, never total_cost, and say that the labour-only vintage${only.length === 1 ? "" : "s"} exclude${only.length === 1 ? "s" : ""} expenses.`;
}
