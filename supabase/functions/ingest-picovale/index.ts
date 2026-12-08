import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";
import { summarizePicovale, withIngestionLog } from "../_shared/ingestion-log.ts";
import { isTransientDbError, withRetry } from "../_shared/retry.ts";
import { apiDate, type FetchResult, type IngestConfig, type LandingRow, type LandStats, redact, runIngest } from "./core.ts";

// Picovale on-site sensors, phase 1 (docs/picovale-pipeline-plan.md §9.2):
// every 15 minutes (pg_cron 'ingest-picovale', 13,28,43,58 * * * *), for each
// of the three stations, fetch whole Pacific days from its watermark's day to
// today and land them raw in picovale.readings (insert-only), plus one chunk
// of earlier "hole days" (gaps behind the watermark, from
// picovale_ingest_config) so late-uploaded readings are still caught (§9.7).
// Writes nothing else: promotion into sensor_readings is picovale.promote().
//
// The sitekey is the PICOVALE_SITEKEY function secret. It goes only into the
// request URL; no URL is ever logged or returned, and every error text passes
// through redact() first.
const API = "https://picovale.com/api/api.cfc";
const TIMEOUT_MS = 30_000;

export default {
  fetch: withSupabase({ auth: ["secret:*"] }, (req, ctx) =>
    withIngestionLog(ctx, "ingest-picovale", () => sync(req, ctx), summarizePicovale)),
};

// deno-lint-ignore no-explicit-any
async function sync(req: Request, ctx: any): Promise<Response> {
  const sitekey = Deno.env.get("PICOVALE_SITEKEY");
  if (!sitekey) return Response.json({ ok: false, reason: "PICOVALE_SITEKEY is not set" }, { status: 500 });

  const cfg = await withRetry(() => ctx.supabaseAdmin.rpc("picovale_ingest_config"),
    // deno-lint-ignore no-explicit-any
    (r: any) => isTransientDbError(r?.error?.message));
  if (cfg.error) return Response.json({ ok: false, reason: "could not read picovale_ingest_config", detail: cfg.error.message }, { status: 500 });

  const fetchRange = async (namekey: string, from: string, to: string): Promise<FetchResult> => {
    const q = new URLSearchParams({ method: "getdata", sitekey, namekey, from: apiDate(from), to: apiDate(to) });
    const t0 = performance.now();
    try {
      const r = await fetch(`${API}?${q}`, { headers: { accept: "text/xml, */*" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      const body = await r.text();
      return { status: r.status, contentType: r.headers.get("content-type"), body: redact(body, sitekey), latencyMs: Math.round(performance.now() - t0) };
    } catch (e) {
      return { status: null, contentType: null, body: "", latencyMs: Math.round(performance.now() - t0), networkError: redact(String(e), sitekey).slice(0, 200) };
    }
  };

  // {"dry_run": true}: fetch and parse everything, write nothing (still logged).
  const dryRun = (await req.json().catch(() => ({})))?.dry_run === true;

  const land = async (namekey: string, rows: LandingRow[]): Promise<LandStats> => {
    if (dryRun) return { received: rows.length, inserted: 0, revised_values: 0 };
    const r = await withRetry(() => ctx.supabaseAdmin.rpc("picovale_land", { p_namekey: namekey, p_rows: rows }),
      // deno-lint-ignore no-explicit-any
      (x: any) => isTransientDbError(x?.error?.message));
    if (r.error) throw new Error(`picovale_land(${namekey}): ${r.error.message}`);
    return r.data as LandStats;
  };

  try {
    const out = await runIngest({
      config: cfg.data as IngestConfig, fetchRange, land, nowMs: Date.now(), pauseBetweenStationsMs: 1500,
    });
    return Response.json({ ...out, dry_run: dryRun }, { status: out.status });
  } catch (e) {
    return Response.json({ ok: false, reason: "ingest failed", detail: redact(String(e), sitekey).slice(0, 500) }, { status: 500 });
  }
}
