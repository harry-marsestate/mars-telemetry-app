// Offline tests for supabase/migrations/20261111120000_climate_full_year.sql,
// its hand-run rollback, and the SQL the backfill runs (insert ON CONFLICT
// DO NOTHING + refresh_daily_weather_range), on PGlite: daily_derived covers
// Jan - Dec with GDD unchanged (0 before Apr 1, flat after Oct 31), P1's
// closed-vintage checksums keep their values when off-season rows arrive,
// the off-season check passes/warns/baselines/fails as designed, a re-run
// inserts nothing, and the rollback restores every definition.
//
//   node --test tests/climate-full-year-sql.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const requireFromScripts = createRequire(new URL("../scripts/package.json", import.meta.url));
const { PGlite } = await import(pathToFileURL(requireFromScripts.resolve("@electric-sql/pglite")).href);
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const between = (s, from, to) => { const i = s.indexOf(from); assert.ok(i >= 0, from); const j = s.indexOf(to, i); assert.ok(j > i, to); return s.slice(i, j + to.length); };

const OLD_VIEW = between(read("supabase/migrations/20261102120000_vintage_calendar_year.sql"), "create or replace view public.daily_derived", "LEFT JOIN vintage_climate_calibration c ON c.vintage = gdd.vintage;");
const REFRESH = between(read("supabase/migrations/20260930080100_relabel_open_meteo_sources.sql"), "CREATE OR REPLACE FUNCTION public.refresh_daily_weather_range", "$function$;");
const MIGRATION = read("supabase/migrations/20261111120000_climate_full_year.sql");
const OLD_ANOMALIES = between(read("supabase/rollback/20261111120000_climate_full_year.sql"), "CREATE OR REPLACE FUNCTION public.anomalies_eval", "$function$;");
const ROLLBACK = read("supabase/rollback/20261111120000_climate_full_year.sql").replace(/^(begin|commit);$/gm, "");

// A P1 stub holding the live function's three anchors in the live shape.
const P1 = `create or replace function system_health.run_p1_checks() returns bigint language plpgsql as $f$
declare
  v_run bigint := 1; v_obs jsonb; v_base jsonb; v_status text;
begin
  begin
    select jsonb_object_agg(vintage::text, jsonb_build_object('rows', n, 'sum', s)) into v_obs from (
      select vintage, count(*) n, sum(hashtextextended(concat_ws('|', metric_key, sensor_id, block_id, tank_id, recorded_at, value, source_system), 0))::text s
        from sensor_readings where vintage between 2022 and 2025 group by vintage) x;
    perform system_health.record_result(v_run, 'database', 'database.checksum.sensor_readings_closed_vintages', 'pass', v_obs, null, null);
  end;
  begin
    select jsonb_object_agg(vintage::text, jsonb_build_object('rows', n, 'sum', s)) into v_obs from (
      select vintage, count(*) n, sum(hashtextextended(concat_ws('|', day, tmax_f, tmin_f, tavg_f, dtr_f, rh_avg, solar_avg, wind_avg, vpd_peak_kpa), 0))::text s
        from daily_weather where vintage between 2022 and 2025 group by vintage) x;
    perform system_health.record_result(v_run, 'database', 'database.checksum.daily_weather_closed_vintages', 'pass', v_obs, null, null);
  end;

  -- InnoVint/lab/labour history can legitimately be corrected upstream, so a
  return v_run;
end $f$;`;

