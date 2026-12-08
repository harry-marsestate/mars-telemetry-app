// Offline test for supabase/migrations/20261201120000_harvest_2022_cabernet.sql and
// sql/rebaseline_2026-12-01_harvest_2022_cabernet.sql on PGlite: the two Joseph Cellars
// rows (tags 2238 -> B2 8.073 t, 2239 -> B3 4.206 t, US tons, one row per tag), nothing
// else changes, the migration refuses to overwrite an existing B2/B3 2022 row, visibility
// follows the unchanged harvest_receipts_read policy, provenance has no API access, the
// guarded re-baseline accepts exactly these two rows and refuses any other change, and the
// rollback restores the previous state.
//
//   (cd scripts && npm install) && node --test tests/harvest-2022-cabernet-sql.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const requireFromScripts = createRequire(new URL("../scripts/package.json", import.meta.url));
const { PGlite } = await import(pathToFileURL(requireFromScripts.resolve("@electric-sql/pglite")).href);
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const migration = read("../supabase/migrations/20261201120000_harvest_2022_cabernet.sql");
const rollback = read("../supabase/rollback/20261201120000_harvest_2022_cabernet.sql");
const rebaseline = read("../sql/rebaseline_2026-12-01_harvest_2022_cabernet.sql");

const U = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const OP = U(1), ALL = U(2), B2 = U(3), PEND = U(4);
const HASH = (t) => `sum(hashtextextended((to_jsonb(t) - 'id' - 'synced_at' - 'ingested_at')::text, 0))::text s from ${t} t where vintage between 2022 and 2026 group by vintage`;
const OBS = `jsonb_build_object(${["harvest_receipts", "lab_samples", "labour_actuals"].map((t) =>
  `'${t}', (select jsonb_object_agg(vintage::text, jsonb_build_object('rows', n, 'sum', s)) from (select vintage, count(*) n, ${HASH(t)}) x)`).join(", ")})`;

