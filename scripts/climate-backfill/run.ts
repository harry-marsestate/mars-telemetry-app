// One-time full-calendar-year climate backfill (docs/SECURITY.md, "Climate:
// full calendar year"). Not a recurring job: run once after "go"; safe to
// re-run (idempotent: ON CONFLICT DO NOTHING) and to resume (a chunk whose
// hours are all present is skipped without a fetch).
//
//   deno run -A --no-lock scripts/climate-backfill/run.ts --mode=plan
//   deno run -A --no-lock scripts/climate-backfill/run.ts --mode=sample      # read-only: API slices + overlap vs stored
//   deno run -A --no-lock scripts/climate-backfill/run.ts --mode=dry-run [--p1]   # everything in ONE transaction, rolled back
//   deno run -A --no-lock scripts/climate-backfill/run.ts --mode=apply --manifest=FILE
//   deno run -A --no-lock scripts/climate-backfill/run.ts --mode=rebaseline-mar31 --manifest=FILE [--confirm]
//   deno run -A --no-lock scripts/climate-backfill/run.ts --mode=rollback --manifest=FILE [--confirm]
//
// Flags: --vintages=2022,2023 (default: every vintage from 2022 to the
// current one), --fill-mar31 (also fill closed vintages' Mar 31
// daily_weather row; approved 2026-11-11. It changes P1's
// database.checksum.daily_weather_closed_vintages by exactly those four rows:
// --mode=rebaseline-mar31 re-baselines it, guarded to exactly that change,
// after saving the previous baseline in the manifest; the rollback restores
// it).
//
// Apply writes in small batches (APPLY_BATCH rows), each its own short
// transaction, with a pause between, so realtime events trickle rather than
// arrive as one burst. A chunk's daily_weather refresh runs after its last
// batch (and again on a resumed run).
//
// Reuses the ingest's own pieces: window.ts (pinned models, labels, URL,
// UTC stamping, vintage rule), core.ts (fetch with retry, row building with
// the future-hour cutoff and the public.vintages guard),
// refresh_daily_weather_range() and log_ingestion_run(). Rows are written
// ON CONFLICT DO NOTHING (the ingest's upsert updates): an existing row is
// never changed by this script.
import postgres from "npm:postgres@3.4.5";
import { buildRows, fetchHourly, type OpenMeteoResponse } from "../../supabase/functions/ingest-climate-2026/core.ts";
import { addDays, lastElapsedHourMs } from "../../supabase/functions/ingest-climate-2026/window.ts";
import { currentVintage, FIRST_VINTAGE } from "../../supabase/functions/_shared/vintage.ts";
import {
  BACKFILL_SOURCES, buildPlan, type Chunk, compareOverlap, hoursBetween, isSeasonMs, keepFor, METRICS, metricsFor,
  offSeasonRanges, pacificMidnightMs, refreshRange,
} from "./plan.ts";

const ROOT = new URL("../../", import.meta.url);
const MIGRATION = "supabase/migrations/20261111120000_climate_full_year.sql";
const ASSET = "backfill-climate-fullyear";
// Overlap tolerance: stored numeric vs the API's float, same model.
export const OVERLAP_TOLERANCE = 1e-6;
const FETCH_DELAYS_MS = [5_000, 15_000, 60_000];
const PAUSE_MS = 1_000; // between requests: well under Open-Meteo's 600/min
const APPLY_BATCH = 250, APPLY_PAUSE_MS = 400; // apply: small committed batches, short pauses
const DW_CHECK = "database.checksum.daily_weather_closed_vintages";
const SR_CHECK = "database.checksum.sensor_readings_closed_vintages";

const args = Object.fromEntries(Deno.args.map((a) => { const [k, v] = a.replace(/^--/, "").split("="); return [k, v ?? "true"]; }));
const mode = args.mode ?? "plan";
const now = new Date();
const cutoffMs = lastElapsedHourMs(now.getTime());
const current = currentVintage(now);
const vintages = args.vintages
  ? String(args.vintages).split(",").map(Number)
  : Array.from({ length: current - FIRST_VINTAGE + 1 }, (_, i) => FIRST_VINTAGE + i);
const closed = new Set(vintages.filter((v) => v < current));
const fillMar31 = args["fill-mar31"] === "true";

