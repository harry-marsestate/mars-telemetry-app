import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";
import { summarizeSite, withIngestionLog } from "../_shared/ingestion-log.ts";
import { createHandler } from "./handler.ts";

// Daily copy of marsestates.com's public pages for the chat
// (docs/site-knowledge.md). pg_cron at 11:20 UTC, server-to-server: secret
// key only ("secret:*", as offset-sync), so no customer or operator session
// can trigger it. Every run is logged to system_health.ingestion_runs.
export default {
  fetch: withSupabase({ auth: ["secret:*"] }, (req, ctx) =>
    withIngestionLog(ctx, "ingest-marsestates-site",
      () => createHandler({ rpc: ctx.supabaseAdmin.rpc.bind(ctx.supabaseAdmin), fetch: (u, i) => fetch(u, i) })(req),
      summarizeSite)),
};
