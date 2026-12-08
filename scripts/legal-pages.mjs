// Builds the public /terms and /privacy pages from the source documents under
// legal/ (the source of truth). The wording is reproduced VERBATIM: every
// paragraph's text exactly as in the .docx (spacing kept with pre-wrap), only
// HTML-escaped; Title -> h1, Heading1 -> h2, other paragraphs -> p. Nothing is
// edited, reflowed or added inside the document. Outside it, the page carries
// the Mars Telemetry header, the version (publish date) and the source file's
// SHA-256 (public.legal_documents), and links to the other document. The
// <head> also carries the link preview tags (scripts/link-preview.mjs).
// The Word page footer ("MARS TELEMETRY | <page number>") is print layout, not
// wording, and is not reproduced.
//
// It also writes web/legal/current.json: [{document, version, sha256}] for each
// current document. The signed-out sign-up form reads it (anon holds no table
// privilege, so it cannot read public.legal_documents; migration
// 20261128120000). The server still checks the accepted versions and hashes
// against public.legal_documents, so a stale file can only cause the
// acceptance step at first sign-in, never a wrong consent record.
//
//   node scripts/legal-pages.mjs            # write the pages
//   node scripts/legal-pages.mjs --check    # fail if the pages differ from what the sources give
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ORIGIN, tags as previewTags } from "./link-preview.mjs";

export const DOCS = [
  { document: "terms", file: "legal/Mars Telemetry Terms of Use.docx", path: "web/terms/index.html", url: "/terms", other: ["/privacy", "Privacy Policy"] },
  { document: "privacy", file: "legal/Mars Telemetry Privacy Policy.docx", path: "web/privacy/index.html", url: "/privacy", other: ["/terms", "Terms of Use"] },
];
export const VERSION = "2026-11-22"; // publish date (the documents say "Effective upon publication")
const root = new URL("../", import.meta.url);
const unxml = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
export const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// [{ style, text }] in document order, from word/document.xml.
export function paragraphs(file) {
  const xml = execFileSync("unzip", ["-p", fileURLToPath(new URL(file, root)), "word/document.xml"], { maxBuffer: 1 << 24 }).toString("utf8");
  const body = xml.slice(xml.indexOf("<w:body>"));
  return [...body.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map(([p]) => {
    const style = p.match(/<w:pStyle w:val="([^"]+)"/)?.[1] || "Normal";
    let text = "";
    for (const m of p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>|<w:cr\/>/g)) text += m[1] !== undefined ? unxml(m[1]) : m[0] === "<w:tab/>" ? "\t" : "\n";
    return { style, text };
  }).filter((p) => p.text.length);
}
export const CURRENT_JSON = "web/legal/current.json";
export const currentJson = () => JSON.stringify(DOCS.map((d) => ({ document: d.document, version: VERSION, sha256: sha256(d.file) })), null, 2) + "\n";
export const sha256 = (file) => createHash("sha256").update(readFileSync(new URL(file, root))).digest("hex");

export function page(doc) {
  const ps = paragraphs(doc.file), title = ps.find((p) => p.style === "Title")?.text || doc.document;
  const body = ps.map((p) => p.style === "Title" ? `<h1>${esc(p.text)}</h1>` : p.style.startsWith("Heading") ? `<h2>${esc(p.text)}</h2>` : `<p>${esc(p.text)}</p>`).join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Mars Telemetry</title>
<meta name="description" content="${esc(title)}">
${previewTags({ title, description: title, url: ORIGIN + doc.url })}
<link rel="stylesheet" href="/amber/css/fonts.css">
<style>
:root{color-scheme:dark;--bg:#100b07;--line:#50341e;--amber:#ffb45f;--ink:#f0d5a9;--muted:#bd9367}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:13px/1.85 'IBM Plex Mono',monospace}
header,footer{max-width:780px;margin:0 auto;padding:28px 24px;display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;font-size:10px;letter-spacing:.08em;color:var(--muted)}
header{border-bottom:1px solid var(--line)}footer{border-top:1px solid var(--line);margin-top:40px}
a{color:var(--amber)}header a{text-decoration:none;letter-spacing:.12em}
main{max-width:780px;margin:0 auto;padding:12px 24px 0}
.legal-doc h1,.legal-doc h2,.legal-doc p{white-space:pre-wrap;overflow-wrap:anywhere}
.legal-doc h1{font:400 30px/1.2 'Space Grotesk','IBM Plex Mono',sans-serif;margin:28px 0 8px;color:var(--ink)}
.legal-doc h2{font-size:12px;font-weight:500;letter-spacing:.06em;text-transform:uppercase;color:var(--amber);margin:32px 0 10px}
.legal-doc p{margin:0 0 14px}
.legal-meta{font-size:10px;color:var(--muted);overflow-wrap:anywhere}
@media(max-width:520px){body{font-size:12px}.legal-doc h1{font-size:24px}header,footer,main{padding-left:16px;padding-right:16px}}
</style>
</head>
<body>
<header><a href="/">MARS TELEMETRY</a><a href="${doc.other[0]}">${esc(doc.other[1].toUpperCase())}</a></header>
<main>
<article class="legal-doc" data-document="${doc.document}" data-version="${VERSION}" data-sha256="${sha256(doc.file)}">
${body}
</article>
</main>
<footer><span class="legal-meta">Version ${VERSION} · SHA-256 of the source document ${sha256(doc.file)}</span><a href="${doc.other[0]}">${esc(doc.other[1])}</a></footer>
</body>
</html>
`;
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const check = process.argv.includes("--check");
  let bad = 0;
  for (const d of DOCS) {
    const html = page(d), out = new URL(d.path, root);
    if (check) { let cur = ""; try { cur = readFileSync(out, "utf8"); } catch {} if (cur !== html) { console.log(`out of date: ${d.path}`); bad++; } }
    else { mkdirSync(new URL(".", out), { recursive: true }); writeFileSync(out, html); console.log(`wrote ${d.path} (${d.document} ${VERSION} sha256 ${sha256(d.file).slice(0, 12)}…)`); }
  }
  {
    const json = currentJson(), out = new URL(CURRENT_JSON, root);
    if (check) { let cur = ""; try { cur = readFileSync(out, "utf8"); } catch {} if (cur !== json) { console.log(`out of date: ${CURRENT_JSON}`); bad++; } }
    else { mkdirSync(new URL(".", out), { recursive: true }); writeFileSync(out, json); console.log(`wrote ${CURRENT_JSON}`); }
  }
  if (check) console.log(bad ? `${bad} file(s) out of date` : "up to date");
  process.exit(bad ? 1 : 0);
}
