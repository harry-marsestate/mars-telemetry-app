// mailing-list-signin's request flow and offset-sync's OFFSET mapping, against
// fakes (no network, no database). The SQL is tested in
// mailing-list-signin-sql.test.mjs.
//   npx deno test --no-lock --allow-read=supabase tests/mailing-list-signin.test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { createHandler, GENERIC_MESSAGE, sha256Hex, TEST_HEADER } from "../supabase/functions/mailing-list-signin/handler.ts";
import { OFFSET_REPORTING_BASE, PAGE_SIZE, pageRecords, syncMembers, toMemberRow } from "../supabase/functions/_shared/offset.ts";

const migration = await Deno.readTextFile(new URL("../supabase/migrations/20261031120000_mailing_list_signin.sql", import.meta.url));
const SIGNATURES: Record<string, string[]> = {};
for (const m of migration.matchAll(/create function public\.(\w+)\(([^)]*)\)/g)) {
  SIGNATURES[m[1]] = m[2].split(",").map((a) => a.trim().split(/\s+/)[0]).filter(Boolean);
}

type Lookup = Record<string, unknown>;
function harness(opts: { lookup?: Lookup; lookupAfterSync?: Lookup; throttle?: unknown; enabled?: boolean; secret?: boolean; apiKey?: string; offsetPages?: unknown[] } = {}) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const created: unknown[] = [];
  const sent: string[] = [];
  const fetched: string[] = [];
  let synced = false;
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    calls.push({ fn, args });
    assertEquals(Object.keys(args).sort(), [...SIGNATURES[fn]].sort(), `${fn} argument names match the SQL`);
    switch (fn) {
      case "mailing_list_signin_throttle": return { data: opts.throttle ?? { ok: true }, error: null };
      case "mailing_list_signin_lookup": return { data: synced && opts.lookupAfterSync ? opts.lookupAfterSync : (opts.lookup ?? { member: false }), error: null };
      case "mailing_list_claim_live_sync": return { data: true, error: null };
      case "mailing_list_sync_cursor": return { data: null, error: null };
      case "mailing_list_upsert": synced = true; return { data: { inserted: (args.p_rows as unknown[]).length, updated: 0, skipped: 0 }, error: null };
      default: return { data: true, error: null };
    }
  };
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    fetched.push(`${init?.method ?? "GET"} ${url}`);
    const page = opts.offsetPages?.shift() ?? {};
    return Response.json(page);
  }) as typeof fetch;
  const handler = createHandler({
    rpc,
    createUser: async (a) => { created.push(a); return { data: { user: { id: "new-user-id" } }, error: null }; },
    sendOtp: async (e) => { sent.push(e); return { ok: true, status: 200 }; },
    enabled: opts.enabled ?? true,
    offsetApiKey: opts.apiKey,
    secretCaller: opts.secret ?? false,
    sleep: async () => {},
  });
  const call = async (email: unknown, headers: Record<string, string> = {}) => {
    const r = await handler(new Request("http://x/", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9", ...headers }, body: JSON.stringify({ email }) }));
    return { status: r.status, body: await r.json() };
  };
  const restore = () => { globalThis.fetch = origFetch; };
  return { call, calls, created, sent, fetched, restore };
}

const MEMBER_NEW = { member: true, user_exists: false, first_name: "Ada", last_name: "Lovelace" };

Deno.test("a new member: account created with the list's names, unconfirmed, no password, then a code is sent", async () => {
  const h = harness({ lookup: MEMBER_NEW });
  const r = await h.call("  Ada@Example.COM ");
  assertEquals(r, { status: 200, body: { ok: true, message: GENERIC_MESSAGE } });
  assertEquals(h.created, [{ email: "ada@example.com", email_confirm: false, user_metadata: { first_name: "Ada", last_name: "Lovelace" } }]);
  assertEquals(h.sent, ["ada@example.com"]);
  assertEquals(h.calls.find((c) => c.fn === "mailing_list_signin_lookup")!.args.p_email, "ada@example.com");
  // The Admin API's generated password hash is removed, so the account reads "no password".
  assertEquals(h.calls.find((c) => c.fn === "mailing_list_clear_unconfirmed_password")?.args, { p_user_id: "new-user-id" });
  h.restore();
});

Deno.test("an existing account: no new user, no name or role write, just the code", async () => {
  const h = harness({ lookup: { member: true, user_exists: true, user_id: "u1", confirmed: true, has_password: true, blocked: false, service: false } });
  const r = await h.call("op@example.com");
  assertEquals(r.body.message, GENERIC_MESSAGE);
  assertEquals(h.created, []);
  assertEquals(h.sent, ["op@example.com"]);
  assert(!h.calls.some((c) => c.fn === "mailing_list_clear_unconfirmed_password"));
  h.restore();
});

Deno.test("an unconfirmed account with a password set by someone else: password cleared before the code goes out", async () => {
  const h = harness({ lookup: { member: true, user_exists: true, user_id: "u2", confirmed: false, has_password: true, blocked: false, service: false } });
  await h.call("squat@example.com");
  assertEquals(h.calls.find((c) => c.fn === "mailing_list_clear_unconfirmed_password")?.args, { p_user_id: "u2" });
  assertEquals(h.sent, ["squat@example.com"]);
  h.restore();
});

Deno.test("blocked and service accounts get no code, and the same response", async () => {
  for (const extra of [{ blocked: true, service: false }, { blocked: false, service: true }]) {
    const h = harness({ lookup: { member: true, user_exists: true, user_id: "u3", confirmed: true, has_password: true, ...extra } });
    const r = await h.call("x@example.com");
    assertEquals(r, { status: 200, body: { ok: true, message: GENERIC_MESSAGE } });
    assertEquals(h.sent, []);
    h.restore();
  }
});

Deno.test("a non-member gets the identical response and nothing is created or sent", async () => {
  const h = harness({ lookup: { member: false } });
  const r = await h.call("stranger@example.com");
  assertEquals(r, { status: 200, body: { ok: true, message: GENERIC_MESSAGE } });
  assertEquals([h.created, h.sent], [[], []]);
  h.restore();
});

Deno.test("throttled: 429 with retry_after, before any lookup (members and non-members alike)", async () => {
  const h = harness({ lookup: MEMBER_NEW, throttle: { ok: false, reason: "cooldown", retry_after: 42 } });
  const r = await h.call("ada@example.com");
  assertEquals(r, { status: 429, body: { ok: false, error: "throttled", retry_after: 42 } });
  assertEquals(h.calls.map((c) => c.fn), ["mailing_list_signin_throttle"]);
  const t = h.calls[0].args;
  assertEquals(t.p_email_hash, await sha256Hex("ada@example.com"));
  assertEquals(t.p_ip_hash, await sha256Hex("203.0.113.9"));
  h.restore();
});

Deno.test("flag off: generic response, no throttle row, no lookup, no email", async () => {
  const h = harness({ lookup: MEMBER_NEW, enabled: false });
  const r = await h.call("ada@example.com");
  assertEquals(r.body, { ok: true, message: GENERIC_MESSAGE });
  assertEquals([h.calls.length, h.sent.length, h.created.length], [0, 0, 0]);
  h.restore();
});

Deno.test("test mode needs the secret key; it runs everything but the email and reports the outcome", async () => {
  const anon = harness({ lookup: MEMBER_NEW, enabled: false });
  assertEquals((await anon.call("ada@example.com", { [TEST_HEADER]: "no-send" })).body.outcome, undefined);
  assertEquals(anon.sent.length, 0);
  anon.restore();
  const h = harness({ lookup: MEMBER_NEW, enabled: false, secret: true });
  const r = await h.call("ada@example.com", { [TEST_HEADER]: "no-send" });
  assertEquals(r.body.outcome, "created_test_no_send");
  assertEquals([h.created.length, h.sent.length], [1, 0]);
  h.restore();
});

Deno.test("invalid email: 400, nothing else", async () => {
  for (const e of ["", "nope", 42, null, "a@b", `${"x".repeat(250)}@example.com`]) {
    const h = harness();
    assertEquals((await h.call(e)).status, 400);
    assertEquals(h.calls.length, 0);
    h.restore();
  }
});

Deno.test("live fallback: a miss triggers one incremental OFFSET sync (GET only, documented host) and a second lookup", async () => {
  const rec = { id: "77", email: "New@Example.com", first_name: "New", last_name: "Member", agreed_to_mailing_list: "Yes", customer_type: "Mailing List", marketing_opt_in: "Yes", created: "2026-10-27 09:00:00", preauth_token: "SECRET", phone: "555" };
  const h = harness({ lookup: { member: false }, lookupAfterSync: MEMBER_NEW, apiKey: "k", offsetPages: [{ "77": rec }] });
  await h.call("new@example.com");
  assertEquals(h.fetched.length, 1);
  assert(h.fetched[0].startsWith(`GET ${OFFSET_REPORTING_BASE}/customers/last-update/`));
  const rows = h.calls.find((c) => c.fn === "mailing_list_upsert")!.args.p_rows as Record<string, unknown>[];
  assertEquals(rows, [{ email: "new@example.com", first_name: "New", last_name: "Member", offset_customer_id: "77", opted_in: true, created: "2026-10-27 09:00:00" }]);
  assertEquals(h.sent, ["new@example.com"]);
  h.restore();
});

Deno.test("OFFSET mapping keeps six fields, only for mailing-list signups", () => {
  assertEquals(toMemberRow({ id: 1, email: "a@b.co", agreed_to_mailing_list: "No", customer_type: "Customer" }), null);
  assertEquals(toMemberRow({ id: 1, email: "", agreed_to_mailing_list: "Yes" }), null);
  assertEquals(toMemberRow({ id: 2, email: " A@B.co ", agreed_to_mailing_list: "Yes", marketing_opt_in: "No", first_name: " ", last_name: "L", consent_token: "t" }),
    { email: "a@b.co", first_name: null, last_name: "L", offset_customer_id: "2", opted_in: false, created: null });
  assertEquals(pageRecords({ "5": { id: "5" }, "6": { id: "6" } }).length, 2);
  assertEquals(pageRecords([]).length, 0);
});

Deno.test("sync pages until a short page, then moves the cursor; a failure keeps it and logs no body", async () => {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const rpc = async (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return { data: fn === "mailing_list_upsert" ? { inserted: 1, updated: 0, skipped: 0 } : null, error: null }; };
  const full = Object.fromEntries(Array.from({ length: PAGE_SIZE }, (_, i) => [String(i), { id: String(i), email: `m${i}@x.co`, agreed_to_mailing_list: "Yes" }]));
  const pages = [full, { "x": { id: "x", email: "z@x.co", agreed_to_mailing_list: "Yes" } }];
  const urls: string[] = [];
  const r = await syncMembers(rpc, { apiKey: "k", now: () => Date.parse("2026-10-27T00:00:00Z"), fetch: (async (u: string, i: RequestInit) => { assertEquals(i.method, "GET"); urls.push(u); return Response.json(pages.shift()); }) as typeof fetch });
  assertEquals([r.pages, r.fetched, r.eligible], [2, PAGE_SIZE + 1, PAGE_SIZE + 1]);
  assert(urls[0].endsWith(`/${PAGE_SIZE}/0`) && urls[1].endsWith(`/${PAGE_SIZE}/1`));
  assertEquals(calls.at(-1)!.args.p_cursor, "2026-10-27T00:00:00.000Z");

  calls.length = 0;
  let threw = false;
  try {
    await syncMembers(rpc, { apiKey: "k", fetch: (async () => new Response("secret body with emails", { status: 500 })) as typeof fetch });
  } catch (e) { threw = true; assert(!String((e as Error).message).includes("emails")); }
  assert(threw);
  assertEquals(calls.at(-1)!.args, { p_cursor: null, p_status: "offset http 500", p_counts: { pages: 0, fetched: 0, eligible: 0, inserted: 0, updated: 0, skipped: 0 } });
});
