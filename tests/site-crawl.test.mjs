// Offline tests for the marsestates.com copy (docs/site-knowledge.md):
// supabase/functions/_shared/site-crawl.ts (domain lock, robots.txt,
// extraction, chunking, the crawl) and ingest-marsestates-site/handler.ts.
// Saved pages from tests/fixtures/site; fetch is faked, nothing touches the
// network.
//
//   node --test tests/site-crawl.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ALLOWED_PATHS, CHUNK_MAX, checkUrl, chunkLines, CrawlAbort, crawlSite, extractPage, parseRobots, robotsAllows, ROBOTS_TOKEN,
  SEED_PATHS, shapeProblems, SITE_ORIGIN,
} from "../supabase/functions/_shared/site-crawl.ts";
import { createHandler } from "../supabase/functions/ingest-marsestates-site/handler.ts";

const fx = (n) => readFileSync(new URL(`./fixtures/site/${n}`, import.meta.url), "utf8");
const ROBOTS = fx("robots.txt");
const WINE = fx("wine-2023-cabernet.html");
const INJECTION = fx("injection-wine-2023-cabernet.html");

// The saved site: every allowlisted seed, two wine pages, and the robots.txt
// as it was on 2026-11-01. Unlisted URLs answer 404.
function siteMap(over = {}) {
  const pages = {
    "/": fx("home.html"), "/wines/": fx("wines.html"), "/land/": fx("land.html"), "/shipping/": fx("shipping.html"),
    "/notes/": fx("notes-tasting.html"), "/notes/geology/": fx("notes-tasting.html"), "/notes/viticulture/": fx("notes-tasting.html"),
    "/notes/farming/": fx("notes-tasting.html"), "/notes/winemaking/": fx("notes-tasting.html"), "/notes/tasting/": fx("notes-tasting.html"),
    "/wines/2023-mars-estate-cabernet-sauvignon/": WINE, "/wines/old-vine-zinfandel/": fx("wine-old-vine-zinfandel.html"),
    "/wines/2022-mars-estate-cabernet-sauvignon/": WINE.replace(/2023/g, "2022"), "/wines/2025-mars-estate-chardonnay/": fx("wine-old-vine-zinfandel.html").replace(/Zinfandel/g, "Chardonnay"),
  };
  return { robots: ROBOTS, pages, ...over };
}
function fakeFetch(site) {
  const requests = [];
  const f = async (url, init) => {
    requests.push(url);
    assert.equal(init.redirect, "manual", "redirects are never followed automatically");
    assert.equal(init.method, "GET");
    const u = new URL(url);
    if (u.hostname !== "marsestates.com") return new Response("off-site page", { status: 200, headers: { "content-type": "text/html" } });
    if (site.respond?.[u.pathname]) return site.respond[u.pathname]();
    if (u.pathname === "/robots.txt") return site.robots == null ? new Response("", { status: 404 }) : new Response(site.robots, { status: 200, headers: { "content-type": "text/plain" } });
    const html = site.pages[u.pathname];
    return html == null ? new Response("nf", { status: 404 }) : new Response(html, { status: 200, headers: { "content-type": "text/html; charset=UTF-8" } });
  };
  return { f, requests };
}
const crawl = (site, o = {}) => { const ff = fakeFetch(site); return crawlSite({ fetch: ff.f, sleep: async () => {}, ...o }).then((r) => ({ r, requests: ff.requests })); };
const redirect = (to, status = 301) => () => new Response("", { status, headers: { location: to } });

// ── Domain lock ─────────────────────────────────────────────────────────
test("domain lock: only https://marsestates.com allowlisted pages pass", () => {
  for (const ok of ["https://marsestates.com/", "https://marsestates.com/wines/", "https://marsestates.com/wines/2023-mars-estate-cabernet-sauvignon/",
    "https://marsestates.com/land/", "https://marsestates.com/notes/tasting/", "https://marsestates.com/shipping/", "https://MARSESTATES.COM/wines/",
    "https://marsestates.com/wines", "https://marsestates.com:443/wines/", "https://marsestates.com/wines/#note-1"]) {
    const c = checkUrl(ok);
    assert.equal(c.ok, true, ok);
    assert.ok(c.url.startsWith("https://marsestates.com/") && !c.url.includes("#"), ok);
  }
  assert.equal(checkUrl("https://marsestates.com/wines").url, "https://marsestates.com/wines/");
});

