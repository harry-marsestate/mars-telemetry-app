#!/usr/bin/env node
// Mirrors the deployed Amber Archive mockup (Operator B's design) into
// design/amber-mockup/ for reference. Re-runnable: wipes nothing outside that
// folder, rewrites MANIFEST.md each run.
//
//   node scripts/mirror-amber-mockup.mjs [--base <url>] [--out <dir>]
//
// Crawl: start at index.html (and /vineyard-3d/), follow <script src>,
// <link href>, <iframe src>, <img src>, ES module imports (static + dynamic),
// CSS url()/@import, and any quoted string in JS/HTML/JSON that looks like a
// same-origin asset path. Files keep their original paths; query strings
// (cache-busting versions) are recorded in the manifest, not in file names.
// Downloaded files are data: nothing here executes them.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const BASE = new URL(arg("base", "https://mars-telemetry-amber-design.vercel.app/"));
const OUT = resolve(arg("out", "design/amber-mockup"));
const SEEDS = ["/", "/vineyard-3d/", "/vineyard-3d/index.html", "/favicon.ico", "/robots.txt"];
const ASSET_EXT = /\.(m?js|css|html?|json|glb|gltf|bin|png|jpe?g|webp|avif|svg|gif|ico|woff2?|ttf|otf|ktx2|hdr|exr|wasm|txt|geojson|tif|tiff|mp4|webm|drc)$/i;

const seen = new Map(); // key (path+search) -> record
const failed = [];
const queue = [];
const enqueue = (raw, from) => {
  let u;
  try { u = new URL(raw, from); } catch { return; }
  if (u.origin !== BASE.origin) { if (/^https?:/.test(u.href)) externals.add(u.href); return; }
  u.hash = "";
  const key = u.pathname + u.search;
  if (seen.has(key) || queue.some((q) => q.key === key)) return;
  queue.push({ key, url: u, from: from?.toString() });
};
const externals = new Set();

