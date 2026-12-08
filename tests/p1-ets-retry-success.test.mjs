// Offline test for supabase/migrations/20261128120200_p1_ets_retry_success.sql
// on PGlite: P1 ingestion.ets_report.last_run passes (with a note) when a
// refused payload is followed by a successful run, and still warns when the
// latest attempt was refused, there is no success in 10 days, or none at all.
// The migration replaces only that block, refuses to run twice, and the
// rollback restores the previous text byte for byte.
//
//   (cd scripts && npm install) && node --test tests/p1-ets-retry-success.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const requireFromScripts = createRequire(new URL("../scripts/package.json", import.meta.url));
const { PGlite } = await import(pathToFileURL(requireFromScripts.resolve("@electric-sql/pglite")).href);
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const mig = read("supabase/migrations/20261128120200_p1_ets_retry_success.sql");
const rollback = read("supabase/rollback/20261128120200_p1_ets_retry_success.sql");
const oldBlock = mig.slice(mig.indexOf("$old$") + 5, mig.indexOf("$old$;"));
const newBlock = mig.slice(mig.indexOf("$new$") + 5, mig.indexOf("$new$;"));
const ID = "ingestion.ets_report.last_run";
let db;
const def = async () => (await db.query("select pg_get_functiondef('system_health.run_p1_checks()'::regprocedure) d")).rows[0].d;

before(async () => {
  db = new PGlite();
  await db.exec(`
    create schema system_health;
    create table system_health.results (run bigint, layer text, check_id text, status text, observed jsonb, expected jsonb, detail text);
    create function system_health.record_result(p_run bigint, p_layer text, p_check text, p_status text, p_obs jsonb, p_exp jsonb, p_detail text)
      returns void language sql as $$ insert into system_health.results values (p_run, p_layer, p_check, p_status, p_obs, p_exp, p_detail) $$;
    create table system_health.ingestion_runs (asset text, started_at timestamptz, status text, http_status int, rows_written int, error text);
  `);
  await db.exec(`create function system_health.run_p1_checks() returns bigint language plpgsql as $fn$
declare
  v_run bigint := 1; v_obs jsonb; v_n int; v_n2 bigint; v_status text;
begin
${oldBlock}  return v_run;
end $fn$;`);
});

// runs: [[minutes ago, status], ...]
async function run(runs) {
  await db.exec("delete from system_health.ingestion_runs; delete from system_health.results;");
  for (const [ago, st] of runs) await db.query("insert into system_health.ingestion_runs values ('ingest-ets-report', now() - make_interval(mins => $1), $2, 200, 0, null)", [ago, st]);
  await db.exec("select system_health.run_p1_checks()");
  return (await db.query("select status, observed, detail from system_health.results where check_id = $1", [ID])).rows[0];
}
const DAY = 1440;

test("the replaced block is the committed one", () => {
  assert.ok(read("supabase/migrations/20261006120100_p1_ets_ingest.sql").includes(oldBlock));
});

test("before the migration: a refusal then a success warns (the behaviour being fixed)", async () => {
  assert.equal((await run([[DAY + 10, "error"], [DAY + 5, "error"], [DAY, "success"]])).status, "warn");
});

test("migration replaces only the ETS block, once", async () => {
  const b = await def();
  await db.exec(mig);
  assert.equal(await def(), b.replace(oldBlock, () => newBlock));
  await assert.rejects(db.exec(mig), /not found exactly once/);
});

test("refused then succeeded (2026-11-23 pattern): pass, with a note", async () => {
  const r = await run([[8 * DAY, "success"], [DAY + 10, "error"], [DAY + 5, "error"], [DAY, "success"]]);
  assert.equal(r.status, "pass");
  assert.match(r.detail, /^note: 2 refused payload\(s\).*followed by a successful run/);
  assert.equal(r.observed.errors_not_followed_by_success, 0);
  assert.equal(r.observed.latest_attempt_status, "success");
});

test("latest attempt refused: warns", async () => {
  const r = await run([[2 * DAY, "success"], [DAY, "error"]]);
  assert.equal(r.status, "warn"); assert.match(r.detail, /refused its latest payload/);
});

test("refused, succeeded, refused again: warns", async () => {
  assert.equal((await run([[3 * DAY, "error"], [2 * DAY, "success"], [DAY, "error"]])).status, "warn");
});

test("no success in 10 days: warns, even if an old refusal was retried", async () => {
  const r = await run([[12 * DAY, "error"], [11 * DAY, "success"]]);
  assert.equal(r.status, "warn"); assert.match(r.detail, /no successful ingest-ets-report run in 10 days/);
});

test("no runs at all: warns", async () => {
  assert.equal((await run([])).status, "warn");
});

test("partial counts as success; clean week passes with no note", async () => {
  assert.equal((await run([[DAY + 1, "error"], [DAY, "partial"]])).status, "pass");
  const r = await run([[DAY, "success"]]);
  assert.equal(r.status, "pass"); assert.equal(r.detail, null);
});

test("rollback restores the previous text byte for byte", async () => {
  const m = await def();
  await db.exec(rollback);
  assert.equal(await def(), m.replace(newBlock, () => oldBlock));
});
