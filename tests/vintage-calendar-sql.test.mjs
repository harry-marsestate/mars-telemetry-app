// Offline tests for supabase/migrations/20261102120000_vintage_calendar_year.sql
// and its hand-run rollback (supabase/rollback/) on PGlite: the old Nov 1 rule
// and views are loaded from their own migrations, rows the old rule labelled
// are relabelled (and nothing else), GDD stops at Oct 31, the sync job moves
// to 08:05 UTC, P1's text changes only when every old string is found, and the
// rollback restores the definitions.
//
//   node --test tests/vintage-calendar-sql.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const requireFromScripts = createRequire(new URL("../scripts/package.json", import.meta.url));
const { PGlite } = await import(pathToFileURL(requireFromScripts.resolve("@electric-sql/pglite")).href);
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const between = (s, from, to) => { const i = s.indexOf(from); assert.ok(i >= 0, from); const j = s.indexOf(to, i); assert.ok(j > i, to); return s.slice(i, j); };

const OLD = read("supabase/migrations/20260930100000_harvest_year_vintage.sql");
const SYNC = read("supabase/migrations/20260930140000_vintage_2027_current_vintage_rule.sql");
const MIGRATION = read("supabase/migrations/20261102120000_vintage_calendar_year.sql");
const ROLLBACK = read("supabase/rollback/20261102120000_vintage_calendar_year.sql").replace(/^(begin|commit);$/gm, "");

const P1_TEXT = [
  "-- Vintage = harvest year, starting Nov 1 Pacific (public.harvest_vintage).",
  "hours); warn from 14 days before Nov 1 if the next vintage is missing.",
  "real climate rows whose vintage breaks the harvest-year rule (Nov 1 Pacific starts next vintage)",
  "the current harvest vintage is not in public.vintages",
  "the next vintage starts Nov 1 and is not in public.vintages yet",
];
const p1Stub = (lines) => `create or replace function system_health.run_p1_checks() returns int language plpgsql as $f$
begin
${lines.map((l) => (l.startsWith("--") ? `  ${l}` : `  perform '${l}';`)).join("\n")}
  return 1;
end $f$;`;

let db;
const q = async (sql, params) => (await db.query(sql, params)).rows;

