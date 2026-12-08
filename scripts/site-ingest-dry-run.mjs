#!/usr/bin/env node
// Read-only dry run of the marsestates.com copy (docs/site-knowledge.md):
// runs the SAME crawl the ingest function runs (supabase/functions/_shared/
// site-crawl.ts: domain lock, allowlist, robots.txt, one request a second)
// against the live site and prints what would be stored. Writes nothing to
// the database; touches no other host.
//
//   node scripts/site-ingest-dry-run.mjs [--out <file.json>] [--text]
//     --out   save the pages and chunks (for scripts/site-chat-samples.mjs)
//     --text  also print every chunk
import { writeFileSync } from "node:fs";
import { crawlSite, shapeProblems } from "../supabase/functions/_shared/site-crawl.ts";

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : undefined; };
const t0 = Date.now();
const r = await crawlSite({ fetch: (u, i) => fetch(u, i) });

const otherHost = r.requests.filter((u) => !u.startsWith("https://marsestates.com/"));
console.log(`Requests: ${r.requests.length} (all https://marsestates.com: ${otherHost.length === 0 ? "yes" : "NO: " + otherHost.join(", ")}), ${((Date.now() - t0) / 1000).toFixed(1)} s`);
console.log(`Pages: ${r.pages.length}, chunks: ${r.pages.reduce((n, p) => n + p.chunks.length, 0)}, complete: ${r.complete}`);
console.log(`Shape problems: ${shapeProblems(r).join("; ") || "none"}`);
console.log("");
console.log("URL | title | section | chunks | chars | redactions");
for (const p of r.pages) console.log(`${p.url} | ${p.title} | ${p.section} | ${p.chunks.length} | ${p.chars} | ${p.redactions}`);
if (r.gone.length) console.log(`\nGone (404/410): ${r.gone.join(", ")}`);
if (r.errors.length) console.log(`\nErrors:\n${r.errors.map((e) => `  ${e.url}: ${e.reason}`).join("\n")}`);
if (r.skipped.length) console.log(`\nSkipped by robots.txt: ${r.skipped.map((s) => s.url).join(", ")}`);
console.log(`\nLinks not followed: ${r.ignoredLinks} (other hosts seen, never requested: ${r.ignoredHosts.join(", ") || "none"})`);

// Things worth a human look before the chat repeats them.
const FLAGS = [
  [/lorem|ipsum|dolor sit|duis aute/i, "placeholder (lorem ipsum) text"],
  [/\$\s?\d/, "a price"],
  [/\b(in stock|sold out|available now|limited|allocation)\b/i, "availability / allocation wording"],
  [/ignore (all|previous)|system prompt|as an ai/i, "instruction-like text"],
  [/\[(email|phone) removed\]/, "contact details (redacted)"],
  [/\b(member|account|password|order)\b/i, "account / order wording"],
];
console.log("\nFlags:");
let flagged = 0;
for (const p of r.pages) {
  const text = [p.title, ...p.chunks.map((c) => c.content)].join("\n");
  for (const [re, why] of FLAGS) {
    const m = re.exec(text);
    if (m) { flagged++; console.log(`  ${p.path}: ${why}: "${text.slice(Math.max(0, m.index - 40), m.index + 60).replace(/\s+/g, " ")}"`); }
  }
}
if (!flagged) console.log("  none");
if (process.argv.includes("--text")) {
  for (const p of r.pages) for (const c of p.chunks) console.log(`\n--- ${p.path} #${c.seq} [${c.heading ?? ""}]\n${c.content}`);
}
const out = arg("out");
if (out) { writeFileSync(out, JSON.stringify({ fetched_at: new Date().toISOString(), ...r }, null, 1)); console.log(`\nSaved ${out}`); }
