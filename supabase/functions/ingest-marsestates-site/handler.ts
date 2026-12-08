import { CrawlAbort, type CrawlResult, crawlSite, shapeProblems } from "../_shared/site-crawl.ts";

// ingest-marsestates-site (docs/site-knowledge.md): copies the public pages of
// marsestates.com into site_pages / site_chunks through site_ingest_apply().
// pg_cron calls it daily with the project's secret key (index.ts); nobody
// else can (no user JWT is accepted). The response and the run log carry
// counts and paths only, never page text.
//
//   200  every allowlisted page read; stored copy now equals the site
//   207  some pages failed (listed); good pages written, nothing removed
//        except pages that answered 404/410
//   500  the site changed shape or the write failed: NOTHING written, the
//        chat keeps the previous copy, P1 ingestion.site.last_run fails
//   502  robots.txt could not be read: no page was fetched

// deno-lint-ignore no-explicit-any
type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string } | null }>;
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export function createHandler(o: { rpc: Rpc; fetch: Fetch; sleep?: (ms: number) => Promise<void>; delayMs?: number }) {
  return async (req: Request): Promise<Response> => {
    if (req.method !== "POST") return Response.json({ ok: false, reason: "POST only" }, { status: 405 });
    let dryRun = false;
    try { const b = await req.json(); dryRun = b?.dry_run === true; } catch { /* empty body: a normal run */ }
    const t0 = Date.now();
    let crawl: CrawlResult;
    try {
      crawl = await crawlSite({ fetch: o.fetch, sleep: o.sleep, delayMs: o.delayMs });
    } catch (e) {
      const reason = e instanceof CrawlAbort ? e.message : `crawl failed: ${e instanceof Error ? e.name : "error"}`;
      console.error("ingest-marsestates-site:", reason);
      return Response.json({ ok: false, reason, duration_ms: Date.now() - t0 }, { status: 502 });
    }
    const summary = {
      pages_fetched: crawl.pages.length,
      chunks: crawl.pages.reduce((n, p) => n + p.chunks.length, 0),
      gone: crawl.gone.map(pathOf),
      skipped_by_robots: crawl.skipped.map((s) => pathOf(s.url)),
      errors: crawl.errors.map((e) => ({ path: pathOf(e.url), reason: e.reason })),
      complete: crawl.complete,
      requests: crawl.requests.length,
    };
    const problems = shapeProblems(crawl);
    if (problems.length) {
      console.error("ingest-marsestates-site: site shape changed, nothing written", JSON.stringify({ problems, errors: summary.errors }));
      return Response.json({ ok: false, reason: `site shape changed: ${problems.join("; ")}`, shape_problems: problems, ...summary, duration_ms: Date.now() - t0 }, { status: 500 });
    }
    if (dryRun) {
      return Response.json({ ok: true, dry_run: true, ...summary, pages: crawl.pages.map((p) => ({ path: p.path, title: p.title, chunks: p.chunks.length, chars: p.chars })), duration_ms: Date.now() - t0 });
    }
    const { data, error } = await o.rpc("site_ingest_apply", {
      p_pages: crawl.pages.map(({ redactions: _r, ...p }) => p),
      p_gone: crawl.gone,
      p_complete: crawl.complete,
    });
    if (error) {
      console.error("ingest-marsestates-site: site_ingest_apply failed", error.message);
      return Response.json({ ok: false, reason: `write failed: ${error.message}`, ...summary, duration_ms: Date.now() - t0 }, { status: 500 });
    }
    console.log("ingest-marsestates-site: ok", JSON.stringify({ ...summary, applied: data }));
    return Response.json({ ok: true, ...summary, applied: data, duration_ms: Date.now() - t0 }, { status: crawl.complete ? 200 : 207 });
  };
}

const pathOf = (u: string) => { try { return new URL(u).pathname; } catch { return "?"; } };
