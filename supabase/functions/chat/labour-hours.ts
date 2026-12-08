// get_labour_hours: chat-only (not in tools.ts TOOLS, so the MCP gateway's
// tool list and get_labour_summary are unchanged). Reads labour_hours()
// (migration 20261029120000) through the caller's own JWT: hours and per-ton
// tons only, no cost column exists in what it returns. Operators and approved,
// confirmed customers get rows; anyone else gets none.
import type Anthropic from "@anthropic-ai/sdk";

export const LABOUR_HOURS_TOOL: Anthropic.Tool = {
  name: "get_labour_hours",
  description:
    "Vineyard labour HOURS by operation category (e.g. Canopy Management, Irrigation, Harvest) for a vintage or one calendar month, from Mars labour records. Hours only: no costs, rates or spend are available from this tool. Harvest work paid per ton is reported as tons, not hours. Coverage differs by vintage and the current vintage grows month by month: read the returned coverage note rather than assuming a range. Use the returned totals verbatim; never sum category rows yourself. An empty result means no labour records for that scope (or none visible to this account), not zero hours.",
  input_schema: {
    type: "object",
    properties: {
      vintage: { type: "integer", description: "Year, e.g. 2026." },
      job_category: { type: "string", description: "Optional partial match on operation category, e.g. 'Harvest'." },
      period_month: { type: "string", description: "Optional. One calendar month, 'YYYY-MM' (e.g. '2026-09')." },
    },
    required: [],
  },
};

type Row = { vintage: number; period_month: string; job_category: string; labor_hours: number | string; piece_rate_tons: number | string };
const r2 = (x: number) => Math.round(x * 100) / 100;
const r3 = (x: number) => Math.round(x * 1000) / 1000;

// deno-lint-ignore no-explicit-any
export async function runLabourHoursTool(supabase: any, input: Record<string, unknown>): Promise<{ content: string; isError: boolean }> {
  const vintage = Number.isInteger(input.vintage) ? input.vintage as number : null;
  const month = typeof input.period_month === "string" && /^\d{4}-\d{2}$/.test(input.period_month) ? `${input.period_month}-01` : null;
  if (input.period_month != null && !month) return { content: "period_month must be 'YYYY-MM'.", isError: true };
  const cat = typeof input.job_category === "string" && input.job_category.trim() ? input.job_category.trim().toLowerCase() : null;

  const { data, error } = await supabase.rpc("labour_hours", { p_vintage: vintage });
  if (error) { console.error("get_labour_hours failed", error); return { content: "Labour hours could not be read just now.", isError: true }; }
  const all = (data ?? []) as Row[];
  const rows = all.filter((r) => (!month || r.period_month === month) && (!cat || r.job_category.toLowerCase().includes(cat)));

  const byCat = new Map<string, { hours: number; tons: number }>();
  for (const r of rows) {
    const t = byCat.get(r.job_category) ?? { hours: 0, tons: 0 };
    t.hours += Number(r.labor_hours); t.tons += Number(r.piece_rate_tons);
    byCat.set(r.job_category, t);
  }
  const categories = [...byCat].sort((a, b) => b[1].hours - a[1].hours)
    .map(([job_category, t]) => ({ job_category, hours: r2(t.hours), ...(t.tons > 0 ? { per_ton_tons: r3(t.tons) } : {}) }));
  const hours = [...byCat.values()].reduce((s, t) => s + t.hours, 0);
  const tons = [...byCat.values()].reduce((s, t) => s + t.tons, 0);

  const months = [...new Set(all.map((r) => r.period_month))].sort();
  const coverage = months.length
    ? `Records on file${vintage ? ` for ${vintage}` : ""}: ${months[0].slice(0, 7)} to ${months[months.length - 1].slice(0, 7)} (${months.length} month${months.length === 1 ? "" : "s"}).`
    : `No labour records${vintage ? ` for ${vintage}` : ""}.`;
  return {
    content: JSON.stringify({
      scope: { vintage, period_month: month?.slice(0, 7) ?? null, job_category: cat },
      categories,
      totals: { hours: r2(hours), ...(tons > 0 ? { per_ton_tons: r3(tons) } : {}), display: `${r2(hours).toFixed(2)} hours${tons > 0 ? ` plus ${r3(tons)} tons of per-ton harvest work` : ""}` },
      coverage,
    }),
    isError: false,
  };
}
