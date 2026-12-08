// Public marsestates.com pages for the chat (docs/site-knowledge.md).
//
// Everything that decides WHAT may be fetched lives in this file, in code,
// and is tested in tests/site-crawl.test.mjs:
//   - one host: https://marsestates.com (default port, no credentials, no
//     query string). www.marsestates.com links are read as the same page on
//     the apex; nothing is ever fetched from www or any other subdomain
//     (telemetry.marsestates.com is this app), and every other host is
//     rejected, including look-alikes (marsestates.com.evil.com,
//     evilmarsestates.com, marsestates.com.).
//   - a visible path allowlist (ALLOWED_PATHS), with a denylist that wins over
//     it (login, signup, account, cart, checkout, admin, ...);
//   - robots.txt, read before any page;
//   - redirects are never followed automatically: each hop must pass the same
//     checks, on the apex host only.
// No third-party fetching, no search engine, no OFFSET Commerce API: the only
// requests this module makes are GETs to URLs that passed checkUrl().
//
// Extraction keeps the page's <main> only (no navigation, footer, age-gate
// or cart modals), drops scripts, styles, forms, buttons and hidden elements,
// and redacts e-mail addresses and phone numbers. The text is untrusted data
// to everything downstream: the chat tool labels it as quoted website text.

export const SITE_HOST = "marsestates.com";
export const SITE_ORIGIN = `https://${SITE_HOST}`;
const WWW_HOST = `www.${SITE_HOST}`;
export const USER_AGENT = "MarsTelemetrySiteBot/1.0 (+https://telemetry.marsestates.com)";
// The robots.txt product token we answer to (RFC 9309: case-insensitive).
export const ROBOTS_TOKEN = "marstelemetrysitebot";

// ── The allowlist ────────────────────────────────────────────────────────
// Every page the chat may know about matches exactly one of these. To add a
// section, add a line here (and a test); nothing else widens what is read.
export const ALLOWED_PATHS: readonly { re: RegExp; section: string }[] = [
  { re: /^\/$/, section: "home" },
  { re: /^\/wines\/$/, section: "wines" },
  { re: /^\/wines\/[a-z0-9]+(?:-[a-z0-9]+)*\/$/, section: "wine" },
  { re: /^\/land\/$/, section: "land" },
  { re: /^\/notes\/$/, section: "notes" },
  { re: /^\/notes\/(?:geology|viticulture|farming|winemaking|tasting)\/$/, section: "notes" },
  { re: /^\/shipping\/$/, section: "shipping" },
];
// Where the crawl starts (the site's sitemap.xml was empty on 2026-11-01).
// Wine pages (/wines/<slug>/) are found from links on these pages.
export const SEED_PATHS: readonly string[] = [
  "/", "/wines/", "/land/", "/notes/", "/notes/geology/", "/notes/viticulture/",
  "/notes/farming/", "/notes/winemaking/", "/notes/tasting/", "/shipping/",
];
// Never fetched or stored, even if a pattern above would match.
export const DENIED_SEGMENT = /(?:^|\/)(?:login|logout|signin|sign-in|signup|sign-up|join|register|account|accounts|my-account|profile|member|members|customer|customers|cart|basket|checkout|order|orders|admin|wp-admin|api|password|reset|credits|search)(?:\/|$)/i;

export const MAX_PAGES = 40;
export const MAX_REDIRECTS = 3;
export const MAX_BYTES = 2_000_000;
export const FETCH_TIMEOUT_MS = 20_000;
export const DELAY_MS = 1_000;
// One more try after a timeout, a network error or a 5xx, this long after.
export const RETRY_DELAY_MS = 3_000;
// The whole crawl stops starting new requests after this, so a slow site
// ends in a logged partial run well inside the Edge Function's wall-clock
// limit (150 s on the smallest plan) instead of being killed unlogged.
export const BUDGET_MS = 110_000;
export const MIN_PAGE_CHARS = 80;

export type UrlCheck = { ok: true; url: string; path: string; section: string } | { ok: false; reason: string };

