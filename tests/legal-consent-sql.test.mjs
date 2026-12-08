// Offline test for supabase/migrations/20261127120100_legal_consent.sql on
// PGlite: documents readable by anyone; consent recorded only by the server and
// only for the current versions; no consent -> no role (no data); service
// accounts not gated; a new version shows the step again; the sign-up trigger;
// RLS; function grants; rollback. Then 20261128120000_legal_documents_no_anon.sql:
// anon holds no privilege on legal_documents (the sign-up form reads
// /legal/current.json), signed-in users still read it, and the server-side
// sign-up check still reads the real table.
//
//   (cd scripts && npm install) && node --test tests/legal-consent-sql.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const requireFromScripts = createRequire(new URL("../scripts/package.json", import.meta.url));
const { PGlite } = await import(pathToFileURL(requireFromScripts.resolve("@electric-sql/pglite")).href);
const migration = readFileSync(new URL("../supabase/migrations/20261127120100_legal_consent.sql", import.meta.url), "utf8");
const rollback = readFileSync(new URL("../supabase/rollback/20261127120100_legal_consent.sql", import.meta.url), "utf8");
const noAnon = readFileSync(new URL("../supabase/migrations/20261128120000_legal_documents_no_anon.sql", import.meta.url), "utf8");
const noAnonRollback = readFileSync(new URL("../supabase/rollback/20261128120000_legal_documents_no_anon.sql", import.meta.url), "utf8");

const U = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const HEALTH_OP = U(1), HEALTH_CUST = U(2), HEALTH_B2 = U(3), REAL_OP = U(4), REAL_CUST = U(5), GOOGLE = U(6), SVC = U(7);
const TERMS = { v: "2026-11-22", sha: "0fe3db2bdf3f2572bb7553b853a90a4bf06e89570d8a4869172530cabccd8d34" };
const PRIV = { v: "2026-11-22", sha: "798f092aeb9a5ec98e966085145c42c921342e7ccc9038630bb4308afd1f9195" };

