// Offline test for supabase/migrations/20261130120000_vintage_production_notes.sql on
// PGlite: exactly two owner-statement rows for 2025 with the exact text and no numbers;
// operators and customers read them; pending users and anon read nothing; no API role
// can insert, update or delete; rollback removes the table.
//
//   (cd scripts && npm install) && node --test tests/vintage-production-notes-sql.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const requireFromScripts = createRequire(new URL("../scripts/package.json", import.meta.url));
const { PGlite } = await import(pathToFileURL(requireFromScripts.resolve("@electric-sql/pglite")).href);
const migration = readFileSync(new URL("../supabase/migrations/20261130120000_vintage_production_notes.sql", import.meta.url), "utf8");
const rollback = readFileSync(new URL("../supabase/rollback/20261130120000_vintage_production_notes.sql", import.meta.url), "utf8");
const SENTENCE = "We did not produce a 2025 Estate Cabernet Sauvignon because of the Pickett Fire.";

const U = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const OP = U(1), CUST = U(2), PENDING = U(3);
async function fresh() {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    -- Supabase's default privileges: new public tables are granted to the API roles.
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    create schema auth; grant usage on schema auth to authenticated, anon;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    grant execute on function auth.uid() to authenticated, anon;
    create table user_profiles (id uuid primary key, role text not null);
    create function current_role_name() returns text language sql stable security definer set search_path to 'public' as $$
      select coalesce((select role from user_profiles where id = auth.uid()), 'pending') $$;
    grant execute on function current_role_name() to authenticated, anon;
    insert into user_profiles values ('${OP}', 'operator'), ('${CUST}', 'customer'), ('${PENDING}', 'pending');
  `);
  return db;
}
async function as(db, uid, sql, role = "authenticated") {
  await db.query("begin");
  try {
    await db.query("select set_config('test.uid', $1, true)", [uid ?? ""]);
    await db.query(`set local role ${role}`);
    const r = (await db.query(sql)).rows;
    await db.query("commit");
    return r;
  } catch (e) { await db.query("rollback"); throw e; }
}
let db;
before(async () => { db = await fresh(); await db.exec(migration); });

test("exactly two 2025 rows: Chardonnay made; Estate Cabernet Sauvignon not made (Pickett Fire), exact sentence, no numbers", async () => {
  const rows = (await db.query("select vintage, varietal, produced, reason, note, source from public.vintage_production_notes order by varietal")).rows;
  assert.deepEqual(rows, [
    { vintage: 2025, varietal: "Chardonnay", produced: true, reason: null, note: null, source: "owner statement 2026-11-24" },
    { vintage: 2025, varietal: "Estate Cabernet Sauvignon", produced: false, reason: "Pickett Fire", note: SENTENCE, source: "owner statement 2026-11-24" },
  ]);
  assert.deepEqual((await db.query("select column_name from information_schema.columns where table_name = 'vintage_production_notes' order by ordinal_position")).rows.map((r) => r.column_name),
    ["vintage", "varietal", "produced", "reason", "note", "source", "created_at"]);
});

test("operators and customers read both rows; a pending user reads none; anon has no privilege at all", async () => {
  assert.equal((await as(db, OP, "select count(*)::int n from public.vintage_production_notes"))[0].n, 2);
  assert.equal((await as(db, CUST, "select count(*)::int n from public.vintage_production_notes"))[0].n, 2);
  assert.equal((await as(db, PENDING, "select count(*)::int n from public.vintage_production_notes"))[0].n, 0);
  await assert.rejects(as(db, null, "select * from public.vintage_production_notes", "anon"), /permission denied/);
  const privs = (await db.query("select grantee, privilege_type from information_schema.role_table_grants where table_name = 'vintage_production_notes' and grantee in ('anon', 'authenticated') order by 1, 2")).rows;
  assert.deepEqual(privs, [{ grantee: "authenticated", privilege_type: "SELECT" }]);
  assert.equal((await db.query("select relrowsecurity r from pg_class where relname = 'vintage_production_notes'")).rows[0].r, true);
});

test("no API role can write: insert, update and delete are refused for customer, operator and anon", async () => {
  for (const [uid, role] of [[CUST, "authenticated"], [OP, "authenticated"], [null, "anon"]]) {
    await assert.rejects(as(db, uid, "insert into public.vintage_production_notes (vintage, varietal, produced, source) values (2025, 'Merlot', true, 'x')", role), /permission denied/, `${role} insert`);
    await assert.rejects(as(db, uid, "update public.vintage_production_notes set note = 'x'", role), /permission denied/, `${role} update`);
    await assert.rejects(as(db, uid, "delete from public.vintage_production_notes", role), /permission denied/, `${role} delete`);
  }
  assert.equal((await db.query("select count(*)::int n from public.vintage_production_notes")).rows[0].n, 2);
});

test("a not-made row must say why (reason and note required when produced is false)", async () => {
  await assert.rejects(db.query("insert into public.vintage_production_notes (vintage, varietal, produced, source) values (2024, 'X', false, 'test')"), /check/);
});

test("the migration adds no function (nothing to revoke from PUBLIC)", () => {
  assert.doesNotMatch(migration.replace(/--[^\n]*/g, ""), /create\s+(or\s+replace\s+)?function/i);
});

test("rollback removes the table, its policy and the rows", async () => {
  await db.exec(rollback);
  assert.equal((await db.query("select to_regclass('public.vintage_production_notes') t")).rows[0].t, null);
  assert.equal((await db.query("select count(*)::int n from pg_policies where policyname = 'vintage_production_notes_read'")).rows[0].n, 0);
  await db.exec(migration); // re-applies cleanly after a rollback
  assert.equal((await db.query("select count(*)::int n from public.vintage_production_notes")).rows[0].n, 2);
});
