// Offline test for supabase/migrations/20261031120000_mailing_list_signin.sql
// on PGlite: the mailing-list tables are service-role-only through definer
// functions, the lookup never changes an account, the throttle, the
// unconfirmed-password guard, and the password-prompt functions.
//
//   (cd scripts && npm install) && node --test tests/mailing-list-signin-sql.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const requireFromScripts = createRequire(new URL("../scripts/package.json", import.meta.url));
const { PGlite } = await import(pathToFileURL(requireFromScripts.resolve("@electric-sql/pglite")).href);
const migration = (n) => readFileSync(new URL(`../supabase/migrations/${n}`, import.meta.url), "utf8");

const OP = "00000000-0000-0000-0000-0000000000a1";       // confirmed operator, password
const BLOCKED = "00000000-0000-0000-0000-0000000000b1";  // confirmed, rejected
const SQUAT = "00000000-0000-0000-0000-0000000000c1";    // unconfirmed, password
const GOOGLE = "00000000-0000-0000-0000-0000000000d1";   // confirmed, no password
let db;

async function as(role, uid, sql, params = []) {
  await db.query("begin");
  try {
    if (uid) await db.query("select set_config('test.uid', $1, true)", [uid]);
    await db.query(`set local role ${role}`);
    const r = await db.query(sql, params);
    return r.rows;
  } finally { await db.query("rollback"); }
}
const svc = (sql, params) => as("service_role", null, sql, params);
const rpc = async (sql, params) => (await svc(sql, params))[0].r;
const commit = async (role, uid, sql, params = []) => {
  await db.query("begin");
  if (uid) await db.query("select set_config('test.uid', $1, true)", [uid]);
  await db.query(`set local role ${role}`);
  const r = await db.query(sql, params);
  await db.query("commit");
  return r.rows;
};

