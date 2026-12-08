// Offline test for supabase/migrations/20261202120000_powdery_mildew_index.sql (and its
// rollback) on PGlite (docs/POWDERY-MILDEW-INDEX.md):
//   - Table 1: all 110 positions equal the snapshot of the UC IPM page
//     (docs/sources/ucipm-grape-powdery-mildew-table1.txt), value or null; every value is 1/n;
//     the P1 database.pmi.dmi_table md5 is the snapshot's;
//   - bins include their lower bound and exclude their upper bound; out-of-table days have no value;
//   - the running sum: never decreases, a day with no DMI adds nothing, nothing before the start or
//     after the stop, no carry between vintages; the worked example (2026-06-20 .. 07-01) = 1.062;
//   - the open vintage's season is computed live from the same rule, "Starts about" until then;
//   - RLS / grants: operators and customers read, pending and anon nothing, nobody writes;
//     PUBLIC/anon have no EXECUTE on the new functions;
//   - the closed-vintage checksum guard, and the rollback.
//
//   (cd scripts && npm install) && node --test tests/powdery-mildew-index-sql.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const requireFromScripts = createRequire(new URL("../scripts/package.json", import.meta.url));
const { PGlite } = await import(pathToFileURL(requireFromScripts.resolve("@electric-sql/pglite")).href);
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const migration = read("../supabase/migrations/20261202120000_powdery_mildew_index.sql");
const p1 = read("../supabase/migrations/20261202120100_p1_powdery_mildew.sql");
const rollback = read("../supabase/rollback/20261202120000_powdery_mildew_index.sql");
const snapshot = read("../docs/sources/ucipm-grape-powdery-mildew-table1.txt");

// The snapshot, as printed: rows = daily low bins, columns = daily high bins.
const HIGHS = [55, 60, 65, 70, 75, 80, 85, 90, 95, 100, 105];
const CELLS = snapshot.split("\n").filter((l) => /^\d\d-\d\d \|/.test(l)).flatMap((l) => {
  const c = l.split(" | ").map((s) => s.trim()), low = Number(c[0].split("-")[0]);
  return HIGHS.map((h, i) => { const s = c[i + 1].replace(/ /g, ""); return { low, high: h, printed: c[i + 1], value: s === "----" || s === "*" ? null : s }; });
});

const U = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const OP = U(1), CUST = U(2), PENDING = U(3);
const DR_DEF = `create or replace function public.domain_reality(p_vintages integer[]) returns table(domain text, vintage integer, is_real boolean)
  language sql stable security definer set search_path to 'public' as $f$
  select b.domain, v, true from (values ('gdd_cumulative_calibrated','gdd_day'),
      ('et0_in','et0_in')) b(domain, k), unnest(p_vintages) v $f$;`;