async function fresh() {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin;
    grant usage on schema public to anon, authenticated;
    create schema auth; grant usage on schema auth to authenticated, anon;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz default now(), raw_user_meta_data jsonb, raw_app_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    grant execute on function auth.uid() to authenticated, anon;
    create table user_profiles (id uuid primary key, role text not null default 'customer', status text not null default 'approved', account_type text not null default 'human', customer_account_id text);
    create function current_role_name() returns text language sql stable security definer set search_path to 'public' as $$
      select case when p.status = 'approved' and u.email_confirmed_at is not null then p.role else 'pending' end
      from user_profiles p join auth.users u on u.id = p.id where p.id = auth.uid() $$;
    grant execute on function current_role_name() to authenticated;
    -- handle_new_user stand-in: profile from metadata (role/account_type for the fixture)
    create function handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
      begin insert into user_profiles (id, role, account_type) values (new.id, coalesce(new.raw_app_meta_data->>'role', 'customer'), coalesce(new.raw_app_meta_data->>'account_type', 'human')); return new; end $$;
    create trigger on_auth_user_created after insert on auth.users for each row execute function handle_new_user();
    insert into auth.users (id, email, raw_app_meta_data) values
      ('${HEALTH_OP}', 'health-operator@example.com', '{"role":"operator"}'),
      ('${HEALTH_CUST}', 'health-customer@example.com', '{}'),
      ('${HEALTH_B2}', 'health-customer-b2@example.com', '{}'),
      ('${REAL_OP}', 'owner@example.com', '{"role":"operator","provider":"email"}'),
      ('${REAL_CUST}', 'cust@example.com', '{"provider":"email"}'),
      ('${GOOGLE}', 'g@example.com', '{"provider":"google"}'),
      ('${SVC}', 'svc-agent@service.invalid', '{"role":"operator","account_type":"service"}');
  `);
  return db;
}
async function as(db, uid, sql, params = [], role = "authenticated") {
  await db.query("begin");
  try {
    await db.query("select set_config('test.uid', $1, true)", [uid]);
    await db.query(`set local role ${role}`);
    const r = (await db.query(sql, params)).rows;
    await db.query("commit");
    return r;
  } catch (e) { await db.query("rollback"); throw e; }
}
const role = async (db, uid) => (await as(db, uid, "select public.current_role_name() r"))[0].r;
let db;
before(async () => { db = await fresh(); await db.exec(migration); await db.exec(noAnon); });

test("seeded: only the three synthetic health accounts keep their role; real people need the acceptance step", async () => {
  assert.equal(await role(db, HEALTH_OP), "operator");
  assert.equal(await role(db, HEALTH_CUST), "customer");
  assert.equal(await role(db, HEALTH_B2), "customer");
  assert.equal(await role(db, REAL_OP), "pending");
  assert.equal(await role(db, REAL_CUST), "pending");
  assert.deepEqual((await db.query("select distinct method from public.user_consents")).rows.map((r) => r.method), ["test_seed"]);
  assert.equal((await db.query("select count(*)::int n from public.user_consents")).rows[0].n, 6);
});

test("service accounts (agent keys) are not gated", async () => {
  assert.equal(await role(db, SVC), "operator");
});

test("the acceptance step: only the current versions; the server stamps user, time and method; the role comes back", async () => {
  await assert.rejects(as(db, REAL_OP, "select public.record_consent('2020-01-01', $1)", [PRIV.v]), /not the current version/);
  const st = (await as(db, REAL_OP, "select public.consent_status() s"))[0].s;
  assert.equal(st.current, false); assert.deepEqual(st.documents.map((d) => [d.document, d.accepted]), [["privacy", false], ["terms", false]]);
  const r = (await as(db, REAL_OP, "select public.record_consent($1, $2) r", [TERMS.v, PRIV.v]))[0].r;
  assert.deepEqual([r.ok, r.method, r.current], [true, "reacceptance", true]);
  assert.equal(await role(db, REAL_OP), "operator");
  const rows = (await db.query("select document, version, sha256, method, user_id from public.user_consents where user_id = $1 order by document", [REAL_OP])).rows;
  assert.deepEqual(rows.map((x) => [x.document, x.version, x.sha256, x.method]), [["privacy", PRIV.v, PRIV.sha, "reacceptance"], ["terms", TERMS.v, TERMS.sha, "reacceptance"]]);
  const g = (await as(db, GOOGLE, "select public.record_consent($1, $2) r", [TERMS.v, PRIV.v]))[0].r;
  assert.equal(g.method, "google_gate");
});

test("RLS: own rows only, operators all; no direct insert, update or delete; anon reads nothing", async () => {
  assert.equal((await as(db, GOOGLE, "select count(*)::int n from public.user_consents"))[0].n, 2);
  assert.equal((await as(db, REAL_OP, "select count(*)::int n from public.user_consents"))[0].n, 10);
  await assert.rejects(as(db, REAL_CUST, "insert into public.user_consents (user_id, document, version, sha256, method) values ($1, 'terms', $2, $3, 'signup')", [REAL_CUST, TERMS.v, TERMS.sha]), /permission denied/);
  await assert.rejects(as(db, REAL_OP, "update public.user_consents set method = 'signup'"), /permission denied/);
  await assert.rejects(as(db, REAL_OP, "delete from public.user_consents"), /permission denied/);
  await assert.rejects(as(db, REAL_OP, "insert into public.legal_documents values ('terms','2027-01-01',$1,now(),false)", [TERMS.sha]), /permission denied/);
  await assert.rejects(as(db, "", "select count(*)::int n from public.legal_documents", [], "anon"), /permission denied/);
  assert.equal((await as(db, REAL_CUST, "select count(*)::int n from public.legal_documents where is_current"))[0].n, 2);
  assert.equal((await db.query("select count(*)::int n from information_schema.role_table_grants where grantee = 'anon'")).rows[0].n, 0);
  assert.deepEqual((await db.query("select roles::text r from pg_policies where policyname = 'legal_documents_read'")).rows.map((x) => x.r), ["{authenticated}"]);
  await assert.rejects(as(db, "", "select * from public.user_consents", [], "anon"), /permission denied/);
  await assert.rejects(as(db, "", "select public.record_consent('a','b')", [], "anon"), /permission denied/);
  await assert.rejects(as(db, "", "select public.consent_status()", [], "anon"), /permission denied/);
});

test("every new function: no PUBLIC or anon execute; internal ones not callable by authenticated", async () => {
  const acl = Object.fromEntries((await db.query("select proname, coalesce(proacl::text,'') a from pg_proc where proname in ('consent_is_current','consent_refresh_user','consent_refresh_all','consent_profile_init','record_consent','consent_status','record_signup_consent')")).rows.map((r) => [r.proname, r.a]));
  for (const [f, a] of Object.entries(acl)) assert.doesNotMatch(a, /(^|[{,])(anon)?=X/, f);
  for (const f of ["consent_is_current", "consent_refresh_user", "consent_refresh_all", "consent_profile_init", "record_signup_consent"]) assert.doesNotMatch(acl[f], /authenticated=X/, f);
  assert.match(acl.record_consent, /authenticated=X/); assert.match(acl.consent_status, /authenticated=X/);
});

test("sign-up: the ticked box's versions and hashes are recorded with server time; anything else records nothing", async () => {
  const ok = U(20), bad = U(21), none = U(22);
  await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'a@x', $2), ($3, 'b@x', $4), ($5, 'c@x', '{}')`,
    [ok, { consent_terms_version: TERMS.v, consent_terms_sha256: TERMS.sha, consent_privacy_version: PRIV.v, consent_privacy_sha256: PRIV.sha },
     bad, { consent_terms_version: TERMS.v, consent_terms_sha256: "0".repeat(64), consent_privacy_version: PRIV.v, consent_privacy_sha256: PRIV.sha }, none]);
  const n = async (u) => (await db.query("select count(*)::int n from public.user_consents where user_id = $1 and method = 'signup'", [u])).rows[0].n;
  assert.deepEqual([await n(ok), await n(bad), await n(none)], [2, 0, 0]);
  assert.equal(await role(db, ok), "customer");
  assert.equal(await role(db, bad), "pending");
  assert.equal(await role(db, none), "pending");
});

