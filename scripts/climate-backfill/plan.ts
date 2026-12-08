// Full-calendar-year climate backfill: the plan (pure, no I/O), shared by
// run.ts and tests/climate-backfill.test.ts. docs/SECURITY.md, "Climate:
// full calendar year".
//
// What it adds: the Open-Meteo hours each vintage is missing OUTSIDE the
// growing season -- Jan 1 - Mar 31 and Nov 1 - Dec 31 (Pacific) -- for every
// metric that vintage already has from Open-Meteo, from the SAME pinned model
// and labels as its Apr-Oct rows (window.ts CLIMATE_SOURCES). It never writes
// an Apr-Oct hour (two independent guards: the chunk window and isSeasonMs),
// never an hour that has not elapsed, and never an hour of a vintage that
// public.vintages lacks.
import { addDays, CLIMATE_SOURCES, type ClimateSource } from "../../supabase/functions/ingest-climate-2026/window.ts";
import { vintageFirstDay } from "../../supabase/functions/_shared/vintage.ts";

const HOUR_MS = 3_600_000;
const TZ = "America/Los_Angeles";

// Every metric the ingests write, with its Open-Meteo variable and scale.
// solar is IFS shortwave_radiation: stored for 2022-2025 by the 2026-09
// Python backfill, never by the 2026 ingest -- so the plan only adds it where
// a vintage already has it (see metricsFor).
export const METRICS: Record<string, { group: "weather" | "soil"; variable: string; scale: number }> = {
  air_temp: { group: "weather", variable: "temperature_2m", scale: 1 },
  humidity: { group: "weather", variable: "relative_humidity_2m", scale: 1 },
  precipitation: { group: "weather", variable: "precipitation", scale: 1 },
  solar: { group: "weather", variable: "shortwave_radiation", scale: 1 },
  soil_moisture: { group: "soil", variable: "soil_moisture_0_to_7cm", scale: 100 },
  soil_temp: { group: "soil", variable: "soil_temperature_0_to_7cm", scale: 1 },
};
export const BACKFILL_SOURCES = [CLIMATE_SOURCES.weather.source_system, CLIMATE_SOURCES.soil.source_system] as const;

function pacificParts(ms: number): Record<string, number> {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(new Date(ms));
  const out: Record<string, number> = {};
  for (const p of parts) if (p.type !== "literal") out[p.type] = Number(p.value);
  return out;
}
// The Pacific calendar date of an instant, YYYY-MM-DD.
export function pacificDate(ms: number): string {
  const p = pacificParts(ms);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}
// The instant of 00:00 Pacific on a date (midnight is never inside a DST gap).
export function pacificMidnightMs(date: string): number {
  const utcMid = Date.parse(`${date}T00:00:00Z`);
  const guess = utcMid + 8 * HOUR_MS;
  const p = pacificParts(guess);
  const offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - guess; // local - utc
  return utcMid - offset;
}
// True for an instant inside the growing season (Apr 1 - Oct 31 Pacific).
export function isSeasonMs(ms: number): boolean {
  const m = pacificParts(ms).month;
  return m >= 4 && m <= 10;
}
// Hours in [start 00:00, end+1 00:00) Pacific: 24 a day, 23 on the March DST
// day, 25 on the November one.
export function hoursBetween(startDate: string, endDateInclusive: string): number {
  return (pacificMidnightMs(addDays(endDateInclusive, 1)) - pacificMidnightMs(startDate)) / HOUR_MS;
}

export interface Range { start: string; end: string } // Pacific dates, inclusive
// The off-season windows of calendar year `vintage` (the in-season vintage
// whose metrics they use): Jan 1 - Mar 31 and Nov 1 - Dec 31. Under the
// Nov 1 - Oct 31 rule the Nov - Dec rows are stamped vintage + 1.
export function offSeasonRanges(vintage: number): Range[] {
  return [{ start: `${vintage}-01-01`, end: `${vintage}-03-31` }, { start: `${vintage}-11-01`, end: `${vintage}-12-31` }];
}
// Split a range at month ends.
export function monthChunks(r: Range): Range[] {
  const out: Range[] = [];
  let s = r.start;
  while (s <= r.end) {
    const [y, m] = s.split("-").map(Number);
    const monthEnd = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    const e = monthEnd < r.end ? monthEnd : r.end;
    out.push({ start: s, end: e });
    s = addDays(e, 1);
  }
  return out;
}