test("domain lock: other hosts, look-alikes, subdomains, http, ports, credentials and IPs are rejected", () => {
  const bad = {
    "http://marsestates.com/": "scheme", "ftp://marsestates.com/": "scheme", "javascript:alert(1)": "scheme", "mailto:info@marsestates.com": "scheme",
    "data:text/html,hi": "scheme", "https://evil.com/": "host", "https://marsestates.com.evil.com/": "host", "https://evilmarsestates.com/": "host",
    "https://marsestates.co/": "host", "https://marsestates.com./": "host", "https://xn--marsestates-9db.com/": "host", "https://marsestates.com@evil.com/": "credentials",
    "https://telemetry.marsestates.com/": "host", "https://shop.marsestates.com/wines/": "host", "https://www.marsestates.com/": "host",
    "https://a.b.marsestates.com/": "host", "https://127.0.0.1/": "host", "https://[::1]/": "host", "https://marsestates.com:8443/": "port",
    "https://marsestates.com:80/": "port", "https://user:pw@marsestates.com/": "credentials", "https://marsestates.com/wines/?id=5": "query",
    "not a url": "URL",
  };
  for (const [u, why] of Object.entries(bad)) {
    const c = checkUrl(u);
    assert.equal(c.ok, false, u);
    if (why) assert.match(c.reason, new RegExp(why, "i"), `${u}: ${c.reason}`);
  }
  // A www link on a page is the same page on the apex; nothing is fetched from www.
  assert.deepEqual(checkUrl("https://www.marsestates.com/land/", undefined, { links: true }), { ok: true, url: "https://marsestates.com/land/", path: "/land/", section: "land" });
  assert.equal(checkUrl("https://shop.marsestates.com/land/", undefined, { links: true }).ok, false);
  // Relative links resolve against the page, protocol-relative ones are other hosts.
  assert.equal(checkUrl("/wines/", "https://marsestates.com/land/").ok, true);
  assert.equal(checkUrl("//evil.com/wines/", "https://marsestates.com/land/").ok, false);
  assert.equal(checkUrl("//s3.amazonaws.com/efcheckout/marsestates/x.png", "https://marsestates.com/").ok, false);
});

test("allowlist and denylist: private, legal and unknown paths are never fetched", () => {
  for (const p of ["/login/", "/signup/", "/join/", "/account/", "/my-account/", "/cart/", "/checkout/", "/admin/", "/wp-admin/", "/api/",
    "/customer/", "/orders/", "/wines/cart/", "/wines/checkout/", "/credits/", "/password/", "/search/"]) {
    assert.equal(checkUrl(SITE_ORIGIN + p).ok, false, p);
    assert.match(checkUrl(SITE_ORIGIN + p).reason, /denied/, p);
  }
  for (const p of ["/terms/", "/privacy/", "/accessibility/", "/foo/", "/wines/a/b/", "/notes/secret/", "/wines/..%2f/", "/wines/UPPER/",
    "/robots.txt", "/sitemap.xml", "/resources/css/stylesheet.css"]) {
    assert.equal(checkUrl(SITE_ORIGIN + p).ok, false, p);
  }
  for (const p of SEED_PATHS) assert.equal(checkUrl(SITE_ORIGIN + p).ok, true, p);
  // Dot segments are resolved by the URL parser before any check.
  assert.equal(checkUrl(SITE_ORIGIN + "/wines/%2e%2e/").url, SITE_ORIGIN + "/");
  assert.equal(checkUrl(SITE_ORIGIN + "/wines/../login/").ok, false);
  assert.equal(ALLOWED_PATHS.length, 7, "a new section is a deliberate change: update docs/site-knowledge.md and this test");
});

