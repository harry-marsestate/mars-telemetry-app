// Verifies on the live database, as the synthetic health accounts, the RLS of
// 20261127120000_winery_customer_read.sql and 20261127120100_legal_consent.sql
// (with 20261128120000_legal_documents_no_anon.sql: anon reads nothing).
// Everything runs in ONE transaction that is always rolled back: nothing is
// written. Read the result lines; exit 1 if any check fails.
//
//   node scripts/verify-winery-consent-rls.mjs
// Needs DATABASE_URL (.env). Uses only health-{operator,customer,customer-b2}.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(new URL("./package.json", import.meta.url));
const pg = require("pg");
const env = Object.fromEntries(readFileSync(new URL("../.env", import.meta.url), "utf8").split("\n").filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")]));
const db = new pg.Client({ connectionString: env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "pass" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`); };
let sp = 0;
// Run sql as a user (or anon) inside a savepoint; returns rows or the error message.
async function as(uid, sql, params = [], role = "authenticated") {
  const name = `s${++sp}`;
  await db.query(`savepoint ${name}`);
  try {
    await db.query(`set local role ${role}`);
    await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(uid ? { sub: uid, role } : { role })]);
    const r = await db.query(sql, params);
    await db.query(`rollback to savepoint ${name}`); await db.query("reset role");
    return { rows: r.rows };
  } catch (e) { await db.query(`rollback to savepoint ${name}`); await db.query("reset role"); return { error: e.message }; }
}

await db.connect();
try {
  await db.query("begin");
  const ids = Object.fromEntries((await db.query("select split_part(split_part(email,'+health-',2),'@',1) who, id from auth.users where email in ('health-operator@example.com','health-customer@example.com','health-customer-b2@example.com')")).rows.map((r) => [r.who, r.id]));
  const blocks = async (who, t) => (await as(ids[who], `select coalesce(block_id,'-') b, count(*)::int n from public.${t} group by 1 order by 1`)).rows?.map((r) => `${r.b}:${r.n}`).join(" ") ?? "error";
  // ── A. Winery ──
  const op = { v: await blocks("operator", "vessels"), h: await blocks("operator", "harvest_receipts_current") };
  const all = { v: await blocks("customer", "vessels"), h: await blocks("customer", "harvest_receipts_current") };
  const b2 = { v: await blocks("customer-b2", "vessels"), h: await blocks("customer-b2", "harvest_receipts_current") };
  check("winery: all-blocks customer reads what the operator reads (vessels, harvest receipts)", all.v === op.v && all.h === op.h, `operator ${JSON.stringify(op)} customer ${JSON.stringify(all)}`);
  check("winery: Block 2 account reads only Block 2 and unassigned rows", !/(^|\s)B[13]:/.test(b2.v + " " + b2.h) && b2.v !== "", JSON.stringify(b2));
  for (const sql of ["insert into public.vessels (vessel_id, code) values ('x','x')", "update public.vessels set code = code", "delete from public.vessels", "insert into public.harvest_receipts (innovint_receipt_id) values ('x')", "update public.harvest_receipts set lot_code = lot_code", "delete from public.harvest_receipts"]) {
    const r = await as(ids.customer, sql);
    check(`winery: customer cannot write: ${sql.split(" ").slice(0, 3).join(" ")}`, !!r.error && /permission denied|row-level/.test(r.error), r.error ?? "succeeded");
  }
  for (const t of ["vessels", "harvest_receipts_current", "harvest_receipts"]) {
    const r = await as(null, `select count(*) from public.${t}`, [], "anon");
    check(`winery: anon reads nothing from ${t}`, !!r.error, r.error ?? JSON.stringify(r.rows));
  }
  // ── D. Consent ──
  const docs = await as(null, "select document, version, is_current from public.legal_documents order by 1", [], "anon");
  check("consent: anon reads nothing from legal_documents (the sign-up form reads /legal/current.json)", !!docs.error, docs.error ?? JSON.stringify(docs.rows));
  const docsCust = await as(ids.customer, "select document, version, sha256 from public.legal_documents where is_current order by 1");
  const file = JSON.parse(readFileSync(new URL("../web/legal/current.json", import.meta.url), "utf8")).sort((a, b) => a.document.localeCompare(b.document));
  check("consent: a signed-in user reads the 2 current documents, equal to web/legal/current.json", JSON.stringify(docsCust.rows) === JSON.stringify(file), JSON.stringify(docsCust.rows ?? docsCust.error));
  const anonC = await as(null, "select count(*) from public.user_consents", [], "anon");
  check("consent: anon reads no user_consents", !!anonC.error, anonC.error ?? "readable");
  const anonR = await as(null, "select public.record_consent('2026-11-22','2026-11-22')", [], "anon");
  check("consent: anon cannot call record_consent", !!anonR.error, anonR.error ?? "callable");
  const own = await as(ids.customer, "select count(*)::int n, count(*) filter (where user_id <> $1)::int others from public.user_consents", [ids.customer]);
  check("consent: a customer reads only their own consent rows", own.rows?.[0].others === 0 && own.rows?.[0].n >= 2, JSON.stringify(own.rows ?? own.error));
  const opAll = await as(ids.operator, "select count(distinct user_id)::int n from public.user_consents");
  check("consent: the operator reads every account's rows", opAll.rows?.[0].n >= 3, JSON.stringify(opAll.rows ?? opAll.error));
  for (const sql of ["insert into public.user_consents (user_id, document, version, sha256, method) select $1, document, version, sha256, 'signup' from public.legal_documents where is_current", "update public.user_consents set method = 'signup'", "delete from public.user_consents", "insert into public.legal_documents values ('terms','2030-01-01',repeat('a',64),now(),false)"]) {
    const r = await as(ids.customer, sql, sql.includes("$1") ? [ids.customer] : []);
    check(`consent: no direct client write: ${sql.split(" ").slice(0, 3).join(" ")}`, !!r.error, r.error ?? "succeeded");
  }
  const wrong = await as(ids.customer, "select public.record_consent('2020-01-01','2020-01-01')");
  check("consent: record_consent refuses a version that is not current", /not the current version/.test(wrong.error || ""), wrong.error ?? "accepted");
  for (const who of ["operator", "customer", "customer-b2"]) {
    const r = await as(ids[who], "select public.current_role_name() r, (public.consent_status())->>'current' c");
    check(`consent: seeded test account ${who} keeps its role`, r.rows?.[0].c === "true" && r.rows?.[0].r !== "pending", JSON.stringify(r.rows ?? r.error));
  }
  // Without consent: the same account, its consent rows hidden for this check only (rolled back).
  await db.query("savepoint nc");
  await db.query("update public.user_profiles set consent_current = false where id = $1", [ids["customer-b2"]]);
  const nc = await as(ids["customer-b2"], "select public.current_role_name() r, (select count(*) from public.vessels)::int v");
  check("consent: an account without current consent has no role and reads no data", nc.rows?.[0].r === "pending" && nc.rows?.[0].v === 0, JSON.stringify(nc.rows ?? nc.error));
  await db.query("rollback to savepoint nc");
} finally {
  await db.query("rollback").catch(() => {});
  await db.end();
}
const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed}/${results.length} checks passed (all in a rolled-back transaction)`);
process.exit(failed ? 1 : 0);
