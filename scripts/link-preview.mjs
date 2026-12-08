// Link preview (Open Graph + Twitter card) for telemetry.marsestates.com: what
// iMessage, Slack, WhatsApp, X, LinkedIn and similar show when a link is shared.
// Crawlers do not run JavaScript, so the tags are static in each page's <head>:
// web/amber/index.html (by hand; tests/link-preview.test.mjs keeps it equal to
// tags() below) and /terms, /privacy (scripts/legal-pages.mjs, head only).
//
// The image is the owner's file, used as given (not edited or recompressed):
// web/og/mars-telemetry-link-preview-v1.png. Its URL carries a version, so it is
// served immutable for a year (web/vercel.json); a new image must be a new file
// (-v2.png) and a new IMAGE_PATH here, never the same name, or apps that cached
// the old preview keep showing it. docs/SECURITY.md, "Link preview".
export const ORIGIN = "https://telemetry.marsestates.com";
export const IMAGE_PATH = "/og/mars-telemetry-link-preview-v1.png";
export const IMAGE_URL = ORIGIN + IMAGE_PATH;
export const IMAGE = { type: "image/png", width: 1200, height: 630, alt: "Mars Telemetry wordmark in cream on a dark brown background inside a thin bronze frame" };
export const SITE = "Mars Telemetry";
export const DESCRIPTION = "Mars Estate telemetry"; // the page's existing meta description

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// The <meta> lines for one page.
export function tags({ title = SITE, description = DESCRIPTION, url = ORIGIN + "/" } = {}) {
  const og = [["og:title", title], ["og:site_name", SITE], ["og:type", "website"], ["og:url", url], ["og:description", description],
    ["og:image", IMAGE_URL], ["og:image:type", IMAGE.type], ["og:image:width", IMAGE.width], ["og:image:height", IMAGE.height], ["og:image:alt", IMAGE.alt]];
  const tw = [["twitter:card", "summary_large_image"], ["twitter:title", title], ["twitter:description", description], ["twitter:image", IMAGE_URL], ["twitter:image:alt", IMAGE.alt]];
  return [...og.map(([k, v]) => `<meta property="${k}" content="${esc(v)}">`), ...tw.map(([k, v]) => `<meta name="${k}" content="${esc(v)}">`)].join("\n");
}

// Every property/name -> content in the HTML's <head> (first occurrence wins).
export function readTags(html) {
  const head = html.slice(0, html.search(/<\/head>/i) + 1 || html.length), out = {};
  for (const [m] of head.matchAll(/<meta\b[^>]*>/gi)) {
    const key = m.match(/\b(?:property|name)="([^"]+)"/i)?.[1], content = m.match(/\bcontent="([^"]*)"/i)?.[1];
    if (key && content != null && !(key in out)) out[key] = content.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  }
  return out;
}

export const REQUIRED = ["og:title", "og:site_name", "og:type", "og:url", "og:description", "og:image", "og:image:type", "og:image:width", "og:image:height", "og:image:alt",
  "twitter:card", "twitter:title", "twitter:description", "twitter:image"];

// Problems with a page's tags ([] = fine). `url` is the page's own absolute URL.
export function tagProblems(html, url) {
  const t = readTags(html), p = [];
  for (const k of REQUIRED) if (!t[k]) p.push(`missing ${k}`);
  if (t["og:image"] && t["og:image"] !== IMAGE_URL) p.push(`og:image is ${t["og:image"]}, not ${IMAGE_URL}`);
  if (t["twitter:image"] && t["twitter:image"] !== IMAGE_URL) p.push(`twitter:image is ${t["twitter:image"]}, not ${IMAGE_URL}`);
  if (t["og:url"] && t["og:url"] !== url) p.push(`og:url is ${t["og:url"]}, not ${url}`);
  if (t["og:image:type"] && t["og:image:type"] !== IMAGE.type) p.push(`og:image:type is ${t["og:image:type"]}`);
  if (t["og:image:width"] && t["og:image:width"] !== String(IMAGE.width)) p.push(`og:image:width is ${t["og:image:width"]}`);
  if (t["og:image:height"] && t["og:image:height"] !== String(IMAGE.height)) p.push(`og:image:height is ${t["og:image:height"]}`);
  if (t["twitter:card"] && t["twitter:card"] !== "summary_large_image") p.push(`twitter:card is ${t["twitter:card"]}`);
  if (t["og:site_name"] && t["og:site_name"] !== SITE) p.push(`og:site_name is ${t["og:site_name"]}`);
  // The no-"Amber"/"Archive" rule covers every tag a preview shows.
  for (const [k, v] of Object.entries(t)) if (/\bamber\b|\barchive\b/i.test(v)) p.push(`${k} names "${v.match(/\bamber\b|\barchive\b/i)[0]}"`);
  return p;
}