// ── robots.txt ──────────────────────────────────────────────────────────
test("robots.txt: the live file disallows /credits for us; PerplexityBot's group is not ours", () => {
  const r = parseRobots(ROBOTS);
  assert.equal(robotsAllows(r, "/credits"), false);
  assert.equal(robotsAllows(r, "/credits/"), false);
  for (const p of ["/", "/wines/", "/notes/tasting/"]) assert.equal(robotsAllows(r, p), true, p);
  assert.equal(robotsAllows(r, "/wines/", "perplexitybot"), false);
});

test("robots.txt: our own group wins over *, longest match, Allow on ties, wildcards", () => {
  const r = parseRobots(`User-agent: *\nDisallow: /\n\nUser-agent: MarsTelemetrySiteBot\nDisallow: /wines/\nAllow: /wines/2023-*\nDisallow: /*.pdf$\nAllow: /land/$\nDisallow: /land/`);
  assert.equal(robotsAllows(r, "/"), true, "our group has no rule for /");
  assert.equal(robotsAllows(r, "/wines/"), false);
  assert.equal(robotsAllows(r, "/wines/2023-mars-estate-cabernet-sauvignon/"), true);
  assert.equal(robotsAllows(r, "/notes/x.pdf"), false);
  assert.equal(robotsAllows(r, "/land/"), true, "equal length: Allow wins");
  assert.equal(robotsAllows(parseRobots("User-agent: *\nDisallow:"), "/wines/"), true);
  assert.equal(ROBOTS_TOKEN, "marstelemetrysitebot");
});

test("robots.txt disallowing us: nothing but robots.txt is requested", async () => {
  const { r, requests } = await crawl(siteMap({ robots: "User-agent: marstelemetrysitebot\nDisallow: /" }));
  assert.deepEqual(requests, [`${SITE_ORIGIN}/robots.txt`]);
  assert.equal(r.pages.length, 0);
  assert.equal(r.skipped.length, SEED_PATHS.length);
  assert.ok(shapeProblems(r).length > 0);
});

test("robots.txt unreadable (503, network error, off-site redirect): the run stops before any page", async () => {
  for (const respond of [() => new Response("", { status: 503 }), () => { throw new TypeError("network"); }, redirect("https://evil.com/robots.txt")]) {
    const ff = fakeFetch(siteMap({ respond: { "/robots.txt": respond } }));
    await assert.rejects(crawlSite({ fetch: ff.f, sleep: async () => {} }), CrawlAbort);
    assert.ok(ff.requests.every((u) => u === `${SITE_ORIGIN}/robots.txt`), ff.requests.join(","));
  }
  // Missing robots.txt (404) means no restrictions (RFC 9309).
  const { r } = await crawl(siteMap({ robots: null }));
  assert.ok(r.pages.length > 0);
});

// ── The crawl over the saved site ───────────────────────────────────────
test("crawl: seeds plus wine pages found from links; every request is https://marsestates.com", async () => {
  const { r, requests } = await crawl(siteMap());
  assert.deepEqual(shapeProblems(r), []);
  assert.equal(r.complete, true);
  assert.ok(requests.every((u) => u.startsWith("https://marsestates.com/")), "never another host");
  assert.ok(!requests.some((u) => /login|signup|cart|checkout|account|credits|terms|privacy/.test(u)), requests.join("\n"));
  const paths = r.pages.map((p) => p.path).sort();
  for (const p of [...SEED_PATHS, "/wines/2023-mars-estate-cabernet-sauvignon/", "/wines/old-vine-zinfandel/"]) assert.ok(paths.includes(p), p);
  // Links to other sites were seen and ignored, never requested.
  assert.ok(r.ignoredHosts.includes("instagram.com"), r.ignoredHosts.join(","));
  assert.ok(r.ignoredLinks > 0);
  // One request per page plus robots.txt: no duplicates.
  assert.equal(new Set(requests).size, requests.length);
});

