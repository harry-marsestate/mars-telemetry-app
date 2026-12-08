// Offline test for P1's marsestates.com check
// (supabase/migrations/20261103120100_p1_site_ingest.sql) on PGlite:
//   - the migration inserts exactly one block before run_p1_checks()'s final
//     `return v_run;` and changes nothing else; it refuses to run twice or on
//     an unexpected definition;
//   - the rollback's P1 step restores the previous text byte for byte;
//   - the block grades each run-log state as intended.
//
//   (cd scripts && npm install) && node --test tests/p1-site-ingest.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const requireFromScripts = createRequire(new URL("../scripts/package.json", import.meta.url));
const { PGlite } = await import(pathToFileURL(requireFromScripts.resolve("@electric-sql/pglite")).href);
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const mig = read("supabase/migrations/20261103120100_p1_site_ingest.sql");
const rollback = read("supabase/rollback/20261103120000_marsestates_site_knowledge.sql");
const prev = read("supabase/migrations/20261018120000_p1_insights_narration_backlog.sql");
const fnOf = (sql) => { const i = sql.indexOf("CREATE OR REPLACE FUNCTION system_health.run_p1_checks()"); return sql.slice(i, sql.indexOf("end $function$;", i) + 15); };
// The block exactly as the migration writes it.
const block = mig.slice(mig.indexOf("$block$") + 7, mig.indexOf("$block$;"));
const rollbackP1 = rollback.slice(rollback.indexOf("do $do$"), rollback.indexOf("end $do$;") + 9);
const ID = "ingestion.site.last_run";
let db;
const def = async () => (await db.query("select pg_get_functiondef('system_health.run_p1_checks()'::regprocedure) d")).rows[0].d;

before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create schema system_health;
    create table system_health.results (run bigint, layer text, check_id text, status text, observed jsonb, expected jsonb, detail text);
    create function system_health.record_result(p_run bigint, p_layer text, p_check text, p_status text, p_obs jsonb, p_exp jsonb, p_detail text)
      returns void language sql as $$ insert into system_health.results values (p_run, p_layer, p_check, p_status, p_obs, p_exp, p_detail) $$;
    create function system_health.record_run(p text) returns bigint language sql as $$ select 1::bigint $$;
    create table system_health.ingestion_runs (asset text, started_at timestamptz, status text, http_status int, rows_written int, error text);
    create table public.site_pages (url text primary key);
    create table public.site_chunks (url text, seq int);
  `);
  // The real previous definition (the one 20261102120000 then edited as text).
  await db.exec(fnOf(prev));
});

test("migration: previous run_p1_checks() plus exactly the one block, before the final return", async () => {
  const before = await def();
  await db.exec(mig);
  const after = await def();
  assert.equal(after.split(ID).length, block.split(ID).length, "the id appears only in the inserted block");
  assert.equal(after.replace(block + "\n", ""), before);
  assert.ok(after.indexOf("-- end marsestates.com copy") < after.lastIndexOf("  return v_run;"));
  assert.match(mig, /revoke all on function system_health\.run_p1_checks\(\) from public, anon, authenticated, service_role;/);
});

test("migration refuses to run twice", async () => {
  await assert.rejects(db.exec(mig), /already has ingestion\.site\.last_run/);
});

test("rollback's P1 step restores the previous text byte for byte, and refuses when the block is absent", async () => {
  await db.exec(rollbackP1);
  assert.equal(await def(), (await (async () => {
    const d = new PGlite();
    await d.exec("create schema system_health; create function system_health.record_run(p text) returns bigint language sql as $$ select 1::bigint $$;");
    await d.exec(fnOf(prev));
    return (await d.query("select pg_get_functiondef('system_health.run_p1_checks()'::regprocedure) d")).rows[0].d;
  })()));
  await assert.rejects(db.exec(rollbackP1), /P1 site block not found/);
  await db.exec(mig); // back on for the block tests below
});

test("migration refuses a definition whose final return is not there exactly once", async () => {
  const d = new PGlite();
  await d.exec(`create schema system_health;
    create function system_health.run_p1_checks() returns bigint language plpgsql as $f$ declare v_run bigint := 1; begin if v_run = 1 then
  return v_run;
end if;
  return v_run;
end $f$;`);
  await assert.rejects(d.exec(mig), /not found exactly once/);
});

async function runBlock() {
  await db.exec("delete from system_health.results");
  await db.exec(`do $do$ declare v_run bigint := 1; v_status text; v_obs jsonb; v_n bigint; v_n2 bigint; begin\n${block}\nend $do$;`);
  return (await db.query("select status, observed, detail from system_health.results where check_id = $1", [ID])).rows[0];
}
const run = (age, status, http = 200) => db.query("insert into system_health.ingestion_runs values ('ingest-marsestates-site', now() - $1::interval, $2, $3, 3, null)", [age, status, http]);

test("block: no run recorded fails", async () => {
  const r = await runBlock();
  assert.equal(r.status, "fail");
  assert.match(r.detail, /no ingest-marsestates-site run recorded/);
  assert.deepEqual(r.observed, { pages_stored: 0, chunks_stored: 0 });
});

test("block: a fresh success with pages passes; partial warns; error, old or empty fails", async () => {
  await db.exec("insert into public.site_pages values ('https://marsestates.com/'); insert into public.site_chunks values ('https://marsestates.com/', 0)");
  await run("2 hours", "success");
  let r = await runBlock();
  assert.equal(r.status, "pass");
  assert.equal(r.observed.pages_stored, 1);
  assert.equal(r.detail, null);
  await run("1 hour", "partial", 207);
  assert.equal((await runBlock()).status, "warn");
  await run("30 minutes", "error", 500);
  r = await runBlock();
  assert.equal(r.status, "fail");
  assert.match(r.detail, /keeps the previous copy/);
  await db.exec("delete from system_health.ingestion_runs");
  await run("27 hours", "success");
  assert.match((await runBlock()).detail, /no marsestates.com copy in 26 hours/);
  await db.exec("delete from system_health.ingestion_runs; delete from public.site_pages");
  await run("1 hour", "success");
  r = await runBlock();
  assert.equal(r.status, "fail");
  assert.match(r.detail, /no marsestates.com pages stored/);
});

test("block: an unexpected error is recorded as 'error', not thrown", async () => {
  await db.exec("alter table public.site_chunks rename to site_chunks_x");
  const r = await runBlock();
  assert.equal(r.status, "error");
  await db.exec("alter table public.site_chunks_x rename to site_chunks");
});
