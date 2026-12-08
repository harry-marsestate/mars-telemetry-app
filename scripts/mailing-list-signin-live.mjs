#!/usr/bin/env node
// Live checks of the DEPLOYED mailing-list-signin and offset-sync functions
// (docs/SECURITY.md, "Mailing-list sign-in"), with throwaway accounts that are
// deleted at the end (scripts/mailing-list-test-users.mjs).
//
//   node scripts/mailing-list-signin-live.mjs
//
// No email is sent: anonymous calls run while the server switch is off, and
// the member paths use test mode (secret key + x-mailing-list-test: no-send),
// which does everything except the email. Codes come from generate_link.
// Prints outcomes, statuses and counts only.
import { addAccount, addMember, cleanup, codeFor, emailFor, env, origin, secretKey, sql, userByEmail } from "./mailing-list-test-users.mjs";

const GENERIC = "If that email is on our mailing list, a code is on its way. Just joined? It can take a few minutes. Not on the list? Join at marsestates.com, or create an account below.";
const FN = `${origin}/functions/v1/mailing-list-signin`;
const results = [];
const check = (name, ok, detail = "") => { results.push({ ok: !!ok }); console.log(`${ok ? "pass" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`); };

async function call(email, { test = false } = {}) {
  const headers = { "Content-Type": "application/json", apikey: test ? SECRET : env.SUPABASE_ANON_KEY };
  if (test) headers["x-mailing-list-test"] = "no-send";
  const t = Date.now();
  const r = await fetch(FN, { method: "POST", headers, body: JSON.stringify({ email }) });
  return { status: r.status, body: await r.json().catch(() => ({})), ms: Date.now() - t };
}
async function verify(email, token) {
  const r = await fetch(`${origin}/auth/v1/verify`, { method: "POST", headers: { apikey: env.SUPABASE_ANON_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ type: "email", email, token }) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, access: j.access_token };
}
async function roleWith(access) {
  const r = await fetch(`${origin}/rest/v1/rpc/current_role_name`, { method: "POST", headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${access}`, "Content-Type": "application/json" }, body: "{}" });
  return r.json();
}
let SECRET;
const attempts = async () => (await sql("select count(*)::int n from public.mailing_list_signin_attempts"))[0].n;

try {
  SECRET = await secretKey();
  // Server switch off (the default): anonymous callers get the generic reply and nothing happens.
  const member = await addMember("live-new", "Live", "Member");
  const before = await attempts();
  const a = await call(member);
  check("switch off: anonymous call -> 200 generic, no outcome field", a.status === 200 && a.body.message === GENERIC && !("outcome" in a.body), `HTTP ${a.status}`);
  check("switch off: no account created, no throttle row", !(await userByEmail(member)) && (await attempts()) === before);
  check("responses take at least ~1.2s (no timing signal)", a.ms >= 1150, `${a.ms}ms`);
  const hdr = await fetch(FN, { method: "POST", headers: { "Content-Type": "application/json", apikey: env.SUPABASE_ANON_KEY, "x-mailing-list-test": "no-send" }, body: JSON.stringify({ email: member }) }).then((r) => r.json());
  check("test header without the secret key is ignored", hdr.message === GENERIC && !("outcome" in hdr) && !(await userByEmail(member)));
  const bad = await call("not-an-email");
  check("invalid email -> 400", bad.status === 400);

  // Non-member, new member, existing account, blocked account (test mode).
  const nm = await call(emailFor("live-stranger"), { test: true });
  check("non-member: generic reply, outcome not_member", nm.status === 200 && nm.body.message === GENERIC && nm.body.outcome === "not_member", nm.body.outcome);
  check("non-member: no account created", !(await userByEmail(emailFor("live-stranger"))));

  const n1 = await call(member, { test: true });
  const created = await userByEmail(member);
  check("new member: account created unconfirmed, no password, with the list's names", n1.body.outcome === "created_test_no_send" && created && !created.confirmed && created.first_name === "Live" && created.last_name === "Member" && created.role === "customer" && !created.has_password, n1.body.outcome);
  const n2 = await call(member, { test: true });
  check("60-second cooldown -> 429 with retry_after", n2.status === 429 && n2.body.retry_after > 0 && n2.body.retry_after <= 60, `HTTP ${n2.status} ${n2.body.retry_after}`);
  const pre = await verify(member, "000000");
  check("wrong code rejected", pre.status >= 400 && !pre.access, `HTTP ${pre.status}`);
  const v = await verify(member, await codeFor(member));
  check("new member: verifyOtp type 'email' signs in", v.status === 200 && !!v.access, `HTTP ${v.status}`);
  check("new member: current_role_name() = customer after confirming", (await roleWith(v.access)) === "customer");

  const op = await addAccount("live-op", { role: "operator" });
  await sql("insert into public.mailing_list_members (email, first_name, last_name, offset_customer_id) values ($1, 'Other', 'Names', $2)", [op.email, `mltest-x-${op.id}`]);
  const opBefore = await userByEmail(op.email);
  const e1 = await call(op.email, { test: true });
  const opAfter = await userByEmail(op.email);
  check("existing account: outcome existing_test_no_send", e1.body.outcome === "existing_test_no_send", e1.body.outcome);
  check("existing account: role/status/names unchanged, password kept", JSON.stringify(opBefore) === JSON.stringify(opAfter));
  const ov = await verify(op.email, await codeFor(op.email));
  check("existing operator: code sign-in keeps role operator", ov.status === 200 && (await roleWith(ov.access)) === "operator");
  check("existing account: still exactly one auth user", (await sql("select count(*)::int n from auth.users where lower(email) = $1", [op.email]))[0].n === 1);

  const bl = await addAccount("live-blocked", { blocked: true });
  await sql("insert into public.mailing_list_members (email, offset_customer_id) values ($1, $2)", [bl.email, `mltest-x-${bl.id}`]);
  const b1 = await call(bl.email, { test: true });
  check("blocked account: generic reply, no code (outcome no_code_for_account)", b1.body.message === GENERIC && b1.body.outcome === "no_code_for_account", b1.body.outcome);
  const bv = await verify(bl.email, await codeFor(bl.email));
  check("blocked account: even a valid code gives current_role_name() = pending", bv.status === 200 && (await roleWith(bv.access)) === "pending");

  // Pre-registered by someone else: unconfirmed with a password -> password cleared.
  const sq = emailFor("live-squat");
  await sql("insert into public.mailing_list_members (email, offset_customer_id) values ($1, $2)", [sq, `mltest-x-squat-${Date.now()}`]);
  const signup = await fetch(`${origin}/auth/v1/admin/users`, { method: "POST", headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify({ email: sq, password: "Squatter-Pass-1!", email_confirm: false }) }).then((r) => r.json());
  await call(sq, { test: true });
  const sqU = await userByEmail(sq);
  check("unconfirmed account with a stranger's password: password removed before the code", sqU.id === signup.id && !sqU.has_password && !sqU.confirmed);

  // Throttle per IP is exercised offline (tests/mailing-list-signin-sql.test.mjs); the
  // function sees the platform's client IP, which a caller cannot choose.

  // offset-sync, invoked once by hand (the cron job runs it every 10 minutes).
  const s = await fetch(`${origin}/functions/v1/offset-sync`, { method: "POST", headers: { apikey: SECRET, "Content-Type": "application/json" }, body: "{}" });
  const sj = await s.json().catch(() => ({}));
  check("offset-sync: HTTP 200, counts only in the reply", s.status === 200 && sj.ok === true && Object.keys(sj).every((k) => ["ok", "pages", "fetched", "eligible", "inserted", "updated", "skipped"].includes(k)), `HTTP ${s.status} pages=${sj.pages} fetched=${sj.fetched} eligible=${sj.eligible} inserted=${sj.inserted} updated=${sj.updated} skipped=${sj.skipped}`);
  const st = (await sql("select last_status, cursor_at is not null has_cursor from public.mailing_list_sync_state"))[0];
  check("sync state: ok, cursor set", st.last_status === "ok" && st.has_cursor, st.last_status);
  const unauth = await fetch(`${origin}/functions/v1/offset-sync`, { method: "POST", headers: { apikey: env.SUPABASE_ANON_KEY, "Content-Type": "application/json" }, body: "{}" });
  check("offset-sync refuses a non-secret key", unauth.status === 401, `HTTP ${unauth.status}`);

  // RLS/grants live: anon and a signed-in user get nothing.
  for (const t of ["mailing_list_members", "mailing_list_sync_state", "mailing_list_signin_attempts"]) {
    const an = await fetch(`${origin}/rest/v1/${t}?select=*&limit=1`, { headers: { apikey: env.SUPABASE_ANON_KEY } });
    const au = await fetch(`${origin}/rest/v1/${t}?select=*&limit=1`, { headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${v.access}` } });
    const anb = await an.text(), aub = await au.text();
    check(`${t}: anon and authenticated refused`, an.status >= 400 && au.status >= 400 && !anb.includes("@") && !aub.includes("@"), `anon ${an.status}, authenticated ${au.status}`);
  }
  const rpcAnon = await fetch(`${origin}/rest/v1/rpc/mailing_list_signin_lookup`, { method: "POST", headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${v.access}`, "Content-Type": "application/json" }, body: JSON.stringify({ p_email: member }) });
  check("lookup function refused to a signed-in user", rpcAnon.status >= 400, `HTTP ${rpcAnon.status}`);
} catch (err) {
  check("unexpected error", false, err.message);
} finally {
  await sql("delete from public.mailing_list_members where offset_customer_id like 'mltest-x-%'").catch(() => {});
  await cleanup();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exitCode = failed ? 1 : 0;
}
