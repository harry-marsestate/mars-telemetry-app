// Offline test for supabase/migrations/20261028120000_signup_customer_default.sql
// on PGlite: user_profiles with the live policies, grants and triggers
// (admin_manages_profiles, own_profile_read, admin_reads_all_profiles,
// table-level UPDATE for authenticated, guard triggers), then this migration.
//
//   (cd scripts && npm install) && node --test tests/signup-customer-default-sql.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const requireFromScripts = createRequire(new URL("../scripts/package.json", import.meta.url));
const { PGlite } = await import(pathToFileURL(requireFromScripts.resolve("@electric-sql/pglite")).href);
const migration = (n) => readFileSync(new URL(`../supabase/migrations/${n}`, import.meta.url), "utf8");

const ADMIN = "00000000-0000-0000-0000-00000000000a";
const NEW = "00000000-0000-0000-0000-000000000011";
const PENDING = "00000000-0000-0000-0000-00000000000b";
const REJECTED = "00000000-0000-0000-0000-00000000000d";
let db;

async function as(uid, sql, params = []) {
  await db.query("begin");
  try {
    await db.query("select set_config('test.uid', $1, true)", [uid]);
    await db.query("set local role authenticated");
    const r = await db.query(sql, params);
    await db.query("reset role");
    const after = (await db.query("select role, status, is_admin, customer_account_id, first_name from user_profiles where id = $1", [uid])).rows[0];
    return { rows: r.rows, affected: r.affectedRows, after };
  } finally { await db.query("rollback"); }
}
const roleOf = async (uid) => (await as(uid, "select current_role_name() r")).rows[0].r;

before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin;
    grant usage on schema public to anon, authenticated;
    create schema auth; grant usage on schema auth to authenticated;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz,
                             raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}');
    create table user_profiles (
      id uuid primary key references auth.users(id), full_name text, role text not null check (role in ('operator','customer')),
      status text not null default 'pending' check (status in ('pending','approved','rejected')),
      is_admin boolean not null default false, customer_account_id text, confirmed_at timestamptz,
      first_name text, last_name text, data_mode text not null default 'all',
      account_type text not null default 'human' check (account_type in ('human','service')));
    alter table user_profiles enable row level security;
    create function is_admin_user() returns boolean language sql stable security definer set search_path = public as $$
      select coalesce((select is_admin from user_profiles where id = auth.uid()), false) $$;
    create policy own_profile_read on user_profiles for select using (id = auth.uid());
    create policy admin_reads_all_profiles on user_profiles for select using (is_admin_user());
    create policy admin_manages_profiles on user_profiles for update using (is_admin_user()) with check (is_admin_user());
    grant select, update on user_profiles to authenticated;
    create function update_own_name(p_first_name text, p_last_name text) returns void language plpgsql security definer set search_path = public as $$
    begin
      update user_profiles set first_name = trim(p_first_name), last_name = trim(p_last_name) where id = auth.uid();
    end $$;
    grant execute on function update_own_name(text, text) to authenticated;
    -- Pre-migration bodies (20260926180000 / 20260810153422), so the test
    -- also shows the migration replaces them.
    create function handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
    begin
      insert into user_profiles (id, role, first_name) values (new.id, 'customer', new.raw_user_meta_data->>'first_name');
      return new;
    end $$;
    create function current_role_name() returns text language sql stable security definer set search_path = public as $$
      select case when status = 'approved' then role else 'pending' end from user_profiles where id = auth.uid() $$;
    grant execute on function current_role_name() to authenticated;
    create trigger on_auth_user_created after insert on auth.users for each row execute function handle_new_user();
    create function handle_user_confirmed() returns trigger language plpgsql security definer set search_path = public as $$
    begin update user_profiles set confirmed_at = new.email_confirmed_at where id = new.id; return new; end $$;
    create trigger on_auth_user_confirmed after update on auth.users for each row
      when (old.email_confirmed_at is null and new.email_confirmed_at is not null) execute function handle_user_confirmed();

    insert into auth.users (id, email, email_confirmed_at) values
      ('${ADMIN}', 'a@example.test', now()), ('${PENDING}', 'b@example.test', now()), ('${REJECTED}', 'd@example.test', now());
    update user_profiles set role = 'operator', status = 'approved', is_admin = true where id = '${ADMIN}';
    update user_profiles set status = 'rejected' where id = '${REJECTED}';
  `);
  await db.exec(migration("20261028120000_signup_customer_default.sql"));
  // A sign-up that asks for every privilege through its metadata.
  await db.query(`insert into auth.users (id, email, raw_user_meta_data, raw_app_meta_data) values ($1, 'n@example.test', $2, '{}')`,
    [NEW, JSON.stringify({ first_name: "New", last_name: "Person", role: "operator", status: "approved", is_admin: true, customer_account_id: "ACCT-01", account_type: "service" })]);
});

test("a new sign-up is an approved customer; metadata cannot choose role, admin, account or type", async () => {
  const p = (await db.query("select role, status, is_admin, customer_account_id, account_type, first_name, last_name from user_profiles where id = $1", [NEW])).rows[0];
  assert.deepEqual(p, { role: "customer", status: "approved", is_admin: false, customer_account_id: null, account_type: "human", first_name: "New", last_name: "Person" });
});

test("no data role until the email is confirmed; customer after", async () => {
  assert.equal(await roleOf(NEW), "pending");
  await db.query("update auth.users set email_confirmed_at = now() where id = $1", [NEW]);
  assert.equal(await roleOf(NEW), "customer");
  assert.ok((await db.query("select confirmed_at from user_profiles where id = $1", [NEW])).rows[0].confirmed_at);
});

test("existing pending and rejected accounts are unchanged and still have no access", async () => {
  const rows = (await db.query("select id, status from user_profiles where id in ($1, $2) order by id", [PENDING, REJECTED])).rows;
  assert.deepEqual(rows.map((r) => r.status), ["pending", "rejected"]);
  assert.equal(await roleOf(PENDING), "pending");
  assert.equal(await roleOf(REJECTED), "pending");
  assert.equal(await roleOf(ADMIN), "operator");
});

test("a customer cannot set their own role, status, admin flag or customer account", async () => {
  for (const set of ["role = 'operator'", "is_admin = true", "status = 'approved', role = 'operator'", "customer_account_id = 'ACCT-01'"]) {
    const r = await as(NEW, `update user_profiles set ${set} where id = auth.uid()`);
    assert.equal(r.affected, 0, set);
    assert.deepEqual([r.after.role, r.after.is_admin, r.after.customer_account_id], ["customer", false, null], set);
  }
  // No INSERT or DELETE grant: a second profile row or a re-created one is refused.
  await assert.rejects(as(NEW, "insert into user_profiles (id, role, status) values (auth.uid(), 'operator', 'approved')"), /permission denied/);
  await assert.rejects(as(NEW, "delete from user_profiles where id = auth.uid()"), /permission denied/);
});

test("update_own_name changes the name only", async () => {
  const r = await as(NEW, "select update_own_name('Renamed', 'Person')");
  assert.deepEqual([r.after.first_name, r.after.role, r.after.status, r.after.is_admin], ["Renamed", "customer", "approved", false]);
});

test("an operator admin can change a role and block an account", async () => {
  const r = await as(ADMIN, "update user_profiles set role = 'operator' where id = $1", [NEW]);
  assert.equal(r.affected, 1);
  const b = await as(ADMIN, "update user_profiles set status = 'rejected' where id = $1", [NEW]);
  assert.equal(b.affected, 1);
});