before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls; create role mcp_reader nologin;
    grant usage on schema public to anon, authenticated, service_role, mcp_reader;
    create schema auth; grant usage on schema auth to authenticated;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, encrypted_password text,
                             raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}');
    create table user_profiles (
      id uuid primary key references auth.users(id), role text not null, status text not null default 'approved',
      first_name text, last_name text, account_type text not null default 'human');
    alter table user_profiles enable row level security;
    create policy own_profile_read on user_profiles for select using (id = auth.uid());
    grant select, update on user_profiles to authenticated;
    create schema cron;
    create table cron.jobs (name text, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.jobs values (n, s, c); select 1::bigint $$;

    insert into auth.users (id, email, email_confirmed_at, encrypted_password) values
      ('${OP}', 'op@example.test', now(), '$2a$hash'), ('${BLOCKED}', 'blocked@example.test', now(), '$2a$hash'),
      ('${SQUAT}', 'squat@example.test', null, '$2a$attacker'), ('${GOOGLE}', 'g@example.test', now(), null);
    insert into user_profiles (id, role, status, first_name, last_name) values
      ('${OP}', 'operator', 'approved', 'Op', 'Erator'), ('${BLOCKED}', 'customer', 'rejected', 'B', 'L'),
      ('${SQUAT}', 'customer', 'approved', null, null), ('${GOOGLE}', 'customer', 'approved', 'G', 'O');
  `);
  await db.exec(migration("20261031120000_mailing_list_signin.sql"));
  await commit("service_role", null, "select public.mailing_list_upsert($1::jsonb)", [JSON.stringify([
    { email: "Op@Example.test", first_name: "List", last_name: "Name", offset_customer_id: "1", opted_in: true, created: "2026-10-01 10:00:00" },
    { email: "new@example.test", first_name: "Ada", last_name: "Lovelace", offset_customer_id: "2", opted_in: false, created: "2026-10-02 10:00:00" },
    { email: "blocked@example.test", offset_customer_id: "3", opted_in: true },
    { email: "squat@example.test", offset_customer_id: "4", opted_in: true },
  ])]);
});

test("anon, authenticated and mcp_reader cannot read or write the mailing-list tables or call its functions", async () => {
  for (const role of ["anon", "authenticated", "mcp_reader"]) {
    for (const t of ["mailing_list_members", "mailing_list_sync_state", "mailing_list_signin_attempts"]) {
      await assert.rejects(as(role, OP, `select * from public.${t}`), /permission denied/, `${role} ${t}`);
      await assert.rejects(as(role, OP, `delete from public.${t}`), /permission denied/, `${role} ${t}`);
    }
    for (const f of ["mailing_list_signin_lookup('op@example.test')", "mailing_list_sync_cursor()", "mailing_list_upsert('[]')",
      `mailing_list_clear_unconfirmed_password('${SQUAT}')`, "mailing_list_signin_throttle(repeat('a',64), repeat('b',64))", "mailing_list_claim_live_sync()"]) {
      await assert.rejects(as(role, OP, `select public.${f}`), /permission denied/, `${role} ${f}`);
    }
  }
  // Not even service_role reads the tables directly: only through the functions.
  await assert.rejects(svc("select * from public.mailing_list_members"), /permission denied/);
  const acl = (await db.query("select relname, relacl::text acl, relrowsecurity from pg_class where relname like 'mailing_list_%' and relkind = 'r' order by 1")).rows;
  assert.equal(acl.length, 3);
  for (const r of acl) { assert.equal(r.relrowsecurity, true); assert.ok(!/anon|authenticated|service_role|mcp_reader/.test(r.acl ?? ""), `${r.relname} ${r.acl}`); }
  assert.equal((await db.query("select count(*)::int n from pg_policies where tablename like 'mailing_list_%'")).rows[0].n, 0);
});

test("upsert lowercases emails, updates by OFFSET id and skips an email owned by another OFFSET customer", async () => {
  const [{ r }] = await commit("service_role", null, "select public.mailing_list_upsert($1::jsonb) r", [JSON.stringify([
    { email: "NEW@example.test ", first_name: "Ada", last_name: "King", offset_customer_id: "2", opted_in: false },
    { email: "op@example.test", offset_customer_id: "99" },
    { email: "", offset_customer_id: "100" },
  ])]);
  assert.deepEqual(r, { inserted: 0, updated: 1, skipped: 2 });
  const row = (await db.query("select email, last_name, opted_in, signed_up_at from mailing_list_members where offset_customer_id = '2'")).rows[0];
  assert.deepEqual([row.email, row.last_name, row.opted_in], ["new@example.test", "King", false]);
  assert.equal(row.signed_up_at.toISOString(), "2026-10-02T17:00:00.000Z"); // kept, read as Pacific
});

test("lookup: new member gets list names; existing accounts report state only; non-members nothing", async () => {
  assert.deepEqual(await rpc("select public.mailing_list_signin_lookup(' New@Example.test ') r"),
    { member: true, user_exists: false, first_name: "Ada", last_name: "King" });
  const op = await rpc("select public.mailing_list_signin_lookup('op@example.test') r");
  assert.deepEqual(op, { member: true, user_exists: true, user_id: OP, confirmed: true, has_password: true, blocked: false, service: false });
  assert.equal((await rpc("select public.mailing_list_signin_lookup('blocked@example.test') r")).blocked, true);
  assert.deepEqual(await rpc("select public.mailing_list_signin_lookup('nobody@example.test') r"), { member: false });
  const p = (await db.query("select role, status, first_name, last_name from user_profiles where id = $1", [OP])).rows[0];
  assert.deepEqual(p, { role: "operator", status: "approved", first_name: "Op", last_name: "Erator" });
});

test("throttle: 60-second cooldown and 5 an hour per email, 20 an hour per IP", async () => {
  const h = (c) => c.repeat(64);
  const go = (e, ip) => commit("service_role", null, "select public.mailing_list_signin_throttle($1, $2) r", [e, ip]).then((r) => r[0].r);
  assert.deepEqual(await go(h("1"), h("a")), { ok: true });
  const second = await go(h("1"), h("a"));
  assert.equal(second.reason, "cooldown");
  assert.ok(second.retry_after > 0 && second.retry_after <= 60);
  await db.query("update mailing_list_signin_attempts set created_at = created_at - interval '2 minutes'");
  for (let i = 0; i < 4; i++) { assert.deepEqual(await go(h("1"), h("a")), { ok: true }); await db.query("update mailing_list_signin_attempts set created_at = created_at - interval '2 minutes'"); }
  assert.equal((await go(h("1"), h("a"))).reason, "email_limit");
  // 5 from email "1" so far; 15 more distinct emails from the same IP reach 20.
  for (let i = 0; i < 15; i++) assert.deepEqual(await go((i + 0x40).toString(16).repeat(32), h("a")), { ok: true });
  assert.equal((await go(h("2"), h("a"))).reason, "ip_limit");
  assert.deepEqual(await go(h("2"), h("b")), { ok: true });
  await db.query("update mailing_list_signin_attempts set created_at = now() - interval '25 hours'");
  await go(h("3"), h("c"));
  assert.equal((await db.query("select count(*)::int n from mailing_list_signin_attempts")).rows[0].n, 1, "rows older than a day pruned");
});

test("the unconfirmed-password guard clears only an unconfirmed account's password", async () => {
  assert.equal(await rpc(`select public.mailing_list_clear_unconfirmed_password('${OP}') r`), false);
  await commit("service_role", null, `select public.mailing_list_clear_unconfirmed_password('${SQUAT}')`);
  const rows = (await db.query("select id, encrypted_password from auth.users where id in ($1, $2) order by id", [OP, SQUAT])).rows;
  assert.deepEqual(rows.map((r) => r.encrypted_password), ["$2a$hash", ""]);
});

test("live-sync claim: once a minute across callers; the cursor only moves on success", async () => {
  assert.equal((await commit("service_role", null, "select public.mailing_list_claim_live_sync() r"))[0].r, true);
  assert.equal((await commit("service_role", null, "select public.mailing_list_claim_live_sync() r"))[0].r, false);
  await commit("service_role", null, "select public.mailing_list_sync_finish('2026-10-27T00:00:00Z', 'ok', '{}')");
  await commit("service_role", null, "select public.mailing_list_sync_finish(null, 'offset http 500', '{}')");
  assert.equal((await rpc("select public.mailing_list_sync_cursor() r")).toISOString(), "2026-10-27T00:00:00.000Z");
});

test("password_status and record_password_prompt act on the caller's own account only", async () => {
  assert.deepEqual((await as("authenticated", GOOGLE, "select public.password_status() r"))[0].r, { has_password: false, prompt: null });
  assert.deepEqual((await as("authenticated", OP, "select public.password_status() r"))[0].r, { has_password: true, prompt: null });
  await commit("authenticated", GOOGLE, "select public.record_password_prompt('skipped')");
  assert.deepEqual((await as("authenticated", GOOGLE, "select public.password_status() r"))[0].r, { has_password: false, prompt: "skipped" });
  assert.equal((await db.query("select password_prompt from user_profiles where id = $1", [OP])).rows[0].password_prompt, null);
  await assert.rejects(as("authenticated", GOOGLE, "select public.record_password_prompt('operator')"), /invalid outcome/);
  await assert.rejects(as("anon", null, "select public.password_status()"), /permission denied/);
});

test("definer functions pin search_path to '' and the cron job calls offset-sync with the Vault key", async () => {
  const bad = (await db.query(`select proname from pg_proc where pronamespace = 'public'::regnamespace and prosecdef
    and (proname like 'mailing_list_%' or proname in ('password_status','record_password_prompt'))
    and not ('search_path=""' = any(coalesce(proconfig, '{}')))`)).rows;
  assert.deepEqual(bad, []);
  const job = (await db.query("select * from cron.jobs")).rows[0];
  assert.equal(job.name, "offset-sync");
  assert.equal(job.schedule, "*/10 * * * *");
  assert.match(job.command, /functions\/v1\/offset-sync/);
  assert.match(job.command, /edge_functions_secret_key/);
});
