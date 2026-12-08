// Offline test for supabase/migrations/20261203120000_picovale_hole_recheck.sql
// on PGlite: picovale_ingest_config().hole_days lists every Pacific day in the
// 31-day look-back touched by a gap of >= 1 missing 15-min slot, and nothing
// else in the config changes. Same gap rule as picovale.daily_completeness and
// the ingest's missingSlots (tests/picovale-ingest.test.ts mirrors it).
//
//   node --test tests/picovale-hole-recheck-sql.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const requireFromScripts = createRequire(new URL("../scripts/package.json", import.meta.url));
const { PGlite } = await import(pathToFileURL(requireFromScripts.resolve("@electric-sql/pglite")).href);
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const between = (s, from, to) => { const i = s.indexOf(from); assert.ok(i >= 0, from); const j = s.indexOf(to, i); assert.ok(j > i, to); return s.slice(i, j); };
const noLock = (s) => s.replace(/^set local lock_timeout.*$/m, "");
const PHASE1 = noLock(read("supabase/migrations/20261118120000_picovale_phase1_landing.sql"));
const HOLES = noLock(read("supabase/migrations/20261203120000_picovale_hole_recheck.sql"));
const RULE = between(read("supabase/migrations/20261118130000_vintage_nov_oct.sql"), "create or replace function public.vintage_of_date", "-- ── 2. Re-stamp");

let db;
const q = async (sql, params) => (await db.query(sql, params)).rows;
const cfg = async () => (await q("select public.picovale_ingest_config() as c"))[0].c;
const station = async (k) => (await cfg()).stations.find((s) => s.namekey === k);

before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create schema system_health;
    create table system_health.ingestion_runs (asset text, started_at timestamptz, status text, constraint ingestion_runs_asset_check check (asset in ('ingest-climate-2026')));
    create table public.blocks (block_id text primary key); insert into public.blocks values ('B1'), ('B2'), ('B3');
    create table public.vintages (vintage int primary key);
    create table public.sensor_readings (metric_key text, sensor_id text, recorded_at timestamptz, value numeric, source_system text);
  `);
  await db.exec(RULE);
  await db.exec(PHASE1);
  // Stations started a month and a half ago, so the 31-day look-back applies.
  await db.exec(`update picovale.stations set first_data_local = (now() at time zone 'America/Los_Angeles')::date - 45;`);
  // marssm1: 15-min readings (two fields) from 45 days ago to now, except
  //  - a 40-days-ago gap (outside the look-back: not listed),
  //  - one missing slot 9 days ago at 12:00,
  //  - a silent span from 6 days ago 12:00 to 3 days ago 09:00 Pacific.
  await db.exec(`
    with t as (
      select g as recorded_at
        from generate_series(date_trunc('hour', now()) - interval '45 days', now() - interval '5 minutes', interval '15 minutes') g),
    d as (select (now() at time zone 'America/Los_Angeles')::date as today),
    keep as (
      select recorded_at from t, d
       where not (recorded_at >= ((today - 40)::timestamp + interval '06:00') at time zone 'America/Los_Angeles'
                  and recorded_at < ((today - 40)::timestamp + interval '07:00') at time zone 'America/Los_Angeles')
         and not (recorded_at >= ((today - 9)::timestamp + interval '12:00') at time zone 'America/Los_Angeles'
                  and recorded_at < ((today - 9)::timestamp + interval '12:15') at time zone 'America/Los_Angeles')
         and not (recorded_at >= ((today - 6)::timestamp + interval '12:00') at time zone 'America/Los_Angeles'
                  and recorded_at < ((today - 3)::timestamp + interval '09:00') at time zone 'America/Los_Angeles'))
    insert into picovale.readings (namekey, field, local_stamp, recorded_at, value)
    select 'marssm1', f, recorded_at at time zone 'America/Los_Angeles', recorded_at, 50 from keep, unnest(array['SM1','SM2']) f;
    -- marssm2: complete.
    insert into picovale.readings (namekey, field, local_stamp, recorded_at, value)
    select 'marssm2', 'SM1', g at time zone 'America/Los_Angeles', g, 60
      from generate_series(date_trunc('hour', now()) - interval '20 days', now() - interval '5 minutes', interval '15 minutes') g;
  `);
  await db.exec(HOLES);
});

const today = async () => (await q("select (now() at time zone 'America/Los_Angeles')::date::text as d"))[0].d;
const minus = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) - n * 86400_000).toISOString().slice(0, 10);

test("hole_days: the silent span and the one-slot gap, inside the 31-day look-back only", async () => {
  const t = await today();
  const s = await station("marssm1");
  assert.deepEqual(s.hole_days, [minus(t, 9), minus(t, 6), minus(t, 5), minus(t, 4), minus(t, 3)]);
  assert.ok(!s.hole_days.includes(minus(t, 40)));
});

test("hole_days: a complete station and a station with no readings list nothing", async () => {
  assert.deepEqual((await station("marssm2")).hole_days, []);
  assert.deepEqual((await station("marsw")).hole_days, []);
});

test("the rest of the config is unchanged (watermark = newest stored stamp, fields, today)", async () => {
  const c = await cfg();
  assert.equal(c.pacific_today, await today());
  const s = c.stations.find((x) => x.namekey === "marssm1");
  const [w] = await q("select max(local_stamp)::text l from picovale.readings where namekey = 'marssm1'");
  assert.equal(s.watermark_local.replace("T", " "), w.l);
  assert.deepEqual(Object.keys(s).sort(), ["block_id", "dst_mode", "fields", "first_data_local", "hole_days", "namekey", "role", "station_id", "watermark_at", "watermark_local"]);
  assert.deepEqual(c.stations.map((x) => x.station_id), [1065, 1077, 1078]);
});

test("a filled hole disappears; landing stays insert-only", async () => {
  const t = await today();
  const r = await q(`select public.picovale_land('marssm1', (
      select jsonb_agg(jsonb_build_object('field', 'SM1', 'local_stamp', (g at time zone 'America/Los_Angeles')::text, 'recorded_at', g, 'value', 50))
        from generate_series(((now() at time zone 'America/Los_Angeles')::date - 9)::timestamp + interval '11:45', ((now() at time zone 'America/Los_Angeles')::date - 9)::timestamp + interval '12:15', interval '15 minutes') x(x),
             lateral (select x at time zone 'America/Los_Angeles' as g) y)) as r`);
  assert.equal(r[0].r.inserted, 1);           // only the missing 12:00 slot; 11:45 and 12:15 were stored
  assert.ok(!(await station("marssm1")).hole_days.includes(minus(t, 9)));
  const again = await q(`select public.picovale_land('marssm1', jsonb_build_array(jsonb_build_object('field', 'SM1', 'local_stamp', '2000-01-01 00:00:00',
      'recorded_at', (select recorded_at from picovale.readings where namekey = 'marssm1' and field = 'SM1' order by recorded_at limit 1), 'value', 50))) as r`);
  assert.equal(again[0].r.inserted, 0);
});

test("grants: service_role only", async () => {
  const rows = await q(`select r.rolname, has_function_privilege(r.rolname, 'public.picovale_ingest_config()', 'execute') ok
                          from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role') order by 1`);
  assert.deepEqual(rows.map((x) => [x.rolname, x.ok]), [["anon", false], ["authenticated", false], ["service_role", true]]);
});
