#!/usr/bin/env node
// Browser check for the mailing-list code sign-in and the optional password
// screen (docs/SECURITY.md, "Mailing-list sign-in"). Serves archive/classic-ui/index.html
// itself, twice: as committed (flag off) and a copy with
// MAILING_LIST_SIGNIN_ENABLED = true.
//
//   node scripts/mailing-list-signin-check.mjs --out <dir> [--chrome <path>]
//
// The Edge Function call is ROUTED in the page (no email is ever sent); the
// generic/throttled responses are the function's own shapes. Code
// verification is REAL: throwaway accounts (scripts/mailing-list-test-users.mjs)
// get their code from the Admin API's generate_link, and are deleted at the
// end. Prints pass/FAIL lines; never a code, token or key.
import { createServer } from "node:http";
import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { addAccount, addMember, cleanup, codeFor, createLikeFunction, sql, userByEmail } from "./mailing-list-test-users.mjs";

const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] : undefined; };
const OUT = arg("out") ?? "mailing-list-shots";
mkdirSync(OUT, { recursive: true });
const GENERIC = "If that email is on our mailing list, a code is on its way. Just joined? It can take a few minutes. Not on the list? Join at marsestates.com, or create an account below.";

const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "pass" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`); };
const shot = (page, name) => page.screenshot({ path: `${OUT}/${name}.png` });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const html = readFileSync(new URL("../archive/classic-ui/index.html", import.meta.url), "utf8");
const FLAG_OFF = "const MAILING_LIST_SIGNIN_ENABLED = false;";
if (!html.includes(FLAG_OFF)) throw new Error("flag line not found (the committed page must ship with the flag off)");
const serve = (body) => new Promise((res) => {
  const s = createServer((_q, r) => { r.writeHead(200, { "content-type": "text/html; charset=utf-8" }); r.end(body); });
  s.listen(0, "127.0.0.1", () => res({ url: `http://127.0.0.1:${s.address().port}/`, close: () => s.close() }));
});
const off = await serve(html);
const on = await serve(html.replace(FLAG_OFF, "const MAILING_LIST_SIGNIN_ENABLED = true;"));

const executablePath = arg("chrome") ?? process.env.CHROME_PATH;
const browser = await chromium.launch(executablePath ? { executablePath, headless: true } : { channel: "chrome", headless: true });

// Function calls the page makes, and the routed reply for each.
async function newPage(ctx, url, reply = () => ({ status: 200, body: { ok: true, message: GENERIC } })) {
  const page = await ctx.newPage();
  const calls = [];
  await page.route("**/functions/v1/mailing-list-signin", async (route) => {
    const body = route.request().postDataJSON();
    calls.push(body);
    const r = reply(body, calls.length);
    await route.fulfill({ status: r.status, contentType: "application/json", body: JSON.stringify(r.body) });
  });
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelector("#auth-view")?.classList.contains("on"), null, { timeout: 30_000 });
  return { page, calls };
}
const visible = (page, sel) => page.evaluate((s) => { const e = document.querySelector(s); return !!e && e.offsetParent !== null; }, sel);
const text = (page, sel) => page.evaluate((s) => document.querySelector(s)?.textContent.trim() ?? "", sel);
const onScreen = (page) => page.evaluate(() => [...document.querySelectorAll(".out.on")].map((e) => e.id));
const waitScreen = (page, id, timeout = 90_000) => page.waitForFunction((i) => document.getElementById(i)?.classList.contains("on") || (i === "dashboard" && document.querySelector(".hdr")?.style.display !== "none" && !document.querySelector(".out.on")), id, { timeout });

async function requestCode(page, email) {
  await page.click("#auth-ml-open");
  await page.fill("#auth-ml-email", email);
  await page.click("#auth-ml-send");
  await page.waitForSelector("#auth-ml-code-form", { state: "visible" });
}
async function typeCode(page, code) {
  await page.fill("#auth-ml-code", "");
  await page.type("#auth-ml-code", code, { delay: 30 }); // the 6th digit submits
}
async function signOut(page) {
  await page.evaluate(() => sb.auth.signOut());
  await waitScreen(page, "auth-view", 30_000);
}

