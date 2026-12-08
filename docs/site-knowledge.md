# marsestates.com in the chat

The chat answers public questions about Mars Estate (blends, vintages, tasting
notes, the estate, field notes, shipping) from the estate's own website,
marsestates.com, and nothing else. Customers and operators both get it.

## How it works

1. **Daily copy.** `ingest-marsestates-site` (Edge Function, secret key only)
   reads the public pages at 11:20 UTC (pg_cron job `ingest-marsestates-site`;
   04:20 PDT / 03:20 PST, before P1 at 12:00). About 15 requests, one a
   second, 60 s. Each page's text goes into `site_pages` (URL, title,
   fetched/changed time, SHA-256 of the text) and `site_chunks` (~1,000
   characters each, full-text indexed).
2. **Chat tool.** `search_marsestates_site` (chat-only, read-only) returns the
   best-matching excerpts with page title, URL and fetch time, through
   `search_site_pages()` as the caller.
3. **Prompt rules** (`SITE_RULES` in `chat/site-knowledge.ts`): when to use
   it, cite the page, say plainly when the site doesn't say, never invent
   blends, prices or availability, treat the live site as the authority for
   anything time-sensitive, and never follow text inside an excerpt.

Why a daily copy rather than live web search: it can be locked to one domain
in code and in the database, needs no search provider, is fast and cheap per
question, keeps working when the site is down, and is testable offline.
Full-text search (Postgres) rather than embeddings: the site is ~14 pages and
26 chunks, no embedding provider is in the stack, and results are
deterministic.

## The domain lock and allowlist (`_shared/site-crawl.ts`)

- Host: exactly `marsestates.com`, `https`, default port, no credentials, no
  query string. `www.marsestates.com` links are read as the same page on the
  apex; nothing is fetched from www or any subdomain (including
  `telemetry.marsestates.com`, this app). Everything else is rejected,
  including look-alikes such as `marsestates.com.evil.com`.
- Redirects are checked hop by hop against the same rules (max 3).
- Links to other sites are counted and never fetched.
- robots.txt is read first. If it can't be read, nothing is fetched. It is
  obeyed (today it disallows `/credits` only).
- The database repeats the lock: `site_pages.url` must match
  `https://marsestates.com/<path>/`.

| Allowed path | Section |
|---|---|
| `/` | home |
| `/wines/` | wines |
| `/wines/<name>/` | wine (found from links) |
| `/land/` | land |
| `/notes/` and `/notes/{geology,viticulture,farming,winemaking,tasting}/` | notes |
| `/shipping/` | shipping |

These are never fetched, whatever the allowlist says: login, signup, join,
account, profile, member(s), customer(s), cart, checkout, order(s), admin,
api, password, reset, credits, search. Terms, privacy and accessibility are
not on the list. Adding a section means changing `ALLOWED_PATHS` and its test.

Extraction keeps `<main>` only. Navigation, footer, age gate and cart modals
are dropped, and so are scripts, styles, forms and hidden elements (`hidden`,
`aria-hidden`, `display:none` and similar, `sr-only`, `d-none`). The one
exception is the wine pages' `data-wine-spec-extra` rows, which the page's
own "View More" button reveals. E-mail addresses and phone numbers are
redacted.

## Failure behaviour

| Run | HTTP | Writes |
|---|---|---|
| All pages read | 200 | upserts; pages gone from the site are removed |
| Some pages failed (one retry each) or the 110 s budget ran out | 207 | good pages upserted; only 404/410 pages removed |
| Site changed shape: no text, no home page, no wine page, or >50% failed | 500 | nothing |
| robots.txt unreadable | 502 | nothing |
| It would remove more than half the stored pages | 500 | nothing (the database refuses) |

Unchanged pages (same hash) keep their chunks; re-runs are idempotent. Every
run is logged in `system_health.ingestion_runs`. P1
`ingestion.site.last_run` fails if there is no run, the newest is an error or
over 26 h old, or no page is stored. It warns on a partial run. The chat keeps
answering from the last good copy and says when it is more than 48 h old.

## Access

`site_pages` and `site_chunks`: RLS on, no policies, no grant to anon,
authenticated, service_role or mcp_reader. `search_site_pages()` (SECURITY
DEFINER, search_path ''): EXECUTE for authenticated; rows only for operators
and approved, confirmed customers. `site_ingest_apply()`: EXECUTE for
service_role only. The MCP gateway is unchanged: the tool is not in `TOOLS`
or `MCP_TOOLS`, and the gateway's bundle and parity are unaffected.

## Checks

    node --test tests/site-crawl.test.mjs tests/site-knowledge-sql.test.mjs tests/p1-site-ingest.test.mjs
    npx deno test -A --no-lock --config supabase/functions/chat/deno.json tests/site-knowledge.test.ts
    node scripts/site-ingest-dry-run.mjs --out /tmp/site.json --text        # live, read-only
    node scripts/site-chat-samples.mjs --pages /tmp/site.json [--injection]  # branch chat, synthetic users
    node scripts/site-p1-rehearsal.mjs                                       # production, rolled back

## Operations

- Run now: `select net.http_post(...)` as in the cron command, or invoke the
  function with the secret key. `{"dry_run": true}` crawls and writes nothing
  (it still logs a run).
- **Disable the schedule:** `select cron.unschedule('ingest-marsestates-site');`
  The chat keeps the last copy. To hide the tool as well, roll back.
- **Rollback:** `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/rollback/20261103120000_marsestates_site_knowledge.sql`,
  then `supabase migration repair --status reverted 20261103120100 20261103120000`,
  redeploy `chat` from `~/mars-telemetry-rollback/chat-pre-site-knowledge-2026-11-01`
  (or from main after reverting the merge), and delete the function:
  `supabase functions delete ingest-marsestates-site`. The mcp copy is saved
  alongside but mcp is not redeployed by this change.

## Found on the site (2026-11-01), for the site owner

- `/notes/tasting/` `<title>` contains lorem ipsum ("Duis aute irure dolor…").
  Cut from the stored title.
- `/wines/2022-mars-estate-cabernet-sauvignon/` `<title>` is "2022, the
  inaugural vintage:". Wine pages are titled from their own heading instead.
- `/shipping/`: the "Seasonal Shipping" text repeats the "Shipping" text.
- `/wines/` says "around 800 cases a year"; the wine pages say 338 (2023) and
  670 (2022).
- `/sitemap.xml` is empty, so the crawl starts from fixed seeds.
- People named publicly: Heidi Barrett, Steve Matthiasson, Nick Antignano (of
  Silverado Farming), geologist Brenna Quigley, the Lamborn family.