// The metrics a vintage already has from Open-Meteo, in METRICS order. The
// backfill adds exactly these: no new metric for any vintage.
export function metricsFor(existing: Map<number, Set<string>>, vintage: number): string[] {
  const have = existing.get(vintage) ?? new Set<string>();
  return Object.keys(METRICS).filter((m) => have.has(m));
}

export interface Chunk {
  vintage: number; group: "weather" | "soil"; source: ClimateSource; metrics: string[];
  start: string; end: string;            // Pacific dates, inclusive: what may be written
  startMs: number; endMs: number;        // [startMs, endMs) instants of that window
  fetchStart: string; fetchEnd: string;  // UTC dates sent to Open-Meteo
  expectedHours: number;                 // elapsed hours in the window (cut at cutoffMs)
}

// The whole plan: one chunk per (vintage, model group, calendar month) of
// each off-season window, skipping hours that have not elapsed yet. The
// current vintage's days (from its Nov 1, docs/SECURITY.md "Vintage = Nov 1 -
// Oct 31") belong to the hourly ingest, so the plan leaves them alone. The
// windows stay per calendar year of the data, each with that year's metrics
// (the rows themselves are stamped by the shared vintage rule).
// Open-Meteo is asked for UTC dates, so a chunk fetches from its first date
// to one day past its last (the Pacific evening of the last day is the next
// UTC date), capped at today (UTC) -- the same rule as the ingest.
export function buildPlan(
  vintages: number[], existing: Map<number, Set<string>>, cutoffMs: number, now: Date, currentVintage: number,
): Chunk[] {
  const todayUtc = now.toISOString().slice(0, 10);
  const chunks: Chunk[] = [];
  for (const v of vintages) {
    const metrics = metricsFor(existing, v);
    for (const range of offSeasonRanges(v)) {
      // From the current vintage's first day (Nov 1, Pacific) on, the hourly
      // ingest owns the hours (its 14-day window fills and revises them).
      if (range.start >= vintageFirstDay(currentVintage)) continue;
      for (const c of monthChunks(range)) {
        const startMs = pacificMidnightMs(c.start);
        if (startMs > cutoffMs) continue; // nothing elapsed yet
        const endMs = Math.min(pacificMidnightMs(addDays(c.end, 1)), cutoffMs + HOUR_MS);
        for (const group of ["weather", "soil"] as const) {
          const gm = metrics.filter((m) => METRICS[m].group === group);
          if (!gm.length) continue;
          const fetchEnd = [addDays(c.end, 1), todayUtc].sort()[0];
          chunks.push({
            vintage: v, group, source: CLIMATE_SOURCES[group], metrics: gm, start: c.start, end: c.end,
            startMs, endMs, fetchStart: c.start, fetchEnd, expectedHours: (endMs - startMs) / HOUR_MS,
          });
        }
      }
    }
  }
  return chunks;
}

// The instants a chunk may write: inside its window and never in Apr-Oct.
export function keepFor(c: Chunk): (ms: number) => boolean {
  return (ms) => ms >= c.startMs && ms < c.endMs && !isSeasonMs(ms);
}

// daily_weather ranges to refresh after a chunk. A closed vintage's Mar 31
// row is left as it is unless fillMar31 (that row is inside P1's unchanged
// closed-vintage checksum; filling it is a separate decision).
export function refreshRange(c: Chunk, closed: Set<number>, fillMar31: boolean): Range | null {
  let end = c.end;
  if (end === `${c.vintage}-03-31` && closed.has(c.vintage) && !fillMar31) end = `${c.vintage}-03-30`;
  const lastElapsedDay = pacificDate(c.endMs - 1);
  if (lastElapsedDay < end) end = addDays(lastElapsedDay, -1); // a partial day is not aggregated
  return end >= c.start ? { start: c.start, end } : null;
}

// Source consistency: the hours a boundary chunk fetches that are ALREADY
// stored (Mar 31 evening -> Apr 1, Oct 31 evening) must match the stored
// values, or the new months would not join the old ones without a jump.
export function compareOverlap(
  fetched: { metric_key: string; recorded_at: string; value: number }[], stored: Map<string, number>,
): { compared: number; maxAbsDiff: number } {
  let compared = 0, maxAbsDiff = 0;
  for (const r of fetched) {
    const s = stored.get(`${r.metric_key}|${Date.parse(r.recorded_at)}`);
    if (s == null) continue;
    compared++;
    maxAbsDiff = Math.max(maxAbsDiff, Math.abs(s - r.value));
  }
  return { compared, maxAbsDiff };
}