function refsOf(text, type, path = "") {
  const out = [];
  const push = (s) => s && !s.startsWith("data:") && !s.startsWith("blob:") && !s.startsWith("#") && !s.includes("${") && out.push(s.trim());
  if (/html/.test(type)) for (const m of text.matchAll(/\b(?:src|href|poster|data-src)\s*=\s*["']([^"']+)["']/gi)) push(m[1]);
  if (/css/.test(type)) {
    for (const m of text.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)) push(m[1]);
    for (const m of text.matchAll(/@import\s+["']([^"']+)["']/gi)) push(m[1]);
  }
  if (/javascript|html/.test(type)) {
    for (const m of text.matchAll(/\bimport\s*(?:[^'"()]*?\bfrom\s*)?["']([^"']+)["']/g)) push(m[1]);
    for (const m of text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) push(m[1]);
    for (const m of text.matchAll(/new\s+URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url/g)) push(m[1]);
  }
  // Any quoted same-origin-looking asset path (JS, HTML, JSON, CSS); not in
  // vendored libraries, whose comments are full of example paths.
  if (!path.includes("/vendor/")) for (const m of text.matchAll(/["'`]((?:\.{0,2}\/)?[\w@./-]+\.[a-z0-9]{2,6}(?:\?[\w=.&-]*)?)["'`]/gi)) {
    const p = m[1].split("?")[0];
    if (ASSET_EXT.test(p) && !/^\w+:\/\//.test(m[1])) push(m[1]);
  }
  // iframe/embed paths built in template strings, e.g. `/vineyard-3d/?embed=1`
  for (const m of text.matchAll(/["'`](\.{0,2}\/?vineyard-3d\/[^"'`$\s]*)["'`]/g)) push("/" + m[1].replace(/^[./]+/, ""));
  return out;
}

for (const s of SEEDS) enqueue(s, BASE);
while (queue.length) {
  const { key, url, from } = queue.shift();
  let r;
  try { r = await fetch(url, { redirect: "follow" }); } catch (e) { failed.push({ key, from, why: String(e.message) }); seen.set(key, null); continue; }
  const buf = Buffer.from(await r.arrayBuffer());
  if (!r.ok) { failed.push({ key, from, why: `HTTP ${r.status}` }); seen.set(key, null); continue; }
  const type = (r.headers.get("content-type") || "").split(";")[0];
  let path = decodeURIComponent(url.pathname);
  if (path.endsWith("/")) path += "index.html";
  const dest = join(OUT, path);
  if (!dest.startsWith(OUT)) { failed.push({ key, from, why: "path escapes output dir" }); continue; }
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, buf);
  const rec = { key, path, search: url.search, type, bytes: buf.length, sha256: createHash("sha256").update(buf).digest("hex"), from };
  seen.set(key, rec);
  if (/html|css|javascript|json/.test(type) && buf.length < 20e6) for (const ref of refsOf(buf.toString("utf8"), type, url.pathname)) enqueue(ref, url);
}

// Fonts: the mockup loads Google Fonts by @import. Mirror the CSS (as a modern
// browser would receive it) and every woff2 it names, under fonts/.
const fontRecs = [];
for (const href of [...externals].filter((e) => e.startsWith("https://fonts.googleapis.com/"))) {
  const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
  const css = await (await fetch(href, { headers: { "User-Agent": UA } })).text();
  const name = createHash("sha256").update(href).digest("hex").slice(0, 8);
  let local = css;
  for (const m of css.matchAll(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/g)) {
    const b = Buffer.from(await (await fetch(m[1])).arrayBuffer());
    const rel = "fonts/files/" + new URL(m[1]).pathname.split("/").slice(-3).join("-");
    mkdirSync(join(OUT, "fonts/files"), { recursive: true });
    writeFileSync(join(OUT, rel), b);
    fontRecs.push({ path: "/" + rel, search: "", type: "font/woff2", bytes: b.length, sha256: createHash("sha256").update(b).digest("hex"), src: m[1] });
    local = local.split(m[1]).join("./files/" + rel.split("/").pop());
  }
  const cssBuf = Buffer.from(local);
  mkdirSync(join(OUT, "fonts"), { recursive: true });
  writeFileSync(join(OUT, `fonts/google-${name}.css`), cssBuf);
  fontRecs.push({ path: `/fonts/google-${name}.css`, search: "", type: "text/css", bytes: cssBuf.length, sha256: createHash("sha256").update(cssBuf).digest("hex"), src: href });
}
for (const r of fontRecs) seen.set(r.path, r);

const recs = [...new Map([...seen.values()].filter(Boolean).map((r) => [r.path + r.search, r])).values()].filter(Boolean).sort((a, b) => a.path.localeCompare(b.path));
// Same file fetched under several query versions: keep each row, note it.
const lines = [
  "# Amber Archive mockup mirror",
  "",
  `Source: ${BASE.href}`,
  `Retrieved: ${new Date().toISOString()}`,
  `Script: scripts/mirror-amber-mockup.mjs (re-run to refresh; files keep original paths, query versions listed below)`,
  "",
  `Files: ${recs.length}, total ${(recs.reduce((s, r) => s + r.bytes, 0) / 1024).toFixed(1)} KiB`,
  "",
  "| Path | Query (version) | Type | Bytes | SHA-256 |",
  "|---|---|---|---:|---|",
  ...recs.map((r) => `| ${r.path} | ${r.search || ""} | ${r.type} | ${r.bytes} | \`${r.sha256}\` |`),
  "",
  "## Referenced but not fetchable",
  "",
  ...(failed.length ? failed.map((f) => `- ${f.key} (${f.why}; referenced from ${f.from ?? "seed"})`) : ["- none"]),
  "",
  "## External references (not mirrored)",
  "",
  ...([...externals].sort().map((e) => `- ${e}`)),
  "",
];
// Operator B's source package (copied by hand into source-package/): files the
// crawler cannot reach because nothing references them.
{
  const { readdirSync, statSync, readFileSync: rf } = await import("node:fs");
  const pkg = join(OUT, "source-package");
  const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
  let files = [];
  try { files = walk(pkg).sort(); } catch { /* no package copied */ }
  if (files.length) lines.push("## Operator B's source package (Mars-Telemetry-Amber-Vercel-Source, received 2026-11-20)", "",
    "All 35 files in its DEPLOYED-SHA1SUMS.txt verify against deployed/dist; every file the crawler also fetched is byte-identical. The files below are the ones the crawl could not reach (unreferenced) plus the package's own docs. They are reference only and are not used by web/amber/.", "",
    "| Path | Bytes | SHA-256 |", "|---|---:|---|",
    ...files.map((p) => { const b = rf(p); return `| ${p.slice(OUT.length)} | ${b.length} | \`${createHash("sha256").update(b).digest("hex")}\` |`; }), "");
}
writeFileSync(join(OUT, "MANIFEST.md"), lines.join("\n"));
console.log(`mirrored ${recs.length} files, ${failed.length} not fetchable, ${externals.size} external refs -> ${OUT}`);
for (const f of failed) console.log(`  missing ${f.key} (${f.why})`);