const SCHEMA = `
set timezone = 'UTC';
create schema system_health;
create table vintages (vintage int primary key);
insert into vintages values (2022), (2023), (2024), (2025), (2026), (2027);
create table sensor_readings (id bigserial, metric_key text, sensor_id text, block_id text, tank_id text, recorded_at timestamptz,
  value numeric, source_system text, vintage int, unique (metric_key, sensor_id, recorded_at));
create table daily_weather (vintage int, day timestamptz, tmax_f numeric, tmin_f numeric, tavg_f numeric, dtr_f numeric, rh_avg numeric,
  solar_avg numeric, wind_avg numeric, vpd_peak_kpa numeric, unique (vintage, day));
create table vintage_climate_calibration (vintage int primary key, scalar numeric);
insert into vintage_climate_calibration values (2022, 1.2);
create table system_health.ingestion_runs (asset text, constraint ingestion_runs_asset_check
  check (asset in ('ingest-innovint', 'ingest-climate-2026', 'ingest-ets-report', 'ingest-marsestates-site')));
create table anomaly_thresholds (rule_key text, tab text, severity text, title text, message text, metric_key text, operator text,
  threshold numeric, window_hours int, valid_from_doy int, valid_to_doy int, enabled boolean default true);
-- Thresholds any value breaches, so a rule fires whenever it has data in its window.
insert into anomaly_thresholds (rule_key, tab, severity, title, message, metric_key, operator, threshold, window_hours, valid_to_doy) values
  ('frost_risk', 'vineyard', 'alert', 'Frost', 'm', 'air_temp', 'lt', 1000, 1, 130),
  ('humidity_high', 'vineyard', 'warn', 'Humid', 'm', 'humidity', 'gt', 0, 6, null),
  ('dtr_low', 'vineyard', 'warn', 'DTR', 'm', 'dtr', 'lt', 1000, 24, null);
create table system_health.health_baselines (check_id text primary key, value jsonb);
create table system_health.results (check_id text, status text, observed jsonb, message text);
create function system_health.record_result(p_run bigint, p_cat text, p_check text, p_status text, p_obs jsonb, p_exp jsonb, p_msg text)
  returns void language sql as $$ insert into system_health.results values (p_check, p_status, p_obs, p_msg) $$;
create function system_health.baseline_or_init(p_check_id text, p_observed jsonb) returns jsonb language plpgsql as $$
declare v jsonb; begin
  select value into v from system_health.health_baselines where check_id = p_check_id;
  if v is null then insert into system_health.health_baselines values (p_check_id, p_observed); end if;
  return v; end $$;
`;

let db;
const q = async (sql, params) => (await db.query(sql, params)).rows;

// Hourly Open-Meteo-shaped rows for vintage v over [from, to) Pacific, for
// the IFS metrics (air_temp: a smooth daily cycle) and ERA5-Land soil.
async function hours(v, from, to, metrics = ["air_temp", "humidity", "precipitation", "solar", "soil_moisture", "soil_temp"]) {
  for (const m of metrics) {
    const [src, sid] = ["soil_moisture", "soil_temp"].includes(m) ? ["open_meteo_era5_land", "OM-ERA5-LAND"] : ["open_meteo_ecmwf_ifs", "OM-IFS"];
    await q(`insert into sensor_readings (metric_key, sensor_id, recorded_at, value, source_system, vintage)
      select $1, $2, t, case $1 when 'air_temp' then 55 + 15 * sin(extract(epoch from t) / 13751) when 'humidity' then 60 else 1 end, $3, $4
        from generate_series(($5::timestamp at time zone 'America/Los_Angeles'), ($6::timestamp at time zone 'America/Los_Angeles') - interval '1 hour', interval '1 hour') t
      on conflict (metric_key, sensor_id, recorded_at) do nothing`, [m, sid, src, v, from, to]);
  }
}
const refresh = (v, s, e) => q("select refresh_daily_weather_range($1, $2, $3)", [v, s, e]);
const p1 = async () => { await q("delete from system_health.results"); await q("select system_health.run_p1_checks()"); return Object.fromEntries((await q("select check_id, status, observed, message from system_health.results")).map((r) => [r.check_id, r])); };

beforeEach(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(OLD_VIEW);
  await db.exec(REFRESH);
  await db.exec(P1);
  await db.exec(OLD_ANOMALIES);
  // Today's shape: 2022 Apr 1 - Oct 31 hours, daily_weather Mar 31 (wind only) - Oct 31.
  await hours(2022, "2022-04-01", "2022-11-01");
  await q("insert into daily_weather (vintage, day, wind_avg) values (2022, '2022-03-31', 3.95)");
  await refresh(2022, "2022-04-01", "2022-10-31");
});

