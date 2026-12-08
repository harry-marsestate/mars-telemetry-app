// Offline test for supabase/migrations/20261127120000_winery_customer_read.sql
// on PGlite: customers read vessels and harvest receipts of their blocks plus
// the unassigned ones, the Block 2-only account sees no other block, nobody but
// the existing writers can change rows, anon reads nothing; and the rollback.
//
//   (cd scripts && npm install) && node --test tests/winery-customer-read-sql.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const requireFromScripts = createRequire(new URL("../scripts/package.json", import.meta.url));
const { PGlite } = await import(pathToFileURL(requireFromScripts.resolve("@electric-sql/pglite")).href);
const migration = readFileSync(new URL("../supabase/migrations/20261127120000_winery_customer_read.sql", import.meta.url), "utf8");
const rollback = readFileSync(new URL("../supabase/rollback/20261127120000_winery_customer_read.sql", import.meta.url), "utf8");

const OP = "00000000-0000-0000-0000-00000000000a", ALL = "00000000-0000-0000-0000-00000000000c", B2 = "00000000-0000-0000-0000-0000000000b2", PEND = "00000000-0000-0000-0000-00000000000e";

async function fresh() {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin;
    grant usage on schema public to anon, authenticated;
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
    create table vessels (vessel_id int primary key, code text, block_id text);
    insert into vessels values (1,'T-1',null),(2,'T-2','B2'),(3,'T-3','B3');
    alter table vessels enable row level security;
    create policy vessels_read on vessels for select using (current_role_name() = 'operator');
    create table harvest_receipts (id int primary key, block_id text, weight_tons numeric);
    insert into harvest_receipts values (1,'B1',1),(2,'B2',2),(3,'B3',3),(4,null,4);
    alter table harvest_receipts enable row level security;
    create policy harvest_receipts_read on harvest_receipts for select using (true);
    grant select on vessels, harvest_receipts to authenticated;
  `);
  return db;
}
async function as(db, uid, sql, role = "authenticated") {
  await db.query("begin");
  try {
    await db.query("select set_config('test.uid', $1, true)", [uid]);
    await db.query(`set local role ${role}`);
    return (await db.query(sql)).rows;
  } finally { await db.query("rollback"); }
}
const ids = async (db, uid, t, role) => (await as(db, uid, `select ${t === "vessels" ? "vessel_id" : "id"} as id from ${t} order by 1`, role)).map((r) => r.id);
let db;
before(async () => { db = await fresh(); await db.exec(migration); });

test("before: customers read no vessels, and every account reads every block's receipts (the gap)", async () => {
  const old = await fresh();
  assert.deepEqual(await ids(old, ALL, "vessels"), []);
  assert.deepEqual(await ids(old, B2, "harvest_receipts"), [1, 2, 3, 4]);
});

test("operator unchanged: every vessel and receipt", async () => {
  assert.deepEqual(await ids(db, OP, "vessels"), [1, 2, 3]);
  assert.deepEqual(await ids(db, OP, "harvest_receipts"), [1, 2, 3, 4]);
});

test("all-blocks customer: every vessel and receipt", async () => {
  assert.deepEqual(await ids(db, ALL, "vessels"), [1, 2, 3]);
  assert.deepEqual(await ids(db, ALL, "harvest_receipts"), [1, 2, 3, 4]);
});

test("Block 2 customer: Block 2 and unassigned rows only", async () => {
  assert.deepEqual(await ids(db, B2, "vessels"), [1, 2]);
  assert.deepEqual(await ids(db, B2, "harvest_receipts"), [2, 4]);
});

test("pending accounts and anon read nothing", async () => {
  assert.deepEqual(await ids(db, PEND, "vessels"), []);
  assert.deepEqual(await ids(db, PEND, "harvest_receipts"), []);
  await assert.rejects(ids(db, "", "vessels", "anon"), /permission denied/);
  await assert.rejects(ids(db, "", "harvest_receipts", "anon"), /permission denied/);
});

test("customers cannot insert, update or delete", async () => {
  for (const sql of ["insert into vessels values (9,'X',null)", "update vessels set code='x'", "delete from vessels", "insert into harvest_receipts values (9,'B2',1)", "update harvest_receipts set weight_tons=0", "delete from harvest_receipts"])
    await assert.rejects(as(db, ALL, sql), /permission denied/, sql);
});

test("rollback restores the previous policies", async () => {
  const r = await fresh(); await r.exec(migration); await r.exec(rollback);
  assert.deepEqual(await ids(r, ALL, "vessels"), []);
  assert.deepEqual(await ids(r, B2, "harvest_receipts"), [1, 2, 3, 4]);
});