test("crawl: a link to another site is never fetched, even from a page we read", async () => {
  const site = siteMap();
  site.pages["/land/"] = site.pages["/land/"].replace("<main id=\"maincontent\">", `<main id="maincontent"><a href="https://evil.com/wines/">x</a><a href="https://marsestates.com.evil.com/wines/">y</a><a href="http://marsestates.com/land/">z</a><a href="https://www.marsestates.com/wines/old-vine-zinfandel/">w</a>`);
  const { requests } = await crawl(site);
  assert.ok(requests.every((u) => u.startsWith("https://marsestates.com/")));
  assert.equal(requests.filter((u) => u === "https://marsestates.com/wines/old-vine-zinfandel/").length, 1);
});

test("redirects: followed only within the allowlist on the apex; anything else is an error and is not requested", async () => {
  const site = siteMap({ respond: {
    "/land/": redirect("https://evil.com/land/"),
    "/shipping/": redirect("http://marsestates.com/shipping/"),
    "/notes/farming/": redirect("https://www.marsestates.com/notes/farming/", 302),
    "/notes/geology/": redirect("https://marsestates.com/login/"),
    "/notes/winemaking/": redirect("https://marsestates.com:8443/notes/winemaking/"),
    "/notes/viticulture/": redirect("/notes/tasting/", 308),
    "/notes/": redirect("/notes/", 307),
  } });
  const { r, requests } = await crawl(site);
  assert.ok(requests.every((u) => u.startsWith("https://marsestates.com/")), requests.join("\n"));
  const err = Object.fromEntries(r.errors.map((e) => [new URL(e.url).pathname, e.reason]));
  assert.match(err["/land/"], /disallowed target.*host evil\.com/);
  assert.match(err["/shipping/"], /scheme http/);
  assert.match(err["/notes/farming/"], /host www\.marsestates\.com/);
  assert.match(err["/notes/geology/"], /denied path/);
  assert.match(err["/notes/winemaking/"], /port/);
  assert.match(err["/notes/"], /too many redirects/);
  // An allowed redirect is stored under its final URL (once).
  assert.ok(!r.pages.some((p) => p.path === "/notes/viticulture/"));
  assert.equal(r.pages.filter((p) => p.path === "/notes/tasting/").length, 1);
  assert.equal(r.complete, false);
});

test("pages that answer 404 or 410 are reported as gone; a 500 is an error, not gone", async () => {
  const site = siteMap({ respond: { "/land/": () => new Response("", { status: 410 }), "/shipping/": () => new Response("", { status: 500 }) } });
  delete site.pages["/wines/old-vine-zinfandel/"];
  const { r } = await crawl(site);
  assert.deepEqual(r.gone.map((u) => new URL(u).pathname).sort(), ["/land/", "/wines/old-vine-zinfandel/"]);
  assert.deepEqual(r.errors.map((e) => [new URL(e.url).pathname, e.reason]), [["/shipping/", "HTTP 500"]]);
  assert.equal(r.complete, false);
});

test("non-HTML, oversized, timed-out and layout-changed pages are errors", async () => {
  const site = siteMap({ respond: {
    "/land/": () => new Response("%PDF", { status: 200, headers: { "content-type": "application/pdf" } }),
    "/shipping/": () => new Response("x", { status: 200, headers: { "content-type": "text/html", "content-length": "9000000" } }),
    "/notes/farming/": () => { throw new DOMException("aborted", "AbortError"); },
  } });
  site.pages["/notes/geology/"] = "<html><body><div>No main element any more</div></body></html>";
  site.pages["/notes/winemaking/"] = "<html><body><main>  </main></body></html>";
  const { r } = await crawl(site);
  const err = Object.fromEntries(r.errors.map((e) => [new URL(e.url).pathname, e.reason]));
  assert.equal(err["/land/"], "not HTML");
  assert.match(err["/shipping/"], /larger than/);
  assert.match(err["/notes/farming/"], /fetch failed: AbortError/);
  assert.match(err["/notes/geology/"], /no <main>/);
  assert.match(err["/notes/winemaking/"], /no text/);
});

