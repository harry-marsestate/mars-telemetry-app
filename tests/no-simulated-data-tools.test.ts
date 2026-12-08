// No simulated data (owner decision 2026-11-18; docs/SECURITY.md, "No
// simulated data"): chat tools and the MCP gateway return "no data available"
// instead of simulated values, and a partial vintage carries a coverage note.
// Stubbed database: the real classification shapes, no network.
//   npx deno test --no-lock --config supabase/functions/mcp/deno.json -A tests/no-simulated-data-tools.test.ts
import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";
import { type DomainReality, runTool, setToolClockForTests, TOOLS } from "../supabase/functions/chat/tools.ts";
import { runDataTool } from "../supabase/functions/mcp/data-tools.ts";
import { DASHBOARD_GUIDE } from "../supabase/functions/_shared/dashboard-guide.generated.ts";

// As domain_reality() answers after 20261119120000 (2026-11-18 data).
const V = [2022, 2023, 2024, 2025, 2026, 2027];
const reality: DomainReality = new Map([
  ["air_temp", new Set(V)], ["humidity", new Set(V)], ["solar", new Set([2022, 2023, 2024, 2025, 2026])],
  ["wind_speed", new Set()], ["wind_dir", new Set()], ["uv", new Set()], ["cellar_temp", new Set()], ["cellar_rh", new Set()],
  ["irrigation_volume", new Set([2023, 2024])],
]);

// series_bucketed stub: solar exists only for Nov 1 - Dec 31, 2025 (vintage 2026)
// and the whole of 2022-2025; daily buckets for the coverage probe.
const calls: Record<string, unknown>[] = [];
const sb = {
  rpc: (name: string, p: Record<string, unknown>) => {
    calls.push({ name, ...p });
    if (name !== "series_bucketed") return Promise.resolve({ data: [], error: null });
    const start = Date.parse(p.p_start as string), end = Date.parse(p.p_end as string);
    const step = (p.p_bucket as string).includes("day") ? 86400_000 : Number.parseFloat(p.p_bucket as string) * 3600_000;
    const has = (t: number) => p.p_metric === "solar" && (p.p_vintage === 2026 || p.p_vintage == null)
      ? t >= Date.parse("2025-11-01T07:00:00Z") && t < Date.parse("2026-01-01T08:00:00Z")
      : p.p_metric === "air_temp" && p.p_vintage === 2022 ? t >= Date.parse("2022-01-01T08:00:00Z") && t < Date.parse("2022-11-01T07:00:00Z") // vintage 2022 rows: Jan 1 00:00 PST - Oct 31
      : true;
    const rows = [];
    for (let t = start; t <= end; t += step) rows.push({ t: new Date(t).toISOString(), v: has(t) ? 123.4 : null });
    return Promise.resolve({ data: rows, error: null });
  },
};
const ask = (input: Record<string, unknown>, r: DomainReality = reality) => runTool(sb, "get_series", input, "real_only", r);

Deno.test("wind speed in 2024: not available -- no rows, no estimate, never simulated", async () => {
  calls.length = 0;
  const r = await ask({ metric: "wind_speed", vintage: 2024, start: "2024-07-01", end: "2024-07-07", bucket_hours: 24 });
  assertEquals(r.isError, false);
  const j = JSON.parse(r.content);
  assertEquals(j.data_not_available, true);
  assertMatch(j.message, /No data available: wind_speed for vintage 2024\. .*never estimate/);
  assertEquals(calls.length, 0, "the stored simulated rows are never even read");
  assert(!/simulat|demonstration/i.test(r.content));
  // Same through the MCP gateway: zero rows, flagged, not an error.
  const g = await runDataTool("get_series", { metric: "wind_speed", vintage: 2024 }, () => Promise.resolve(r), { dataMode: "real_only", reality, count: () => Promise.resolve(0) });
  assertEquals(g.isError, false);
  assertEquals((g.structuredContent as { rows: unknown[]; data_not_available: boolean }).rows.length, 0);
  assertEquals((g.structuredContent as { data_not_available: boolean }).data_not_available, true);
});