const derivedSeason = () => q(`select day, gdd_day, gdd_cumulative, gdd_cumulative_calibrated, dtr_f, vpd_kpa, et0_in from daily_derived
  where extract(month from day) between 4 and 10 order by day`);

test("daily_derived: Jan - Dec after the backfill, every Apr - Oct value and the season GDD unchanged", async () => {
  const before = await derivedSeason();
  const totalBefore = (await q("select max(gdd_cumulative_calibrated)::text g from daily_derived where vintage = 2022"))[0].g;
  await db.exec(MIGRATION);
  await hours(2022, "2022-01-01", "2022-04-01");
  await hours(2022, "2022-11-01", "2023-01-01");
  await refresh(2022, "2022-01-01", "2022-03-30");
  await refresh(2022, "2022-11-01", "2022-12-31");
  assert.deepEqual(await derivedSeason(), before);
  const r = await q(`select count(*)::int n, min(day)::date::text first_d, max(day)::date::text last_d,
      max(gdd_cumulative_calibrated) filter (where day < '2022-04-01')::text pre, max(gdd_cumulative_calibrated)::text total,
      count(distinct gdd_cumulative_calibrated) filter (where day >= '2022-10-31')::int flat
    from daily_derived where vintage = 2022`);
  assert.deepEqual(r[0], { n: 365, first_d: "2022-01-01", last_d: "2022-12-31", pre: "0.0", total: totalBefore, flat: 1 });
  // Winter VPD/ET0/DTR are computed like any other day.
  assert.equal((await q("select count(*)::int n from daily_derived where day = '2022-01-15' and dtr_f is not null and vpd_kpa is not null and et0_in is not null"))[0].n, 1);
});

test("P1: closed-vintage checksums keep their values; the off-season check passes, warns, baselines, then guards", async () => {
  const before = await p1();
  await db.exec(MIGRATION);
  let r = await p1();
  for (const id of ["database.checksum.sensor_readings_closed_vintages", "database.checksum.daily_weather_closed_vintages"]) assert.deepEqual(r[id].observed, before[id].observed, id);
  assert.equal(r["database.checksum.climate_offseason_closed_vintages"].status, "pass");
  assert.match(r["database.checksum.climate_offseason_closed_vintages"].message, /backfill not run/);

  await hours(2022, "2022-01-01", "2022-04-01");
  await refresh(2022, "2022-01-01", "2022-03-30");
  r = await p1();
  assert.equal(r["database.checksum.climate_offseason_closed_vintages"].status, "warn"); // Nov-Dec and 2023-2025 missing
  for (const id of ["database.checksum.sensor_readings_closed_vintages", "database.checksum.daily_weather_closed_vintages"]) assert.deepEqual(r[id].observed, before[id].observed, id);
  assert.equal((await q("select count(*)::int n from system_health.health_baselines where check_id like '%offseason%'"))[0].n, 0, "no partial baseline");

  for (const v of [2022, 2023, 2024, 2025]) {
    if (v !== 2022) { await hours(v, `${v}-04-01`, `${v}-04-02`); await hours(v, `${v}-01-01`, `${v}-04-01`); await refresh(v, `${v}-01-01`, `${v}-03-30`); }
    await hours(v, `${v}-11-01`, `${v + 1}-01-01`); await refresh(v, `${v}-11-01`, `${v}-12-31`);
  }
  r = await p1();
  const off = r["database.checksum.climate_offseason_closed_vintages"];
  assert.equal(off.status, "pass"); assert.equal(off.message, "baseline initialised");
  assert.equal(off.observed["2024"].rows, 6 * 3648); assert.equal(off.observed["2024"].days, 90 + 61);
  assert.equal(off.observed["2022"].rows, 6 * 3624);
  assert.equal((await p1())["database.checksum.climate_offseason_closed_vintages"].status, "pass");
  await q("update sensor_readings set value = value + 1 where metric_key = 'air_temp' and recorded_at = '2022-01-15T20:00:00Z'");
  assert.equal((await p1())["database.checksum.climate_offseason_closed_vintages"].status, "fail");
});