// Width and height from a PNG's IHDR (null if the bytes are not a PNG).
export function pngSize(buf) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!buf || buf.length < 24 || sig.some((b, i) => buf[i] !== b) || buf.toString("latin1", 12, 16) !== "IHDR") return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

// The live check (P3 frontend.amber.link_preview; also `node scripts/link-preview.mjs [origin]`):
// fetch "/", /terms and /privacy as a link-preview crawler would (no JavaScript, no cookies, no
// redirect followed), check their tags, then the image itself: 200, image/png, the expected pixel
// size, served long-lived immutable (its URL is versioned), and not disallowed by robots.txt.
export const CRAWLER_UA = "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php) Slackbot-LinkExpanding 1.0";
export const PAGES = [["/", "/"], ["/terms", "/terms"], ["/privacy", "/privacy"]];
export async function liveCheck(origin = ORIGIN, { fetchImpl = fetch, repoPng = null } = {}) {
  const { cacheProblem } = await import("./cache-policy.mjs");
  const get = (u) => fetchImpl(u, { redirect: "manual", signal: AbortSignal.timeout(20_000), headers: { "User-Agent": CRAWLER_UA, "Cache-Control": "no-cache" } });
  const out = { pages: {}, image: null, robots: null }, problems = [];
  for (const [path, canonical] of PAGES) {
    const r = await get(origin + path).catch((e) => ({ status: 0, err: e.message }));
    const html = r.status === 200 ? await r.text() : "", p = r.status === 200 ? tagProblems(html, ORIGIN + canonical) : [`HTTP ${r.status}${r.err ? ` ${r.err}` : ""}`];
    out.pages[path] = { status: r.status, tags: Object.keys(readTags(html)).filter((k) => /^(og|twitter):/.test(k)).length, problems: p };
    for (const x of p) problems.push(`${path}: ${x}`);
  }
  // The image at the absolute URL the tags name (the live host).
  const ir = await get(IMAGE_URL).catch((e) => ({ status: 0, err: e.message, headers: new Headers() }));
  const buf = ir.status === 200 ? Buffer.from(await ir.arrayBuffer()) : null, size = pngSize(buf), ct = ir.headers.get("content-type"), cc = ir.headers.get("cache-control");
  out.image = { url: IMAGE_URL, status: ir.status, content_type: ct, bytes: buf?.length ?? null, ...(size ?? {}), cache_control: cc, x_robots_tag: ir.headers.get("x-robots-tag") };
  if (ir.status !== 200) problems.push(`image: HTTP ${ir.status}${ir.status >= 300 && ir.status < 400 ? ` redirect to ${ir.headers.get("location")}` : ""}`);
  else {
    if (ct?.split(";")[0].trim() !== IMAGE.type) problems.push(`image: content-type ${ct}`);
    if (!size) problems.push("image: not a PNG");
    else if (size.width !== IMAGE.width || size.height !== IMAGE.height) problems.push(`image: ${size.width}x${size.height}, tags say ${IMAGE.width}x${IMAGE.height}`);
    if (repoPng) { const rs = pngSize(repoPng); if (rs && size && (rs.width !== size.width || rs.height !== size.height)) problems.push(`image: live ${size.width}x${size.height} differs from the repo file ${rs.width}x${rs.height}`); }
    const c = cacheProblem(IMAGE_PATH, cc); if (c) problems.push(`image: ${c}`);
    if (/noindex|noimageindex|\bnone\b/i.test(out.image.x_robots_tag || "")) problems.push(`image: X-Robots-Tag ${out.image.x_robots_tag}`);
  }
  // robots.txt: none (404) is fine; a Disallow covering /og/ or / for every agent is not.
  const rr = await get(origin + "/robots.txt").catch(() => ({ status: 0 }));
  const robots = rr.status === 200 ? await rr.text() : "";
  out.robots = rr.status;
  const blocked = robots.split(/\n(?=\s*user-agent)/i).filter((g) => /user-agent:\s*\*/i.test(g))
    .flatMap((g) => [...g.matchAll(/^\s*disallow:\s*(\S+)/gim)].map((m) => m[1])).filter((d) => IMAGE_PATH.startsWith(d) || d === "/");
  if (blocked.length) problems.push(`robots.txt disallows ${blocked.join(", ")}`);
  return { ok: !problems.length, out, problems };
}

if ((await import("node:url")).fileURLToPath(import.meta.url) === process.argv[1]) {
  const { readFileSync } = await import("node:fs");
  const r = await liveCheck(process.argv[2] ?? ORIGIN, { repoPng: readFileSync(new URL("../web" + IMAGE_PATH, import.meta.url)) });
  console.log(JSON.stringify(r, null, 2));
  process.exit(r.ok ? 0 : 1);
}
