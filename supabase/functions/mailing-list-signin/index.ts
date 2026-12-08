import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";
import { createHandler } from "./handler.ts";

// Called from the sign-in page with no session (handler.ts has the rules).
// "secret:*" first so a secret-key caller is recognised for test mode; any
// other caller falls through to "none". Off unless the
// MAILING_LIST_SIGNIN_ENABLED secret is "true" (docs/SECURITY.md,
// "Mailing-list sign-in").
export default {
  fetch: withSupabase({ auth: ["secret:*", "none"] }, (req, ctx) => {
    const url = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    return createHandler({
      rpc: ctx.supabaseAdmin.rpc.bind(ctx.supabaseAdmin),
      createUser: (attrs) => ctx.supabaseAdmin.auth.admin.createUser(attrs),
      // GoTrue sends the email: "Magic Link" for a confirmed account, "Confirm
      // signup" for an unconfirmed one. Both templates show {{ .Token }}.
      sendOtp: async (email) => {
        const r = await fetch(`${url}/auth/v1/otp`, {
          method: "POST",
          headers: { apikey: anonKey, "Content-Type": "application/json" },
          body: JSON.stringify({ email, create_user: false }),
        });
        await r.body?.cancel();
        return { ok: r.ok, status: r.status };
      },
      enabled: Deno.env.get("MAILING_LIST_SIGNIN_ENABLED") === "true",
      offsetApiKey: Deno.env.get("OFFSET_API_KEY"),
      secretCaller: ctx.authMode === "secret",
    })(req);
  }),
};
