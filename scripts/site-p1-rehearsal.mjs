#!/usr/bin/env node
// Rehearses the marsestates.com migrations against PRODUCTION inside ONE
// transaction that is always rolled back (docs/site-knowledge.md): runs P1 as
// live, applies 20261103120000 + 20261103120100, runs P1 again, prints which
// checks changed and the new objects' grants, then ROLLBACK. Nothing persists
// (cron job, tables, health rows and the P1 edit all roll back; NOTIFY is not
// delivered). Prints check ids, statuses and short details only, redacted.
//
//   node scripts/site-p1-rehearsal.mjs
import { readFileSync } from "node:fs";
import pg from "pg";

const R = new URL("../", import.meta.url);
const env = Object.fromEntries(readFileSync(new URL(".env", R), "utf8").split("\n").filter((l) => /^[A-Z_]+=/.test(l))
  .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")]));
const red = (s) => String(s ?? "").replace(/sb_secret_\w+|eyJ[\w.-]+|github_pat_\w+/g, "[REDACTED]");
const c = new pg.Client({ connectionString: env.DATABASE_URL });
await c.connect();
const results = async (run) => (await c.query("select check_id, status, left(coalesce(detail, ''), 160) d from system_health.health_results where run_id = $1 order by check_id", [run])).rows;
const tally = (rs) => JSON.stringify(rs.reduce((o, r) => ((o[r.status] = (o[r.status] ?? 0) + 1), o), {}));
try {
  await c.query("begin");
  const before = await results((await c.query("select system_health.run_p1_checks() r")).rows[0].r);
  for (const m of ["20261103120000_marsestates_site_knowledge.sql", "20261103120100_p1_site_ingest.sql"]) {
    await c.query(readFileSync(new URL(`supabase/migrations/${m}`, R), "utf8"));
  }
  const after = await results((await c.query("select system_health.run_p1_checks() r")).rows[0].r);
  console.log(`P1 as live:     ${before.length} checks ${tally(before)}`);
  console.log(`P1 with branch: ${after.length} checks ${tally(after)}`);
  const b = Object.fromEntries(before.map((r) => [r.check_id, r]));
  for (const r of after) if (!b[r.check_id] || b[r.check_id].status !== r.status) console.log(`  changed: ${r.check_id} ${b[r.check_id]?.status ?? "(new)"} -> ${r.status} | ${red(r.d)}`);
  console.log("  expected: only ingestion.site.last_run (new) = fail 'no ingest-marsestates-site run recorded' until the first run");
  const g = (await c.query("select grantee, table_name, privilege_type from information_schema.role_table_grants where table_name in ('site_pages', 'site_chunks') and grantee <> 'postgres'")).rows;
  console.log("table grants to other roles (expect none):", JSON.stringify(g));
  console.log("function ACLs:", JSON.stringify((await c.query("select proname, proacl::text from pg_proc where proname in ('search_site_pages', 'site_ingest_apply') order by 1")).rows));
} finally {
  await c.query("rollback");
  const left = (await c.query("select to_regclass('public.site_pages')::text t, (select count(*) from cron.job where jobname = 'ingest-marsestates-site')::int j")).rows[0];
  console.log(`after ROLLBACK: site_pages=${left.t} cron job rows=${left.j} (expect null, 0)`);
  await c.end();
}
