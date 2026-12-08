// The full-calendar-year climate backfill's plan, guards and fetch retry
// (scripts/climate-backfill/plan.ts, supabase/functions/ingest-climate-2026/core.ts).
//   npx deno test --no-lock --config scripts/climate-backfill/deno.json tests/climate-backfill.test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  buildPlan, compareOverlap, hoursBetween, isSeasonMs, keepFor, metricsFor, monthChunks, offSeasonRanges, pacificDate,
  pacificMidnightMs, refreshRange,
} from "../scripts/climate-backfill/plan.ts";
import { buildRows, fetchHourly, type OpenMeteoResponse } from "../supabase/functions/ingest-climate-2026/core.ts";
import { CLIMATE_SOURCES } from "../supabase/functions/ingest-climate-2026/window.ts";

const ALL6 = new Set(["air_temp", "humidity", "precipitation", "solar", "soil_moisture", "soil_temp"]);
const LIVE5 = new Set(["air_temp", "humidity", "precipitation", "soil_moisture", "soil_temp"]);
const existing = new Map<number, Set<string>>([[2022, ALL6], [2023, ALL6], [2024, ALL6], [2025, ALL6], [2026, LIVE5]]);
const NOW = new Date("2026-11-11T13:17:00Z");
const CUTOFF = Date.parse("2026-11-11T13:00:00Z");

// A synthetic Open-Meteo response: every UTC hour in [from, to), value = index.
function response(from: string, to: string, vars: string[], value: (i: number) => number | null = (i) => i): OpenMeteoResponse {
  const time: string[] = [];
  for (let t = Date.parse(from); t < Date.parse(to); t += 3_600_000) time.push(new Date(t).toISOString().slice(0, 16));
  const hourly: OpenMeteoResponse["hourly"] = { time };
  for (const v of vars) hourly[v] = time.map((_, i) => value(i));
  return { elevation: 670, utc_offset_seconds: 0, hourly };
}

Deno.test("Pacific midnights and day lengths across Jan 1 and both DST changes", () => {
  assertEquals(new Date(pacificMidnightMs("2022-01-01")).toISOString(), "2022-01-01T08:00:00.000Z");
  assertEquals(new Date(pacificMidnightMs("2026-04-01")).toISOString(), "2026-04-01T07:00:00.000Z");
  assertEquals(hoursBetween("2026-03-08", "2026-03-08"), 23); // spring forward
  assertEquals(hoursBetween("2026-11-01", "2026-11-01"), 25); // fall back
  assertEquals(hoursBetween("2024-01-01", "2024-03-31") + hoursBetween("2024-11-01", "2024-12-31"), 3648); // leap year
  assertEquals(hoursBetween("2025-01-01", "2025-03-31") + hoursBetween("2025-11-01", "2025-12-31"), 3624);
  assertEquals(pacificDate(Date.parse("2023-01-01T07:59:00Z")), "2022-12-31");
  assertEquals(pacificDate(Date.parse("2023-01-01T08:00:00Z")), "2023-01-01");
});

Deno.test("chunks: one per calendar month of Jan-Mar and Nov-Dec", () => {
  const months = offSeasonRanges(2024).flatMap(monthChunks);
  assertEquals(months.map((m) => `${m.start}..${m.end}`), [
    "2024-01-01..2024-01-31", "2024-02-01..2024-02-29", "2024-03-01..2024-03-31", "2024-11-01..2024-11-30", "2024-12-01..2024-12-31",
  ]);
});

