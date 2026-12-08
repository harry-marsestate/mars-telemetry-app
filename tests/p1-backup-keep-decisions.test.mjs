// Offline test for supabase/migrations/20261128120100_p1_backup_keep_decisions.sql
// on PGlite:
//   - it replaces exactly the retention block of run_p1_checks() and nothing
//     else; it refuses to run twice;
//   - a backup older than 30 days passes only with a "keep" decision whose
//     review_by date has not passed; no decision, another decision, or a passed
//     review date warns; tables under 30 days pass;
//   - the rollback restores the previous function text byte for byte.
//
//   (cd scripts && npm install) && node --test tests/p1-backup-keep-decisions.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const requireFromScripts = createRequire(new URL("../scripts/package.json", import.meta.url));
const { PGlite } = await import(pathToFileURL(requireFromScripts.resolve("@electric-sql/pglite")).href);
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const mig = read("supabase/migrations/20261128120100_p1_backup_keep_decisions.sql");
const rollback = read("supabase/rollback/20261128120100_p1_backup_keep_decisions.sql");
const oldBlock = mig.slice(mig.indexOf("$old$") + 5, mig.indexOf("$old$;"));
// The block as committed in the previous P1 migration (equal to production, checked 2026-11-24).
const prev = read("supabase/migrations/20261018120000_p1_insights_narration_backlog.sql");
const ID = "database.backup.retention_decision";
let db;
const def = async () => (await db.query("select pg_get_functiondef('system_health.run_p1_checks()'::regprocedure) d")).rows[0].d;
const ymd = (days) => new Date(Date.now() + days * 86400e3).toISOString().slice(0, 10).replace(/-/g, "");
const iso = (days) => new Date(Date.now() + days * 86400e3).toISOString().slice(0, 10);

before(async () => {
  db = new PGlite();
  await db.exec(`
    create schema system_health; create schema backup;
    create table system_health.results (run bigint, layer text, check_id text, status text, observed jsonb, expected jsonb, detail text);
    create function system_health.record_result(p_run bigint, p_layer text, p_check text, p_status text, p_obs jsonb, p_exp jsonb, p_detail text)
      returns void language sql as $$ insert into system_health.results values (p_run, p_layer, p_check, p_status, p_obs, p_exp, p_detail) $$;
    create table system_health.health_baselines (check_id text primary key, value jsonb not null, set_at timestamptz not null default now(), set_by text not null);
    create function system_health.set_baseline(p_check_id text, p_value jsonb, p_set_by text) returns void language sql as $$
      insert into system_health.health_baselines (check_id, value, set_at, set_by) values (p_check_id, p_value, now(), p_set_by)
      on conflict (check_id) do update set value = excluded.value, set_at = now(), set_by = excluded.set_by $$;
    create table backup.old_a_${ymd(-55)} (x int); create table backup.old_b_${ymd(-55)} (x int); create table backup.young_${ymd(-5)} (x int);
  `);
  await db.exec(`create function system_health.run_p1_checks() returns bigint language plpgsql as $fn$
declare
  v_run bigint := 1; v_obs jsonb; v_n int; v_status text;
begin
  -- other checks
${oldBlock}  return v_run;
end $fn$;`);
});

const run = async () => {
  await db.exec("delete from system_health.results; select system_health.run_p1_checks();");
  return (await db.query("select status, observed, detail from system_health.results where check_id = $1", [ID])).rows[0];
};

test("the block the migration replaces is the committed P1 block", () => {
  assert.ok(prev.includes(oldBlock), "old block not found verbatim in 20261018120000");
});

test("before: every backup over 30 days warns", async () => {
  const r = await run();
  assert.equal(r.status, "warn"); assert.match(r.detail, /^2 backup/);
});

test("migration replaces only the retention block, once", async () => {
  const before = await def();
  await db.exec(mig);
  const after = await def();
  const newBlock = mig.slice(mig.indexOf("$new$") + 5, mig.indexOf("$new$;"));
  assert.equal(after, before.replace(oldBlock, () => newBlock));
  await assert.rejects(db.exec(mig), /not found exactly once/);
});

test("no decision: warns, and observed lists decision and review_by as null", async () => {
  const r = await run();
  assert.equal(r.status, "warn"); assert.match(r.detail, /^2 backup/);
  assert.equal(r.observed.backups.length, 3);
  assert.ok(r.observed.backups.every((b) => b.decision === null && b.review_by === null));
});

test("keep with a future review date passes that table only", async () => {
  await db.query("select system_health.set_baseline($1, $2, 'test')", [ID, { decisions: { [`backup.old_a_${ymd(-55)}`]: { decision: "keep", review_by: iso(30) } } }]);
  let r = await run();
  assert.equal(r.status, "warn"); assert.match(r.detail, /^1 backup/);
  await db.query("select system_health.set_baseline($1, $2, 'test')", [ID, { decisions: {
    [`backup.old_a_${ymd(-55)}`]: { decision: "keep", review_by: iso(30) },
    [`backup.old_b_${ymd(-55)}`]: { decision: "keep", review_by: iso(0) } } }]);
  r = await run();
  assert.equal(r.status, "pass"); assert.equal(r.detail, null);
  assert.equal(r.observed.backups.find((b) => b.table.startsWith("backup.old_a")).review_by, iso(30));
});

test("a passed review date, or a decision other than keep, warns again", async () => {
  await db.query("select system_health.set_baseline($1, $2, 'test')", [ID, { decisions: {
    [`backup.old_a_${ymd(-55)}`]: { decision: "keep", review_by: iso(-1) },
    [`backup.old_b_${ymd(-55)}`]: { decision: "drop", review_by: iso(30) } } }]);
  const r = await run();
  assert.equal(r.status, "warn"); assert.match(r.detail, /^2 backup/);
});

test("a malformed review date is an error, not a silent pass", async () => {
  await db.query("select system_health.set_baseline($1, $2, 'test')", [ID, { decisions: { [`backup.old_a_${ymd(-55)}`]: { decision: "keep", review_by: "someday" } } }]);
  assert.equal((await run()).status, "error");
});

test("rollback restores the previous function text byte for byte", async () => {
  const migrated = await def();
  await db.exec(rollback);
  assert.equal(await def(), migrated.replace(mig.slice(mig.indexOf("$new$") + 5, mig.indexOf("$new$;")), () => oldBlock));
  assert.ok((await def()).includes(oldBlock));
});