// The domain lock. `links: true` only for hrefs found on a page, where a
// www.marsestates.com link means the same page on the apex.
export function checkUrl(raw: string, base?: string, opts: { links?: boolean } = {}): UrlCheck {
  let u: URL;
  try { u = base ? new URL(raw, base) : new URL(raw); } catch { return { ok: false, reason: "not a URL" }; }
  if (u.protocol !== "https:") return { ok: false, reason: `scheme ${u.protocol} (https only)` };
  if (u.username || u.password) return { ok: false, reason: "credentials in URL" };
  if (u.port !== "") return { ok: false, reason: `port ${u.port}` };
  const host = u.hostname;
  if (host !== SITE_HOST && !(opts.links && host === WWW_HOST)) return { ok: false, reason: `host ${host}` };
  if (u.search !== "") return { ok: false, reason: "query string" };
  let path = u.pathname;
  if (/%|\.\.|\/\/|\\/.test(path)) return { ok: false, reason: "unusual path" };
  // "/wines" and "/wines/" are the same page on this site.
  if (!path.endsWith("/") && !/\.[a-z0-9]+$/i.test(path)) path += "/";
  if (DENIED_SEGMENT.test(path)) return { ok: false, reason: "denied path" };
  const hit = ALLOWED_PATHS.find((a) => a.re.test(path));
  if (!hit) return { ok: false, reason: "path not on the allowlist" };
  return { ok: true, url: SITE_ORIGIN + path, path, section: hit.section };
}

// ── robots.txt (RFC 9309) ────────────────────────────────────────────────
export type Robots = { groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] };

export function parseRobots(text: string): Robots {
  const groups: Robots["groups"] = [];
  let cur: Robots["groups"][number] | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase(), val = m[2].trim();
    if (key === "user-agent") {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
    } else if ((key === "allow" || key === "disallow") && cur) {
      lastWasAgent = false;
      if (val) cur.rules.push({ allow: key === "allow", path: val });
    } else {
      lastWasAgent = false;
    }
  }
  return { groups };
}

const robotsPattern = (p: string) =>
  new RegExp("^" + p.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$|\$$/, "$"));

// Our group if robots.txt names us, otherwise the "*" group(s). Longest
// matching rule wins; Allow wins a tie. No matching rule: allowed.
export function robotsAllows(r: Robots, path: string, token = ROBOTS_TOKEN): boolean {
  const mine = r.groups.filter((g) => g.agents.some((a) => a !== "*" && token.includes(a)));
  const groups = mine.length ? mine : r.groups.filter((g) => g.agents.includes("*"));
  let best: { allow: boolean; len: number } | null = null;
  for (const rule of groups.flatMap((g) => g.rules)) {
    if (!robotsPattern(rule.path).test(path)) continue;
    const len = rule.path.length;
    if (!best || len > best.len || (len === best.len && rule.allow)) best = { allow: rule.allow, len };
  }
  return best ? best.allow : true;
}

// ── HTML -> text ─────────────────────────────────────────────────────────
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const RAW_TEXT = new Set(["script", "style", "textarea", "title", "xmp", "noscript", "template", "iframe", "noembed", "noframes"]);
// Subtrees never read as page text. <nav> and <button> are read: inside
// <main> this site puts visible slideshow copy in them (the site's own
// navigation is outside <main>); their hidden parts are still dropped.
const SKIP = new Set(["script", "style", "noscript", "template", "svg", "math", "iframe", "object", "embed", "canvas", "form",
  "select", "textarea", "input", "dialog", "audio", "video", "map", "head", "title"]);
const BLOCK = new Set(["p", "div", "section", "article", "header", "footer", "aside", "main", "h1", "h2", "h3", "h4", "h5", "h6", "li", "ul",
  "ol", "dl", "tr", "table", "blockquote", "figure", "figcaption", "pre", "address", "hr", "br"]);
