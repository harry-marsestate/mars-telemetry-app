// Offline tests for the SQL rule in supabase/migrations/20261118130000_vintage_nov_oct.sql
// on PGlite: public.vintage_of_date / public.harvest_vintage exactly as the
// migration defines them, at Oct 31 23:59:59 / Nov 1 00:00 Pacific, across both
// DST changes, at the UTC-vs-Pacific edges, and with a fake clock at every Nov 1
// 2026-2035; and the daily_derived day filter. The migration's full effect
// (re-stamp counts, P1 re-baseline, rollback) is verified on production in a
// rolled-back transaction (docs/SECURITY.md, "Vintage = Nov 1 - Oct 31").
//
//   node --test tests/vintage-nov-oct-sql.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const requireFromScripts = createRequire(new URL("../scripts/package.json", import.meta.url));
const { PGlite } = await import(pathToFileURL(requireFromScripts.resolve("@electric-sql/pglite")).href);
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const MIG = read("supabase/migrations/20261118130000_vintage_nov_oct.sql");
const between = (s, from, to) => { const i = s.indexOf(from); assert.ok(i >= 0, from); const j = s.indexOf(to, i); assert.ok(j > i, to); return s.slice(i, j + to.length); };
const RULE = between(MIG, "create or replace function public.vintage_of_date(p_date date)", "$function$;")
  + "\n" + between(MIG, "create or replace function public.harvest_vintage(p_ts timestamp with time zone)", "$function$;");
const FILTER = between(MIG, "WHERE public.vintage_of_date((d.day AT TIME ZONE 'UTC'::text)::date) = d.vintage", "d.vintage");

let db;
const one = async (sql, params) => Object.values((await db.query(sql, params)).rows[0])[0];
const hv = (iso) => one("select public.harvest_vintage($1::timestamptz) v", [iso]);

before(async () => {
  db = new PGlite();
  await db.exec(RULE);
});

test("Oct 31 23:59:59 vs Nov 1 00:00 Pacific (PDT, UTC-7)", async () => {
  assert.equal(await hv("2026-11-01T06:59:59Z"), 2026);
  assert.equal(await hv("2026-11-01T07:00:00Z"), 2027);
  assert.equal(await hv("2026-10-31 23:59:59.999999 America/Los_Angeles"), 2026);
  assert.equal(await hv("2026-11-01 00:00 America/Los_Angeles"), 2027);
});

test("UTC-vs-Pacific edges: UTC's Nov 1 evening is still Pacific Oct 31; New Year is not a boundary", async () => {
  assert.equal(await hv("2026-11-01T00:30:00Z"), 2026);  // Oct 31 17:30 PDT
  assert.equal(await hv("2027-01-01T07:59:59Z"), 2027);  // Dec 31 23:59:59 PST
  assert.equal(await hv("2027-01-01T08:00:00Z"), 2027);  // Jan 1 00:00 PST
  assert.equal(await hv("2026-12-31T20:00:00Z"), 2027);
});

test("DST: the 2026-11-01 fall-back hour (both 01:30s) and the 2027-03-14 spring-forward", async () => {
  assert.equal(await hv("2026-11-01T08:30:00Z"), 2027); // 01:30 PDT
  assert.equal(await hv("2026-11-01T09:30:00Z"), 2027); // 01:30 PST
  assert.equal(await hv("2027-03-14T09:59:59Z"), 2027); // 01:59:59 PST
  assert.equal(await hv("2027-03-14T10:00:00Z"), 2027); // 03:00 PDT
  // A year whose Nov 1 is the fall-back Sunday itself and one where it isn't: midnight is PDT either way.
  for (const y of [2026, 2027, 2032]) {
    assert.equal(await hv(`${y}-11-01T06:59:59Z`), y);
    assert.equal(await hv(`${y}-11-01T07:00:00Z`), y + 1);
  }
});

test("fake clock: the rule rolls over at every Nov 1 00:00 Pacific, 2026-2035, and nowhere else in the year", async () => {
  for (let y = 2026; y <= 2035; y++) {
    const rows = (await db.query(`
      select h, public.harvest_vintage(h) v
        from generate_series(($1 || '-01-01 00:00')::timestamp at time zone 'America/Los_Angeles',
                             (($1::int + 1) || '-01-01 00:00')::timestamp at time zone 'America/Los_Angeles' - interval '1 hour',
                             interval '1 hour') h`, [String(y)])).rows;
    const changes = rows.filter((r, i) => i > 0 && r.v !== rows[i - 1].v);
    assert.equal(changes.length, 1, `${y}: one rollover`);
    assert.equal(new Date(changes[0].h).toISOString(), `${y}-11-01T07:00:00.000Z`);
    assert.equal(rows[0].v, y);
    assert.equal(rows.at(-1).v, y + 1);
  }
});

test("vintage_of_date and the daily_derived day filter agree with harvest_vintage on Pacific dates", async () => {
  assert.deepEqual(
    (await db.query("select d::text, public.vintage_of_date(d) v from unnest('{2025-10-31,2025-11-01,2025-12-31,2026-01-01,2026-03-31,2026-04-01,2026-10-31,2026-11-01,2028-02-29}'::date[]) d")).rows.map((r) => r.v),
    [2025, 2026, 2026, 2026, 2026, 2026, 2026, 2027, 2028]);
  // daily_weather days are Pacific dates stored at 00:00 UTC; the view keeps a day in the vintage of its date.
  await db.exec("create table d (vintage int, day timestamptz)");
  await db.exec("insert into d values (2025, '2025-11-01 00:00+00'), (2026, '2025-11-01 00:00+00'), (2026, '2026-10-31 00:00+00'), (2027, '2026-10-31 00:00+00'), (2027, '2026-11-01 00:00+00')");
  const kept = (await db.query(`select vintage, (day at time zone 'UTC')::date::text as day from d ${FILTER} order by 2`)).rows;
  assert.deepEqual(kept, [{ vintage: 2026, day: "2025-11-01" }, { vintage: 2026, day: "2026-10-31" }, { vintage: 2027, day: "2026-11-01" }]);
  // and per Pacific date, harvest_vintage at Pacific noon gives the same answer
  for (const date of ["2025-10-31", "2025-11-01", "2026-12-31", "2027-01-01"]) {
    assert.equal(await one("select public.harvest_vintage(($1::date + time '12:00') at time zone 'America/Los_Angeles') = public.vintage_of_date($1::date) ok", [date]), true, date);
  }
});