try {
  // ── Flag off: nothing new is visible or called ──
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const { page, calls } = await newPage(ctx, off.url);
    check("flag off: no mailing-list button", !(await visible(page, "#auth-ml-open")));
    check("flag off: Google, tabs and password form unchanged", await visible(page, "#auth-google") && await visible(page, "#auth-tabs") && await visible(page, "#auth-form"));
    const acct = await addAccount("offop");
    const code = await codeFor(acct.email);
    await page.evaluate(async ({ email, token }) => { await sb.auth.verifyOtp({ email, token, type: "email" }); }, { email: acct.email, token: code });
    await waitScreen(page, "dashboard");
    await sleep(1500);
    check("flag off: a code sign-in gets no password prompt", !(await onScreen(page)).includes("set-password-view"));
    check("flag off: no Create/Change password menu entry", await page.evaluate(() => document.querySelector("#menu-password").style.display === "none"));
    check("flag off: the page never called mailing-list-signin", calls.length === 0);
    await ctx.close();
  }

  // ── Flag on, desktop and phone: layout ──
  for (const [label, opts] of [["desktop", { viewport: { width: 1440, height: 900 } }], ["phone", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }], ["small phone", { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }]]) {
    const ctx = await browser.newContext(opts);
    const { page } = await newPage(ctx, on.url);
    check(`${label}: button under Google, no caption`, await text(page, "#auth-ml-open") === "Sign in with mailing list"
      && !(await page.$("#auth-ml-open-sub"))
      && await page.evaluate(() => document.querySelector("#auth-ml-open").getBoundingClientRect().top > document.querySelector("#auth-google").getBoundingClientRect().bottom));
    check(`${label}: same button style as Google`, await page.evaluate(() => { const a = getComputedStyle(document.querySelector("#auth-google")), b = getComputedStyle(document.querySelector("#auth-ml-open")); return a.borderColor === b.borderColor && a.color === b.color && a.width === b.width; }));
    const fit = await page.evaluate(() => { const g = document.querySelector("#auth-google"), m = document.querySelector("#auth-ml-open"); return { h: m.offsetHeight, gh: g.offsetHeight, overflow: m.scrollWidth > m.clientWidth }; });
    // One line on a laptop; narrow phones may wrap (agreed with the owner).
    if (label === "desktop") check(`${label}: label on one line, same height as Google`, fit.h === fit.gh && !fit.overflow, JSON.stringify(fit));
    else check(`${label}: label not clipped`, !fit.overflow, JSON.stringify(fit));
    await shot(page, `${label}-signin`);
    await page.click("#auth-ml-open");
    check(`${label}: code panel replaces the other options`, await visible(page, "#auth-ml-email") && !(await visible(page, "#auth-google")) && !(await visible(page, "#auth-form")));
    await page.fill("#auth-ml-email", "Someone@Example.com");
    await page.click("#auth-ml-send");
    await page.waitForSelector("#auth-ml-code-form", { state: "visible" });
    const attrs = await page.evaluate(() => { const i = document.querySelector("#auth-ml-code"); return [i.inputMode, i.autocomplete, i.maxLength]; });
    check(`${label}: code input is numeric one-time-code, 6 digits`, attrs.join() === "numeric,one-time-code,6", attrs.join());
    const vp = await page.evaluate(() => ({ w: innerWidth, docW: document.documentElement.scrollWidth }));
    check(`${label}: no horizontal scroll`, vp.docW <= vp.w, JSON.stringify(vp));
    await shot(page, `${label}-code`);
    await page.click("#auth-ml-back");
    check(`${label}: Back restores the sign-in options`, await visible(page, "#auth-google") && await visible(page, "#auth-form") && await visible(page, "#auth-ml-open"));
    await ctx.close();
  }

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });

  // ── Non-member: generic copy, resend cooldown, throttle ──
  {
    const { page, calls } = await newPage(ctx, on.url, (_b, n) => n <= 1 ? { status: 200, body: { ok: true, message: GENERIC } } : { status: 429, body: { ok: false, error: "throttled", retry_after: 37 } });
    await page.click("#auth-ml-open");
    await page.fill("#auth-ml-email", "not-an-email");
    await page.click("#auth-ml-send");
    check("invalid email: inline error, no request", (await text(page, "#auth-ml-email-err")).length > 0 && calls.length === 0);
    await page.fill("#auth-ml-email", "  Stranger@Example.COM ");
    await page.click("#auth-ml-send");
    await page.waitForSelector("#auth-ml-code-form", { state: "visible" });
    check("non-member: the generic copy, word for word", await text(page, "#auth-ml-note") === GENERIC);
    check("email sent lowercased and trimmed", calls[0]?.email === "stranger@example.com");
    const r1 = await text(page, "#auth-ml-resend");
    check("resend disabled with a countdown", /^Resend code in (59|60)s$/.test(r1) && await page.evaluate(() => document.querySelector("#auth-ml-resend").disabled), r1);
    await page.evaluate(() => mlStartCooldown(0));
    await page.click("#auth-ml-resend");
    await sleep(300);
    check("throttled (429): wait message with seconds", (await text(page, "#auth-ml-code-err")).includes("37 seconds"), await text(page, "#auth-ml-code-err"));
    await page.close();
  }

  // ── New member: wrong code, superseded code, then sign in -> prompt -> Skip ──
  {
    const email = await addMember("new", "Ada", "Lovelace");
    await createLikeFunction(email, "Ada", "Lovelace");
    const { page } = await newPage(ctx, on.url);
    await requestCode(page, email);
    await typeCode(page, "000000");
    await page.waitForFunction(() => document.querySelector("#auth-ml-code-err").textContent.length > 0, null, { timeout: 20_000 });
    check("wrong code: clear error, still on the code step", (await text(page, "#auth-ml-code-err")).startsWith("That code is wrong or has expired") && (await onScreen(page)).includes("auth-view"));
    const old = await codeFor(email);
    const fresh = await codeFor(email); // a newer code invalidates the older one
    await typeCode(page, old);
    await page.waitForFunction(() => document.querySelector("#auth-ml-code-err").textContent.length > 0, null, { timeout: 20_000 });
    check("superseded (expired) code: same error", (await text(page, "#auth-ml-code-err")).startsWith("That code is wrong or has expired"));
    check("auto-submit cleared the field for a retry", (await page.inputValue("#auth-ml-code")) === "");
    await typeCode(page, fresh);
    await waitScreen(page, "set-password-view");
    check("new member: password prompt after the code sign-in", await text(page, "#setpw-intro") === "Want to sign in faster next time? Create a password"
      && await text(page, "#setpw-skip") === "Skip, I’ll keep using email codes");
    await shot(page, "prompt");
    const u = await userByEmail(email);
    check("new member: confirmed customer, names from the mailing list", u.confirmed && u.role === "customer" && u.status === "approved" && u.first_name === "Ada" && u.last_name === "Lovelace");
    await page.click("#setpw-skip");
    await waitScreen(page, "dashboard");
    check("Skip: dashboard, prompt recorded as skipped", (await userByEmail(email)).password_prompt === "skipped");
    check("menu offers Create password", await page.evaluate(() => document.querySelector("#menu-password").style.display === "" && document.querySelector("#menu-password").textContent === "Create password"));
    await signOut(page);
    await requestCode(page, email);
    await typeCode(page, await codeFor(email));
    await waitScreen(page, "dashboard");
    await sleep(1500);
    check("second code sign-in: no prompt again", !(await onScreen(page)).includes("set-password-view"));
    await signOut(page);
    await page.close();
  }

  // ── Set-password path, then a password sign-in works ──
  {
    const email = await addMember("setpw", "Grace", "Hopper");
    await createLikeFunction(email, "Grace", "Hopper");
    const { page } = await newPage(ctx, on.url);
    await requestCode(page, email);
    await typeCode(page, await codeFor(email));
    await waitScreen(page, "set-password-view");
    await page.fill("#setpw-password", "short");
    await page.fill("#setpw-password2", "short");
    await page.click("#setpw-submit");
    check("weak password: same rules as sign-up, refused", (await text(page, "#setpw-err")).includes("requirements"));
    const pw = `Mt-${Math.random().toString(36).slice(2, 10)}A9!`;
    await page.fill("#setpw-password", pw);
    await page.fill("#setpw-password2", pw);
    check("checklist all met", await page.evaluate(() => [...document.querySelectorAll("#setpw-checklist li")].every((l) => l.classList.contains("met"))));
    await page.click("#setpw-submit");
    await waitScreen(page, "dashboard");
    const u = await userByEmail(email);
    check("Create password: saved and recorded as completed", u.has_password && u.password_prompt === "completed");
    check("menu now offers Change password", await page.evaluate(() => document.querySelector("#menu-password").textContent === "Change password"));
    await page.evaluate(() => document.querySelector("#menu-password").click());
    await waitScreen(page, "set-password-view");
    check("menu opens the screen with Cancel, not Skip", await text(page, "#setpw-skip") === "Cancel" && await text(page, "#setpw-submit") === "Change password");
    await page.click("#setpw-skip");
    await waitScreen(page, "dashboard");
    await signOut(page);
    const err = await page.evaluate(async ({ email, pw }) => (await sb.auth.signInWithPassword({ email, password: pw })).error?.message ?? null, { email, pw });
    check("the new password signs in", err === null, err ?? "");
    await waitScreen(page, "dashboard");
    await signOut(page);
    await page.close();
  }

  // ── Existing account (operator) and a blocked account ──
  {
    const op = await addAccount("op", { role: "operator" });
    const before = await userByEmail(op.email);
    const { page } = await newPage(ctx, on.url);
    await requestCode(page, op.email);
    await typeCode(page, await codeFor(op.email));
    await waitScreen(page, "dashboard");
    await sleep(1500);
    const after = await userByEmail(op.email);
    check("existing operator: signed in, no prompt (has a password)", !(await onScreen(page)).includes("set-password-view"));
    check("existing operator: role, status and names unchanged", JSON.stringify([before.role, before.status, before.first_name, before.last_name]) === JSON.stringify([after.role, after.status, after.first_name, after.last_name]) && after.role === "operator");
    check("one auth account for that email", (await sql("select count(*)::int n from auth.users where lower(email) = $1", [op.email]))[0].n === 1);
    await signOut(page);

    const blocked = await addAccount("blocked", { blocked: true });
    await requestCode(page, blocked.email);
    await typeCode(page, await codeFor(blocked.email));
    await waitScreen(page, "pending-view");
    const role = await page.evaluate(async () => (await sb.rpc("current_role_name")).data);
    check("blocked account: a valid code still lands on 'no access'", (await onScreen(page)).join() === "pending-view" && role === "pending", role);
    check("blocked account: still rejected", (await userByEmail(blocked.email)).status === "rejected");
    await signOut(page);
    await page.close();
  }
  await ctx.close();
} catch (err) {
  check("unexpected error", false, err.message);
} finally {
  await browser.close();
  off.close(); on.close();
  await cleanup();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exitCode = failed ? 1 : 0;
}
