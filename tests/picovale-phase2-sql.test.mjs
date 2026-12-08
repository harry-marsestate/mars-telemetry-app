// Offline tests for supabase/migrations/20261120120000_picovale_phase2.sql on
// PGlite. They load the real phase-1 landing migration and the exact
// cutover and promotion sections of the phase-2 migration (the reader
// rewrites are checked on production data in a rolled-back transaction; see
// the PR). Covered:
// - promotion: units (SOILTEMP C -> F), depth keys, estate vs block rows,
//   sensor ids;
// - vintage stamping through public.harvest_vintage;
// - idempotency, catch-up and the cutover boundary;
// - reading_in_force(), including a per-metric rollback by flag.
//
//   node --test tests/picovale-phase2-sql.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const requireFromScripts = createRequire(new URL("../scripts/package.json", import.meta.url));
const { PGlite } = await import(pathToFileURL(requireFromScripts.resolve("@electric-sql/pglite")).href);
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const between = (s, from, to) => { const i = s.indexOf(from); assert.ok(i >= 0, from); const j = s.indexOf(to, i); assert.ok(j > i, to); return s.slice(i, j); };
const PHASE1 = read("supabase/migrations/20261118120000_picovale_phase1_landing.sql").replace(/^set local lock_timeout.*$/m, "");
const PHASE2 = read("supabase/migrations/20261120120000_picovale_phase2.sql");
const RULE = between(read("supabase/migrations/20261118130000_vintage_nov_oct.sql"), "create or replace function public.vintage_of_date", "-- ── 2. Re-stamp");

let db;
const q = async (sql, params) => (await db.query(sql, params)).rows;

