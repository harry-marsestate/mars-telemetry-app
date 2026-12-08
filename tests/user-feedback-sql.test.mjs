// Offline test for supabase/migrations/20261126120000_user_feedback.sql on
// PGlite: own-row insert and read, operators read all, the database stamps
// who/when, nobody updates or deletes, no anon access, 5 an hour.
//
//   (cd scripts && npm install) && node --test tests/user-feedback-sql.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const requireFromScripts = createRequire(new URL("../scripts/package.json", import.meta.url));
const { PGlite } = await import(pathToFileURL(requireFromScripts.resolve("@electric-sql/pglite")).href);
const migration = readFileSync(new URL("../supabase/migrations/20261126120000_user_feedback.sql", import.meta.url), "utf8");
const rollback = readFileSync(new URL("../supabase/rollback/20261126120000_user_feedback.sql", import.meta.url), "utf8");

const OPERATOR = "00000000-0000-0000-0000-00000000000a";
const CUSTOMER = "00000000-0000-0000-0000-00000000000c";
const B2 = "00000000-0000-0000-0000-0000000000b2";
const PENDING = "00000000-0000-0000-0000-00000000000e";
let db;

async function as(uid, sql, params = [], { keep = false, role = "authenticated" } = {}) {
  await db.query("begin");
  try {
    await db.query("select set_config('test.uid', $1, true)", [uid]);
    await db.query(`set local role ${role}`);
    const r = await db.query(sql, params);
    await db.query(keep ? "commit" : "rollback");
    return r.rows;
  } catch (e) { await db.query("rollback"); throw e; }
}
const send = (uid, message, extra = {}, opts) => {
  const cols = { message, ...extra }, k = Object.keys(cols);
  return as(uid, `insert into public.user_feedback (${k.join(",")}) values (${k.map((_, i) => `$${i + 1}`).join(",")})`, Object.values(cols), opts);
};

before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin;
    grant usage on schema public to anon, authenticated;
    create schema auth; grant usage on schema auth to authenticated, anon;
    create table auth.users (id uuid primary key);
    insert into auth.users values ('${OPERATOR}'), ('${CUSTOMER}'), ('${B2}'), ('${PENDING}');
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    grant execute on function auth.uid() to authenticated, anon;
    create table user_profiles (id uuid primary key, role text, status text, customer_account_id text);
    insert into user_profiles values ('${OPERATOR}', 'operator', 'approved', null), ('${CUSTOMER}', 'customer', 'approved', 'ACCT-A'),
      ('${B2}', 'customer', 'approved', 'ACCT-B2'), ('${PENDING}', 'customer', 'pending', null);
    create function current_role_name() returns text language sql stable security definer set search_path = public as $$
      select case when status = 'approved' then role else 'pending' end from user_profiles where id = auth.uid() $$;
    grant execute on function current_role_name() to authenticated;
  `);
  await db.exec(migration);
});

test("customer, Block 2 customer and operator can send; the database stamps who, role and account", async () => {
  await send(CUSTOMER, "customer says hi", { page: "vineyard", vintage: 2027 }, { keep: true });
  await send(B2, "b2 says hi", { page: "winery" }, { keep: true });
  await send(OPERATOR, "operator says hi", { page: "chat" }, { keep: true });
  const rows = (await db.query("select user_id, role, customer_account_id, page, vintage, digested_at from public.user_feedback order by id")).rows;
  assert.deepEqual(rows.map((r) => [r.user_id, r.role, r.customer_account_id, r.page, r.vintage, r.digested_at]),
    [[CUSTOMER, "customer", "ACCT-A", "vineyard", 2027, null], [B2, "customer", "ACCT-B2", "winery", null, null], [OPERATOR, "operator", null, "chat", null, null]]);
});

test("nobody can claim another user, role, account, time or digest state: those columns are not granted", async () => {
  for (const extra of [{ user_id: OPERATOR }, { role: "operator" }, { customer_account_id: "ACCT-X" }, { created_at: "2020-01-01" }, { digested_at: "2026-01-01" }])
    await assert.rejects(send(CUSTOMER, "x", extra), /permission denied/, JSON.stringify(extra));
});

test("a user reads only their own rows; operators read all", async () => {
  assert.deepEqual((await as(CUSTOMER, "select message from public.user_feedback")).map((r) => r.message), ["customer says hi"]);
  assert.deepEqual((await as(B2, "select message from public.user_feedback")).map((r) => r.message), ["b2 says hi"]);
  assert.equal((await as(OPERATOR, "select count(*)::int n from public.user_feedback"))[0].n, 3);
});

test("no update or delete through the API, for anyone", async () => {
  for (const uid of [CUSTOMER, OPERATOR]) {
    await assert.rejects(as(uid, "update public.user_feedback set message = 'x'"), /permission denied/);
    await assert.rejects(as(uid, "update public.user_feedback set digested_at = now()"), /permission denied/);
    await assert.rejects(as(uid, "delete from public.user_feedback"), /permission denied/);
  }
});

test("anon can neither insert nor read; pending accounts cannot insert", async () => {
  await assert.rejects(as("", "insert into public.user_feedback (message) values ('x')", [], { role: "anon" }), /permission denied/);
  await assert.rejects(as("", "select * from public.user_feedback", [], { role: "anon" }), /permission denied/);
  await assert.rejects(send(PENDING, "x"), /row-level security/);
});

test("empty, oversize and free-text page values are refused; 2,000 characters is fine", async () => {
  await assert.rejects(send(CUSTOMER, "   "), /check constraint/);
  await assert.rejects(send(CUSTOMER, "x".repeat(2001)), /check constraint/);
  await assert.rejects(send(CUSTOMER, "x", { page: "<script>" }), /check constraint/);
  await send(CUSTOMER, "x".repeat(2000));
});

test("rate limit: the 6th message within an hour is refused, allowed again an hour later", async () => {
  for (let i = 0; i < 4; i++) await send(B2, `m${i}`, {}, { keep: true }); // B2 already has one from the first test
  await assert.rejects(send(B2, "m5"), /feedback rate limit/);
  await db.query("update public.user_feedback set created_at = now() - interval '61 minutes' where user_id = $1", [B2]);
  await send(B2, "later");
});

test("the trigger function is not executable by PUBLIC, anon or authenticated", async () => {
  const acl = (await db.query("select coalesce(proacl::text, '') a from pg_proc where proname = 'user_feedback_stamp'")).rows[0].a;
  assert.doesNotMatch(acl, /(^|[{,])(anon|authenticated)?=X/);
});

test("rollback file removes the table and the function", async () => {
  const r = new PGlite();
  await r.exec(`create role anon nologin; create role authenticated nologin; create schema auth; create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$; create table user_profiles (id uuid primary key, customer_account_id text);
    create function current_role_name() returns text language sql as $$ select 'customer' $$;`);
  await r.exec(migration);
  // PGlite has no pg_cron or system_health: run only the table and function drops.
  await r.exec(rollback.split("\n").filter((l) => /^drop (table|function)/.test(l)).join("\n"));
  assert.equal((await r.query("select count(*)::int n from pg_class where relname = 'user_feedback'")).rows[0].n, 0);
  assert.equal((await r.query("select count(*)::int n from pg_proc where proname = 'user_feedback_stamp'")).rows[0].n, 0);
});