function databaseUrl(): string {
  const env = Deno.readTextFileSync(new URL(".env", ROOT));
  const line = env.split("\n").find((l) => l.startsWith("DATABASE_URL="));
  if (!line) throw new Error("DATABASE_URL not in .env");
  return line.slice("DATABASE_URL=".length).trim().replace(/^["']|["']$/g, "");
}
// Transaction pooler: no prepared statements, never a session-level SET.
// --session: the same pooler in session mode (port 5432), for a long dry-run
// transaction (the transaction pooler dropped replies on 2026-11-11).
const dbUrl = args.session === "true" ? databaseUrl().replace(/:6543\//, ":5432/") : databaseUrl();
// keep_alive: TCP keepalive every 5 s, so a dropped connection is noticed.
const sql = postgres(dbUrl, { prepare: false, max: 1, onnotice: () => {}, keep_alive: 5, connect_timeout: 15 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// deno-lint-ignore no-explicit-any
type Tx = any;

async function existingMetrics(db: Tx): Promise<Map<number, Set<string>>> {
  const rows = await db`select vintage, metric_key from sensor_readings
    where source_system = any(${[...BACKFILL_SOURCES]}) and vintage = any(${vintages}) group by 1, 2`;
  const m = new Map<number, Set<string>>();
  for (const r of rows) { if (!m.has(r.vintage)) m.set(r.vintage, new Set()); m.get(r.vintage)!.add(r.metric_key); }
  return m;
}
async function knownVintages(db: Tx): Promise<Set<number>> {
  return new Set((await db`select vintage from vintages`).map((r: { vintage: number }) => Number(r.vintage)));
}

interface Fetched { chunk: Chunk; rows: ReturnType<typeof buildRows>["rows"]; nulls: number; unknownVintage: number; overlap: { compared: number; maxAbsDiff: number }; error?: string }

async function storedOverlap(db: Tx, c: Chunk): Promise<Map<string, number>> {
  const lo = new Date(Date.parse(`${c.fetchStart}T00:00:00Z`)), hi = new Date(Date.parse(`${c.fetchEnd}T00:00:00Z`) + 86_400_000);
  const rows = await db`select metric_key, recorded_at, value::float8 v from sensor_readings
    where source_system = ${c.source.source_system} and sensor_id = ${c.source.sensor_id} and metric_key = any(${c.metrics})
      and recorded_at >= ${lo} and recorded_at < ${hi}`;
  return new Map(rows.map((r: { metric_key: string; recorded_at: Date; v: number }) => [`${r.metric_key}|${r.recorded_at.getTime()}`, r.v]));
}

async function fetchChunk(db: Tx, c: Chunk, known: Set<number>): Promise<Fetched> {
  const vars = c.metrics.map((m) => METRICS[m].variable);
  const res = await fetchHourly(c.fetchStart, c.fetchEnd, vars, c.source.model, { delaysMs: FETCH_DELAYS_MS });
  await sleep(PAUSE_MS);
  if (res.error) return { chunk: c, rows: [], nulls: 0, unknownVintage: 0, overlap: { compared: 0, maxAbsDiff: 0 }, error: res.error };
  const data = res.data as OpenMeteoResponse;
  const rows = [], overlapRows = [];
  let nulls = 0, unknownVintage = 0;
  for (const m of c.metrics) {
    const b = buildRows(data, METRICS[m].variable, m, METRICS[m].scale, c.source, known, cutoffMs, keepFor(c));
    rows.push(...b.rows); nulls += b.nulls; unknownVintage += b.unknownVintage;
    // Hours already stored in the season next to this chunk (Apr 1 / Oct 31).
    overlapRows.push(...buildRows(data, METRICS[m].variable, m, METRICS[m].scale, c.source, known, cutoffMs, isSeasonMs).rows);
  }
  const overlap = compareOverlap(overlapRows, await storedOverlap(db, c));
  const error = unknownVintage ? `${unknownVintage} hour(s) of a vintage not in public.vintages -- not written` :
    overlap.maxAbsDiff > OVERLAP_TOLERANCE ? `source mismatch: stored season hours differ from ${c.source.model} by up to ${overlap.maxAbsDiff}` : undefined;
  return { chunk: c, rows, nulls, unknownVintage, overlap, error };
}

const insertBatch = async (db: Tx, batch: Fetched["rows"]): Promise<number> => (await db`insert into sensor_readings
  ${db(batch, "metric_key", "sensor_id", "block_id", "tank_id", "recorded_at", "value", "source_system", "vintage")}
  on conflict (metric_key, sensor_id, recorded_at) do nothing returning 1`).length;
// Inside one transaction (dry run): large batches, nothing is published until commit.
async function insertRows(db: Tx, rows: Fetched["rows"]): Promise<number> {
  let n = 0;
  for (let i = 0; i < rows.length; i += 2000) n += await insertBatch(db, rows.slice(i, i + 2000));
  return n;
}
// Apply: each batch commits on its own, then a pause -- realtime events trickle.
async function insertTrickle(rows: Fetched["rows"]): Promise<number> {
  let n = 0;
  for (let i = 0; i < rows.length; i += APPLY_BATCH) {
    n += await sql.begin(async (tx: Tx) => {
      await tx`select set_config('lock_timeout', '5s', true)`;
      return insertBatch(tx, rows.slice(i, i + APPLY_BATCH));
    });
    await sleep(APPLY_PAUSE_MS);
  }
  return n;
}
async function refreshFor(db: Tx, c: Chunk): Promise<string | null> {
  const r = refreshRange(c, closed, fillMar31);
  if (!r) return null;
  await db`select refresh_daily_weather_range(${c.vintage}::int, ${r.start}::date, ${r.end}::date)`;
  return `${r.start}..${r.end}`;
}
async function chunkComplete(db: Tx, c: Chunk): Promise<boolean> {
  const rows = await db`select metric_key, count(*)::int n from sensor_readings
    where source_system = ${c.source.source_system} and sensor_id = ${c.source.sensor_id} and metric_key = any(${c.metrics})
      and recorded_at >= ${new Date(c.startMs)} and recorded_at < ${new Date(c.endMs)} group by 1`;
  return c.metrics.every((m) => (rows.find((r: { metric_key: string }) => r.metric_key === m)?.n ?? 0) >= c.expectedHours);
}

// ---- snapshots: what must NOT change, and what is added -------------------
const PAC_MONTH = sql`extract(month from recorded_at at time zone 'America/Los_Angeles')`;
async function snapshot(db: Tx) {
  const season = await db`select vintage, metric_key, source_system, count(*)::int n, sum(value)::text total,
      sum(hashtextextended(concat_ws('|', metric_key, sensor_id, block_id, tank_id, recorded_at, value, source_system), 0))::text hash
    from sensor_readings where source_system = any(${[...BACKFILL_SOURCES]}) and ${PAC_MONTH} between 4 and 10 group by 1, 2, 3 order by 1, 2, 3`;
  const off = await db`select vintage, metric_key, source_system, count(*)::int n,
      min((recorded_at at time zone 'America/Los_Angeles')::date)::text first_d, max((recorded_at at time zone 'America/Los_Angeles')::date)::text last_d
    from sensor_readings where source_system = any(${[...BACKFILL_SOURCES]}) and ${PAC_MONTH} not between 4 and 10 group by 1, 2, 3 order by 1, 2, 3`;
  const all = await db`select vintage, count(*)::int n, sum(hashtextextended(concat_ws('|', metric_key, sensor_id, block_id, tank_id, recorded_at, value, source_system), 0))::text hash
    from sensor_readings where vintage between 2022 and 2026 group by 1 order by 1`;
  // daily_weather rows that exist today: Mar 31 - Oct 31 (+ 2026 Nov).
  const dw = await db`select vintage, count(*)::int n, sum(hashtextextended(concat_ws('|', day, tmax_f, tmin_f, tavg_f, dtr_f, rh_avg, solar_avg, wind_avg, vpd_peak_kpa), 0))::text hash
    from daily_weather where (day at time zone 'UTC')::date >= make_date(vintage, 3, 31) group by 1 order by 1`;
  const dwAll = await db`select vintage, count(*)::int n, min(day)::date::text first_d, max(day)::date::text last_d,
      sum(hashtextextended(concat_ws('|', day, tmax_f, tmin_f, tavg_f, dtr_f, rh_avg, solar_avg, wind_avg, vpd_peak_kpa), 0))::text hash
    from daily_weather group by 1 order by 1`;
  // Season GDD etc.: every derived column on every Apr-Oct day, plus totals.
  const derived = await db`select vintage, count(*) filter (where extract(month from day at time zone 'UTC') between 4 and 10)::int season_days,
      count(*)::int days, round(max(gdd_cumulative_calibrated), 4)::text gdd_cal, round(max(gdd_cumulative), 4)::text gdd_raw,
      sum(hashtextextended(concat_ws('|', day, gdd_day, dtr_f, vpd_kpa, et0_in, gdd_cumulative, gdd_day_calibrated, gdd_cumulative_calibrated, dtr_f_calibrated, vpd_peak_kpa), 0))
        filter (where extract(month from day at time zone 'UTC') between 4 and 10)::text season_hash,
      round(sum(gdd_day) filter (where extract(month from day at time zone 'UTC') not between 4 and 10), 4)::text offseason_gdd
    from daily_derived group by 1 order by 1`;
  const calibration = await db`select count(*)::int n, sum(hashtextextended(concat_ws('|', vintage, scalar), 0))::text hash from vintage_climate_calibration`;
  const baselines = await db`select check_id, value from system_health.health_baselines where check_id like 'database.checksum.%' and check_id similar to '%(sensor_readings|daily_weather|climate)%' order by 1`;
  return { season, off, all, dw, dwAll, derived, calibration, baselines };
}
// P1's two closed-vintage checksums as the migration computes them (rows
// added by this backfill excluded) -- must equal the stored baselines.
async function p1Checksums(db: Tx) {
  const sr = await db`select jsonb_object_agg(vintage::text, jsonb_build_object('rows', n, 'sum', s)) v from (
      select vintage, count(*) n, sum(hashtextextended(concat_ws('|', metric_key, sensor_id, block_id, tank_id, recorded_at, value, source_system), 0))::text s
        from sensor_readings where vintage between 2022 and 2025
         and not (source_system in ('open_meteo_ecmwf_ifs', 'open_meteo_era5_land') and extract(month from recorded_at at time zone 'America/Los_Angeles') not between 4 and 10)
       group by vintage) x`;
  const dw = await db`select jsonb_object_agg(vintage::text, jsonb_build_object('rows', n, 'sum', s)) v from (
      select vintage, count(*) n, sum(hashtextextended(concat_ws('|', day, tmax_f, tmin_f, tavg_f, dtr_f, rh_avg, solar_avg, wind_avg, vpd_peak_kpa), 0))::text s
        from daily_weather where vintage between 2022 and 2025
         and (day at time zone 'UTC')::date >= make_date(vintage, 3, 31) and (day at time zone 'UTC')::date < make_date(vintage, 11, 1)
       group by vintage) x`;
  const base = await db`select check_id, value from system_health.health_baselines
    where check_id in ('database.checksum.sensor_readings_closed_vintages', 'database.checksum.daily_weather_closed_vintages')`;
  const b = Object.fromEntries(base.map((r: { check_id: string; value: unknown }) => [r.check_id, r.value]));
  return {
    sensor_readings: JSON.stringify(sr[0].v) === JSON.stringify(b[SR_CHECK]),
    daily_weather: JSON.stringify(dw[0].v) === JSON.stringify(b[DW_CHECK]),
    dw_observed: dw[0].v, dw_baseline: b[DW_CHECK],
  };
}

// Per-day hashes of the daily_weather rows that exist before the backfill
// (Mar 31 onward), to list exactly which pre-existing days change.
async function dwDayHashes(db: Tx): Promise<Map<string, string>> {
  const rows = await db`select vintage, day::date::text d, hashtextextended(concat_ws('|', day, tmax_f, tmin_f, tavg_f, dtr_f, rh_avg, solar_avg, wind_avg, vpd_peak_kpa), 0)::text h
    from daily_weather where (day at time zone 'UTC')::date >= make_date(vintage, 3, 31) and (day at time zone 'UTC')::date < make_date(vintage, 11, 1) or vintage = 2026 and day >= '2026-03-31'`;
  return new Map(rows.map((r: { vintage: number; d: string; h: string }) => [`${r.vintage} ${r.d}`, r.h]));
}

// The closed vintages' Mar 31 daily_weather rows as text (for the report).
async function closedMar31(db: Tx) {
  return await db`select vintage, ${db.unsafe(DW_COLS.map((c) => `${c}::text ${c}`).join(", "))} from daily_weather
    where vintage between 2022 and 2025 and (day at time zone 'UTC')::date = make_date(vintage, 3, 31) order by 1`;
}
// The daily_weather closed checksum WITHOUT Mar 31: must not move at all.
async function dwClosedNoMar31(db: Tx) {
  return await db`select vintage, count(*)::int n, sum(hashtextextended(concat_ws('|', day, tmax_f, tmin_f, tavg_f, dtr_f, rh_avg, solar_avg, wind_avg, vpd_peak_kpa), 0))::text s
    from daily_weather where vintage between 2022 and 2025
     and (day at time zone 'UTC')::date > make_date(vintage, 3, 31) and (day at time zone 'UTC')::date < make_date(vintage, 11, 1)
   group by 1 order by 1`;
}

// Guarded re-baseline of P1's closed-vintage daily_weather checksum after the
// Mar 31 fill (same pattern as the labour re-baselines). One transaction:
// refuses unless the stored baseline is the one saved in the manifest, P1's
// sensor_readings checksum still equals its baseline, every vintage keeps its
// row count, its four Mar 31 rows now have temperatures, and each vintage's
// new sum equals the old baseline sum - hash(saved Mar 31 row) + hash(new
// Mar 31 row) -- i.e. nothing but those four rows changed. Only then
// system_health.set_baseline.
// deno-lint-ignore no-explicit-any
async function rebaselineMar31(db: Tx, manifest: any): Promise<Record<string, unknown>> {
  const [base] = await db`select value from system_health.health_baselines where check_id = ${DW_CHECK} for update`;
  if (JSON.stringify(base?.value) !== JSON.stringify(manifest.prevBaseline)) throw new Error("rebaseline refused: stored baseline is not the one saved in the manifest");
  const c = await p1Checksums(db);
  if (!c.sensor_readings) throw new Error("rebaseline refused: P1 sensor_readings closed checksum differs from its baseline");
  const now = await closedMar31(db);
  const hash = (r: DwRow, src: string) => db`select hashtextextended(concat_ws('|', ${new Date(r.day as string)}::timestamptz,
      ${r.tmax_f}::numeric, ${r.tmin_f}::numeric, ${r.tavg_f}::numeric, ${r.dtr_f}::numeric, ${r.rh_avg}::numeric, ${r.solar_avg}::numeric,
      ${r.wind_avg}::numeric, ${r.vpd_peak_kpa}::numeric), 0)::text h -- ${db.unsafe(src)}`;
  const expected: Record<string, { rows: number; sum: string }> = {};
  for (const v of [2022, 2023, 2024, 2025]) {
    const old = (manifest.mar31 as DwRow[]).find((r) => Number(r.vintage) === v);
    const cur = now.find((r: DwRow) => Number(r.vintage) === v);
    if (!old || !cur) throw new Error(`rebaseline refused: ${v} Mar 31 row missing (saved ${!!old}, now ${!!cur})`);
    if (cur.tmax_f == null || cur.tmin_f == null) throw new Error(`rebaseline refused: ${v} Mar 31 still has no temperatures`);
    const [{ h: hOld }] = await hash(old, "saved");
    const [{ h: hNew }] = await hash({ ...cur, day: old.day }, "now");
    const b = manifest.prevBaseline[String(v)];
    const [{ s }] = await db`select (${b.sum}::numeric - ${hOld}::numeric + ${hNew}::numeric)::text s`;
    expected[String(v)] = { rows: b.rows, sum: s };
  }
  const obs = c.dw_observed as Record<string, { rows: number; sum: string }>;
  for (const v of Object.keys(expected)) {
    if (obs[v]?.rows !== expected[v].rows || obs[v]?.sum !== expected[v].sum) {
      throw new Error(`rebaseline refused: ${v} observed ${JSON.stringify(obs[v])}, expected only the Mar 31 change ${JSON.stringify(expected[v])}`);
    }
  }
  if (Object.keys(obs).length !== 4) throw new Error("rebaseline refused: unexpected vintages in the checksum");
  await db`select system_health.set_baseline(${DW_CHECK}, ${db.json(obs)}, 'climate full-year: Mar 31 fill 2022-2025 (guarded)')`;
  return obs;
}

// ---- rollback: delete exactly what the backfill can have added ------------
// The Mar 31 daily_weather rows the backfill will recompute (the current
// vintage's; closed ones' only with --fill-mar31), saved as they are before
// it writes so the rollback restores them exactly. Recomputing is NOT a
// rollback: 2026's Mar 31 came from simulated rows by an older path, and a
// refresh today (Apr 1 real hours in its window) would give null temperatures.
type DwRow = Record<string, string | Date | null>;
const DW_COLS = ["tmax_f", "tmin_f", "tavg_f", "dtr_f", "rh_avg", "solar_avg", "wind_avg", "vpd_peak_kpa"] as const;
async function mar31Rows(db: Tx): Promise<DwRow[]> {
  const vs = vintages.filter((v) => !closed.has(v) || fillMar31);
  const rows = await db`select vintage, day, ${db.unsafe(DW_COLS.map((c) => `${c}::text ${c}`).join(", "))}
    from daily_weather where vintage = any(${vs}) and (day at time zone 'UTC')::date = make_date(vintage, 3, 31)`;
  return rows.map((r: DwRow) => ({ ...r, day: (r.day as Date).toISOString() }));
}
interface Manifest { inserted: Record<string, number>; fillMar31: boolean; mar31: DwRow[]; prevBaseline?: unknown; newBaseline?: unknown }
async function rollback(db: Tx, manifest: Manifest | null) {
  const report: Record<string, unknown>[] = [];
  for (const v of vintages) {
    // The current vintage's Nov-Dec hours belong to the hourly ingest: never deleted here.
    const ranges = closed.has(v) ? offSeasonRanges(v) : offSeasonRanges(v).slice(0, 1);
    const metrics = metricsFor(await existingMetrics(db), v);
    let deleted = 0;
    for (const r of ranges) {
      const lo = new Date(pacificMidnightMs(r.start)), hiExact = new Date(pacificMidnightMs(addDays(r.end, 1)));
      const max = metrics.length * hoursBetween(r.start, r.end);
      const [{ n }] = await db`select count(*)::int n from sensor_readings where vintage = ${v}
        and source_system = any(${[...BACKFILL_SOURCES]}) and recorded_at >= ${lo} and recorded_at < ${hiExact} and ${PAC_MONTH} not between 4 and 10`;
      if (n > max) throw new Error(`rollback guard: ${v} ${r.start}..${r.end} has ${n} rows, more than the ${max} the backfill can add`);
      const del = await db`delete from sensor_readings where vintage = ${v}
        and source_system = any(${[...BACKFILL_SOURCES]}) and recorded_at >= ${lo} and recorded_at < ${hiExact} and ${PAC_MONTH} not between 4 and 10 returning 1`;
      if (del.length !== n) throw new Error(`rollback guard: deleted ${del.length}, expected ${n}`);
      deleted += n;
      const dwEnd = r.end.endsWith("-03-31") ? `${v}-03-30` : r.end;
      await db`delete from daily_weather where vintage = ${v} and day >= ${r.start}::date::timestamptz and day <= ${dwEnd}::date::timestamptz`;
    }
    if (manifest && (manifest.inserted[String(v)] ?? 0) !== deleted) {
      throw new Error(`rollback guard: ${v} deleted ${deleted}, manifest says the backfill added ${manifest.inserted[String(v)] ?? 0}`);
    }
    // Mar 31 back to exactly what it was before the backfill (manifest copy).
    if (!closed.has(v) || manifest?.fillMar31) {
      if (!manifest) throw new Error(`rollback of ${v}'s Mar 31 needs the manifest (its saved row)`);
      const saved = manifest.mar31.find((r) => Number(r.vintage) === v);
      if (saved) {
        await db`update daily_weather set ${db(Object.fromEntries(DW_COLS.map((c) => [c, saved[c]])), ...DW_COLS)}
          where vintage = ${v} and day = ${new Date(saved.day as string)}`;
      } else {
        await db`delete from daily_weather where vintage = ${v} and (day at time zone 'UTC')::date = make_date(${v}::int, 3, 31)`;
      }
    }
    report.push({ vintage: v, deleted });
  }
  // P1's daily_weather closed checksum back to its saved value, only if it
  // is still the one the re-baseline set.
  if (manifest?.newBaseline) {
    const [cur] = await db`select value from system_health.health_baselines where check_id = ${DW_CHECK} for update`;
    const is = (x: unknown) => JSON.stringify(cur?.value) === JSON.stringify(x);
    if (is(manifest.prevBaseline)) report.push({ baseline: "already the saved value" }); // re-baseline never committed
    else if (!is(manifest.newBaseline)) throw new Error("rollback guard: P1 daily_weather baseline is neither the saved nor the re-baselined value");
    else {
      await db`select system_health.set_baseline(${DW_CHECK}, ${db.json(manifest.prevBaseline)}, 'climate full-year rollback: restored saved baseline')`;
      report.push({ baseline_restored: DW_CHECK });
    }
  }
  return report;
}

// Anomaly snapshots (winter and season) through a given anomalies_eval.
const ANOMALY_ASOFS: [number, string][] = [
  ...[2022, 2023, 2024, 2025].flatMap((v): [number, string][] => [[v, `${v}-01-15T12:00:00-08:00`], [v, `${v}-03-31T20:00:00-07:00`],
    [v, `${v}-11-15T06:00:00-08:00`], [v, `${v}-12-15T12:00:00-08:00`], [v, `${v}-12-31T23:59:59Z`], [v, `${v}-10-31T23:59:59-07:00`]]),
  [2026, "2026-01-15T12:00:00-08:00"], [2026, "2026-03-31T20:00:00-07:00"], [2026, "2026-11-05T06:00:00-08:00"], [2026, "2026-11-10T06:00:00-08:00"],
  [2024, "2024-07-06T02:00:00Z"], [2024, "2024-04-06T14:00:00Z"],
];
async function anomalies(db: Tx, fn: string) {
  const out = [];
  for (const [v, t] of ANOMALY_ASOFS) {
    step(`anomalies ${fn} ${v} ${t}`);
    const rows = await db`select rule_key, observed_value::text o, evaluated_at from ${db.unsafe(fn)}(${v}::int, ${t}::timestamptz) order by 1, 2`;
    out.push({ v, t, hits: rows.map((r: { rule_key: string; o: string; evaluated_at: Date }) => `${r.rule_key}=${r.o}@${r.evaluated_at.toISOString()}`) });
  }
  return out;
}

class Rollback extends Error {}
const out = (o: unknown) => console.log(JSON.stringify(o));
const t00 = Date.now();
let lastStep = Date.now(), lastName = "start";
const step = (name: string) => { lastStep = Date.now(); lastName = name; console.error(`[${Math.round((Date.now() - t00) / 1000)}s] ${name}`); }; // progress on stderr
// Client-side watchdog (dry run): no progress for WATCHDOG_S = the connection
// is gone; fail fast with a clear error instead of hanging (the server's
// idle_in_transaction_session_timeout then rolls the transaction back).
const WATCHDOG_S = Number(args.watchdog ?? 180);
function startWatchdog() {
  return setInterval(() => {
    if (Date.now() - lastStep > WATCHDOG_S * 1000) {
      console.error(`WATCHDOG: no reply for ${WATCHDOG_S}s after step "${lastName}" -- connection dropped or query stuck; exiting (the transaction is rolled back server-side)`);
      Deno.exit(3);
    }
  }, 5_000);
}

async function main() {
  const existing = await sql.begin("read only", (tx: Tx) => existingMetrics(tx));
  const plan = buildPlan(vintages, existing, cutoffMs, now, current);
  const summary = (cs: Chunk[]) => cs.map((c) => `${c.vintage} ${c.group} ${c.start}..${c.end} ${c.metrics.join("+")} x${c.expectedHours}h`);

  if (mode === "plan") {
    out({ requests: plan.length, max_rows: plan.reduce((a, c) => a + c.metrics.length * c.expectedHours, 0), chunks: summary(plan) });
    return;
  }

  if (mode === "sample") {
    // Read-only: one small slice per (vintage, group) of a missing period
    // (Mar 31 -> Apr 1 UTC, which also covers stored Apr 1 hours for the
    // overlap check), counts and ranges only.
    await sql.begin("read only", async (tx: Tx) => {
      const known = await knownVintages(tx);
      const firstMarch = plan.filter((c) => c.start.endsWith("-03-01"));
      for (const c of firstMarch) {
        const slice: Chunk = { ...c, start: `${c.vintage}-03-30`, startMs: pacificMidnightMs(`${c.vintage}-03-30`), fetchStart: `${c.vintage}-03-30` };
        const f = await fetchChunk(tx, slice, known);
        const per = Object.fromEntries(c.metrics.map((m) => {
          const vs = f.rows.filter((r) => r.metric_key === m).map((r) => r.value);
          return [m, vs.length ? { n: vs.length, min: +Math.min(...vs).toFixed(3), max: +Math.max(...vs).toFixed(3) } : { n: 0 }];
        }));
        out({ vintage: c.vintage, model: c.source.model, slice: `${slice.start}..${c.end} (Pacific)`, per_metric: per, nulls: f.nulls, overlap_with_stored: f.overlap, error: f.error ?? null });
      }
    });
    return;
  }

  if (mode === "dry-run") {
    const watchdog = startWatchdog();
    const known = await sql.begin("read only", (tx: Tx) => knownVintages(tx));
    // --cache=FILE keeps the fetched chunks (Open-Meteo answers) so a re-run
    // of the dry run doesn't fetch them again.
    let fetched: Fetched[] = [];
    try { if (args.cache) fetched = JSON.parse(Deno.readTextFileSync(args.cache)); } catch { /* none yet */ }
    if (fetched.length !== plan.length) {
      fetched = [];
      for (const c of plan) fetched.push(await sql.begin("read only", (tx: Tx) => fetchChunk(tx, c, known)));
      if (args.cache) Deno.writeTextFileSync(args.cache, JSON.stringify(fetched));
    }
    const errors = fetched.filter((f) => f.error).map((f) => `${f.chunk.vintage} ${f.chunk.group} ${f.chunk.start}: ${f.error}`);
    const maxDiff = Math.max(...fetched.map((f) => f.overlap.maxAbsDiff));
    out({ fetched_requests: fetched.length, api_rows: fetched.reduce((a, f) => a + f.rows.length, 0), nulls: fetched.reduce((a, f) => a + f.nulls, 0),
      overlap_hours_compared: fetched.reduce((a, f) => a + f.overlap.compared, 0), overlap_max_abs_diff: maxDiff, errors });
    const t0 = Date.now();
    try {
      await sql.begin(async (tx: Tx) => {
        await tx`select set_config('lock_timeout', '5s', true), set_config('statement_timeout', '300s', true),
          set_config('idle_in_transaction_session_timeout', '60s', true)`;
        step("snapshot before");
        const before = await snapshot(tx);
        const p1Before = await p1Checksums(tx);
        step("anomalies before");
        const anomBefore = await anomalies(tx, "public.anomalies_eval");
        const mar31Before = await closedMar31(tx), dwNoMar31Before = await dwClosedNoMar31(tx), dayHashBefore = await dwDayHashes(tx);
        // The migration's view and P1 parts, without taking locks that block
        // the dashboard: daily_derived as a transaction-local temp view (found
        // before public.daily_derived), the P1 function replaced in place. The
        // ingestion_runs constraint change is tested offline (PGlite).
        const mig = Deno.readTextFileSync(new URL(MIGRATION, ROOT));
        const view = mig.slice(mig.indexOf("create or replace view public.daily_derived"), mig.indexOf("-- 4. anomalies_eval: leave out"))
          .replace("create or replace view public.daily_derived with (security_invoker = true) as", "create temp view daily_derived as");
        if (!view.startsWith("create temp view daily_derived as")) throw new Error("migration view text not found");
        await tx.unsafe(view).simple();
        await tx`grant select on daily_derived to authenticated, service_role`;
        const fn = mig.slice(mig.indexOf("create or replace function public.anomalies_eval"), mig.indexOf("alter table system_health.ingestion_runs"))
          .replace("create or replace function public.anomalies_eval", "create function pg_temp.anomalies_eval");
        if (!fn.startsWith("create function pg_temp.anomalies_eval")) throw new Error("migration anomalies_eval text not found");
        await tx.unsafe(fn).simple();
        await tx.unsafe(mig.slice(mig.indexOf("-- Each old string must be present exactly once"))).simple();
        step("migration parts applied");
        const inserted: Record<string, number> = {};
        const mar31 = await mar31Rows(tx);
        for (const f of fetched) {
          if (f.error) continue;
          const n = await insertRows(tx, f.rows);
          inserted[String(f.chunk.vintage)] = (inserted[String(f.chunk.vintage)] ?? 0) + n;
          await refreshFor(tx, f.chunk);
          step(`chunk ${f.chunk.vintage} ${f.chunk.group} ${f.chunk.start}`);
        }
        step("inserted + refreshed");
        let again = 0;
        for (const f of fetched) if (!f.error) again += await insertRows(tx, f.rows);
        // Run log: the asset is allowed only once the migration is applied.
        const [{ allowed }] = await tx`select pg_get_constraintdef(oid) like ${"%" + ASSET + "%"} allowed from pg_constraint where conname = 'ingestion_runs_asset_check'`;
        if (allowed) await tx`select public.log_ingestion_run(${ASSET}, ${new Date(t0)}, 'success', 200, ${Object.values(inserted).reduce((a, b) => a + b, 0)}::int, null, ${tx.json({ dry_run: true, inserted })})`;
        step("snapshot after");
        const after = await snapshot(tx);
        const p1After = await p1Checksums(tx);
        step("anomalies after");
        const anomAfterFixed = await anomalies(tx, "pg_temp.anomalies_eval");
        const anomAfterUnfixed = await anomalies(tx, "public.anomalies_eval");
        const mar31After = await closedMar31(tx), dwNoMar31After = await dwClosedNoMar31(tx), dayHashAfter = await dwDayHashes(tx);
        const changedDays = [...dayHashBefore].filter(([k, h]) => dayHashAfter.get(k) !== h).map(([k]) => k);
        // Guarded re-baseline rehearsal (only with --fill-mar31).
        const manifest: Manifest = { inserted, fillMar31, mar31, prevBaseline: p1Before.dw_baseline };
        let rebaseline: unknown = null;
        step("rebaseline");
        if (fillMar31) {
          manifest.newBaseline = await rebaselineMar31(tx, manifest);
          rebaseline = { set: true, p1_after: await p1Checksums(tx) };
        }
        step("p1");
        let p1: unknown = null;
        if (args.p1 === "true") {
          const [{ id }] = await tx`select system_health.run_p1_checks() id`;
          p1 = await tx`select check_id, status, left(coalesce(detail, ''), 120) message from system_health.health_results
            where run_id = ${id} and (check_id like 'ingestion.climate.%' or check_id like 'database.checksum.%' or check_id like 'database.integrity.%' or check_id like 'security.structure.daily_derived%' or check_id like 'database.anomalies.%')
            order by check_id`;
        }
        step("rollback rehearsal");
        const rb = await rollback(tx, manifest);
        const afterRollback = await snapshot(tx);
        const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
        out({
          inserted, reinsert_second_pass: again,
          season_sensor_rows_unchanged: same(before.season, after.season),
          daily_weather_existing_rows_unchanged: same(before.dw, after.dw),
          derived_season_unchanged: same(before.derived.map((d: Record<string, unknown>) => [d.vintage, d.season_days, d.gdd_cal, d.gdd_raw, d.season_hash]),
            after.derived.map((d: Record<string, unknown>) => [d.vintage, d.season_days, d.gdd_cal, d.gdd_raw, d.season_hash])),
          calibration_unchanged: same(before.calibration, after.calibration),
          p1_closed_checksums_match_baseline: { before: { sr: p1Before.sensor_readings, dw: p1Before.daily_weather }, after: { sr: p1After.sensor_readings, dw: p1After.daily_weather } },
          mar31_closed: { before: mar31Before, after: mar31After },
          dw_closed_without_mar31_unchanged: same(dwNoMar31Before, dwNoMar31After),
          dw_preexisting_days_compared: dayHashBefore.size, dw_preexisting_days_changed: changedDays,
          rebaseline,
          anomalies: { asofs: anomBefore.length, fixed_equals_before: same(anomBefore, anomAfterFixed),
            unfixed_would_differ_at: anomAfterUnfixed.filter((a: unknown, i: number) => !same(a, anomBefore[i])).map((a: { v: number; t: string }) => `${a.v} ${a.t}`),
            before: anomBefore.filter((a: { hits: string[] }) => a.hits.length) },
          before: { off: before.off, dwAll: before.dwAll, derived: before.derived },
          after: { off: after.off, dwAll: after.dwAll, derived: after.derived },
          p1,
          rollback_rehearsal: rb,
          rollback_restores: { sensor_readings: same(before.all, afterRollback.all), daily_weather: same(before.dwAll, afterRollback.dwAll),
            baselines: same(before.baselines, afterRollback.baselines),
            baseline_diff: [...new Set([...before.baselines, ...afterRollback.baselines].map((b: { check_id: string }) => b.check_id))]
              .filter((id) => !same(before.baselines.find((b: { check_id: string }) => b.check_id === id), afterRollback.baselines.find((b: { check_id: string }) => b.check_id === id))) },
          txn_seconds: Math.round((Date.now() - t0) / 1000),
        });
        throw new Rollback("dry run");
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
      out({ rolled_back: true });
    } finally { clearInterval(watchdog); }
    return;
  }

  if (mode === "apply") {
    if (!args.manifest) throw new Error("--manifest=FILE is required for apply");
    const known = await sql.begin("read only", (tx: Tx) => knownVintages(tx));
    const [{ ok }] = await sql`select pg_get_constraintdef(oid) like ${"%" + ASSET + "%"} ok from pg_constraint where conname = 'ingestion_runs_asset_check'`;
    if (!ok) throw new Error(`apply the migration first (${MIGRATION})`);
    const started = new Date();
    // Resuming keeps the first run's manifest: its counts and, above all, the
    // Mar 31 rows as they were BEFORE any write.
    let prior: (Manifest & { log: unknown[] }) | null = null;
    try { prior = JSON.parse(Deno.readTextFileSync(args.manifest)); } catch { /* first run */ }
    const mar31 = prior?.mar31 ?? await mar31Rows(sql);
    // P1's daily_weather baseline as it is before any write (for the Mar 31 re-baseline and the rollback).
    const prevBaseline = prior?.prevBaseline ?? (await sql`select value from system_health.health_baselines where check_id = ${DW_CHECK}`)[0]?.value;
    const inserted: Record<string, number> = prior?.inserted ?? {};
    const log: unknown[] = prior?.log ?? [];
    await Deno.writeTextFile(args.manifest, JSON.stringify({ fillMar31, inserted, mar31, prevBaseline, log }, null, 1));
    let errors = 0;
    for (const c of plan) {
      if (await chunkComplete(sql, c)) {
        // Its rows are all there; the refresh may not have run if a previous run stopped between them.
        const refreshed = await sql.begin((tx: Tx) => refreshFor(tx, c));
        log.push({ chunk: `${c.vintage} ${c.group} ${c.start}`, skipped: "complete", refreshed });
        continue;
      }
      const f = await fetchChunk(sql, c, known);
      if (f.error) { errors++; log.push({ chunk: `${c.vintage} ${c.group} ${c.start}`, error: f.error }); continue; }
      const n = await insertTrickle(f.rows);
      const res = { n, refreshed: await sql.begin(async (tx: Tx) => { await tx`select set_config('lock_timeout', '5s', true)`; return refreshFor(tx, c); }) };
      inserted[String(c.vintage)] = (inserted[String(c.vintage)] ?? 0) + res.n;
      log.push({ chunk: `${c.vintage} ${c.group} ${c.start}`, inserted: res.n, refreshed: res.refreshed, overlap: f.overlap });
      await Deno.writeTextFile(args.manifest, JSON.stringify({ fillMar31, inserted, mar31, prevBaseline, log }, null, 1));
    }
    const total = Object.values(inserted).reduce((a, b) => a + b, 0);
    await sql`select public.log_ingestion_run(${ASSET}, ${started}, ${errors ? "partial" : "success"}, ${errors ? 207 : 200}, ${total}::int,
      ${errors ? `${errors} chunk(s) failed; re-run to resume` : null}, ${sql.json({ inserted, fill_mar31: fillMar31 })})`;
    await Deno.writeTextFile(args.manifest, JSON.stringify({ fillMar31, inserted, mar31, prevBaseline, log }, null, 1));
    out({ inserted, total, errors, manifest: args.manifest });
    return;
  }

  if (mode === "rebaseline-mar31") {
    if (!args.manifest) throw new Error("--manifest=FILE is required");
    const manifest = JSON.parse(Deno.readTextFileSync(args.manifest));
    if (!manifest.fillMar31) throw new Error("the manifest's apply did not use --fill-mar31");
    if (manifest.newBaseline) throw new Error("already re-baselined (manifest.newBaseline is set)");
    try {
      await sql.begin(async (tx: Tx) => {
        await tx`select set_config('lock_timeout', '5s', true)`;
        const obs = await rebaselineMar31(tx, manifest);
        out({ rebaseline: DW_CHECK, previous: manifest.prevBaseline, new: obs, mar31_now: await closedMar31(tx) });
        if (args.confirm !== "true") throw new Rollback("rehearsal");
        // Recorded before commit; if the commit then failed, the rollback finds the saved value still in place and leaves it.
        Deno.writeTextFileSync(args.manifest, JSON.stringify({ ...manifest, newBaseline: obs }, null, 1));
      });
      out({ committed: true });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
      out({ committed: false, note: "rehearsal only; pass --confirm to commit" });
    }
    return;
  }

  if (mode === "rollback") {
    const manifest = args.manifest ? JSON.parse(Deno.readTextFileSync(args.manifest)) : null;
    try {
      await sql.begin(async (tx: Tx) => {
        await tx`select set_config('lock_timeout', '5s', true)`;
        out({ rollback: await rollback(tx, manifest) });
        if (args.confirm !== "true") throw new Rollback("rehearsal");
      });
      out({ committed: true });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
      out({ committed: false, note: "rehearsal only; pass --confirm to commit" });
    }
    return;
  }
  throw new Error(`unknown --mode=${mode}`);
}

try { await main(); } finally { await sql.end(); }
