// The Powdery Mildew Index on one real day (2026-06-27: high 77.1, low 50.0 F) is the same through
// Ask Mars (chat get_derived_series), the MCP gateway (runDataTool around the same tool) and the
// dashboard engine (web/amber/engine/engine.js: ambPmiSeries / ambPmiLatest, patch pmi-reading),
// all reading public.pmi_daily() rows (fixture: production values, tests/fixtures/pmi-daily-2026-06.json).
//   deno test -A --config supabase/functions/mcp/deno.json tests/pmi-parity.test.ts
import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";
import { type DomainReality, runTool, TOOLS } from "../supabase/functions/chat/tools.ts";
import { runDataTool } from "../supabase/functions/mcp/data-tools.ts";

const FIX = JSON.parse(await Deno.readTextFile(new URL("./fixtures/pmi-daily-2026-06.json", import.meta.url)));
const DAY = "2026-06-27", WANT = { pmi: 6.209, dmi: 0.1 };
const reality: DomainReality = new Map(["gdd_cumulative_calibrated", "dtr_f", "vpd_kpa", "vpd_peak_kpa", "et0_in", "pmi", "dmi"].map((d) => [d, new Set([2026])]));

// A PostgREST-shaped fake: daily_derived rows for the window, pmi_daily rows from the fixture.
// deno-lint-ignore no-explicit-any
function fakeDb(): any {
  const derived = FIX.rows.map((r: { day: string }) => ({ day: r.day, gdd_cumulative_calibrated: 2000, dtr_f: 30, vpd_kpa: 1, vpd_peak_kpa: 2, et0_in: 0.2 }));
  // deno-lint-ignore no-explicit-any
  const q: any = { _rows: derived };
  for (const m of ["select", "eq", "order", "limit", "gte", "lt", "lte", "not"]) q[m] = () => q;
  q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: derived, error: null }).then(ok);
  return {
    from: (t: string) => { assertEquals(t, "daily_derived"); return q; },
    rpc: (name: string, params: Record<string, unknown>) => {
      assertEquals([name, params], ["pmi_daily", { p_vintage: 2026 }]);
      return Promise.resolve({ data: FIX.rows, error: null });
    },
  };
}

Deno.test("chat get_derived_series: pmi/dmi for 2026-06-27 are the database's; the note carries both caveats", async () => {
  const r = await runTool(fakeDb(), "get_derived_series", { vintage: 2026, start_date: "2026-06-20", end_date: "2026-07-01" }, "real_only", reality);
  assertEquals(r.isError, false);
  const rows = JSON.parse(r.content.slice(0, r.content.indexOf("\n\n")));
  const d = rows.find((x: { day: string }) => x.day.startsWith(DAY));
  assertEquals({ pmi: d.pmi, dmi: d.dmi }, WANT);
  assertMatch(r.content, /pmi 5\.594 on 2026-06-20 -> 6\.565 on 2026-07-01/);
  assertMatch(r.content, /estimated season 2026-03-30 to 2026-08-25/);
  assertMatch(r.content, /pmi is a minimum/);
  const desc = TOOLS.find((t) => t.name === "get_derived_series")!.description!;
  assertMatch(desc, /ESTIMATES/); assertMatch(desc, /MINIMUM/); assertMatch(desc, /0\.043 to 0\.167/);
});

Deno.test("MCP gateway: the same value, tagged real", async () => {
  const input = { vintage: 2026, start_date: "2026-06-20", end_date: "2026-07-01" };
  const r = await runDataTool("get_derived_series", input, () => runTool(fakeDb(), "get_derived_series", input, "real_only", reality),
    { dataMode: "real_only", reality, count: () => Promise.resolve(12) });
  const s = r.structuredContent as { rows: { day: string; pmi: number; dmi: number; data_status: string }[] };
  const d = s.rows.find((x) => x.day.startsWith(DAY))!;
  assertEquals({ pmi: d.pmi, dmi: d.dmi, status: d.data_status }, { ...WANT, status: "real" });
});

Deno.test("dashboard engine: the chart point and the headline for 2026-06-27 are the database's", async () => {
  const src = await Deno.readTextFile(new URL("../web/amber/engine/engine.js", import.meta.url));
  const block = src.slice(src.indexOf("const PMI_FIELDS = new Set"), src.indexOf("// The chart's note: the season dates"));
  assert(block.includes("async function ambPmiSeries") && block.includes("async function ambPmiLatest"));
  const sb = { rpc: (n: string, p: Record<string, unknown>) => { assertEquals([n, p], ["pmi_daily", { p_vintage: 2026 }]); return Promise.resolve({ data: FIX.rows, error: null }); } };
  const memoized = (_k: string, _m: string, f: () => Promise<unknown>) => f();
  const api = new Function("sb", "memoized", `${block}; return { ambPmiSeries, ambPmiLatest };`)(sb, memoized);
  const series = await api.ambPmiSeries("pmi", 2026, new Date(2026, 5, 20), new Date(2026, 6, 1));
  const p = series.points.find((x: { t: string }) => x.t.startsWith(DAY));
  assertEquals({ pmi: p.v, dmi: p.x.dmi }, WANT);
  const latest = await api.ambPmiLatest("pmi", 2026, new Date("2026-06-27T21:00:00Z"));
  assertEquals(latest.v, WANT.pmi);
});
