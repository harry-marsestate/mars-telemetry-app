// Mailing-list sign-in: send a 6-digit code to someone on the marsestates.com
// mailing list (docs/SECURITY.md, "Mailing-list sign-in"). The browser then
// calls verifyOtp({ type: 'email' }) itself.
//
// - The same response whether or not the email is on the list, and every
//   response takes at least MIN_MS, so neither the body nor the timing tells
//   a caller who is a member. Throttling runs before the lookup for the same
//   reason.
// - A member with no Telemetry account is created (unconfirmed) with the
//   list's first/last name as metadata, so handle_new_user() fills the
//   profile; confirming the code is what makes them a customer. An existing
//   account is never re-created, and its role, status and names are never
//   changed. Blocked (rejected) and service accounts get no code.
// - Nothing personal is logged: outcomes only.
import { syncMembers } from "../_shared/offset.ts";

export const GENERIC_MESSAGE =
  "If that email is on our mailing list, a code is on its way. Just joined? It can take a few minutes. Not on the list? Join at marsestates.com, or create an account below.";
export const TEST_HEADER = "x-mailing-list-test";
const MIN_MS = 1200;

// deno-lint-ignore no-explicit-any
type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string } | null }>;

export interface Deps {
  rpc: Rpc;
  createUser: (attrs: { email: string; email_confirm: false; user_metadata: Record<string, string> }) => PromiseLike<{ data: { user: { id: string } | null } | null; error: unknown }>;
  sendOtp: (email: string) => Promise<{ ok: boolean; status: number }>;
  enabled: boolean;
  offsetApiKey?: string;
  // true only when the caller presented a secret key (withSupabase's authMode).
  secretCaller: boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export const normaliseEmail = (raw: unknown) => (typeof raw === "string" ? raw.trim().toLowerCase() : "");
const validEmail = (e: string) => e.length >= 3 && e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

export async function sha256Hex(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function clientIp(req: Request) {
  return req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "unknown";
}

export function createHandler(deps: Deps) {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;

  return async (req: Request): Promise<Response> => {
    if (req.method !== "POST") return Response.json({ ok: false, error: "method_not_allowed" }, { status: 405 });
    const started = now();
    // Test mode (secret key only): everything except the email itself, and
    // the outcome is returned so a test can assert it.
    const test = deps.secretCaller && req.headers.get(TEST_HEADER) === "no-send";
    // deno-lint-ignore no-explicit-any
    let body: any;
    try { body = await req.json(); } catch { body = null; }
    const email = normaliseEmail(body?.email);
    if (!validEmail(email)) return Response.json({ ok: false, error: "invalid_email" }, { status: 400 });

    const generic = async (outcome: string) => {
      console.log("mailing-list-signin:", outcome);
      const wait = MIN_MS - (now() - started);
      if (wait > 0) await sleep(wait);
      return Response.json({ ok: true, message: GENERIC_MESSAGE, ...(test ? { outcome } : {}) });
    };

    if (!deps.enabled && !test) return generic("disabled");

    try {
      const { data: t, error: tErr } = await deps.rpc("mailing_list_signin_throttle", {
        p_email_hash: await sha256Hex(email),
        p_ip_hash: await sha256Hex(clientIp(req)),
      });
      if (tErr) throw new Error("throttle failed");
      if (!t?.ok) {
        console.log("mailing-list-signin: throttled", t?.reason);
        return Response.json({ ok: false, error: "throttled", retry_after: t?.retry_after ?? 60 }, { status: 429 });
      }

      let { data: m, error: lErr } = await deps.rpc("mailing_list_signin_lookup", { p_email: email });
      if (lErr) throw new Error("lookup failed");
      // Live fallback for someone who joined since the last scheduled sync:
      // one incremental pass, at most once a minute across all callers.
      if (!m?.member && deps.offsetApiKey) {
        const { data: claimed } = await deps.rpc("mailing_list_claim_live_sync", {});
        if (claimed) {
          try {
            await syncMembers(deps.rpc, { apiKey: deps.offsetApiKey });
            ({ data: m } = await deps.rpc("mailing_list_signin_lookup", { p_email: email }));
          } catch (err) {
            console.error("mailing-list-signin: live sync failed", err instanceof Error ? err.message : "error");
          }
        }
      }

      if (!m?.member) return generic("not_member");
      if (m.user_exists && (m.blocked || m.service)) return generic("no_code_for_account");

      if (!m.user_exists) {
        const meta: Record<string, string> = {};
        if (m.first_name) meta.first_name = m.first_name;
        if (m.last_name) meta.last_name = m.last_name;
        const { data, error } = await deps.createUser({ email, email_confirm: false, user_metadata: meta });
        // A concurrent request may have created it a moment ago; sending the
        // code still works, and nothing was overwritten.
        if (error) console.error("mailing-list-signin: create user failed");
        // The Admin API stores a random password hash even when none is
        // given, which would read as "has a password" and skip the
        // create-a-password offer. The account is unconfirmed, so clear it.
        else if (data?.user?.id) {
          const { error: cErr } = await deps.rpc("mailing_list_clear_unconfirmed_password", { p_user_id: data.user.id });
          if (cErr) throw new Error("clear password failed");
        }
      } else if (!m.confirmed && m.has_password) {
        const { error } = await deps.rpc("mailing_list_clear_unconfirmed_password", { p_user_id: m.user_id });
        if (error) throw new Error("clear password failed");
      }

      if (test) return generic(m.user_exists ? "existing_test_no_send" : "created_test_no_send");
      const sent = await deps.sendOtp(email);
      if (!sent.ok) console.error("mailing-list-signin: otp send failed", sent.status);
      return generic(sent.ok ? "sent" : "send_failed");
    } catch (err) {
      console.error("mailing-list-signin: error", err instanceof Error ? err.message : "error");
      return generic("error");
    }
  };
}
