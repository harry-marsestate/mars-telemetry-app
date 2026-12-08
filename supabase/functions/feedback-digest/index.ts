import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";
import { withIngestionLog } from "../_shared/ingestion-log.ts";
import { buildDigest, isDigestHour, type FeedbackRow } from "./digest.ts";

// Weekly "Send feedback" digest (docs/SECURITY.md, "User feedback and the
// weekly digest"). pg_cron calls it on Mondays at 12:00 and 13:00 UTC; it
// proceeds only on the call that is 08:xx in New York. Server-to-server:
// secret key only ("secret:*"), so no user session can trigger it.
//
// A run collects public.user_feedback rows with digested_at null. None: send
// nothing, log "skipped". Some: ONE plain-text email through Resend to
// ADMIN_NOTIFY_EMAIL (the existing owner alert address and provider, as
// notify-admin-approval), then set digested_at on exactly those rows. If the
// send fails nothing is marked, so the next run retries. Every real run is
// logged to system_health.ingestion_runs (asset 'feedback-digest').
// Body {"force": true}: run now regardless of the hour (a manual run).
// Body {"dry_run": true}: return the email it would send; no send, no change, no log.

// deno-lint-ignore no-explicit-any
type Admin = any;

async function pending(admin: Admin): Promise<FeedbackRow[]> {
  const { data, error } = await admin.from("user_feedback")
    .select("id, created_at, user_id, role, customer_account_id, page, vintage, message")
    .is("digested_at", null).order("created_at", { ascending: false }).limit(1000);
  if (error) throw new Error(`read user_feedback: ${error.message}`);
  const ids = [...new Set((data ?? []).map((r: { user_id: string }) => r.user_id))];
  const names = new Map<string, string>();
  if (ids.length) {
    const { data: ps, error: pe } = await admin.from("user_profiles").select("id, full_name, first_name, last_name").in("id", ids);
    if (pe) throw new Error(`read user_profiles: ${pe.message}`);
    for (const p of ps ?? []) names.set(p.id, p.full_name || [p.first_name, p.last_name].filter(Boolean).join(" ") || "");
  }
  return (data ?? []).map((r: FeedbackRow & { user_id: string }) => ({ ...r, name: names.get(r.user_id) || null }));
}

async function run(admin: Admin): Promise<Response> {
  const rows = await pending(admin);
  if (!rows.length) return Response.json({ ok: true, result: "skipped", rows: 0 });
  const key = Deno.env.get("RESEND_API_KEY"), to = Deno.env.get("ADMIN_NOTIFY_EMAIL"), from = Deno.env.get("RESEND_FROM_EMAIL");
  if (!key || !to || !from) return Response.json({ ok: false, result: "failed", rows: rows.length, reason: "missing RESEND_API_KEY, ADMIN_NOTIFY_EMAIL or RESEND_FROM_EMAIL" }, { status: 500 });
  const { subject, text } = buildDigest(rows);
  const resp = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to, subject, text }), // text only: never HTML
  });
  if (!resp.ok) {
    const why = (await resp.text()).slice(0, 300);
    console.error("feedback-digest: Resend call failed", resp.status, why);
    return Response.json({ ok: false, result: "failed", rows: rows.length, reason: `resend ${resp.status}` }, { status: 502 });
  }
  const ids = rows.map((r) => r.id);
  const { error } = await admin.from("user_feedback").update({ digested_at: new Date().toISOString() }).in("id", ids).is("digested_at", null);
  if (error) {
    // Sent, but not marked: the next digest repeats these rows (better than losing them).
    console.error("feedback-digest: sent but could not mark rows", error.message);
    return Response.json({ ok: false, result: "sent-unmarked", rows: rows.length, reason: error.message }, { status: 500 });
  }
  return Response.json({ ok: true, result: "sent", rows: rows.length, ids });
}

const summarize = (body: unknown) => {
  // deno-lint-ignore no-explicit-any
  const b = body as any;
  return { rows_written: b?.rows ?? null, error: b?.ok === false ? (b?.reason ?? b?.result ?? "failed") : null, detail: { result: b?.result ?? null } };
};

export default {
  fetch: withSupabase({ auth: ["secret:*"] }, async (req, ctx) => {
    let opts: { force?: boolean; dry_run?: boolean } = {};
    try { opts = await req.json(); } catch { /* empty body */ }
    if (opts?.dry_run === true) {
      const rows = await pending(ctx.supabaseAdmin);
      return Response.json({ ok: true, result: "dry-run", rows: rows.length, ...(rows.length ? buildDigest(rows) : { subject: null, text: null }) });
    }
    if (opts?.force !== true && !isDigestHour(new Date())) return Response.json({ ok: true, result: "not-the-digest-hour" });
    return withIngestionLog(ctx, "feedback-digest", () => run(ctx.supabaseAdmin), summarize);
  }),
};
