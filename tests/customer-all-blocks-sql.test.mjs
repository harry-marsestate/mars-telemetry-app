// Offline test for supabase/migrations/20261125120000_customer_all_blocks.sql on PGlite:
// a new customer gets its own account and every block; the backfill gives an account
// id to a customer without one and every block to an account holding none, and never
// touches an account that already holds some (the HEALTH-CUST-B2 boundary case).
//   (cd scripts && npm install) && node --test tests/customer-all-blocks-sql.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const requireFromScripts = createRequire(new URL("../scripts/package.json", import.meta.url));
const { PGlite } = await import(pathToFileURL(requireFromScripts.resolve("@electric-sql/pglite")).href);
const sql = readFileSync(new URL("../supabase/migrations/20261125120000_customer_all_blocks.sql", import.meta.url), "utf8");
let db;
const blocksOf = async (acct) => (await db.query("select array_agg(block_id order by block_id) b from customer_block_access where customer_account_id = $1", [acct])).rows[0].b;
const profile = async (id) => (await db.query("select role, status, customer_account_id from user_profiles where id = $1", [id])).rows[0];

before(async () => {
  db = new PGlite();
  await db.exec(`
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}');
    create table blocks (block_id text primary key);
    insert into blocks values ('B1'), ('B2'), ('B3');
    create table user_profiles (id uuid primary key, full_name text, role text not null, status text not null default 'pending',
      customer_account_id text, first_name text, last_name text, account_type text not null default 'human');
    create table customer_block_access (customer_account_id text, block_id text references blocks(block_id), primary key (customer_account_id, block_id));
    -- before the migration: sign-up made customers with no account (20261028120000)
    insert into auth.users (id) values ('00000000-0000-0000-0000-0000000000a1'), ('00000000-0000-0000-0000-0000000000a2'), ('00000000-0000-0000-0000-0000000000a3'), ('00000000-0000-0000-0000-0000000000a4');
    insert into user_profiles (id, role, status, customer_account_id) values
      ('00000000-0000-0000-0000-0000000000a1', 'customer', 'approved', null),
      ('00000000-0000-0000-0000-0000000000a2', 'customer', 'approved', 'ACCT-EMPTY'),
      ('00000000-0000-0000-0000-0000000000a3', 'customer', 'approved', 'HEALTH-CUST-B2'),
      ('00000000-0000-0000-0000-0000000000a4', 'operator', 'approved', null);
    insert into customer_block_access values ('HEALTH-CUST-B2', 'B2');
  `);
  await db.exec(sql);
  await db.exec("create trigger on_auth_user_created after insert on auth.users for each row execute function handle_new_user()");
});

test("backfill: a customer without an account gets one and every block", async () => {
  const p = await profile("00000000-0000-0000-0000-0000000000a1");
  assert.equal(p.customer_account_id, "CUST-00000000");
  assert.deepEqual(await blocksOf("CUST-00000000"), ["B1", "B2", "B3"]);
});
test("backfill: an account holding no block gets every block", async () => {
  assert.deepEqual(await blocksOf("ACCT-EMPTY"), ["B1", "B2", "B3"]);
});
test("backfill: an account that already holds some blocks is not widened", async () => {
  assert.deepEqual(await blocksOf("HEALTH-CUST-B2"), ["B2"]);
});
test("backfill: operators are not given a customer account", async () => {
  assert.equal((await profile("00000000-0000-0000-0000-0000000000a4")).customer_account_id, null);
});
test("sign-up: a new customer gets its own account and every block", async () => {
  await db.query("insert into auth.users (id, raw_user_meta_data) values ('12345678-9abc-4def-8000-000000000001', '{\"full_name\":\"New Person\"}')");
  const p = await profile("12345678-9abc-4def-8000-000000000001");
  assert.deepEqual([p.role, p.status, p.customer_account_id], ["customer", "approved", "CUST-12345678"]);
  assert.deepEqual(await blocksOf("CUST-12345678"), ["B1", "B2", "B3"]);
});
test("sign-up: a service account gets no customer account", async () => {
  await db.query("insert into auth.users (id, raw_app_meta_data) values ('22345678-9abc-4def-8000-000000000001', '{\"account_type\":\"service\"}')");
  assert.equal((await profile("22345678-9abc-4def-8000-000000000001")).customer_account_id, null);
  assert.equal(await blocksOf("CUST-22345678"), null);
});
test("rollback file: restores the old sign-up and removes only what the migration added", async () => {
  const rb = readFileSync(new URL("../supabase/rollback/20261125120000_customer_all_blocks.sql", import.meta.url), "utf8");
  await db.exec(rb);
  assert.equal((await profile("00000000-0000-0000-0000-0000000000a1")).customer_account_id, null);
  assert.equal(await blocksOf("CUST-00000000"), null);
  assert.equal(await blocksOf("CUST-12345678"), null); // a sign-up after the migration
  assert.deepEqual(await blocksOf("HEALTH-CUST-B2"), ["B2"]);
  await db.query("insert into auth.users (id) values ('32345678-9abc-4def-8000-000000000001')");
  assert.equal((await profile("32345678-9abc-4def-8000-000000000001")).customer_account_id, null);
});