Deno.test("plan: same metrics and model per vintage, nothing future, 46 requests on 2026-11-11", () => {
  const plan = buildPlan([2022, 2023, 2024, 2025, 2026], existing, CUTOFF, NOW, 2027); // 2026-11-11 is in vintage 2027
  assertEquals(plan.length, 46);
  for (const c of plan) {
    assertEquals(c.source, CLIMATE_SOURCES[c.group]);
    assert(c.metrics.every((m) => existing.get(c.vintage)!.has(m)), "never a metric the vintage lacks");
  }
  assertEquals(metricsFor(existing, 2022).includes("solar"), true);
  assertEquals(metricsFor(existing, 2026).includes("solar"), false); // no new metric for 2026
  // The current vintage's Nov - Dec belong to the hourly ingest.
  assertEquals(plan.some((c) => c.vintage === 2026 && c.start >= "2026-11-01"), false);
  const total = plan.reduce((a, c) => a + c.metrics.length * c.expectedHours, 0);
  assertEquals(total, (3624 * 3 + 3648) * 6 + 2159 * 5);
  // The current vintage (2027 from 2026-11-01) is the hourly ingest's from its first day, Jan - Mar included.
  const jan27 = buildPlan([2026, 2027], new Map([[2026, LIVE5], [2027, LIVE5]]), Date.parse("2027-01-15T13:00:00Z"), new Date("2027-01-15T13:17:00Z"), 2027);
  assertEquals(jan27.some((c) => c.start >= "2026-11-01"), false);
  // A chunk still being filled when the plan runs is cut at the last elapsed hour, and its partial day not aggregated.
  const early = buildPlan([2026], new Map([[2026, LIVE5]]), Date.parse("2026-01-15T13:00:00Z"), new Date("2026-01-15T13:17:00Z"), 2027);
  const jan26 = early.filter((c) => c.start === "2026-01-01");
  assertEquals(jan26.map((c) => c.group), ["weather", "soil"]);
  assertEquals(jan26[0].expectedHours, 14 * 24 + 6); // Jan 1 08:00Z to the 13:00Z hour on Jan 15, inclusive
  assertEquals(jan26[0].fetchEnd, "2026-01-15");
  assertEquals(refreshRange(jan26[0], new Set(), false), { start: "2026-01-01", end: "2026-01-14" });
  // Fetch window: from the first Pacific date to one UTC day past the last.
  const mar22 = plan.find((c) => c.vintage === 2022 && c.start === "2022-03-01" && c.group === "weather")!;
  assertEquals([mar22.fetchStart, mar22.fetchEnd], ["2022-03-01", "2022-04-01"]);
});

Deno.test("keep: never an Apr-Oct hour, never outside the chunk (Jan 1 and Mar 31/Apr 1 edges)", () => {
  const plan = buildPlan([2022], existing, CUTOFF, NOW, 2027);
  for (const c of plan) {
    const keep = keepFor(c);
    for (let t = Date.parse(`${c.fetchStart}T00:00:00Z`) - 86_400_000; t < Date.parse(`${c.fetchEnd}T00:00:00Z`) + 2 * 86_400_000; t += 3_600_000) {
      if (keep(t)) { assert(!isSeasonMs(t)); assert(t >= c.startMs && t < c.endMs); }
    }
  }
  const jan = plan.find((c) => c.start === "2022-01-01")!;
  assertEquals(keepFor(jan)(Date.parse("2022-01-01T07:00:00Z")), false); // Dec 31 2021, 23:00 PST
  assertEquals(keepFor(jan)(Date.parse("2022-01-01T08:00:00Z")), true);  // Jan 1 2022, 00:00 PST
  const mar = plan.find((c) => c.start === "2022-03-01")!;
  assertEquals(keepFor(mar)(Date.parse("2022-04-01T06:00:00Z")), true);  // Mar 31, 23:00 PDT
  assertEquals(keepFor(mar)(Date.parse("2022-04-01T07:00:00Z")), false); // Apr 1, 00:00 PDT: stored season hour
});

Deno.test("rows: Jan 1 edge, vintage guard, DST day lengths, nulls skipped", () => {
  const plan = buildPlan([2022], existing, CUTOFF, NOW, 2027);
  const jan = plan.find((c) => c.start === "2022-01-01" && c.group === "weather")!;
  const data = response("2022-01-01T00:00Z", "2022-02-02T00:00Z", ["temperature_2m"]);
  // 2021 is not a vintage: its hours fall outside the chunk, so they are not
  // an error -- only in-window hours meet the vintage guard.
  const r = buildRows(data, "temperature_2m", "air_temp", 1, jan.source, new Set([2022]), CUTOFF, keepFor(jan));
  assertEquals(r.rows.length, 744);
  assertEquals(r.unknownVintage, 0);
  assertEquals(r.rows[0].recorded_at, "2022-01-01T08:00:00Z");
  assertEquals(r.rows.every((x) => x.vintage === 2022 && x.source_system === "open_meteo_ecmwf_ifs" && x.sensor_id === "OM-IFS"), true);
  // public.vintages without 2022: nothing written, loudly counted.
  const g = buildRows(data, "temperature_2m", "air_temp", 1, jan.source, new Set([2023]), CUTOFF, keepFor(jan));
  assertEquals([g.rows.length, g.unknownVintage, [...g.missing]], [0, 744, [2022]]);
  // DST: 23 stored hours on 2025-03-09, 25 on 2025-11-02.
  const p25 = buildPlan([2025], existing, CUTOFF, NOW, 2027);
  for (const [start, from, to, day, n] of [["2025-03-01", "2025-03-01T00:00Z", "2025-04-02T00:00Z", "2025-03-09", 23], ["2025-11-01", "2025-11-01T00:00Z", "2025-12-02T00:00Z", "2025-11-02", 25]] as const) {
    const c = p25.find((x) => x.start === start && x.group === "soil")!;
    const rows = buildRows(response(from, to, ["soil_temperature_0_to_7cm"]), "soil_temperature_0_to_7cm", "soil_temp", 1, c.source, new Set([2025, 2026]), CUTOFF, keepFor(c)).rows; // Nov 2025 is vintage 2026
    assertEquals(rows.filter((x) => pacificDate(Date.parse(x.recorded_at)) === day).length, n);
  }
  const nulls = buildRows(response("2022-01-01T00:00Z", "2022-01-02T00:00Z", ["temperature_2m"], () => null), "temperature_2m", "air_temp", 1, jan.source, new Set([2022]), CUTOFF, keepFor(jan));
  assertEquals([nulls.rows.length, nulls.nulls], [0, 16]);
});