Deno.test("solar in 2026: real data with a partial-coverage note (Nov 1 - Dec 31, 2025), not simulated", async () => {
  setToolClockForTests(() => new Date("2026-11-18T18:00:00Z"));
  const r = await ask({ metric: "solar", vintage: 2026, start: "2026-06-01", end: "2026-06-03", bucket_hours: 24 });
  setToolClockForTests(() => new Date());
  assertEquals(r.isError, false);
  const [json, notes] = [r.content.slice(0, r.content.indexOf("\n\n")), r.content.slice(r.content.indexOf("\n\n"))];
  assert(JSON.parse(json).every((b: { v: number | null }) => b.v === null), "June 2026 has no solar data and nothing fills it");
  assertMatch(notes, /\(Coverage: vintage 2026 \(Nov 1, 2025 - Oct 31, 2026\) has solar data only from 2025-11-01 to 2025-12-31\. Nothing outside that is available or estimated/);
  assert(!/simulat|demonstration/i.test(r.content));
  // A full vintage gets no coverage note.
  const full = await ask({ metric: "solar", vintage: 2024, start: "2024-06-01", end: "2024-06-03", bucket_hours: 24 });
  assert(!/Coverage:/.test(full.content));
  // 2027 has no solar at all.
  assertEquals(JSON.parse((await ask({ metric: "solar", vintage: 2027, start: "2026-11-05", end: "2026-11-06", bucket_hours: 24 })).content).data_not_available, true);
});

Deno.test("irrigation outside 2023/2024 and cellar sensors: not available; derived series without real inputs: not available", async () => {
  for (const [metric, vintage] of [["irrigation_volume", 2025], ["irrigation_volume", 2022], ["cellar_temp", 2026], ["cellar_rh", 2027], ["uv", 2025]] as const) {
    const j = JSON.parse((await ask({ metric, vintage, start: `${vintage}-07-01`, end: `${vintage}-07-02`, bucket_hours: 24 })).content);
    assertEquals(j.data_not_available, true, `${metric} ${vintage}`);
  }
  const d = await runTool(sb, "get_derived_series", { vintage: 2024 }, "real_only", new Map([["air_temp", new Set([2024])]]));
  assertEquals(JSON.parse(d.content).data_not_available, true);
});

Deno.test("fails closed: if the real/simulated classification is unavailable, nothing is returned", async () => {
  const j = JSON.parse((await ask({ metric: "air_temp", vintage: 2024, start: "2024-07-01", end: "2024-07-02", bucket_hours: 24 }, new Map())).content);
  assertEquals(j.data_not_available, true);
});

Deno.test("anomaly rules on metrics with no data (wind) do not fire, and nothing is marked demonstration", async () => {
  const stub = { rpc: () => Promise.resolve({ data: [{ rule_key: "wind_high", metric_key: "wind_speed", severity: "warn" }, { rule_key: "heat_spike", metric_key: "air_temp", severity: "alert" }], error: null }) };
  const r = await runTool(stub, "get_anomalies", { vintage: 2024, as_of: "2024-07-06T02:00:00Z" }, "real_only", reality);
  const rows = JSON.parse(r.content.slice(0, r.content.indexOf("\n\n") > 0 ? r.content.indexOf("\n\n") : undefined));
  assertEquals(rows.map((x: { rule_key: string }) => x.rule_key), ["heat_spike"]);
  assert(!/DEMONSTRATION|simulat/i.test(r.content));
});

Deno.test("no 'simulated' or 'demonstration' wording in any tool description, the system prompt or the dashboard guide; everyone is real-only", async () => {
  for (const t of TOOLS) assert(!/simulat|demonstration/i.test(t.description ?? ""), t.name);
  assert(!/simulat|demonstration/i.test(JSON.stringify(DASHBOARD_GUIDE)));
  // chat/index.ts is read as text (its Edge runtime imports don't load under this config).
  const chat = await Deno.readTextFile(new URL("../supabase/functions/chat/index.ts", import.meta.url));
  const note = chat.slice(chat.indexOf("const realOnlyNote"), chat.indexOf(': "";', chat.indexOf("const realOnlyNote")));
  assertMatch(note, /"data_not_available": true means there is no data .*never estimate/);
  assert(!/is simulated|withheld because/i.test(note));
  const mcp = await Deno.readTextFile(new URL("../supabase/functions/mcp/handler.ts", import.meta.url));
  assertMatch(chat, /const dataMode = "real_only";/);
  assertMatch(mcp, /const dataMode = "real_only";/);
});

Deno.test("coverage dates are exact across the DST drift of daily buckets: 2022 starts Jan 1, not Dec 31", async () => {
  setToolClockForTests(() => new Date("2026-11-18T18:00:00Z"));
  const r = await ask({ metric: "air_temp", vintage: 2022, start: "2022-06-01", end: "2022-06-02", bucket_hours: 24 });
  setToolClockForTests(() => new Date());
  assertMatch(r.content, /vintage 2022 \(Nov 1, 2021 - Oct 31, 2022\) has air_temp data only from 2022-01-01 to 2022-10-31/);
});
