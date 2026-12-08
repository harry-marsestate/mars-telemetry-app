# Mars Telemetry

Mars Telemetry is a web application and chat assistant for Mars Estate, a
vineyard and winery on Howell Mountain with three vineyard blocks (7.35 acres
in `seed-data/blocks.csv`). It runs at
[telemetry.marsestates.com](https://telemetry.marsestates.com) and brings the
estate's weather, soil, harvest, cellar and lab data into one place, for every
vintage since 2022. Operators see everything; wine club members can have
customer accounts that show the vineyard and winery views of their blocks.

## Screenshots

**Vineyard**, as a customer account sees it: the Climate Signals tiles and the selected reading's chart.

![Vineyard dashboard: six Climate Signals tiles above an air temperature chart for the last five days](docs/screenshots/dashboard.png)

**Soil moisture by depth**: one chart per probe depth (8 to 48 inches), one line per block.

![Soil moisture charts at 8, 16, 24 and 32 inches, one line each for Blocks 1, 2 and 3](docs/screenshots/soil-depth.png)

**Field Atlas**: a 3D model of the estate on lidar terrain; each block opens its planting records.

![Field Atlas: 3D terrain model of the estate with the vineyard blocks labelled](docs/screenshots/field-atlas.png)

**Winery**: the cellar's vessel register, with Harvest and Environment tabs beside it.

![Winery page: vessel counts and the vessel register grid](docs/screenshots/winery.png)

**Ask Mars**: the chat assistant, with suggested questions.

![Ask Mars: the chat page with four suggested questions](docs/screenshots/ask-mars.png)

## What it does

- **Vineyard.** Six Climate Signals tiles show the latest readings. Twelve
  readings (from air temperature and soil moisture to the Powdery Mildew
  Index, wind and solar) each have 1D to 1Y views, an expanded all-readings
  view and a vintage selector that compares vintages on one chart. A
  growing-season panel shows the vine's stage and the time to harvest.
- **Field Atlas.** An interactive 3D map of the blocks, the terrain and the
  estate's features, with planting facts per block.
- **Winery.** The Cellar tab lists every vessel and what it holds. The Harvest
  tab shows fruit received by vintage and block. The Environment tab is
  reserved for cellar sensors, which are not installed yet.
- **Ask Mars.** A chat assistant that answers from the same data the
  dashboard shows, including berry maturity, smoke markers and wine lab
  results, with the figures computed by its tools.

## Where the data comes from

- On-site weather station and soil probes (Picovale), read every 15
  minutes, for the current vintage.
- A weather model (Open-Meteo: ECMWF IFS for weather, ERA5-Land for soil) for
  earlier vintages.
- InnoVint (the winery management system): harvest receipts, vessels and lot
  analyses.
- ETS Laboratories: berry maturity, smoke markers and wine chemistry, from
  CSV exports and PDF reports.
- Spreadsheets: irrigation logs (2023–2025).

The dashboard shows real data only: where a vintage has no data for a
reading, it says so instead of filling the gap. A vintage runs from 1 November
to 31 October and is named for the year it ends, so the 2027 vintage began on
1 November 2026.

## Architecture

**Ingestion.** One-time backfills are hand-run Python scripts in
`ingestion/`. Scheduled jobs are Supabase Edge Functions called by `pg_cron`:
`ingest-picovale` (on-site stations), `ingest-innovint` and
`ingest-marsestates-site`, which indexes the public estate website for the
chat. Earlier vintages' model weather was loaded by `ingest-climate-2026` and
`scripts/climate-backfill/`. `ingest-ets-report` accepts parsed PDF lab
reports.

**Database.** Supabase Postgres, defined by 146 SQL migrations in
`supabase/migrations/`. Row-level security decides what each role can read.
Views and SQL functions do the read-side shaping, for example per-block berry
maturity and the Powdery Mildew Index. The dbt project in
`ingestion/mars_dbt/` builds the daily weather and derived models (growing
degree days, diurnal range, VPD, reference ET).

**Backend functions.** Edge Functions in `supabase/functions/`:
- `chat`: the assistant, with nine data tools plus a dashboard guide.
- `mcp`: a read-only MCP server for external agents, with 12 tools.
- `insights-scan`: runs weekly and finds correlations across metrics and vintages.
- `health-probe`: checks upstream services.
- Account functions: approval emails, mailing-list sign-in and a feedback digest.

**Frontend.** `web/` is a static site with no build step, hosted on Vercel.
`web/amber/` is the dashboard; `web/vercel.json` serves it at `/`. Its data
rules come from a generated engine (`web/amber/engine/`), built by
`scripts/amber-sync-engine.mjs` from the earlier single-page dashboard in
`archive/classic-ui/`. The look follows a design mockup kept in
`design/amber-mockup/`. Terms of Use and Privacy Policy pages are in
`web/terms/` and `web/privacy/`.

**Monitoring.** A daily systems check reviews the database, the upstream
services and the data the gateway returns, and a dashboard test signs in as
test users in a real browser to confirm each one sees what they should.

## Key design decisions

- Supabase is the only backend: Postgres, Auth, Edge Functions and `pg_cron` for schedules.
- Row-level security is the access control; role checks in the UI are cosmetic only.
- Chat tools query with the caller's own login token, never the service role, so the chat sees exactly what the user's role allows.
- Only real data is shown. Each data domain is marked real or not per vintage (`domain_reality()`), and a reading without real data shows a plain "no data" state.
- Rates, totals and date ranges are computed in the tools; the model is instructed never to compute them itself.
- Operators can switch the chat to Kimi K3 (via Fireworks AI) as an alternative to Claude.

## Other design choices in the code

- The dashboard is static files with no build step; its engine is generated, and a test fails if it is out of date.
- Lab results are stored one row per analyte (entity-attribute-value) and pivoted by views.
- The PDF lab-report path is write-only with its own key.
- The MCP gateway uses per-user API keys and runs every query as a SELECT-only role in a read-only transaction under the key owner's row-level security.
- InnoVint responses are validated against strict schemas (unknown fields fail the run) and saved raw before parsing.
- Backfill scripts refuse to write a source whose computed totals do not match checksums.
- The insights scan uses hand-written rank statistics (Spearman, Fisher, Benjamini-Hochberg) rather than a statistics library.

## Built with

- Languages: TypeScript (Deno), JavaScript, Python 3.12, SQL.
- Database and backend: Supabase (Postgres, Auth, Edge Functions, Vault, `pg_cron`, `pg_net`).
- Data tooling: dbt (`dbt-postgres`), pandas, pydantic, openpyxl, httpx.
- Frontend: plain HTML, CSS and JavaScript with supabase-js; three.js for the Field Atlas.
- Models: Anthropic Claude Sonnet 5.5 for chat; Kimi K3 on Fireworks AI as an optional chat backend.
- Hosting and other services: Vercel, Picovale, Open-Meteo, InnoVint API, Resend (email), GitHub Actions.
- Tests: Node's built-in test runner with PGlite for SQL tests, and Deno test for the Edge Functions.

The project was built with AI assistance using Claude Code.

## Running the tests

Node 22 or later, with the packages in `scripts/`:

```sh
npm ci --prefix scripts
node --test tests/*.test.mjs
```

Edge Function tests run one file at a time under Deno, for example:

```sh
deno test -A --config supabase/functions/mcp/deno.json tests/pmi-parity.test.ts
```

Deploying needs the project's own Vercel and Supabase accounts, not included here.

## Engineering notes

The engineering log, which records design decisions and verification
results, is kept private. Code comments that cite `docs/SECURITY.md` refer to
that private file.

## Data in this repository

Most files in `seed-data/` are made up. The ETS lab reports are simulated from
real files, and the irrigation logs and block acreage are real. See
[`seed-data/README.md`](seed-data/README.md) for the file-by-file list.

## Status

Runs today:
- The dashboard (Vineyard, Field Atlas, Winery and Ask Mars), sign-up, and customer accounts.
- The on-site weather station and soil probes, and the daily InnoVint sync.
- Weekly ETS PDF report ingestion and the weekly insights scan.
- The chat assistant and the MCP gateway.
- The daily systems check and dashboard test.

Planned:
- Cellar sensors for the Winery Environment tab.
- Accounts for winery staff.