const HIDDEN_CLASS = /(?:^|\s)(?:sr-only|visually-hidden|d-none|hidden|invisible|modal)(?:\s|$)/i;
const HIDDEN_STYLE = /(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?\s*(?:;|$)|font-size\s*:\s*0(?:px)?\s*(?:;|$))/i;
// The one exception to "hidden means dropped": wine pages put Production
// Method, Aged, Cooperages and the team in <div data-wine-spec-extra hidden>,
// shown by the page's own "View More" button. Exactly this attribute; any
// other hidden element (or one that is also aria-hidden, styled invisible or
// classed hidden) is still dropped.
const REVEALED_BY_PAGE = "data-wine-spec-extra";

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“",
  mdash: "—", ndash: "–", hellip: "…", deg: "°", copy: "©", reg: "®", trade: "™", middot: "·",
  bull: "•", times: "×", eacute: "é", egrave: "è", agrave: "à", ccedil: "ç", ouml: "ö", uuml: "ü",
};
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function parseAttrs(src: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of src.matchAll(/([^\s=>\/"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    out.set(m[1].toLowerCase(), decodeEntities(m[2] ?? m[3] ?? m[4] ?? ""));
  }
  return out;
}

function isHidden(attrs: Map<string, string>): boolean {
  if (attrs.get("aria-hidden")?.toLowerCase() === "true") return true;
  if (HIDDEN_STYLE.test(attrs.get("style") ?? "")) return true;
  if (HIDDEN_CLASS.test(attrs.get("class") ?? "")) return true;
  if (attrs.has("hidden") && !attrs.has(REVEALED_BY_PAGE)) return true;
  return false;
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE = /(?<!\d)(?:\+?1[-. ]?)?\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4}(?!\d)/g;
export function redact(s: string): { text: string; redactions: number } {
  let n = 0;
  const text = s.replace(EMAIL, () => { n++; return "[email removed]"; }).replace(PHONE, () => { n++; return "[phone removed]"; });
  return { text, redactions: n };
}

export type Extracted = { title: string; lines: string[]; links: string[]; hasMain: boolean; redactions: number };

// A small tokenizer, not a full HTML parser: enough for this one site, and
// it fails towards dropping text (an unclosed hidden element hides the rest
// of <main>), never towards keeping hidden text.
export function extractPage(html: string): Extracted {
  const links: string[] = [];
  let title = "";
  let out = "";
  let inMain = 0;          // depth of <main>
  let hasMain = false;
  let skip: { tag: string; depth: number } | null = null;
  let dtOpen = false;
  const tagRe = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?\]\]>|<[!?][^>]*>|<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let last = 0;
  // Source whitespace (including newlines from indentation) is one space;
  // only block boundaries make line breaks.
  const text = (t: string) => { if (inMain && !skip) out += decodeEntities(t.replace(/\s+/g, " ")); };
  const brk = () => { if (inMain && !skip) out += "\n"; };
  for (let m = tagRe.exec(html); m; m = tagRe.exec(html)) {
    text(html.slice(last, m.index));
    last = tagRe.lastIndex;
    if (!m[2]) continue; // comment, doctype, CDATA, processing instruction
    const closing = m[1] === "/";
    const tag = m[2].toLowerCase();
    const rawAttrs = m[3] ?? "";
    const selfClosing = /\/\s*$/.test(rawAttrs) || VOID.has(tag);
    if (!closing && RAW_TEXT.has(tag)) {
      // Contents up to the matching close tag are never markup.
      const end = html.toLowerCase().indexOf(`</${tag}`, last);
      const body = end < 0 ? html.slice(last) : html.slice(last, end);
      if (tag === "title" && !title) title = decodeEntities(body).replace(/\s+/g, " ").trim();
      if (end < 0) { last = html.length; break; }
      const close = html.indexOf(">", end);
      last = close < 0 ? html.length : close + 1;
      tagRe.lastIndex = last;
      continue;
    }
    if (skip) {
      if (tag === skip.tag && !selfClosing) skip.depth += closing ? -1 : 1;
      if (skip.depth === 0) skip = null;
      continue;
    }
    const attrs = closing ? new Map<string, string>() : parseAttrs(rawAttrs);
    if (!closing && tag === "a" && attrs.get("href")) links.push(attrs.get("href")!);
    if (tag === "main") {
      if (closing) { if (inMain) { inMain--; brk(); } } else if (!selfClosing) { inMain++; hasMain = true; }
      continue;
    }
    if (!inMain) continue;
    if (!closing && (SKIP.has(tag) || isHidden(attrs))) {
      if (!selfClosing) skip = { tag, depth: 1 };
      continue;
    }
    // <dt>Varietal</dt><dd>98% ...</dd> reads as one line, "Varietal: 98% ...".
    if (tag === "dt") { if (closing) { out += ": "; dtOpen = false; } else { brk(); dtOpen = true; } continue; }
    if (tag === "dd") { if (closing) brk(); continue; }
    if (/^h[1-4]$/.test(tag)) { brk(); if (!closing) out += "\u0000H "; else brk(); continue; }
    if (BLOCK.has(tag)) { if (!dtOpen) brk(); continue; }
    if (tag === "td" || tag === "th") { if (closing) out += " | "; continue; }
  }
  if (last < html.length) text(html.slice(last));
  const lines: string[] = [];
  for (const l of out.split("\n")) {
    const heading = l.startsWith("\u0000H ");
    const t = l.replace(/\u0000H /g, "").replace(/[\s ]+/g, " ").replace(/\s+([,.;:!?])/g, "$1").replace(/:\s*:/g, ":").trim();
    if (!t || /^[|:\s]+$/.test(t)) continue;
    if (heading) {
      // Consecutive heading lines ("2023" / "Mars Estate" / "Cabernet Sauvignon") read as one.
      if (lines.length && lines[lines.length - 1].startsWith("# ")) lines[lines.length - 1] += " " + t;
      else lines.push("# " + t);
    } else lines.push(t);
  }
  let redactions = 0;
  const clean = lines.map((l) => { const r = redact(l); redactions += r.redactions; return r.text; });
  // A page whose <title> is just the site name (Shipping & Returns) is named
  // by its first heading instead.
  // Placeholder text left in a <title> (the tasting page read "Tasting Notes
  // Duis aute irure dolor ..." on 2026-11-01) is cut off, not cited.
  let bare = title.replace(/\s*[-|]\s*Mars Estate\s*$/i, "").replace(/\s*\b(lorem|ipsum|duis aute|dolor sit)\b.*$/i, "").trim();
  if (!bare || /^mars estate$/i.test(bare)) bare = clean.find((l) => l.startsWith("# "))?.slice(2) ?? "Mars Estate";
  const t = redact(bare.slice(0, 300));
  redactions += t.redactions;
  return { title: t.text, lines: clean, links, hasMain, redactions };
}