async function fresh() {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls; create role mcp_reader nologin;
    grant usage on schema public to anon, authenticated, service_role, mcp_reader;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    create schema auth; grant usage on schema auth to authenticated, anon, mcp_reader;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    grant execute on function auth.uid() to authenticated, anon, mcp_reader;
    create table user_profiles (id uuid primary key, role text not null);
    create function current_role_name() returns text language sql stable security definer set search_path to 'public' as $$
      select coalesce((select role from user_profiles where id = auth.uid()), 'pending') $$;
    grant execute on function current_role_name() to authenticated, anon, mcp_reader;
    insert into user_profiles values ('${OP}', 'operator'), ('${CUST}', 'customer'), ('${PENDING}', 'pending');
    create function public.vintage_of_date(p_date date) returns integer language sql immutable parallel safe set search_path to '' as $$
      select extract(year from p_date)::int + case when extract(month from p_date) >= 11 then 1 else 0 end $$;
    create table daily_weather (vintage integer not null, day timestamptz not null, tmax_f numeric, tmin_f numeric, tavg_f numeric, dtr_f numeric,
      rh_avg numeric, solar_avg numeric, wind_avg numeric, vpd_peak_kpa numeric, primary key (vintage, day));
    alter table daily_weather enable row level security;
    create policy daily_weather_read on daily_weather for select using (current_role_name() in ('operator', 'customer'));
    grant select on daily_weather to authenticated;
    grant select (vintage, day, tmax_f, tmin_f) on daily_weather to mcp_reader;
    create table sensor_readings (metric_key text, sensor_id text, block_id text, tank_id text, recorded_at timestamptz, value numeric, source_system text, vintage int);
    create table harvest_receipts (id serial, vintage int, tons numeric);
    create table lab_samples (id serial, vintage int, x text);
    create table labour_actuals (id serial, vintage int, hours numeric);
    create table metric_derivation (metric_key text, derived_from text, notes text);
    grant select on metric_derivation to authenticated;
    ${DR_DEF}
  `);
  return db;
}
async function as(db, uid, sql, role = "authenticated") {
  await db.query("begin");
  try {
    await db.query("select set_config('test.uid', $1, true)", [uid ?? ""]);
    await db.query(`set local role ${role}`);
    const r = (await db.query(sql)).rows;
    await db.query("commit");
    return r;
  } catch (e) { await db.query("rollback"); throw e; }
}
// Real daily_weather (vintage 2026, Pacific days), read from production 2026-12-05.
const WORKED = [["06-18", 76.6, 51.2], ["06-19", 71.1, 51.4], ["06-20", 75.2, 47.3], ["06-21", 81.8, 48.8], ["06-22", 83.7, 49.4], ["06-23", 84.7, 48.7],
  ["06-24", 81.0, 48.1], ["06-25", 81.4, 48.7], ["06-26", 79.9, 50.5], ["06-27", 77.1, 50.0], ["06-28", 80.6, 51.3], ["06-29", 84.7, 52.1],
  ["06-30", 81.9, 53.3], ["07-01", 83.1, 49.8]];
const row = (v, d, hi, lo) => `(${v}, '${d}T00:00:00+00', ${hi}, ${lo})`;
let db;
before(async () => {
  db = await fresh();
  const days = [
    // 2026: around the start (Mar 30), the worked example, one out-of-table day, around the stop (Aug 25)
    row(2026, "2026-03-28", 70, 50), row(2026, "2026-03-29", 70, 50), row(2026, "2026-03-30", 70, 50), row(2026, "2026-03-31", 49.8, 39.8),
    row(2026, "2026-04-01", 72, 55),
    ...WORKED.map(([d, hi, lo]) => row(2026, `2026-${d}`, hi, lo)),
    row(2026, "2026-08-24", 90, 60), row(2026, "2026-08-25", 90, 60), row(2026, "2026-08-26", 90, 60), row(2026, "2026-08-27", 90, 60),
    // 2025: its own season (May 1 - Sep 16)
    row(2025, "2025-04-30", 80, 50), row(2025, "2025-05-01", 80, 50), row(2025, "2025-05-02", 80, 50),
  ];
  await db.exec(`insert into daily_weather (vintage, day, tmax_f, tmin_f) values ${days.join(", ")};`);
  await db.exec(migration);
});

test("Table 1: all 110 positions are the snapshot's (value or null), every value is 1/n, range 0.043-0.167", async () => {
  assert.equal(CELLS.length, 110);
  const rows = (await db.query("select low_from, high_from, printed, dmi::text dmi from pmi_dmi_table order by 1, 2")).rows;
  assert.equal(rows.length, 110);
  for (const c of CELLS) {
    const r = rows.find((x) => x.low_from === c.low && x.high_from === c.high);
    assert.ok(r, `${c.low}/${c.high}`);
    assert.equal(r.printed, c.printed, `${c.low}/${c.high} printed`);
    assert.equal(r.dmi, c.value, `${c.low}/${c.high} value`);
    if (c.value) assert.ok([-1, 0, 1].some((k) => Math.abs(1 / (Math.round(1 / Number(c.value)) + k) - Number(c.value)) <= 0.0005 + 1e-12), `${c.value} is 1/n`);
  }
  const vals = CELLS.filter((c) => c.value).map((c) => Number(c.value));
  assert.deepEqual([Math.min(...vals), Math.max(...vals), 110 - vals.length], [0.043, 0.167, 28]);
  // The hover text's range comes from this table.
  assert.match(read("../web/amber/content.js"), /\(0\.043 to 0\.167\)/);
});

test("P1 database.pmi.dmi_table: the md5 in the check is the snapshot's", async () => {
  const text = CELLS.map((c) => `${c.low}|${c.high}|${c.printed}|${c.value ?? ""}`).join("\n");
  const md5 = createHash("md5").update(text).digest("hex");
  const live = (await db.query(`select md5(string_agg(format('%s|%s|%s|%s', low_from, high_from, printed, coalesce(dmi::text, '')), E'\\n' order by low_from, high_from)) m from pmi_dmi_table`)).rows[0].m;
  assert.equal(live, md5);
  assert.equal((p1.match(new RegExp(md5, "g")) || []).length >= 3, true);
});

test("bins include the lower bound and exclude the upper one; outside the table there is no value", async () => {
  const f = async (lo, hi) => (await db.query(`select dmi::text dmi, reason from pmi_dmi_for(${lo}, ${hi})`)).rows[0];
  assert.deepEqual(await f(50.0, 77.1), { dmi: "0.100", reason: null });   // low exactly 50.0 -> 50-55
  assert.deepEqual(await f(49.99, 77.1), { dmi: "0.091", reason: null });  // just below -> 45-50
  assert.deepEqual(await f(48, 80.0), { dmi: "0.083", reason: null });     // high exactly 80.0 -> 80-85
  assert.deepEqual(await f(48, 79.99), { dmi: "0.091", reason: null });    // 75-80
  assert.deepEqual(await f(70, 75), { dmi: "0.167", reason: null });
  assert.deepEqual(await f(39.8, 49.8), { dmi: null, reason: "low_below_table" });
  assert.deepEqual(await f(45, 49.8), { dmi: null, reason: "high_below_table" });
  assert.deepEqual(await f(60, 110), { dmi: null, reason: "high_above_table" });
  assert.deepEqual(await f(90, 95), { dmi: null, reason: "low_above_table" });
  assert.deepEqual(await f(80, 96), { dmi: null, reason: "star_cell" });   // "*" is sulfur advice, not a value
  assert.deepEqual(await f(62, 58), { dmi: null, reason: "blank_cell" });  // "----"
  assert.deepEqual(await f(null, 80), { dmi: null, reason: "no_data" });
});

test("worked example: 2026-06-20 .. 07-01 gives the twelve DMI and 1.062", async () => {
  const r = (await db.query(`select dmi::text dmi from pmi_daily(2026) where day between '2026-06-20T00:00:00+00' and '2026-07-01T00:00:00+00' order by day`)).rows.map((x) => x.dmi);
  assert.deepEqual(r, ["0.091", "0.083", "0.083", "0.083", "0.083", "0.083", "0.100", "0.100", "0.091", "0.091", "0.091", "0.083"]);
  const s = (await db.query(`select sum(dmi)::text s from pmi_daily(2026) where day between '2026-06-20T00:00:00+00' and '2026-07-01T00:00:00+00'`)).rows[0].s;
  assert.equal(s, "1.062");
});

test("running sum: nothing before the start or after the stop, never decreases, a no-DMI day adds nothing, no carry", async () => {
  const rows = (await db.query(`select (day at time zone 'UTC')::date::text d, dmi::text dmi, pmi::text pmi, no_dmi_reason r, in_season from pmi_daily(2026) order by day`)).rows;
  const at = (d) => rows.find((x) => x.d === d);
  assert.deepEqual([at("2026-03-28").pmi, at("2026-03-28").r], [null, "before_season"]);
  assert.deepEqual([at("2026-03-29").pmi, at("2026-03-29").r], [null, "before_season"]);
  assert.deepEqual([at("2026-03-30").dmi, at("2026-03-30").pmi], ["0.083", "0.083"]);  // the start day counts (70/50)
  assert.deepEqual([at("2026-03-31").dmi, at("2026-03-31").pmi, at("2026-03-31").r], [null, "0.083", "low_below_table"]); // 39.8/49.8 adds nothing
  assert.equal(at("2026-04-01").pmi, "0.174"); // + 0.091 (low 55-60 x high 70-75)
  assert.equal(at("2026-08-25").in_season, true);
  assert.deepEqual([at("2026-08-26").pmi, at("2026-08-26").dmi, at("2026-08-26").r], [null, null, "after_season"]);
  const p = rows.filter((x) => x.pmi != null).map((x) => Number(x.pmi));
  for (let i = 1; i < p.length; i++) assert.ok(p[i] >= p[i - 1], `PMI decreased at ${i}`);
  // Days inside the season with no stored row are listed as "no data" (they add nothing).
  assert.equal(at("2026-05-15").r, "no_data");
  // No carry: 2025 starts from its own first day.
  const y25 = (await db.query(`select (day at time zone 'UTC')::date::text d, pmi::text pmi from pmi_daily(2025) where pmi is not null order by day`)).rows;
  assert.equal(y25[0].d, "2025-05-01");
  assert.equal(y25[0].pmi, "0.091"); // 50-55 x 80-85
});

test("open vintage: 'season_not_started' with the expected start, then the live rule once 1 Jan data exist", async () => {
  await db.exec(`insert into daily_weather (vintage, day, tmax_f, tmin_f) values (2027, '2026-12-01T00:00:00+00', 60, 45)`);
  let r = (await db.query(`select pmi, no_dmi_reason, season_expected_start::text e from pmi_daily(2027)`)).rows;
  assert.deepEqual(r, [{ pmi: null, no_dmi_reason: "season_not_started", e: "2027-05-01" }]);
  // 1 Jan 2027 onward at a mean of 20 C (68 F): 15 C-days a day over the 5 C base, so 318.6 is reached on day 22 (Jan 22).
  await db.exec(`insert into daily_weather (vintage, day, tmax_f, tmin_f) select 2027, d, 78, 58 from generate_series('2027-01-01T00:00:00+00'::timestamptz, '2027-02-15T00:00:00+00', interval '1 day') d`);
  const s = (await db.query(`select start_date::text s, stop_date::text e, budburst_date::text b, live from pmi_season(2027)`)).rows[0];
  assert.deepEqual(s, { s: "2027-02-03", e: "2027-10-31", b: "2027-01-22", live: true });
  r = (await db.query(`select (day at time zone 'UTC')::date::text d, pmi::text pmi from pmi_daily(2027) where pmi is not null order by day`)).rows;
  assert.equal(r[0].d, "2027-02-03");
  assert.equal(r.at(-1).d, "2027-02-15"); // never past the newest stored day
  await db.exec(`delete from daily_weather where vintage = 2027`);
});

test("access: operators and customers read both tables and the function; pending and anon nothing; nobody writes", async () => {
  for (const uid of [OP, CUST]) {
    assert.equal((await as(db, uid, "select count(*)::int n from pmi_dmi_table"))[0].n, 110);
    assert.equal((await as(db, uid, "select count(*)::int n from pmi_season_dates"))[0].n, 6);
    assert.ok((await as(db, uid, "select count(*)::int n from pmi_daily(2026) where pmi is not null"))[0].n > 0);
  }
  assert.equal((await as(db, PENDING, "select count(*)::int n from pmi_season_dates"))[0].n, 0);
  assert.equal((await as(db, PENDING, "select count(*)::int n from pmi_daily(2026) where pmi is not null"))[0].n, 0);
  await assert.rejects(as(db, null, "select * from pmi_season_dates", "anon"));
  await assert.rejects(as(db, null, "select * from pmi_daily(2026)", "anon"));
  for (const sql of ["insert into pmi_season_dates (vintage, estimated, start_method, stop_method, source) values (2030, true, 'x', 'x', 'x')",
    "update pmi_season_dates set stop_date = null", "delete from pmi_dmi_table", "update pmi_dmi_table set dmi = 0.2"]) {
    await assert.rejects(as(db, OP, sql));
  }
  const acl = (await db.query(`select p.proname, coalesce(array_to_string(p.proacl, ','), '') acl from pg_proc p where proname in ('pmi_daily', 'pmi_season', 'pmi_dmi_for') order by 1`)).rows;
  for (const r of acl) {
    assert.ok(!/(^|,)=X/.test(r.acl), `${r.proname}: PUBLIC has EXECUTE`);
    assert.ok(!/anon=/.test(r.acl), `${r.proname}: anon has EXECUTE`);
    assert.match(r.acl, /authenticated=X/); assert.match(r.acl, /mcp_reader=X/);
  }
  // mcp_reader (the gateway) reads through pmi_daily with column-level grants only.
  assert.ok((await as(db, OP, "select count(*)::int n from pmi_daily(2026) where pmi is not null", "mcp_reader"))[0].n > 0);
});

test("metric_derivation and domain_reality: pmi and dmi, from air_temp", async () => {
  assert.deepEqual((await db.query("select metric_key, derived_from from metric_derivation order by 1")).rows,
    [{ metric_key: "dmi", derived_from: "air_temp" }, { metric_key: "pmi", derived_from: "air_temp" }]);
  assert.deepEqual((await db.query("select domain from domain_reality(array[2026]) order by 1")).rows.map((r) => r.domain), ["dmi", "et0_in", "gdd_cumulative_calibrated", "pmi"]);
});

test("guard: a write to measured closed-vintage data inside the migration aborts it", async () => {
  const d2 = await fresh();
  const bad = migration.replace("-- ── Guard (after)", "update daily_weather set tmax_f = tmax_f; insert into daily_weather (vintage, day, tmax_f, tmin_f) values (2024, '2024-06-01T00:00:00+00', 80, 50);\n-- ── Guard (after)");
  await assert.rejects(d2.exec(bad), /closed-vintage checksums changed/);
  await d2.exec("rollback");
  assert.equal((await d2.query("select to_regclass('public.pmi_dmi_table') t")).rows[0].t, null); // nothing kept
});

test("rollback removes the tables, functions, derivation rows and bridge rows", async () => {
  const d3 = await fresh();
  await d3.exec(migration);
  await d3.exec(rollback);
  const r = (await d3.query(`select to_regclass('public.pmi_dmi_table') a, to_regclass('public.pmi_season_dates') b,
    to_regprocedure('public.pmi_daily(integer)') c, (select count(*)::int from metric_derivation) n`)).rows[0];
  assert.deepEqual(r, { a: null, b: null, c: null, n: 0 });
  assert.deepEqual((await d3.query("select domain from domain_reality(array[2026]) order by 1")).rows.map((x) => x.domain), ["et0_in", "gdd_cumulative_calibrated"]);
});
