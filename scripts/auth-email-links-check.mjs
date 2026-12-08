#!/usr/bin/env node
// The page's handling of email links (archive/classic-ui/index.html, consumeEmailLink;
// docs/SECURITY.md, "Auth emails"), against production Supabase with a LOCAL
// copy of the page on http://localhost:3000 (on the redirect allow-list).
// Throwaway accounts only (scripts/mailing-list-test-users.mjs): tokens come
// from the Admin API's generate_link, so nothing is emailed, and every account
// is deleted at the end. A sign-up confirmation is NOT used for real (it would
// send the admin's "New sign-up" notice); that case checks the request the
// page makes against a stubbed reply instead. Prints pass/fail only.
//
//   node scripts/auth-email-links-check.mjs [--chrome <path>]
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { chromium } from "playwright-core";
import { addAccount, admin, cleanup } from "./mailing-list-test-users.mjs";

const ORIGIN = "http://localhost:3000";
const html = readFileSync(new URL("../archive/classic-ui/index.html", import.meta.url), "utf8");
const server = createServer((req, res) => { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); res.end(html); });
await new Promise((r) => server.listen(3000, "127.0.0.1", r));

const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] : undefined; };
const executablePath = arg("chrome") ?? process.env.CHROME_PATH;
const browser = await chromium.launch(executablePath ? { executablePath } : { channel: "chrome" });

let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !detail ? "" : ` (${detail})`}`); };
const link = async (type, email, extra = {}) => {
  const j = await admin("generate_link", "POST", { type, email, ...extra });
  return { hash: j.hashed_token ?? j.properties?.hashed_token, action: j.action_link ?? j.properties?.action_link };
};
const visible = (page, sel) => page.locator(sel).isVisible();
async function open(url, setup) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  if (setup) await setup(page);
  await page.goto(url);
  return { ctx, page };
}
const waitFor = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 30_000 }).then(() => true, () => false);
const setPasswordShown = (page) => waitFor(page, () => document.querySelector("#set-password-view")?.classList.contains("on") && document.querySelector("#setpw-intro")?.textContent === "Choose a new password.");
const dashboardShown = (page) => waitFor(page, () => getComputedStyle(document.querySelector(".hdr")).display !== "none");
const authError = (page, text) => waitFor(page, (t) => document.querySelector("#auth-err")?.textContent.includes(t), text);

try {
  const acct = await addAccount("emaillink");

  // 1. Reset link in the new form: password screen, address bar cleaned, new password saved.
  const rec = await link("recovery", acct.email);
  let { ctx, page } = await open(`${ORIGIN}/?token_hash=${rec.hash}&type=recovery`);
  check("recovery link opens 'Choose a new password.'", await setPasswordShown(page));
  check("token_hash taken out of the address bar", !page.url().includes("token_hash") && !page.url().includes("type="), page.url());
  const pw = randomBytes(12).toString("base64url") + "aA1!";
  await page.fill("#setpw-password", pw); await page.fill("#setpw-password2", pw);
  await page.click("#setpw-submit");
  check("new password saved, then the dashboard", await dashboardShown(page));
  await ctx.close();
  const signIn = await fetch(`${new URL(process.env.SUPABASE_URL ?? "https://wwdpunaefaiazsjamrkc.supabase.co").origin}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { apikey: html.match(/SUPABASE_ANON_KEY = '([^']+)'/)[1], "Content-Type": "application/json" }, body: JSON.stringify({ email: acct.email, password: pw }),
  });
  check("the new password signs in", signIn.ok, `HTTP ${signIn.status}`);

  // 2. The same link again: used up, plain-English message on the sign-in page.
  ({ ctx, page } = await open(`${ORIGIN}/?token_hash=${rec.hash}&type=recovery`));
  check("a used reset link explains itself", await authError(page, "password reset link has expired or was already used"));
  await ctx.close();

  // 3. A magic link with ?view=users alongside: signed in, other params kept for the gate, token gone.
  const ml = await link("magiclink", acct.email);
  ({ ctx, page } = await open(`${ORIGIN}/?view=users&token_hash=${ml.hash}&type=magiclink`));
  check("magiclink token_hash signs in to the dashboard", await dashboardShown(page));
  check("address bar clean afterwards", !page.url().includes("token_hash"), page.url());
  await ctx.close();

  // 4. A reset link in the supabase.co form (#access_token…&type=recovery): same password screen.
  const old = await link("recovery", acct.email, { redirect_to: ORIGIN });
  ({ ctx, page } = await open(old.action));
  check("supabase.co reset link also opens 'Choose a new password.'", await setPasswordShown(page));
  await ctx.close();

  // 5. A sign-up confirmation link, stubbed: the page sends {token_hash, type: 'signup'} to /verify.
  let sent = null;
  ({ ctx, page } = await open(`${ORIGIN}/?token_hash=stubbed&type=signup`, (pg) => pg.route("**/auth/v1/verify**", async (route) => {
    sent = JSON.parse(route.request().postData() || "{}");
    await route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ code: "otp_expired", error_code: "otp_expired", msg: "Email link is invalid or has expired" }) });
  })));
  check("an expired sign-up link explains itself", await authError(page, "email link has expired or was already used"));
  check("sign-up link sent as {token_hash, type: 'signup'}", sent?.token_hash === "stubbed" && sent?.type === "signup", JSON.stringify(sent));
  await ctx.close();

  // 6. An unknown type: nothing sent, same message.
  let calls = 0;
  ({ ctx, page } = await open(`${ORIGIN}/?token_hash=x&type=bogus`, (pg) => pg.route("**/auth/v1/verify**", (route) => { calls++; return route.abort(); })));
  check("unknown link type: message, no request", await authError(page, "email link has expired") && calls === 0);
  await ctx.close();

  // 7. No link: the page starts as before, on the sign-in screen with no message.
  ({ ctx, page } = await open(`${ORIGIN}/`));
  check("plain visit: sign-in page, no message", await waitFor(page, () => document.querySelector("#auth-view")?.classList.contains("on")) && !(await visible(page, "#auth-err")));
  await ctx.close();
} catch (e) {
  failed++;
  console.log(`FAIL ${String(e.message).split("\n")[0]}`);
} finally {
  await browser.close();
  server.close();
  await cleanup();
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