Deno.test("soil moisture is scaled to % like the ingest", () => {
  const c = buildPlan([2022], existing, CUTOFF, NOW, 2027).find((x) => x.group === "soil")!;
  const r = buildRows(response("2022-01-02T00:00Z", "2022-01-02T01:00Z", ["soil_moisture_0_to_7cm"], () => 0.312), "soil_moisture_0_to_7cm", "soil_moisture", 100, c.source, new Set([2022]), CUTOFF, keepFor(c));
  assertEquals(Math.round(r.rows[0].value * 1000) / 1000, 31.2);
  assertEquals(r.rows[0].source_system, "open_meteo_era5_land");
});

Deno.test("refresh ranges: closed Mar 31 left alone unless asked; partial day not aggregated", () => {
  const closed = new Set([2022, 2023, 2024, 2025]);
  const all = buildPlan([2022, 2026], existing, CUTOFF, NOW, 2027);
  const mar22 = all.find((c) => c.vintage === 2022 && c.start === "2022-03-01")!;
  assertEquals(refreshRange(mar22, closed, false), { start: "2022-03-01", end: "2022-03-30" });
  assertEquals(refreshRange(mar22, closed, true), { start: "2022-03-01", end: "2022-03-31" });
  const mar26 = all.find((c) => c.vintage === 2026 && c.start === "2026-03-01")!;
  assertEquals(refreshRange(mar26, closed, false), { start: "2026-03-01", end: "2026-03-31" });
  const dec22 = all.find((c) => c.vintage === 2022 && c.start === "2022-12-01")!;
  assertEquals(refreshRange(dec22, closed, false), { start: "2022-12-01", end: "2022-12-31" });
});

Deno.test("source consistency: overlap with stored season hours", () => {
  const fetched = [{ metric_key: "air_temp", recorded_at: "2022-04-01T07:00:00Z", value: 41.5 }, { metric_key: "air_temp", recorded_at: "2022-04-01T08:00:00Z", value: 40.0 }];
  const stored = new Map([[`air_temp|${Date.parse("2022-04-01T07:00:00Z")}`, 41.5], [`air_temp|${Date.parse("2022-04-01T08:00:00Z")}`, 40.3]]);
  const r = compareOverlap(fetched, stored);
  assertEquals(r.compared, 2);
  assert(Math.abs(r.maxAbsDiff - 0.3) < 1e-9);
});

Deno.test("fetch: retries 503/429 and network errors, not a 400 or an elevation mismatch", async () => {
  const run = async (answers: (() => Response)[]) => {
    let calls = 0;
    const fetchImpl = (() => Promise.resolve(answers[Math.min(calls++, answers.length - 1)]())) as unknown as typeof fetch;
    const r = await fetchHourly("2022-01-01", "2022-01-02", ["temperature_2m"], "ecmwf_ifs", { fetchImpl, delaysMs: [0, 0, 0], sleep: () => Promise.resolve() });
    return { r, calls };
  };
  const ok = () => Response.json(response("2022-01-01T00:00Z", "2022-01-01T02:00Z", ["temperature_2m"]));
  const a = await run([() => new Response("overloaded", { status: 503 }), () => new Response("slow down", { status: 429 }), ok]);
  assertEquals([a.calls, !!a.r.data, a.r.error], [3, true, undefined]);
  const b = await run([() => new Response("bad", { status: 400 })]);
  assertEquals([b.calls, b.r.error?.startsWith("Open-Meteo 400")], [1, true]);
  const c = await run([() => Response.json({ elevation: 300, utc_offset_seconds: 0, hourly: { time: [] } })]);
  assertEquals([c.calls, c.r.error?.startsWith("elevation mismatch")], [1, true]);
  const d = await run([() => { throw new Error("connection reset"); }, ok]);
  assertEquals([d.calls, !!d.r.data], [2, true]);
  const e = await run([() => new Response("down", { status: 503 })]);
  assertEquals([e.calls, e.r.error?.startsWith("Open-Meteo 503")], [4, true]); // 1 try + 3 retries, then fail loudly
});