// ── Chunks ───────────────────────────────────────────────────────────────
export const CHUNK_TARGET = 1000;
export const CHUNK_MAX = 1600;
export type Chunk = { seq: number; heading: string | null; content: string };

function splitLong(line: string): string[] {
  if (line.length <= CHUNK_MAX) return [line];
  const parts: string[] = [];
  let cur = "";
  for (const s of line.split(/(?<=[.!?])\s+/)) {
    if (cur && cur.length + s.length + 1 > CHUNK_MAX) { parts.push(cur); cur = ""; }
    if (s.length > CHUNK_MAX) { for (let i = 0; i < s.length; i += CHUNK_MAX) parts.push(s.slice(i, i + CHUNK_MAX)); continue; }
    cur = cur ? `${cur} ${s}` : s;
  }
  if (cur) parts.push(cur);
  return parts;
}

// Lines packed into chunks of about CHUNK_TARGET characters, never more than
// CHUNK_MAX, starting a new chunk at each heading once the current one has
// some text. Each chunk carries its nearest heading.
export function chunkLines(lines: string[]): Chunk[] {
  const chunks: Chunk[] = [];
  let heading: string | null = null;
  let buf: string[] = [];
  let size = 0;
  let bufHeading: string | null = null;
  const flush = () => {
    if (buf.length) chunks.push({ seq: chunks.length, heading: bufHeading, content: buf.join("\n") });
    buf = []; size = 0;
  };
  for (const raw of lines) {
    if (raw.startsWith("# ")) {
      heading = raw.slice(2);
      if (size >= CHUNK_TARGET / 3) flush();
      if (!buf.length) bufHeading = heading;
      buf.push(raw.slice(2)); size += raw.length;
      continue;
    }
    for (const line of splitLong(raw)) {
      if (buf.length && size + line.length + 1 > (size >= CHUNK_TARGET ? CHUNK_TARGET : CHUNK_MAX)) { flush(); bufHeading = heading; }
      if (!buf.length) bufHeading = heading;
      buf.push(line); size += line.length + 1;
    }
  }
  flush();
  return chunks;
}

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ── The crawl ────────────────────────────────────────────────────────────
export type SitePage = { url: string; path: string; section: string; title: string; content_hash: string; chars: number; chunks: Chunk[]; redactions: number };
export type CrawlResult = {
  pages: SitePage[];
  gone: string[];                                   // 404/410 this run
  errors: { url: string; reason: string }[];        // anything else that failed
  skipped: { url: string; reason: string }[];       // allowlisted but robots.txt says no
  ignoredLinks: number;                             // hrefs that failed checkUrl (never fetched)
  ignoredHosts: string[];                           // distinct other hosts linked to (never fetched)
  requests: string[];                               // every URL actually requested, in order
  complete: boolean;                                // no errors: unseen stored pages may be removed
};
export class CrawlAbort extends Error {}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

