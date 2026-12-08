// Link preview tags and image (scripts/link-preview.mjs, docs/SECURITY.md "Link preview").
//   node --test tests/link-preview.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tags, tagProblems, readTags, pngSize, IMAGE, IMAGE_PATH, IMAGE_URL, ORIGIN, liveCheck } from "../scripts/link-preview.mjs";
import { cacheProblem, staleRisk } from "../scripts/cache-policy.mjs";
import { DOCS, page } from "../scripts/legal-pages.mjs";

const png = readFileSync("web" + IMAGE_PATH);
const amber = readFileSync("web/amber/index.html", "utf8");

test("image: the committed file is the owner's PNG at the size the tags state", () => {
  assert.deepEqual(pngSize(png), { width: IMAGE.width, height: IMAGE.height });
  assert.equal(createHash("sha256").update(png).digest("hex"), "a492405749a0907a929aadeaa43b2504df36b12c67afe1cf523e04b48b4b514c");
  assert.match(IMAGE_PATH, /-v\d+\.png$/, "the image URL must carry a version (a new image is a new file)");
  assert.ok(IMAGE_URL.startsWith("https://telemetry.marsestates.com/"));
});

test("Amber page: the static head carries exactly tags() before any script, and the tab title", () => {
  const head = amber.slice(0, amber.indexOf("</head>"));
  assert.ok(head.includes(tags()));
  assert.ok(head.indexOf(tags()) < head.indexOf("<script"), "tags must precede scripts (some crawlers read only the first bytes)");
  assert.match(head, /<title>Mars Telemetry<\/title>/);
  assert.deepEqual(tagProblems(amber, ORIGIN + "/"), []);
});

for (const d of DOCS) test(`${d.document}: the generated head carries the preview, own og:url`, () => {
  const html = page(d);
  assert.deepEqual(tagProblems(html, ORIGIN + d.url), []);
  assert.equal(readTags(html)["og:url"], ORIGIN + d.url);
  assert.ok(html.indexOf("og:image") < html.indexOf("</head>"));
});

test("tagProblems: catches a missing tag, a relative image, wrong size and Amber/Archive text", () => {
  assert.match(tagProblems(amber.replace(/<meta name="twitter:card"[^>]*>/, ""), ORIGIN + "/").join(), /missing twitter:card/);
  assert.match(tagProblems(amber.replace(`content="${IMAGE_URL}"`, `content="${IMAGE_PATH}"`), ORIGIN + "/").join(), /og:image is \/og/);
  assert.match(tagProblems(amber.replace('og:image:width" content="1200"', 'og:image:width" content="1201"'), ORIGIN + "/").join(), /og:image:width/);
  assert.match(tagProblems(amber.replace('og:description" content="Mars Estate telemetry"', 'og:description" content="Amber Archive"'), ORIGIN + "/").join(), /names "Amber"/);
});

test("cache: versioned URLs must be immutable and long-lived; others must revalidate", () => {
  assert.equal(cacheProblem(IMAGE_PATH, "public, max-age=31536000, immutable"), null);
  assert.match(cacheProblem(IMAGE_PATH, "public, max-age=0, must-revalidate"), /versioned but not/);
  assert.match(cacheProblem(IMAGE_PATH, null), /versioned but not/);
  assert.match(cacheProblem("/og/preview.png", "public, max-age=31536000, immutable"), /without revalidation/);
  assert.equal(cacheProblem("/amber/app.js", "public, max-age=0, must-revalidate"), null);
  assert.equal(staleRisk("public, max-age=0, must-revalidate"), false);
  const v = JSON.parse(readFileSync("web/vercel.json", "utf8")).routes;
  const r = v.find((x) => x.headers?.["cache-control"]);
  assert.ok(new RegExp(r.src).test(IMAGE_PATH) && !new RegExp(r.src).test("/og/preview.png") && r.continue === true);
  assert.equal(v.indexOf(r), 0, "the header route must come before any route that ends routing");
});

test("liveCheck: passes on a correct site and fails on a redirected image (no network)", async () => {
  const site = (over = {}) => async (u) => {
    const p = new URL(u).pathname;
    if (over[p]) return over[p]();
    if (p === IMAGE_PATH) return new Response(png, { headers: { "content-type": "image/png", "cache-control": "public, max-age=31536000, immutable" } });
    if (p === "/robots.txt") return new Response("", { status: 404 });
    const d = DOCS.find((x) => x.url === p);
    return new Response(d ? page(d) : amber, { headers: { "content-type": "text/html" } });
  };
  assert.deepEqual((await liveCheck(ORIGIN, { fetchImpl: site(), repoPng: png })).problems, []);
  const bad = await liveCheck(ORIGIN, { fetchImpl: site({ [IMAGE_PATH]: () => new Response(null, { status: 307, headers: { location: "/" } }) }) });
  assert.match(bad.problems.join(), /image: HTTP 307 redirect/);
  const robots = await liveCheck(ORIGIN, { fetchImpl: site({ "/robots.txt": () => new Response("User-agent: *\nDisallow: /og/\n") }) });
  assert.match(robots.problems.join(), /robots.txt disallows \/og\//);
});