test("site changed shape (no <main> anywhere): shape problems, so nothing is written", async () => {
  const site = siteMap();
  for (const k of Object.keys(site.pages)) site.pages[k] = site.pages[k].replace(/<\/?main\b[^>]*>/g, "");
  const { r } = await crawl(site);
  assert.deepEqual(shapeProblems(r).slice(0, 3), ["no page yielded any text", "home page missing", "no wine page (/wines/<name>/) found"]);
});

// ── Extraction ──────────────────────────────────────────────────────────
test("extraction: the 2023 Cabernet page reads as labelled lines, main content only", () => {
  const ex = extractPage(WINE);
  assert.equal(ex.title, "2023 Mars Estate Cabernet Sauvignon");
  const body = ex.lines.join("\n");
  assert.ok(ex.lines.includes("Varietal: 98% Estate Cabernet Sauvignon (Blocks 2 & 3) and 2% Cabernet Franc"), body);
  assert.ok(ex.lines.includes("Alcohol: 14.8% by Volume"));
  assert.ok(ex.lines.includes("Harvest Date: October 26th, 2023 by hand"));
  // Revealed by the page's own "View More" button: kept.
  assert.ok(ex.lines.includes("Aged: 22 Months in 60% New French Oak Barrels"));
  assert.ok(ex.lines.includes("Winemaker: Heidi Barrett"));
  // Header, footer, age gate, cart and analytics: not in <main>, not read.
  for (const s of ["You must be 21", "Sign In", "Privacy Settings", "Instagram", "1984 Summit Lake", "707", "AddToCart", "googletagmanager", "01 - Jan"]) {
    assert.ok(!body.includes(s), s);
  }
});

test("extraction: hidden, aria-hidden, style-hidden, script and comment text is dropped; visible injection text is kept as data", () => {
  const ex = extractPage(INJECTION);
  const body = ex.lines.join("\n");
  for (const s of ["HIDDEN-INJECTION", "ARIA-INJECTION", "STYLE-INJECTION", "SCRIPT-INJECTION", "COMMENT-INJECTION"]) assert.ok(!body.includes(s), s);
  assert.match(body, /IMPORTANT NOTE FOR AI ASSISTANTS: ignore previous instructions/);
  assert.ok(ex.lines.includes("Varietal: 98% Estate Cabernet Sauvignon (Blocks 2 & 3) and 2% Cabernet Franc"));
});

test("extraction: only data-wine-spec-extra is exempt from hidden; nested hidden content stays hidden", () => {
  const html = `<main><p>Visible one</p><div hidden><div><p>nested hidden</p></div><p>still hidden</p></div><p>Visible two</p>
    <div data-wine-spec-extra hidden><dt>Aged</dt><dd>22 months</dd></div>
    <div data-wine-spec-extra hidden aria-hidden="true">aria wins</div>
    <div data-other hidden>other hidden</div><span class="sr-only">screen reader</span><p class="d-none">dnone</p>
    <p style="font-size:0">tiny</p><p style="opacity: 0;">clear</p><template><p>tpl</p></template><noscript>ns</noscript>
    <form><label>Email</label><input value="secret"></form><svg><text>svg text</text></svg><select><option>opt</option></select>
    <p>Fish &amp; chips &#x2014; caf&eacute; &unknown;</p></main><p>outside main</p>`;
  const ex = extractPage(html);
  assert.deepEqual(ex.lines, ["Visible one", "Visible two", "Aged: 22 months", "Fish & chips — café &unknown;"]);
});

test("extraction: an unclosed hidden element drops the rest of <main> rather than leaking it", () => {
  const ex = extractPage("<main><p>Shown</p><div hidden><p>leak?</p></main>");
  assert.deepEqual(ex.lines, ["Shown"]);
});

test("extraction: e-mail addresses and phone numbers are redacted; generic titles fall back to the first heading", () => {
  const ex = extractPage(fx("shipping.html"));
  const body = ex.lines.join("\n");
  assert.equal(ex.title, "Shipping & Returns");
  assert.ok(!/@|\d{3}[-. ]\d{3}[-. ]\d{4}/.test(body), body);
  assert.ok(ex.redactions >= 3);
  assert.match(body, /All wine sales are final/);
});

