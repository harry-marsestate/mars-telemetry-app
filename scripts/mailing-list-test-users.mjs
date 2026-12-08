// Throwaway accounts for the mailing-list sign-in checks
// (docs/SECURITY.md, "Mailing-list sign-in"). Each run makes its own
// +mltest-<run>-<kind> addresses on the synthetic users' domain, gets codes
// from the Admin API's generate_link (nothing is emailed), and deletes every
// account, mailing-list row and throttle row it made in cleanup(). Prints
// kinds and short ids only; never a code, token or key.
import { readFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import pg from "pg";

export const env = Object.fromEntries(
  readFileSync(new URL("../.env", import.meta.url), "utf8").split("\n")
    .filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")]),
);
export const origin = new URL(env.SUPABASE_URL).origin;
const RUN = randomBytes(3).toString("hex");
export const emailFor = (kind) => `mltest-${RUN}-${kind}@example.com`;
const sha = (s) => createHash("sha256").update(s).digest("hex");

const made = { users: new Set(), emails: new Set() };
let db;
export async function sql(text, params = []) {
  if (!db) { db = new pg.Client({ connectionString: env.DATABASE_URL }); await db.connect(); }
  return (await db.query(text, params)).rows;
}

// The Edge Functions' secret key (sb_secret_, from Vault, as pg_cron uses it):
// .env's service key is a legacy JWT, which withSupabase's "secret:*" refuses.
// Kept in memory only.
export async function secretKey() {
  const [r] = await sql("select decrypted_secret v from vault.decrypted_secrets where name = 'edge_functions_secret_key'");
  if (!r?.v?.startsWith("sb_secret_")) throw new Error("edge_functions_secret_key missing or not an sb_secret_ key");
  return r.v;
}

export async function admin(path, method = "GET", body) {
  const r = await fetch(`${origin}/auth/v1/admin/${path}`, {
    method,
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`admin ${method} ${path.split("/")[0]}: HTTP ${r.status}`);
  return j;
}

// A mailing-list row (not from OFFSET: offset_customer_id 'mltest-...').
// email defaults to this run's +mltest address; cleanup() removes the row by
// its offset_customer_id either way.
export async function addMember(kind, first = "Test", last = `Member${kind}`, email = emailFor(kind)) {
  email = email.trim().toLowerCase();
  made.emails.add(email);
  await sql(`insert into public.mailing_list_members (email, first_name, last_name, offset_customer_id, opted_in, signed_up_at)
             values ($1, $2, $3, $4, true, now())`, [email, first, last, `mltest-${RUN}-${kind}`]);
  return email;
}

// An existing Telemetry account (confirmed, password, names), optionally blocked.
export async function addAccount(kind, { blocked = false, role = "customer" } = {}) {
  const email = emailFor(kind);
  made.emails.add(email);
  const u = await admin("users", "POST", { email, password: randomBytes(18).toString("base64url") + "aA1!", email_confirm: true, user_metadata: { first_name: "Existing", last_name: `Account${kind}` } });
  made.users.add(u.id);
  if (blocked) await sql("update public.user_profiles set status = 'rejected' where id = $1", [u.id]);
  if (role !== "customer") await sql("update public.user_profiles set role = $2 where id = $1", [u.id, role]);
  return { email, id: u.id };
}

export async function userByEmail(email) {
  const rows = await sql("select u.id, u.email_confirmed_at is not null confirmed, coalesce(u.encrypted_password,'') <> '' has_password, p.role, p.status, p.first_name, p.last_name, p.password_prompt from auth.users u left join public.user_profiles p on p.id = u.id where lower(u.email) = $1", [email]);
  if (rows[0]) made.users.add(rows[0].id);
  return rows[0] ?? null;
}

// What mailing-list-signin does for a new member (used before it is deployed).
export async function createLikeFunction(email, first, last) {
  const u = await admin("users", "POST", { email, email_confirm: false, user_metadata: { first_name: first, last_name: last } });
  made.users.add(u.id);
  await sql("select public.mailing_list_clear_unconfirmed_password($1)", [u.id]);
  return u.id;
}

// The 6-digit code GoTrue would have emailed, without emailing.
export async function codeFor(email) {
  const j = await admin("generate_link", "POST", { type: "magiclink", email });
  const otp = j.email_otp ?? j.properties?.email_otp;
  if (!otp) throw new Error("generate_link returned no email_otp");
  return otp;
}

export async function cleanup() {
  for (const id of made.users) await admin(`users/${id}`, "DELETE").catch((e) => console.log(`cleanup: ${e.message}`));
  for (const email of made.emails) {
    const u = await userByEmail(email).catch(() => null);
    if (u) await admin(`users/${u.id}`, "DELETE").catch(() => {});
  }
  if (made.emails.size) {
    await sql("delete from public.mailing_list_members where offset_customer_id like $1", [`mltest-${RUN}-%`]);
    await sql("delete from public.mailing_list_signin_attempts where email_hash = any($1)", [[...made.emails].map(sha)]);
  }
  const left = await sql("select count(*)::int n from auth.users where email like $1", [`mltest-${RUN}-%`]);
  const rows = await sql("select count(*)::int n from public.mailing_list_members where offset_customer_id like $1", [`mltest-${RUN}-%`]);
  console.log(`cleanup: ${made.users.size} throwaway account(s) deleted; left: ${left[0].n} accounts, ${rows[0].n} list rows`);
  if (db) await db.end();
}
