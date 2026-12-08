import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";
import { OffsetHttpError, syncMembers } from "../_shared/offset.ts";

// Copies the marsestates.com mailing list from OFFSET Commerce into
// public.mailing_list_members (docs/SECURITY.md, "Mailing-list sign-in").
// pg_cron every 10 minutes, server-to-server: secret key only. Logs counts and
// status only, never emails, names or payloads.
export default {
  fetch: withSupabase({
    // "secret:*": any of the project's secret keys (docs/SECURITY.md, 2026-09-29).
    auth: ["secret:*"],
  }, async (_req, ctx) => {
    const apiKey = Deno.env.get("OFFSET_API_KEY");
    if (!apiKey) {
      console.error("offset-sync: OFFSET_API_KEY is not set");
      return Response.json({ ok: false, reason: "OFFSET_API_KEY is not set" }, { status: 500 });
    }
    try {
      const counts = await syncMembers(ctx.supabaseAdmin.rpc.bind(ctx.supabaseAdmin), { apiKey });
      console.log("offset-sync: ok", JSON.stringify(counts));
      return Response.json({ ok: true, ...counts });
    } catch (err) {
      const reason = err instanceof OffsetHttpError ? `offset http ${err.status}` : err instanceof Error ? err.message : "error";
      console.error("offset-sync: failed", reason);
      return Response.json({ ok: false, reason }, { status: 502 });
    }
  }),
};
