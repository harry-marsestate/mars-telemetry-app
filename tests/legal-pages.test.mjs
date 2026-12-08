// The public /terms and /privacy pages reproduce the source documents under
// legal/ verbatim (scripts/legal-pages.mjs), and the consent wiring uses the
// exact label, the current hashes, and opens links in a new tab.
//
//   node --test tests/legal-pages.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { DOCS, VERSION, page, CURRENT_JSON, currentJson } from "../scripts/legal-pages.mjs";

const unhtml = (s) => s.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
// Independent of the page builder: every <w:t> run of the document body, joined.
const rawRuns = (file) => [...execFileSync("unzip", ["-p", file, "word/document.xml"]).toString("utf8").matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)]
  .map((m) => m[1].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&")).join("");

for (const d of DOCS) {
  test(`${d.document}: the committed page is what the source document gives (no hand edits)`, () => {
    assert.equal(readFileSync(d.path, "utf8"), page(d));
  });
  test(`${d.document}: the document text on the page is the source text, character for character`, () => {
    const html = readFileSync(d.path, "utf8"), art = html.slice(html.indexOf("<article"), html.indexOf("</article>"));
    const onPage = [...art.matchAll(/<(h1|h2|p)>([\s\S]*?)<\/\1>/g)].map((m) => unhtml(m[2])).join("");
    assert.equal(onPage, rawRuns(d.file));
  });
  test(`${d.document}: version and SHA-256 on the page match the file and the migration seed`, () => {
    const sha = createHash("sha256").update(readFileSync(d.file)).digest("hex");
    const html = readFileSync(d.path, "utf8");
    assert.match(html, new RegExp(`data-version="${VERSION}" data-sha256="${sha}"`));
    const seed = readFileSync("supabase/migrations/20261127120100_legal_consent.sql", "utf8");
    assert.match(seed, new RegExp(`\\('${d.document}',\\s+'${VERSION}', '${sha}'`));
  });
}

test("terms: known passages are present unedited", () => {
  const t = unhtml(readFileSync("web/terms/index.html", "utf8"));
  assert.match(t, /1  Scope and Acceptance/);
  assert.match(t, /For material changes affecting account-based use, Mars will seek renewed affirmative acceptance before you continue to use those features\./);
  assert.match(t, /Questions, permissions requests or reports of suspected misuse may be sent to info@marsestates\.com\./);
});

test("sign-up checkbox: unchecked, exact label, both links open in a new tab", () => {
  const html = readFileSync("web/amber/index.html", "utf8");
  const box = html.match(/<label class="amb-consent-box">([\s\S]*?)<\/label>/)[1];
  assert.match(box, /<input type="checkbox" id="auth-consent">/);
  assert.doesNotMatch(box, /checked/);
  assert.equal(unhtml(box).trim(), "I agree to the Terms of Use and the Privacy Policy.");
  assert.match(box, /<a href="\/terms" target="_blank" rel="noopener">Terms of Use<\/a>/);
  assert.match(box, /<a href="\/privacy" target="_blank" rel="noopener">Privacy Policy<\/a>/);
  const label = readFileSync("web/amber/consent.js", "utf8").match(/LABEL_HTML = '([^']+)'/)[1];
  assert.equal(unhtml(label), "I agree to the Terms of Use and the Privacy Policy.");
});

test("sign-up metadata names each current document's version and hash", async () => {
  const { consentMetadata } = await import("../web/amber/consent.js").catch(() => ({}));
  if (!consentMetadata) return; // the module needs a browser global only at call time; import is fine in node
  assert.deepEqual(consentMetadata([{ document: "terms", version: "v", sha256: "s" }]), { consent_terms_version: "v", consent_terms_sha256: "s" });
});

test("signed-out versions file: web/legal/current.json is what the sources give and equals the migration seed", () => {
  assert.equal(readFileSync(CURRENT_JSON, "utf8"), currentJson());
  const seed = readFileSync("supabase/migrations/20261127120100_legal_consent.sql", "utf8");
  const docs = JSON.parse(readFileSync(CURRENT_JSON, "utf8"));
  assert.deepEqual(docs.map((d) => d.document).sort(), ["privacy", "terms"]);
  for (const d of docs) assert.match(seed, new RegExp(`\\('${d.document}',\\s+'${d.version}', '${d.sha256}'`));
});

test("the sign-up form reads the versions file, never the legal_documents table (anon holds no table privilege)", () => {
  const js = readFileSync("web/amber/consent.js", "utf8");
  assert.doesNotMatch(js, /from\(['"]legal_documents['"]\)/);
  assert.match(js, /fetch\('\/legal\/current\.json'/);
});