test("backfill SQL: a re-run inserts nothing and never changes a stored row", async () => {
  const ins = `insert into sensor_readings (metric_key, sensor_id, block_id, tank_id, recorded_at, value, source_system, vintage)
    values ('air_temp', 'OM-IFS', null, null, $1, $2, 'open_meteo_ecmwf_ifs', 2022)
    on conflict (metric_key, sensor_id, recorded_at) do nothing returning 1`;
  assert.equal((await q(ins, ["2022-01-10T12:00:00Z", 40])).length, 1);
  assert.equal((await q(ins, ["2022-01-10T12:00:00Z", 41])).length, 0);
  assert.equal((await q(ins, ["2022-04-01T07:00:00Z", 999])).length, 0, "an existing season hour is never overwritten");
  assert.equal((await q("select value::int v from sensor_readings where metric_key = 'air_temp' and recorded_at = '2022-01-10T12:00:00Z'"))[0].v, 40);
  assert.notEqual((await q("select value::int v from sensor_readings where metric_key = 'air_temp' and recorded_at = '2022-04-01T07:00:00Z'"))[0].v, 999);
});

test("refresh: a winter range writes only its own Pacific days (Mar 31 and Apr 1 untouched)", async () => {
  const keep = await q("select day, tmax_f, wind_avg from daily_weather where day in ('2022-03-31', '2022-04-01') order by day");
  await hours(2022, "2022-01-01", "2022-04-01");
  await refresh(2022, "2022-01-01", "2022-03-30");
  assert.deepEqual(await q("select day, tmax_f, wind_avg from daily_weather where day in ('2022-03-31', '2022-04-01') order by day"), keep);
  assert.equal((await q("select count(*)::int n from daily_weather where day < '2022-03-31' and tmax_f is not null"))[0].n, 89);
});

test("ingestion_runs accepts the backfill's asset; rollback restores every definition", async () => {
  const defs = async () => (await q(`select pg_get_viewdef('public.daily_derived'::regclass) v, pg_get_functiondef('system_health.run_p1_checks()'::regprocedure) f, pg_get_functiondef('public.anomalies_eval(int, timestamptz, text)'::regprocedure) a,
    pg_get_constraintdef((select oid from pg_constraint where conname = 'ingestion_runs_asset_check')) c`))[0];
  const original = await defs();
  await db.exec(MIGRATION);
  await q("insert into system_health.ingestion_runs values ('backfill-climate-fullyear')");
  const migrated = await defs();
  assert.notEqual(migrated.v, original.v);
  assert.match(migrated.f, /climate_offseason_closed_vintages/);
  assert.match(migrated.a, /2026-04-01 00:00 America\/Los_Angeles/);
  await db.exec(ROLLBACK);
  assert.deepEqual(await defs(), original);
  assert.equal((await q("select count(*)::int n from system_health.ingestion_runs where asset = 'backfill-climate-fullyear'"))[0].n, 0);
});

test("the migration refuses to run if a P1 anchor is missing", async () => {
  await db.exec(P1.replace("-- InnoVint/lab/labour history", "-- something else"));
  await assert.rejects(db.exec(MIGRATION), /run_p1_checks text not found exactly once/);
});