beforeEach(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema cron; create schema system_health;
    create table cron.job (jobid bigserial primary key, jobname text unique, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job (jobname, schedule, command) values (n, s, c) returning jobid $$;
    create function cron.alter_job(job_id bigint, schedule text default null) returns void language sql as $$ update cron.job set schedule = coalesce(alter_job.schedule, cron.job.schedule) where jobid = job_id $$;
    create table public.vintages (vintage int primary key, is_current boolean default false);
    insert into public.vintages values (2022), (2023), (2024), (2025), (2026), (2027);
    create table public.sensor_readings (id bigserial, metric_key text, sensor_id text, block_id text, tank_id text, recorded_at timestamptz, value numeric,
      source_system text, vintage int references public.vintages, unique (metric_key, sensor_id, recorded_at));
    create table public.daily_weather (vintage int references public.vintages, day timestamptz, tmax_f numeric, tmin_f numeric, tavg_f numeric, dtr_f numeric,
      rh_avg numeric, solar_avg numeric, wind_avg numeric, vpd_peak_kpa numeric, unique (vintage, day));
    create table public.vintage_climate_calibration (vintage int primary key, scalar numeric);
    create table public.lab_samples (id bigserial, vintage int, collected_on date, sample_type text);
  `);
  await db.exec(between(OLD, "create function public.harvest_vintage", "revoke all on function public.harvest_vintage"));
  await db.exec(between(OLD, "create or replace view public.daily_derived", "\n\n"));
  await db.exec(between(SYNC, "create function public.sync_current_vintage()", "select public.sync_current_vintage();"));
  await db.exec(`select cron.schedule('vintage-current-sync', '5 7 * * *', 'select public.sync_current_vintage()');`);
  await db.exec(p1Stub(P1_TEXT));
  // What the old rule writes on 1-2 Nov 2026, next to a normal October day.
  await db.exec(`
    insert into public.vintage_climate_calibration values (2026, 1.2), (2027, 1.0);
    insert into public.sensor_readings (metric_key, sensor_id, recorded_at, value, source_system, vintage)
      select 'air_temp', 'OM-IFS', ts, 70, 'open_meteo_ecmwf_ifs', public.harvest_vintage(ts)
        from generate_series('2026-10-31 07:00Z'::timestamptz, '2026-11-03 07:00Z', '1 hour') ts;
    insert into public.sensor_readings (metric_key, sensor_id, recorded_at, value, source_system, vintage)
      values ('air_temp', 'MOCK', '2026-11-01 20:00Z', 1, 'weather_station', 2027);
    insert into public.daily_weather (vintage, day, tmax_f, tmin_f, tavg_f, dtr_f, rh_avg, vpd_peak_kpa) values
      (2026, '2026-10-31 00:00Z', 80, 60, 70, 20, 50, 1), (2027, '2026-11-01 00:00Z', 80, 60, 70, 20, 50, 1), (2027, '2026-11-02 00:00Z', 80, 60, 70, 20, 50, 1);
    insert into public.lab_samples (vintage, collected_on, sample_type) values
      (2027, '2026-11-20', 'berries'),   -- date-derived under the old rule
      (2024, '2026-02-25', 'wine'),      -- a wine lot's own vintage: never touched
      (2026, '2026-11-20', 'wine');      -- already the calendar year
  `);
});

test("before: the old rule labels Nov 1 as next year's vintage", async () => {
  assert.deepEqual(await q(`select public.harvest_vintage('2026-11-01 12:00Z') v`), [{ v: 2027 }]);
});

test("migration: Nov-Dec rows our rule wrote move to their calendar year; nothing else moves", async () => {
  await db.exec(MIGRATION);
  assert.deepEqual(await q(`select public.harvest_vintage('2026-11-01 12:00Z') a, public.harvest_vintage('2027-01-01 07:59Z') b, public.harvest_vintage('2027-01-01 08:00Z') c`), [{ a: 2026, b: 2026, c: 2027 }]);
  assert.deepEqual(await q(`select vintage, count(*)::int n from public.sensor_readings where sensor_id = 'OM-IFS' group by 1 order by 1`), [{ vintage: 2026, n: 73 }]);
  assert.deepEqual(await q(`select vintage from public.sensor_readings where sensor_id = 'MOCK'`), [{ vintage: 2027 }], "simulated rows are not ours to relabel");
  assert.deepEqual(await q(`select vintage, to_char(day at time zone 'UTC', 'MM-DD') d from public.daily_weather order by day`),
    [{ vintage: 2026, d: "10-31" }, { vintage: 2026, d: "11-01" }, { vintage: 2026, d: "11-02" }]);
  assert.deepEqual(await q(`select vintage, sample_type from public.lab_samples order by id`),
    [{ vintage: 2026, sample_type: "berries" }, { vintage: 2024, sample_type: "wine" }, { vintage: 2026, sample_type: "wine" }]);
});

test("migration: Nov-Dec days are in daily_derived, but GDD stops accruing after Oct 31", async () => {
  await db.exec(MIGRATION);
  const rows = await q(`select to_char(day at time zone 'UTC', 'MM-DD') d, gdd_day::float g, gdd_cumulative_calibrated::float c from public.daily_derived where vintage = 2026 order by day`);
  assert.deepEqual(rows, [{ d: "10-31", g: 20, c: 24 }, { d: "11-01", g: 0, c: 24 }, { d: "11-02", g: 0, c: 24 }]);
  assert.deepEqual(await q(`select reloptions::text o from pg_class where oid = 'public.daily_derived'::regclass`), [{ o: "{security_invoker=true}" }]);
});

test("migration: sync job at 08:05 UTC, is_current from the rule, P1 text updated", async () => {
  await db.exec(MIGRATION);
  assert.deepEqual(await q(`select schedule from cron.job where jobname = 'vintage-current-sync'`), [{ schedule: "5 8 * * *" }]);
  const def = (await q(`select pg_get_functiondef('system_health.run_p1_checks()'::regprocedure) d`))[0].d;
  assert.ok(!/Nov 1|harvest-year rule/.test(def), def);
  assert.match(def, /the next vintage starts Jan 1 and is not in public\.vintages yet/);
});

test("migration refuses (and changes nothing) if P1's text is not exactly as expected", async () => {
  await db.exec(p1Stub(P1_TEXT.slice(1)));
  await assert.rejects(db.exec(`begin; ${MIGRATION}; commit;`), /run_p1_checks text not found exactly once/);
  await db.exec("rollback");
  assert.deepEqual(await q(`select public.harvest_vintage('2026-11-01 12:00Z') v`), [{ v: 2027 }]);
});

test("rollback script restores the old rule, rows, view, schedule and P1 text", async () => {
  const fp = () => q(`select pg_get_functiondef('public.harvest_vintage(timestamptz)'::regprocedure) f, pg_get_viewdef('public.daily_derived'::regclass) v,
    pg_get_functiondef('system_health.run_p1_checks()'::regprocedure) p, (select schedule from cron.job) s`);
  const before = await fp();
  const rows = () => q(`select vintage, sensor_id from public.sensor_readings order by recorded_at, sensor_id`);
  const rowsBefore = await rows();
  await db.exec(MIGRATION);
  await db.exec(ROLLBACK);
  assert.deepEqual(await fp(), before);
  assert.deepEqual(await rows(), rowsBefore);
  assert.deepEqual(await q(`select vintage from public.daily_weather order by day`), [{ vintage: 2026 }, { vintage: 2027 }, { vintage: 2027 }]);
});