// One GET, redirects checked hop by hop against the lock (apex only).
async function lockedGet(fetchFn: Fetch, url: string, requests: string[], robots: Robots | null): Promise<{ res: Response; url: string } | { error: string }> {
  let cur = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    requests.push(cur);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetchFn(cur, { method: "GET", redirect: "manual", signal: ctl.signal, headers: { "User-Agent": USER_AGENT, Accept: "text/html,text/plain;q=0.9" } });
    } catch (e) {
      return { error: `fetch failed: ${e instanceof Error ? e.name : "error"}` };
    } finally { clearTimeout(timer); }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      await res.body?.cancel();
      if (!loc) return { error: `redirect ${res.status} without a location` };
      // robots.txt itself is not on the page allowlist.
      const next = cur.endsWith("/robots.txt") ? checkRobotsUrl(loc, cur) : checkUrl(loc, cur);
      if (!next.ok) return { error: `redirect to a disallowed target (${next.reason})` };
      if (robots && !robotsAllows(robots, next.path)) return { error: "redirect to a path robots.txt disallows" };
      cur = next.url;
      continue;
    }
    return { res, url: cur };
  }
  return { error: "too many redirects" };
}

function checkRobotsUrl(raw: string, base: string): UrlCheck {
  try {
    const u = new URL(raw, base);
    if (u.protocol === "https:" && u.hostname === SITE_HOST && u.port === "" && !u.username && !u.password && u.pathname === "/robots.txt" && !u.search) {
      return { ok: true, url: `${SITE_ORIGIN}/robots.txt`, path: "/robots.txt", section: "robots" };
    }
  } catch { /* fall through */ }
  return { ok: false, reason: "robots.txt redirected off the site" };
}

async function readCapped(res: Response): Promise<string | null> {
  const len = Number(res.headers.get("content-length") ?? "0");
  if (len > MAX_BYTES) { await res.body?.cancel(); return null; }
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_BYTES) return null;
  return new TextDecoder("utf-8").decode(buf);
}