test("sign-up check reads the real table even when the inserting role has no privilege on it", async () => {
  // In production auth.users is written by supabase_auth_admin, which holds nothing on legal_documents.
  const u = U(23), w = U(24);
  await db.exec(`create role auth_writer nologin; grant usage on schema auth to auth_writer; grant insert on auth.users to auth_writer;`);
  for (const [id, sha] of [[u, PRIV.sha], [w, "f".repeat(64)]]) {
    await db.query("begin"); await db.query("set local role auth_writer");
    await db.query("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)", [id, `${id}@x`, { consent_terms_version: TERMS.v, consent_terms_sha256: TERMS.sha, consent_privacy_version: PRIV.v, consent_privacy_sha256: sha }]);
    await db.query("commit");
  }
  const n = async (x) => (await db.query("select count(*)::int n from public.user_consents where user_id = $1 and method = 'signup'", [x])).rows[0].n;
  assert.deepEqual([await n(u), await n(w)], [2, 0]);
  assert.equal(await role(db, u), "customer");
});

test("a new document version shows the step again for every human account (Terms section 12)", async () => {
  await db.exec(`update public.legal_documents set is_current = false where document = 'terms';
    insert into public.legal_documents values ('terms', '2027-01-15', '${"a".repeat(64)}', now(), true);`);
  assert.equal(await role(db, REAL_OP), "pending");
  assert.equal(await role(db, HEALTH_OP), "pending"); // the test accounts need a new seed with a new version
  assert.equal(await role(db, SVC), "operator");
  const r = (await as(db, REAL_OP, "select public.record_consent('2027-01-15', $1) r", [PRIV.v]))[0].r;
  assert.deepEqual([r.method, r.current], ["reacceptance", true]);
  assert.equal(await role(db, REAL_OP), "operator");
});

test("rollback of 20261128120000: anon reads the documents again, policy for anon and authenticated", async () => {
  const r = await fresh(); await r.exec(migration); await r.exec(noAnon); await r.exec(noAnonRollback);
  assert.equal((await as(r, "", "select count(*)::int n from public.legal_documents", [], "anon"))[0].n, 2);
  assert.deepEqual((await r.query("select roles::text x from pg_policies where policyname = 'legal_documents_read'")).rows.map((x) => x.x), ["{anon,authenticated}"]);
});

test("rollback restores current_role_name() without consent and removes everything", async () => {
  const r = await fresh(); await r.exec(migration); await r.exec(rollback);
  assert.equal(await role(r, REAL_OP), "operator");
  for (const t of ["legal_documents", "user_consents"]) assert.equal((await r.query("select count(*)::int n from pg_class where relname = $1", [t])).rows[0].n, 0, t);
  assert.equal((await r.query("select count(*)::int n from information_schema.columns where table_name='user_profiles' and column_name='consent_current'")).rows[0].n, 0);
});