async function fresh() {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    create schema auth; grant usage on schema auth to authenticated, anon;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    grant execute on function auth.uid() to authenticated, anon;
    create table user_profiles (id uuid primary key, role text, status text, customer_account_id text);
    insert into user_profiles values ('${OP}','operator','approved',null), ('${ALL}','customer','approved','ACCT-ALL'), ('${B2}','customer','approved','ACCT-B2'), ('${PEND}','customer','pending','ACCT-ALL');
    create table blocks (block_id text primary key); insert into blocks values ('B1'),('B2'),('B3');
    create table customer_block_access (customer_account_id text, block_id text);
    insert into customer_block_access values ('ACCT-ALL','B1'),('ACCT-ALL','B2'),('ACCT-ALL','B3'),('ACCT-B2','B2');
    create function current_role_name() returns text language sql stable security definer set search_path = public as $$
      select case when status = 'approved' then role else 'pending' end from user_profiles where id = auth.uid() $$;
    create function accessible_blocks() returns setof text language sql stable security definer set search_path = public as $$
      select block_id from blocks where current_role_name() = 'operator'
      union select block_id from customer_block_access where customer_account_id = (select customer_account_id from user_profiles where id = auth.uid()) and current_role_name() = 'customer' $$;
    grant execute on function current_role_name(), accessible_blocks() to authenticated;
    -- live shape of harvest_receipts (20260830000000) and its live policy (20261127120000)
    create table harvest_receipts (
      innovint_receipt_id text primary key, innovint_action_id text not null, innovint_lot_id text not null,
      innovint_block_id text not null, block_id text references blocks(block_id), vintage int not null,
      weight_value numeric not null, weight_unit text not null, weight_tons numeric not null,
      receipt_date timestamptz not null, weigh_tag_number text not null, varietal_name text, lot_code text,
      lot_name text, grower_id text, vineyard_id text, appellation_id text,
      source_system text not null default 'innovint', synced_at timestamptz not null);
    alter table harvest_receipts enable row level security;
    revoke all on harvest_receipts from anon, authenticated; grant select on harvest_receipts to authenticated;
    create policy harvest_receipts_read on harvest_receipts for select to authenticated using (
      current_role_name() = 'operator' or (current_role_name() = 'customer' and (block_id is null or block_id in (select accessible_blocks()))));
    insert into harvest_receipts values
      ('grwrec_Z22','act_a','lot_a','block_b1','B1',2022,4.802,'tons',4.802,'2022-09-13 23:34+00','2229','Zinfandel','FL-22-ZI-ME-ZI','2022 Zinfandel, Mars Estate','g','v','a','innovint',now()),
      ('grwrec_C23','act_b','lot_b','block_b2','B2',2023,5.067,'tons',5.067,'2023-10-25 16:30+00','2347','Cabernet Sauvignon','FL-23-CS-ME-V2','Cabernet Sauvignon, V2','g','v','a','innovint',now()),
      ('grwrec_C26','act_c','lot_c','block_b3','B3',2026,5.759,'tons',5.759,'2026-10-02 20:32+00','2644','Cabernet Sauvignon','FL-26-CS-ME-2',null,'g','v','a','innovint',now());
    create table lab_samples (id serial, vintage int, v numeric); insert into lab_samples (vintage, v) values (2022, 1), (2024, 2);
    create table labour_actuals (id serial, vintage int, hours numeric); insert into labour_actuals (vintage, hours) values (2026, 3.5);
    create schema system_health;
    create table system_health.health_baselines (check_id text primary key, value jsonb, set_at timestamptz default now(), set_by text);
    create function system_health.set_baseline(p_check text, p_value jsonb, p_by text) returns void language sql as $$
      insert into system_health.health_baselines values (p_check, p_value, now(), p_by)
      on conflict (check_id) do update set value = excluded.value, set_at = now(), set_by = excluded.set_by $$;
    -- stand-in whose body carries the live P1 expression the re-baseline guards on
    create function system_health.run_p1_checks() returns void language plpgsql as $f$ begin perform 1; /* ${HASH("harvest_receipts")} */ end $f$;
    insert into system_health.health_baselines (check_id, value) select 'database.checksum.winery_closed_vintages', ${OBS};
  `);
  return db;
}
async function as(db, uid, sql, role = "authenticated") {
  await db.query("begin");
  try {
    await db.query("select set_config('test.uid', $1, true)", [uid ?? ""]);
    await db.query(`set local role ${role}`);
    return (await db.query(sql)).rows;
  } finally { await db.query("rollback"); }
}
const snapshot = async (db) => (await db.query("select * from harvest_receipts order by innovint_receipt_id")).rows.map((r) => ({ ...r, synced_at: null }));
const baseline = async (db) => (await db.query("select value from system_health.health_baselines where check_id = 'database.checksum.winery_closed_vintages'")).rows[0].value;

test("writes exactly the two Cabernet rows (US tons, one row per weigh tag) and changes no other row", async () => {
  const db = await fresh();
  const before = await snapshot(db);
  await db.exec(migration);
  const after = await snapshot(db);
  assert.deepEqual(after.filter((r) => r.source_system === "innovint"), before);
  const added = (await db.query(`select innovint_receipt_id, innovint_action_id, innovint_lot_id, innovint_block_id, block_id, vintage, weight_value::text, weight_unit, weight_tons::text,
      to_char(receipt_date at time zone 'America/Los_Angeles', 'YYYY-MM-DD HH24:MI') pacific, weigh_tag_number, varietal_name, lot_code, lot_name, source_system
      from harvest_receipts where source_system <> 'innovint' order by 1`)).rows;
  assert.deepEqual(added, [
    { innovint_receipt_id: "joseph_cellars:JC2213:2238", innovint_action_id: null, innovint_lot_id: null, innovint_block_id: null, block_id: "B2", vintage: 2022, weight_value: "8.073", weight_unit: "tons", weight_tons: "8.073", pacific: "2022-10-01 00:00", weigh_tag_number: "2238", varietal_name: "Cabernet Sauvignon", lot_code: "MA22CSV2", lot_name: null, source_system: "joseph_cellars_invoice" },
    { innovint_receipt_id: "joseph_cellars:JC2213:2239", innovint_action_id: null, innovint_lot_id: null, innovint_block_id: null, block_id: "B3", vintage: 2022, weight_value: "4.206", weight_unit: "tons", weight_tons: "4.206", pacific: "2022-10-01 00:00", weigh_tag_number: "2239", varietal_name: "Cabernet Sauvignon", lot_code: "MA22CSV3", lot_name: null, source_system: "joseph_cellars_invoice" },
  ]);
  assert.equal((await db.query("select sum(weight_tons)::text t from harvest_receipts where source_system = 'joseph_cellars_invoice'")).rows[0].t, "12.279");
  // no Zinfandel added, no dollar figure stored anywhere
  assert.equal((await db.query("select count(*)::int n from harvest_receipts where weigh_tag_number = '2229'")).rows[0].n, 1);
  assert.doesNotMatch(migration.replace(/^--.*$/gm, ""), /\$\s*\d|price|amount|per ton/i);
  const prov = (await db.query("select receipt_id, source_line, block_mapping from harvest_receipt_provenance order by 1")).rows;
  assert.equal(prov.length, 2);
  assert.match(prov[0].source_line, /2238 \| Cabernet Sauvignon \| 8\.073 tons/);
  assert.match(prov[1].block_mapping, /^Block 3: owner instruction 2026-11-30; corroborated by invoice lot code MA22CSV3$/);
});

test("refuses to overwrite: an existing 2022 B2/B3 row (or tag 2238/2239) stops the migration and changes nothing", async () => {
  const db = await fresh();
  await db.exec(`insert into harvest_receipts values ('grwrec_X','a','l','b','B2',2022,1,'tons',1,'2022-10-01','9999','Cabernet Sauvignon',null,null,null,null,null,'innovint',now())`);
  const before = await snapshot(db);
  await assert.rejects(db.exec(migration), /already exists: review it before writing/);
  assert.deepEqual(await snapshot(db), before);
});

test("visibility matches other vintages: operator all, all-block customer all, Block 2 customer only B2, pending and anon nothing; provenance has no API access", async () => {
  const db = await fresh(); await db.exec(migration);
  const q = "select block_id from harvest_receipts where vintage = 2022 order by block_id";
  assert.deepEqual((await as(db, OP, q)).map((r) => r.block_id), ["B1", "B2", "B3"]);
  assert.deepEqual((await as(db, ALL, q)).map((r) => r.block_id), ["B1", "B2", "B3"]);
  assert.deepEqual((await as(db, B2, q)).map((r) => r.block_id), ["B2"]);
  assert.deepEqual(await as(db, PEND, q), []);
  await assert.rejects(as(db, "", q, "anon"), /permission denied/);
  for (const [uid, role] of [[OP, "authenticated"], [ALL, "authenticated"], ["", "anon"]])
    await assert.rejects(as(db, uid, "select * from harvest_receipt_provenance", role), /permission denied/);
  await assert.rejects(as(db, OP, "insert into harvest_receipts (innovint_receipt_id, block_id, vintage, weight_value, weight_unit, weight_tons, receipt_date, weigh_tag_number, synced_at) values ('x','B2',2022,1,'tons',1,now(),'1',now())"), /permission denied/);
  assert.equal((await db.query("select relrowsecurity from pg_class where relname = 'harvest_receipt_provenance'")).rows[0].relrowsecurity, true);
});

test("guarded re-baseline: accepts exactly the two rows; changes harvest_receipts.2022 only", async () => {
  const db = await fresh();
  const old = await baseline(db);
  await db.exec(migration);
  await db.exec(rebaseline);
  const now = await baseline(db);
  assert.equal(now.harvest_receipts["2022"].rows, 3);
  assert.notEqual(now.harvest_receipts["2022"].sum, old.harvest_receipts["2022"].sum);
  delete now.harvest_receipts["2022"]; delete old.harvest_receipts["2022"];
  assert.deepEqual(now, old);
  assert.match((await db.query("select set_by from system_health.health_baselines")).rows[0].set_by, /owner request 2026-11-30.*JC2213/);
});

test("guarded re-baseline refuses any other closed-vintage change, and refuses before the migration", async () => {
  const db = await fresh();
  await assert.rejects(db.exec(rebaseline), /missing or differ/);
  await db.exec("rollback"); // the script's own begin is left aborted, as psql ON_ERROR_STOP leaves it
  await db.exec(migration);
  await db.exec("update harvest_receipts set weight_tons = 5.068 where innovint_receipt_id = 'grwrec_C23'");
  const old = await baseline(db);
  await assert.rejects(db.exec(rebaseline), /differ from the baseline by more than the two invoice rows/);
  await db.exec("rollback");
  assert.deepEqual(await baseline(db), old);
});

test("guarded re-baseline refuses if run_p1_checks no longer hashes harvest_receipts the same way", async () => {
  const db = await fresh(); await db.exec(migration);
  await db.exec("create or replace function system_health.run_p1_checks() returns void language sql as 'select 1'");
  await assert.rejects(db.exec(rebaseline), /no longer hashes harvest_receipts/);
  await db.exec("rollback");
});

test("rollback restores the previous rows, constraints and checksum observation", async () => {
  const db = await fresh();
  const before = await snapshot(db);
  const obsBefore = (await db.query(`select ${OBS} o`)).rows[0].o;
  await db.exec(migration);
  await db.exec(rollback);
  assert.deepEqual(await snapshot(db), before);
  assert.deepEqual((await db.query(`select ${OBS} o`)).rows[0].o, obsBefore);
  assert.equal((await db.query("select to_regclass('public.harvest_receipt_provenance') r")).rows[0].r, null);
  const nn = (await db.query("select attname, attnotnull from pg_attribute where attrelid = 'harvest_receipts'::regclass and attname like 'innovint_%_id' and attname <> 'innovint_receipt_id' order by 1")).rows;
  assert.deepEqual(nn.map((r) => r.attnotnull), [true, true, true]);
  // and the migration applies cleanly again after a rollback
  await db.exec(migration);
  assert.equal((await db.query("select count(*)::int n from harvest_receipts where vintage = 2022")).rows[0].n, 3);
});