before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin; create role mcp_reader nologin;
    create schema system_health; create schema backup;
    create table system_health.ingestion_runs (asset text, started_at timestamptz, status text, constraint ingestion_runs_asset_check check (asset in ('ingest-climate-2026')));
    create table public.blocks (block_id text primary key); insert into public.blocks values ('B1'), ('B2'), ('B3');
    create table public.vintages (vintage int primary key); insert into public.vintages values (2026), (2027), (2028);
    create table public.metric_registry (metric_key text primary key, label text not null, unit text not null, decimals int, source_system text, scope_level text, min_role text not null default 'operator', is_derived boolean default false);
    insert into public.metric_registry (metric_key, label, unit) values ('air_temp','Air','F'), ('humidity','RH','%'), ('precipitation','P','in'), ('soil_moisture','SM','% VWC'),
      ('soil_temp','ST','F'), ('solar','Solar','W/m2'), ('wind_speed','W','mph'), ('wind_dir','D','deg');
    create table public.real_data_sources (source_system text primary key, notes text);
    insert into public.real_data_sources values ('open_meteo_ecmwf_ifs', ''), ('open_meteo_era5_land', '');
    create table public.sensor_readings (id bigint generated always as identity primary key, metric_key text not null references public.metric_registry, sensor_id text not null,
      block_id text references public.blocks, tank_id text, recorded_at timestamptz not null, value numeric not null, source_system text not null,
      vintage int references public.vintages, ingested_at timestamptz default now(), unique (metric_key, sensor_id, recorded_at));
    create table public.vintage_climate_calibration (vintage int primary key, scalar numeric, confidence text, reference_source text, reference_value numeric, notes text,
      constraint vintage_climate_calibration_confidence_check check (confidence = any (array['anchored', 'borrowed'])));
    create table public.refresh_calls (vintage int, d0 date, d1 date);
    create function public.refresh_daily_weather_range(p_vintage int, p_start date, p_end date) returns void language sql as $$ insert into public.refresh_calls values (p_vintage, p_start, p_end) $$;
  `);
  await db.exec(RULE);
  await db.exec(PHASE1);
  // The phase-2 sections that don't depend on the full schema: registry,
  // real source, cutover table + generated rule, the marker RPC, promotion
  // and the calibration row.
  await db.exec(between(PHASE2, "insert into public.metric_registry", "-- ── Readers"));
  await db.exec(between(PHASE2, "-- ── Promotion", "-- ── The first promotion"));
});

const land = (rows, fetched = "now()") => q(`insert into picovale.readings (namekey, field, local_stamp, recorded_at, value, fetched_at)
  select namekey, field, (recorded_at::timestamptz at time zone 'America/Los_Angeles'), recorded_at::timestamptz, value, ${fetched}
    from jsonb_to_recordset($1::jsonb) as r(namekey text, field text, recorded_at text, value numeric)`, [JSON.stringify(rows)]);

test("cutover boundary, units, depth keys, estate vs block rows, sensor ids and vintage stamps", async () => {
  await land([
    { namekey: "marsw", field: "AIRTEMP", recorded_at: "2026-11-13T07:59:00Z", value: 50.1 }, // Nov 12 23:59 PST: landing only
    { namekey: "marsw", field: "AIRTEMP", recorded_at: "2026-11-13T08:00:00Z", value: 50.2 }, // exactly the cutover: promoted
    { namekey: "marsw", field: "AIRTEMP", recorded_at: "2026-11-13T08:14:00Z", value: 54.6 },
    { namekey: "marsw", field: "SOILTEMP", recorded_at: "2026-11-13T08:14:00Z", value: 13.5 },
    { namekey: "marsw", field: "SM1", recorded_at: "2026-11-13T08:14:00Z", value: 46.62 },
    { namekey: "marsw", field: "BATTERY", recorded_at: "2026-11-13T08:14:00Z", value: 13.3 },
    { namekey: "marssm2", field: "SM3", recorded_at: "2026-11-13T08:08:00Z", value: 89.1 },
    { namekey: "marssm1", field: "BATTERY", recorded_at: "2026-11-13T08:07:00Z", value: 12.9 }, // soil-station battery: health only
    { namekey: "marsw", field: "AIRTEMP", recorded_at: "2027-11-01T06:59:00Z", value: 40.0 },  // Oct 31 23:59 PDT 2027: vintage 2027
    { namekey: "marsw", field: "AIRTEMP", recorded_at: "2027-11-01T07:00:00Z", value: 40.1 },  // Nov 1 00:00 PDT 2027: vintage 2028
  ]);
  const r = (await q("select picovale.promote(null) r"))[0].r;
  assert.equal(r.inserted, 8);
  const rows = await q("select metric_key, sensor_id, block_id, recorded_at, value::text, vintage, source_system from public.sensor_readings order by recorded_at, metric_key");
  const by = (k, t) => rows.find((x) => x.metric_key === k && +new Date(x.recorded_at) === Date.parse(t));
  assert.equal(by("air_temp", "2026-11-13T07:59:00Z"), undefined, "before the cutover: never promoted");
  assert.equal(by("air_temp", "2026-11-13T08:00:00Z").value, "50.2");
  assert.equal(by("soil_temp", "2026-11-13T08:14:00Z").value, "56.300", "13.5 C -> 56.3 F");
  assert.deepEqual([by("soil_temp", "2026-11-13T08:14:00Z").block_id, by("air_temp", "2026-11-13T08:14:00Z").block_id], [null, null], "estate-wide");
  assert.deepEqual(by("soil_moisture_8in", "2026-11-13T08:14:00Z"), { metric_key: "soil_moisture_8in", sensor_id: "PV-1065-SM1", block_id: "B1", recorded_at: by("soil_moisture_8in", "2026-11-13T08:14:00Z").recorded_at, value: "46.62", vintage: 2027, source_system: "picovale" });
  assert.equal(by("soil_moisture_24in", "2026-11-13T08:08:00Z").block_id, "B2", "marssm2 (1078) is Block 2");
  assert.equal(by("soil_moisture_24in", "2026-11-13T08:08:00Z").sensor_id, "PV-1078-SM3");
  assert.equal(by("station_battery_v", "2026-11-13T08:14:00Z").sensor_id, "PV-1065-BATTERY");
  assert.ok(!rows.some((x) => x.sensor_id.startsWith("PV-1077-BATTERY")), "soil-station battery stays in the landing table");
  assert.deepEqual([by("air_temp", "2027-11-01T06:59:00Z").vintage, by("air_temp", "2027-11-01T07:00:00Z").vintage], [2027, 2028], "the shared vintage rule");
  assert.ok(rows.every((x) => x.source_system === "picovale"));
  // daily_weather re-derived for exactly the vintages and days touched.
  assert.deepEqual(await q("select vintage, d0::text, d1::text from public.refresh_calls order by vintage"),
    [{ vintage: 2027, d0: "2026-11-13", d1: "2027-10-31" }, { vintage: 2028, d0: "2027-11-01", d1: "2027-11-01" }]);
});

test("idempotent: a second promotion inserts nothing; catch-up promotes what was landed late", async () => {
  assert.equal((await q("select (picovale.promote(null)->>'inserted')::int n"))[0].n, 0);
  // A buffered outage: readings from two days ago, landed (fetched) now.
  await land([{ namekey: "marsw", field: "AIRTEMP", recorded_at: "2026-11-15T10:12:00Z", value: 52.0 },
              { namekey: "marssm1", field: "SM2", recorded_at: "2026-11-15T10:07:00Z", value: 70.4 }]);
  // Landed long ago but never promoted: outside a 3-hour look-back.
  await land([{ namekey: "marssm2", field: "SM1", recorded_at: "2026-11-14T10:08:00Z", value: 61.0 }], "now() - interval '5 days'");
  const recent = (await q("select picovale.promote(now() - interval '3 hours') r"))[0].r;
  assert.equal(recent.inserted, 2);
  assert.deepEqual(recent.by_metric, { air_temp: 1, soil_moisture_16in: 1 });
  assert.equal((await q("select block_id from public.sensor_readings where sensor_id = 'PV-1077-SM2'"))[0].block_id, "B3", "marssm1 (1077) is Block 3");
  // The daily sweep (8 days) or a full promotion catches the rest.
  assert.equal((await q("select (picovale.promote(now() - interval '8 days')->>'inserted')::int n"))[0].n, 1);
  assert.equal((await q("select (picovale.promote(null)->>'inserted')::int n"))[0].n, 0);
});

test("reading_in_force: Open-Meteo before the cutover, Picovale from it; soil_moisture ends; rollback by flag", async () => {
  const f = async (m, s, t) => (await q("select public.reading_in_force($1, $2, $3::timestamptz) v", [m, s, t]))[0].v;
  assert.equal(await f("air_temp", "open_meteo_ecmwf_ifs", "2026-11-13T07:00:00Z"), true);
  assert.equal(await f("air_temp", "open_meteo_ecmwf_ifs", "2026-11-13T08:00:00Z"), false);
  assert.equal(await f("air_temp", "picovale", "2026-11-13T07:59:59Z"), false);
  assert.equal(await f("air_temp", "picovale", "2026-11-13T08:00:00Z"), true);
  assert.equal(await f("soil_moisture", "open_meteo_era5_land", "2026-11-20T00:00:00Z"), false, "the model series ends");
  assert.equal(await f("soil_moisture_8in", "picovale", "2026-11-20T00:00:00Z"), true, "no cutover row: always in force");
  assert.equal(await f("wind_speed", "weather_station", "2026-11-20T00:00:00Z"), true, "simulated rows are hidden by real-only gating, not here");
  assert.equal(await f("irrigation_volume", "farm_irrigation_log", "2026-11-20T00:00:00Z"), true);
  // Roll air_temp back: the trigger regenerates the rule at once.
  await q("update public.metric_source_cutover set active = false where metric_key = 'air_temp'");
  assert.equal(await f("air_temp", "open_meteo_ecmwf_ifs", "2026-11-20T00:00:00Z"), true);
  assert.equal(await f("air_temp", "picovale", "2026-11-13T07:59:59Z"), true);
  assert.equal(await f("humidity", "open_meteo_ecmwf_ifs", "2026-11-20T00:00:00Z"), false, "other metrics unchanged");
  await q("update public.metric_source_cutover set active = true where metric_key = 'air_temp'");
  assert.equal(await f("air_temp", "open_meteo_ecmwf_ifs", "2026-11-20T00:00:00Z"), false);
  // The rule needs no privilege on the cutover table; the marker RPC exposes metric and instant only.
  assert.deepEqual(Object.keys((await q("select * from public.metric_source_cutovers() limit 1"))[0]), ["metric_key", "cutover_at"]);
  const grants = await q("select grantee, privilege_type from information_schema.role_table_grants where table_name = 'metric_source_cutover' and grantee in ('anon','authenticated','service_role','mcp_reader')");
  assert.deepEqual(grants, []);
});

test("registry, real source and calibration: sensor units (never %VWC), picovale is real, 2027 scalar 1.0 measured/provisional", async () => {
  const reg = await q("select metric_key, unit, scope_level, min_role from public.metric_registry where metric_key like 'soil_moisture\\_%in' or metric_key = 'station_battery_v' order by 1");
  assert.equal(reg.length, 7);
  assert.ok(reg.filter((r) => r.metric_key.startsWith("soil")).every((r) => r.unit === "sensor units" && r.scope_level === "block" && r.min_role === "all"));
  assert.deepEqual(reg.find((r) => r.metric_key === "station_battery_v"), { metric_key: "station_battery_v", unit: "V", scope_level: "estate", min_role: "operator" });
  assert.equal((await q("select count(*)::int n from public.real_data_sources where source_system = 'picovale'"))[0].n, 1);
  const cal = (await q("select scalar::text, confidence, reference_source from public.vintage_climate_calibration where vintage = 2027"))[0];
  assert.deepEqual(cal, { scalar: "1.0", confidence: "measured", reference_source: "measured_on_site_picovale_provisional" });
});

// ── 20261121120000: every station's battery, operators only ─────────────────
test("station batteries: the two soil stations promote to per-station keys, estate scope, operators only", async () => {
  const BAT = read("supabase/migrations/20261121120000_picovale_station_batteries.sql");
  await db.exec(between(BAT, "insert into public.metric_registry", "do $do$"));
  await land([{ namekey: "marssm1", field: "BATTERY", recorded_at: "2026-11-15T10:07:00Z", value: 12.9 },
              { namekey: "marssm2", field: "BATTERY", recorded_at: "2026-11-15T10:08:00Z", value: 13.0 }]);
  const r = (await q("select picovale.promote(null) r"))[0].r;
  assert.deepEqual(r.by_metric, { station_battery_v_1077: 2, station_battery_v_1078: 1 }, "1077 also has the Nov 13 reading landed earlier");
  const rows = await q("select metric_key, sensor_id, block_id, value::text, vintage from public.sensor_readings where metric_key like 'station_battery_v_%' order by sensor_id, recorded_at");
  assert.ok(rows.every((x) => x.block_id === null && x.vintage === 2027));
  assert.deepEqual([...new Set(rows.map((x) => `${x.metric_key}:${x.sensor_id}`))].sort(), ["station_battery_v_1077:PV-1077-BATTERY", "station_battery_v_1078:PV-1078-BATTERY"]);
  const reg = await q("select metric_key, unit, scope_level, min_role from public.metric_registry where metric_key like 'station_battery_v%' order by 1");
  assert.deepEqual(reg.map((x) => `${x.metric_key}|${x.unit}|${x.scope_level}|${x.min_role}`),
    ["station_battery_v|V|estate|operator", "station_battery_v_1077|V|estate|operator", "station_battery_v_1078|V|estate|operator"]);
  assert.equal((await q("select (picovale.promote(null)->>'inserted')::int n"))[0].n, 0, "idempotent");
});