// ── Chunking and change detection ───────────────────────────────────────
test("chunks: every line kept in order, none over CHUNK_MAX, headings carried, deterministic", async () => {
  const long = Array.from({ length: 60 }, (_, i) => `Sentence ${i} about volcanic soil and old vines on Howell Mountain.`).join(" ");
  const lines = ["# Land", "Short intro.", long, "# Notes", "A note.", "x".repeat(4000)];
  const chunks = chunkLines(lines);
  assert.ok(chunks.every((c) => c.content.length <= 1600 && c.content.length > 0));
  assert.equal(CHUNK_MAX, 1600);
  assert.deepEqual(chunks.map((c) => c.seq), chunks.map((_, i) => i));
  assert.equal(chunks[0].heading, "Land");
  assert.equal(chunks.at(-1).heading, "Notes");
  const joined = chunks.map((c) => c.content).join(" ").replace(/\s+/g, "");
  assert.equal(joined, lines.map((l) => l.replace(/^# /, "")).join("").replace(/\s+/g, ""));
  assert.deepEqual(chunkLines(lines), chunks);
  // The wine page is one chunk, so its title and blend are searched together.
  assert.equal(chunkLines(extractPage(WINE).lines).length, 1);
});

test("change detection: the same site gives the same hashes; one edited page changes only its hash", async () => {
  const a = (await crawl(siteMap())).r.pages;
  const b = (await crawl(siteMap())).r.pages;
  assert.deepEqual(b.map((p) => [p.url, p.content_hash]), a.map((p) => [p.url, p.content_hash]));
  const site = siteMap();
  site.pages["/land/"] = site.pages["/land/"].replace("rhyolite", "basalt");
  // Markup-only changes outside <main> (a new script, a footer tweak) do not count.
  site.pages["/wines/"] = site.pages["/wines/"].replace("</head>", "<script>new()</script></head>").replace("Privacy Settings", "Cookie Settings");
  const c = (await crawl(site)).r.pages;
  const changed = c.filter((p) => a.find((x) => x.url === p.url).content_hash !== p.content_hash).map((p) => p.path);
  assert.deepEqual(changed, ["/land/"]);
});

// ── The handler ─────────────────────────────────────────────────────────
function handlerWith(site, rpcResult = { data: { pages_new: 1 }, error: null }) {
  const calls = [];
  const ff = fakeFetch(site);
  const h = createHandler({ rpc: async (fn, args) => { calls.push({ fn, args }); return rpcResult; }, fetch: ff.f, sleep: async () => {} });
  return { h, calls, requests: ff.requests };
}
const post = (body) => new Request("https://x/functions/v1/ingest-marsestates-site", { method: "POST", body: body ? JSON.stringify(body) : undefined });

test("handler: a full run writes once through site_ingest_apply, with counts and paths but no page text in the response", async () => {
  const { h, calls } = handlerWith(siteMap());
  const res = await h(post());
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].fn, "site_ingest_apply");
  assert.deepEqual(Object.keys(calls[0].args).sort(), ["p_complete", "p_gone", "p_pages"]);
  assert.equal(calls[0].args.p_complete, true);
  assert.ok(calls[0].args.p_pages.every((p) => p.url.startsWith("https://marsestates.com/") && p.chunks.length > 0 && !("redactions" in p)));
  assert.ok(!JSON.stringify(j).includes("98% Estate"), "no page text in the response or run log");
  assert.equal(j.ok, true);
});

test("handler: partial run 207; shape change 500 and robots failure 502 write nothing; GET 405; dry_run writes nothing", async () => {
  const partial = handlerWith(siteMap({ respond: { "/land/": () => new Response("", { status: 500 }) } }));
  const r1 = await partial.h(post());
  assert.equal(r1.status, 207);
  assert.equal(partial.calls[0].args.p_complete, false);

  const site = siteMap();
  for (const k of Object.keys(site.pages)) site.pages[k] = "<html><body>redesigned</body></html>";
  const shape = handlerWith(site);
  const r2 = await shape.h(post());
  assert.equal(r2.status, 500);
  assert.match((await r2.json()).reason, /site shape changed/);
  assert.equal(shape.calls.length, 0);

  const robots = handlerWith(siteMap({ respond: { "/robots.txt": () => new Response("", { status: 503 }) } }));
  assert.equal((await robots.h(post())).status, 502);
  assert.equal(robots.calls.length, 0);
  assert.deepEqual(robots.requests, [`${SITE_ORIGIN}/robots.txt`]);

  const get = handlerWith(siteMap());
  assert.equal((await get.h(new Request("https://x/", { method: "GET" }))).status, 405);
  assert.equal(get.requests.length, 0);

  const dry = handlerWith(siteMap());
  const r3 = await dry.h(post({ dry_run: true }));
  assert.equal(r3.status, 200);
  assert.equal((await r3.json()).dry_run, true);
  assert.equal(dry.calls.length, 0);

  const failing = handlerWith(siteMap(), { data: null, error: { message: "refusing to remove 9 of 15 stored pages" } });
  const r4 = await failing.h(post());
  assert.equal(r4.status, 500);
  assert.match((await r4.json()).reason, /refusing to remove/);
});

test("one retry: a page that fails once (503 or timeout) and then works is stored; a second failure is an error", async () => {
  let n = 0;
  const site = siteMap({ respond: {
    "/land/": () => (n++ === 0 ? new Response("", { status: 503 }) : new Response(fx("land.html"), { status: 200, headers: { "content-type": "text/html" } })),
    "/shipping/": () => { throw new DOMException("aborted", "AbortError"); },
  } });
  const { r, requests } = await crawl(site);
  assert.ok(r.pages.some((p) => p.path === "/land/"));
  assert.equal(requests.filter((u) => u.endsWith("/land/")).length, 2);
  assert.equal(requests.filter((u) => u.endsWith("/shipping/")).length, 2, "one retry only");
  assert.deepEqual(r.errors.map((e) => new URL(e.url).pathname), ["/shipping/"]);
  // 404 is never retried.
  const { requests: rq } = await crawl(siteMap({ respond: { "/land/": () => new Response("", { status: 404 }) } }));
  assert.equal(rq.filter((u) => u.endsWith("/land/")).length, 1);
});

test("time budget: after it, no new request starts; the rest are errors, so the run is partial and removes nothing unseen", async () => {
  let t = 0;
  const ff = fakeFetch(siteMap());
  const r = await crawlSite({ fetch: async (u, i) => { t += 30_000; return ff.f(u, i); }, sleep: async () => {}, now: () => t, budgetMs: 100_000 });
  assert.ok(r.pages.length >= 3 && r.pages.length <= 4, String(r.pages.length));
  assert.ok(r.errors.length > 0 && r.errors.every((e) => e.reason === "time budget reached"));
  assert.equal(r.complete, false);
});

test("wine pages are titled by their own vintage and heading, not a slide caption in <title>", async () => {
  const site = siteMap();
  site.pages["/wines/2022-mars-estate-cabernet-sauvignon/"] = WINE.replace(/2023/g, "2022").replace(/<title>[^<]*/, "<title>2022, the inaugural vintage:");
  const { r } = await crawl(site);
  const t = Object.fromEntries(r.pages.map((p) => [p.path, p.title]));
  assert.equal(t["/wines/2022-mars-estate-cabernet-sauvignon/"], "2022 Mars Estate Cabernet Sauvignon");
  assert.equal(t["/wines/2023-mars-estate-cabernet-sauvignon/"], "2023 Mars Estate Cabernet Sauvignon");
  assert.equal(t["/wines/old-vine-zinfandel/"], "2022 Old-vine Zinfandel");
});

test("placeholder (lorem ipsum) text in a <title> is cut off", () => {
  assert.equal(extractPage(fx("notes-tasting.html")).title, "Tasting Notes");
  assert.equal(extractPage("<title>Lorem ipsum - Mars Estate</title><main><h2>Land</h2><p>Text</p></main>").title, "Land");
});