export async function crawlSite(o: {
  fetch: Fetch; sleep?: (ms: number) => Promise<void>; delayMs?: number; maxPages?: number; budgetMs?: number; now?: () => number;
}): Promise<CrawlResult> {
  const sleep = o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const delay = o.delayMs ?? DELAY_MS;
  const maxPages = o.maxPages ?? MAX_PAGES;
  const now = o.now ?? (() => Date.now());
  const deadline = now() + (o.budgetMs ?? BUDGET_MS);
  const requests: string[] = [];
  const result: CrawlResult = { pages: [], gone: [], errors: [], skipped: [], ignoredLinks: 0, ignoredHosts: [], requests, complete: false };
  const otherHosts = new Set<string>();

  // robots.txt first. Missing (404/410) means no restrictions (RFC 9309);
  // anything else unreadable stops the run before any page is fetched.
  const r = await lockedGet(o.fetch, `${SITE_ORIGIN}/robots.txt`, requests, null);
  if ("error" in r) throw new CrawlAbort(`robots.txt: ${r.error}`);
  let robots: Robots;
  if (r.res.status === 200) robots = parseRobots((await readCapped(r.res)) ?? "");
  else if (r.res.status === 404 || r.res.status === 410) { await r.res.body?.cancel(); robots = { groups: [] }; }
  else { await r.res.body?.cancel(); throw new CrawlAbort(`robots.txt: HTTP ${r.res.status}`); }

  const queue: string[] = [];
  const seen = new Set<string>();
  const enqueue = (c: UrlCheck) => {
    if (!c.ok || seen.has(c.url)) return;
    seen.add(c.url);
    if (!robotsAllows(robots, c.path)) { result.skipped.push({ url: c.url, reason: "robots.txt" }); return; }
    queue.push(c.url);
  };
  for (const p of SEED_PATHS) enqueue(checkUrl(SITE_ORIGIN + p));

  while (queue.length) {
    if (result.pages.length + result.errors.length + result.gone.length >= maxPages) {
      result.errors.push({ url: queue[0], reason: `page limit ${maxPages} reached` });
      break;
    }
    if (now() > deadline) {
      for (const u of queue) result.errors.push({ url: u, reason: "time budget reached" });
      break;
    }
    const url = queue.shift()!;
    await sleep(delay);
    let g = await lockedGet(o.fetch, url, requests, robots);
    // One retry for a transient failure (timeout, network, 5xx).
    if (("error" in g && /^fetch failed/.test(g.error)) || (!("error" in g) && g.res.status >= 500)) {
      if (!("error" in g)) await g.res.body?.cancel();
      await sleep(RETRY_DELAY_MS);
      g = await lockedGet(o.fetch, url, requests, robots);
    }
    if ("error" in g) { result.errors.push({ url, reason: g.error }); continue; }
    const { res } = g;
    if (res.status === 404 || res.status === 410) { await res.body?.cancel(); result.gone.push(url); continue; }
    if (res.status !== 200) { await res.body?.cancel(); result.errors.push({ url, reason: `HTTP ${res.status}` }); continue; }
    if (!/^text\/html\b/i.test(res.headers.get("content-type") ?? "")) { await res.body?.cancel(); result.errors.push({ url, reason: "not HTML" }); continue; }
    const html = await readCapped(res);
    if (html == null) { result.errors.push({ url, reason: `larger than ${MAX_BYTES} bytes` }); continue; }
    const ex = extractPage(html);
    for (const href of ex.links) {
      const c = checkUrl(href, url, { links: true });
      if (c.ok) enqueue(c);
      else {
        result.ignoredLinks++;
        try { const h = new URL(href, url); if (/^https?:$/.test(h.protocol) && h.hostname !== SITE_HOST && h.hostname !== WWW_HOST) otherHosts.add(h.hostname); } catch { /* not a URL */ }
      }
    }
    // The page as stored is the final URL after any (checked) redirect.
    const final = checkUrl(g.url);
    if (!final.ok) { result.errors.push({ url, reason: `final URL rejected (${final.reason})` }); continue; }
    const body = ex.lines.join("\n");
    if (!ex.hasMain) { result.errors.push({ url, reason: "no <main> element (site layout changed?)" }); continue; }
    if (body.replace(/^# /gm, "").length < MIN_PAGE_CHARS) { result.errors.push({ url, reason: "extraction yielded no text (site layout changed?)" }); continue; }
    if (result.pages.some((p) => p.url === final.url)) continue;
    const title = final.section === "wine" ? wineTitle(ex) : ex.title;
    result.pages.push({
      url: final.url, path: final.path, section: final.section, title,
      content_hash: await sha256Hex(JSON.stringify({ title, body })),
      chars: body.length, chunks: chunkLines(ex.lines), redactions: ex.redactions,
    });
  }
  result.ignoredHosts = [...otherHosts].sort();
  result.complete = result.errors.length === 0;
  return result;
}

// A wine page is named by what it shows: the vintage line just above its
// first heading plus the heading ("2023" + "Mars Estate Cabernet Sauvignon").
// Its <title> is not always that: the 2022 page's read "2022, the inaugural
// vintage:" on 2026-11-01.
export function wineTitle(ex: Extracted): string {
  const i = ex.lines.findIndex((l) => l.startsWith("# "));
  if (i < 0) return ex.title;
  const heading = ex.lines[i].slice(2);
  const year = i > 0 && /^(19|20)\d{2}$/.test(ex.lines[i - 1]) ? ex.lines[i - 1] : null;
  return (year && !heading.startsWith(year) ? `${year} ${heading}` : heading).slice(0, 300);
}

// Problems that mean the site changed shape: nothing is written on any of
// these, so the chat keeps the last good copy and the run is logged as an
// error (P1 ingestion.site.last_run fails the next morning).
export function shapeProblems(r: CrawlResult): string[] {
  const p: string[] = [];
  if (!r.pages.length) p.push("no page yielded any text");
  if (!r.pages.some((x) => x.path === "/")) p.push("home page missing");
  if (!r.pages.some((x) => x.section === "wine")) p.push("no wine page (/wines/<name>/) found");
  const tried = r.pages.length + r.errors.length;
  if (tried && r.errors.length / tried > 0.5) p.push(`${r.errors.length} of ${tried} pages failed`);
  return p;
}