test("anomalies_eval: winter snapshots (January, December) return exactly what they did before; live-ingest hours still count", async () => {
  // Before: the live ingest's own hours for the current vintage (Nov 2026)
  // and the next one (Jan 2027) exist too, as they would on main.
  await hours(2026, "2026-04-01", "2026-04-03"); await hours(2026, "2026-11-01", "2026-11-04");
  await hours(2027, "2027-01-01", "2027-01-04");
  await refresh(2026, "2026-04-01", "2026-04-02"); await refresh(2026, "2026-11-01", "2026-11-03"); await refresh(2027, "2027-01-01", "2027-01-03");
  const asOfs = [[2022, "2022-01-15T12:00:00-08:00"], [2022, "2022-03-31T20:00:00-07:00"], [2022, "2022-12-15T12:00:00-08:00"], [2022, "2022-12-31T23:59:59Z"],
    [2022, "2022-07-01T12:00:00-07:00"], [2022, "2022-11-01T00:30:00-07:00"], [2026, "2026-01-20T12:00:00-08:00"], [2026, "2026-11-02T12:00:00-08:00"],
    [2027, "2027-01-02T12:00:00-08:00"]];
  const evalAll = (fn) => Promise.all(asOfs.map(async ([v, t]) => [v, t, (await q(`select rule_key, observed_value::text o, evaluated_at from ${fn}($1, $2) order by 1`, [v, t])).map((r) => `${r.rule_key}=${r.o}@${r.evaluated_at.toISOString()}`)]));
  const before = await evalAll("anomalies_eval");
  assert.deepEqual(before[0][2], []); assert.deepEqual(before[2][2], []); // closed vintage, January / December: nothing
  assert.ok(before[4][2].length > 0 && before[7][2].length > 0 && before[8][2].length > 0, "season and live-ingest snapshots fire");

  await db.exec(MIGRATION);
  await db.exec(OLD_ANOMALIES.replace("public.anomalies_eval(", "public.anomalies_eval_unfixed("));
  for (const v of [2022, 2026]) await hours(v, `${v}-01-01`, `${v}-04-01`);
  await hours(2022, "2022-11-01", "2023-01-01");
  await refresh(2022, "2022-01-01", "2022-03-31"); // Mar 31 filled (--fill-mar31)
  await refresh(2022, "2022-11-01", "2022-12-31"); await refresh(2026, "2026-01-01", "2026-03-31");
  // Without the fix the backfill would make winter fire (frost in January, humidity/DTR in December).
  const unfixed = await evalAll("anomalies_eval_unfixed");
  assert.ok(unfixed[0][2].some((r) => r.startsWith("frost_risk")) && unfixed[2][2].some((r) => r.startsWith("humidity_high")) && unfixed[2][2].some((r) => r.startsWith("dtr_low")));
  assert.deepEqual(await evalAll("anomalies_eval"), before);
});

test("Mar 31 re-baseline guard: baseline - hash(old row) + hash(new row) equals the recomputed checksum, and only then", async () => {
  await db.exec(MIGRATION);
  const H = "hashtextextended(concat_ws('|', day, tmax_f, tmin_f, tavg_f, dtr_f, rh_avg, solar_avg, wind_avg, vpd_peak_kpa), 0)";
  const sum = async () => (await q(`select sum(${H})::text s from daily_weather where vintage = 2022 and day >= '2022-03-31' and day < '2022-11-01'`))[0].s;
  const row = async () => (await q("select day, tmax_f::text tmax_f, tmin_f::text tmin_f, tavg_f::text tavg_f, dtr_f::text dtr_f, rh_avg::text rh_avg, solar_avg::text solar_avg, wind_avg::text wind_avg, vpd_peak_kpa::text vpd_peak_kpa from daily_weather where day = '2022-03-31'"))[0];
  // The guard re-hashes a saved row from its text values, as run.ts does.
  const h = async (r) => (await q(`select hashtextextended(concat_ws('|', $1::timestamptz, $2::numeric, $3::numeric, $4::numeric, $5::numeric, $6::numeric, $7::numeric, $8::numeric, $9::numeric), 0)::text h`,
    [r.day, r.tmax_f, r.tmin_f, r.tavg_f, r.dtr_f, r.rh_avg, r.solar_avg, r.wind_avg, r.vpd_peak_kpa]))[0].h;
  const base = await sum(), old = await row();
  assert.equal(old.tmax_f, null);
  await hours(2022, "2022-03-31", "2022-04-01");
  await refresh(2022, "2022-03-31", "2022-03-31");
  const now = await row();
  assert.notEqual(now.tmax_f, null);
  const expected = async () => (await q("select ($1::numeric - $2::numeric + $3::numeric)::text s", [base, await h(old), await h(now)]))[0].s;
  assert.equal(await sum(), await expected());
  await q("update daily_weather set tmax_f = tmax_f + 0.01 where day = '2022-07-01'"); // any other change breaks it
  assert.notEqual(await sum(), await expected());
});
