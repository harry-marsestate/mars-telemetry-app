#!/usr/bin/env node
// Supabase Auth's "Confirm signup", "Magic Link" (the 6-digit code) and
// "Reset password" emails, branded Mars Estate, and the code/link expiry
// (docs/launch-mailing-list-signin.md). Supabase refuses template changes
// while the default mailer is in use, so --apply runs AFTER custom SMTP.
//
//   node scripts/auth-email-templates.mjs --preview         # plain text, plus HTML files and screenshots outside the repo
//   node scripts/auth-email-templates.mjs --check           # what is live
//   node scripts/auth-email-templates.mjs --apply           # templates + LAUNCH_OTP_EXP (launch only)
//   node scripts/auth-email-templates.mjs --restore-expiry  # mailer_otp_exp back to its pre-mailing-list value
//
// One setting, mailer_otp_exp, is the lifetime of the 6-digit code, the
// sign-up confirmation link and the password reset link. Prints field names
// and statuses, never a token.
//
// Links go to the dashboard itself, {{ .SiteURL }}/?token_hash=…&type=…,
// which verifies them (archive/classic-ui/index.html, consumeEmailLink) instead of the
// project's supabase.co verify URL: a reader sees only telemetry.marsestates.com,
// and a mail scanner that fetches the link without running the page's script
// doesn't use it up. --apply refuses until the live page has that handler.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { getAuthConfig, patchAuthConfig, ROLLBACK_DIR, saveRollback } from "./auth-config.mjs";

// 15 minutes: long enough to open the email on another device or after a
// short delay, short enough that a 6-digit code isn't open to guessing for an
// hour. The sign-up confirmation and password reset links get the same lifetime.
export const LAUNCH_OTP_EXP = 900;
export const PRE_MAILING_LIST_FILE = join(ROLLBACK_DIR, "auth-config-pre-mailing-list.json");
export const SITE_URL = "https://telemetry.marsestates.com";
export const PREVIEW_DIR = join(homedir(), "mars-telemetry-email-preview");
// What the live page must contain before templates linking to it are applied.
export const PAGE_HANDLER_MARKER = "function consumeEmailLink(";

// Mars Estate's palette (archive/classic-ui/index.html :root), set for a light email: the
// ink header with the cream/gold wordmark as on the dashboard, then a white card.
const C = { ink: "#0E0D0B", cream: "#E8E3D9", gold: "#C6A961", page: "#F4F1EA", card: "#FFFFFF", line: "#E4DED2", text: "#2B2721", muted: "#6F675B", link: "#7A6732" };
const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const SERIF = "Georgia,'Times New Roman',Times,serif";
const MONO = "'SF Mono',Menlo,Consolas,'Courier New',monospace";
const ABOUT = "Mars Telemetry, the private vineyard data dashboard for Mars Estate, Howell Mountain";

const p = (s, style = "", cls = "tx") => `<p class="${cls}" style="margin:0 0 16px;font-family:${SANS};font-size:16px;line-height:1.55;color:${C.text};${style}">${s}</p>`;
const small = (s) => p(s, `font-size:14px;color:${C.muted}`, "mu");
const ignore = (extra = "") => small(`If you didn't ask for this, you can ignore this email.${extra}`);
const button = (href, label) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px"><tr>` +
  `<td class="bt" bgcolor="${C.ink}" style="border-radius:4px;background:${C.ink}">` +
  `<a class="bta" href="${href}" style="display:inline-block;padding:13px 26px;font-family:${SANS};font-size:16px;font-weight:600;line-height:1.2;color:${C.cream};text-decoration:none;border-radius:4px">${label}</a>` +
  `</td></tr></table>` +
  small(`Button not working? Copy this link into your browser:<br><a class="lk" href="${href}" style="color:${C.link};word-break:break-all">${href}</a>`);
const code =
  `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px"><tr>` +
  `<td class="code" style="padding:12px 20px;background:${C.page};border:1px solid ${C.line};border-radius:4px;font-family:${MONO};font-size:28px;font-weight:600;letter-spacing:6px;color:${C.ink}">{{ .Token }}</td>` +
  `</tr></table>`;
const link = (type) => `{{ .SiteURL }}/?token_hash={{ .TokenHash }}&amp;type=${type}`;

// Table layout, inline styles (the <style> block only adds dark mode and the
// phone padding for clients that read it), no images, no tracking.
function layout({ preheader, heading, body }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>Mars Estate</title>
<style>
@media (prefers-color-scheme: dark) {
  .bg { background: #141310 !important; }
  .card { background: #1B1914 !important; border-color: #3B352C !important; }
  .tx, .hd { color: ${C.cream} !important; }
  .mu, .ft { color: #A39B8E !important; }
  .code { background: #221F19 !important; border-color: #3B352C !important; color: ${C.cream} !important; }
  .lk { color: ${C.gold} !important; }
  .bt { background: ${C.gold} !important; }
  .bta { color: ${C.ink} !important; }
}
@media (max-width: 600px) { .pad { padding: 24px 20px !important; } }
</style>
</head>
<body class="bg" style="margin:0;padding:0;background:${C.page}">
<!--preheader--><div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:${C.page}">${preheader}${"&nbsp;&zwnj;".repeat(40)}</div><!--/preheader-->
<table role="presentation" class="bg" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.page}">
<tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px">
<tr><td class="pad" bgcolor="${C.ink}" style="background:${C.ink};padding:22px 32px;border-radius:6px 6px 0 0">
<div style="font-family:${SERIF};font-size:26px;line-height:1.1;letter-spacing:.5px;color:${C.cream}">Mars Estate</div>
<div style="font-family:${SANS};font-size:11px;line-height:1.4;letter-spacing:3px;text-transform:uppercase;color:${C.gold};margin-top:4px">Howell Mountain</div>
</td></tr>
<tr><td class="card pad" bgcolor="${C.card}" style="background:${C.card};padding:32px;border:1px solid ${C.line};border-top:0;border-radius:0 0 6px 6px">
<h1 class="hd" style="margin:0 0 16px;font-family:${SERIF};font-size:24px;font-weight:normal;line-height:1.25;color:${C.ink}">${heading}</h1>
${body}
</td></tr>
<tr><td class="ft pad" style="padding:20px 32px;font-family:${SANS};font-size:13px;line-height:1.6;color:${C.muted}">
Mars Estate &middot; Howell Mountain<br>
<a class="lk" href="${SITE_URL}" style="color:${C.link}">telemetry.marsestates.com</a><br>
Sent to {{ .Email }} because of a request on Mars Telemetry.
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

export const SUBJECTS = {
  mailer_subjects_confirmation: "Mars Estate: confirm your email for Mars Telemetry",
  mailer_subjects_magic_link: "Mars Estate: your Mars Telemetry sign-in code",
  mailer_subjects_recovery: "Mars Estate: reset your Mars Telemetry password",
};

export const TEMPLATES = {
  // Sign-up confirmation: the link is the main action (password sign-ups
  // click it). A new mailing-list member gets this email too and types the
  // code, so it follows as the secondary line.
  mailer_subjects_confirmation: SUBJECTS.mailer_subjects_confirmation,
  mailer_templates_confirmation_content: layout({
    preheader: "Confirm your email to finish setting up your Mars Telemetry account.",
    heading: "Confirm your email",
    body:
      p(`You asked to create an account or sign in on ${ABOUT}. Confirm this email address to finish.`) +
      button(link("signup"), "Confirm my email") +
      p("Signing in with the mailing list option? Enter this code instead:") + code +
      p("The link and code expire in 15 minutes.") + ignore(),
  }),
  mailer_subjects_magic_link: SUBJECTS.mailer_subjects_magic_link,
  mailer_templates_magic_link_content: layout({
    preheader: "Your one-time code to sign in to Mars Telemetry. It expires in 15 minutes.",
    heading: "Your sign-in code",
    body:
      p(`You asked to sign in to ${ABOUT}. Enter this code on the sign-in page:`) + code +
      p("It expires in 15 minutes and works once.") + ignore(),
  }),
  mailer_subjects_recovery: SUBJECTS.mailer_subjects_recovery,
  mailer_templates_recovery_content: layout({
    preheader: "Choose a new password for your Mars Telemetry account.",
    heading: "Reset your password",
    body:
      p(`You asked to reset your password for ${ABOUT}.`) +
      button(link("recovery"), "Choose a new password") +
      p("The link expires in 15 minutes and works once.") + ignore(" Your password won't change."),
  }),
};

export const EMAILS = [
  ["Confirm signup", "confirmation"],
  ["Magic Link", "magic_link"],
  ["Reset password", "recovery"],
].map(([name, key]) => ({ name, key, subject: TEMPLATES[`mailer_subjects_${key}`], html: TEMPLATES[`mailer_templates_${key}_content`] }));

export const SAMPLE = { Token: "123456", SiteURL: SITE_URL, TokenHash: "4e1c0d6a9b2f7e3c8a5d1f0b6e9c2a7d4f8b3e1c6a0d9f2b5e7c4a1d", Email: "you@example.com" };
export const fill = (html, vars = SAMPLE) => html.replace(/\{\{\s*\.(\w+)\s*\}\}/g, (_, k) => vars[k] ?? `{{ .${k} }}`);

// Plain-text rendering, for review: head and preheader out, a button as
// [label](URL), a link whose text is its URL as the bare URL.
export function plainText(html, vars = SAMPLE) {
  return fill(html, vars)
    .replace(/<head>[\s\S]*?<\/head>/, "").replace(/<!--preheader-->[\s\S]*?<!--\/preheader-->/, "")
    .replace(/<a [^>]*href="([^"]*)"[^>]*>([^<]*)<\/a>/g, (_, href, text) => (text === href ? href : `[${text}](${href})`))
    .replace(/<br>/g, "\n").replace(/<\/(p|h1|div|tr)>/g, "\n\n").replace(/<[^>]+>/g, "")
    .replace(/&middot;/g, "·").replace(/&amp;/g, "&").replace(/&nbsp;/g, " ")
    .split("\n").map((l) => l.trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
export const preheader = (html) => (html.match(/<!--preheader--><div[^>]*>([^<&]*)/) ?? [])[1] ?? "";

// HTML files and screenshots (desktop and 375px phone, light and dark), in
// PREVIEW_DIR, outside the repo. Uses the installed Chrome via playwright-core.
async function writePreviews() {
  const dir = join(PREVIEW_DIR, new Date().toISOString().replace(/[:.]/g, "-"));
  mkdirSync(dir, { recursive: true });
  const files = EMAILS.map((e) => {
    const file = join(dir, `${e.key}.html`);
    writeFileSync(file, fill(e.html));
    return { ...e, file };
  });
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });
  const shots = [];
  try {
    for (const f of files) {
      for (const [label, width] of [["desktop", 1024], ["phone", 375]]) {
        for (const scheme of ["light", "dark"]) {
          const page = await browser.newPage({ viewport: { width, height: 800 }, colorScheme: scheme, deviceScaleFactor: 2 });
          await page.goto(pathToFileURL(f.file).href);
          const png = join(dir, `${f.key}-${label}-${scheme}.png`);
          await page.screenshot({ path: png, fullPage: true });
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
          shots.push(`${png}${overflow ? "  (WARNING: wider than the viewport)" : ""}`);
          await page.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
  return { files: files.map((f) => f.file), shots };
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--preview")) {
    for (const e of EMAILS) {
      console.log(`${e.name}\nSubject: ${e.subject}\nPreheader: ${preheader(e.html)}\n\n${plainText(e.html)}\n${"-".repeat(60)}`);
    }
    const { files, shots } = await writePreviews();
    console.log(`HTML:\n  ${files.join("\n  ")}\nScreenshots:\n  ${shots.join("\n  ")}`);
    return;
  }
  if (argv.includes("--restore-expiry")) {
    if (!existsSync(PRE_MAILING_LIST_FILE)) throw new Error(`missing ${PRE_MAILING_LIST_FILE}`);
    const target = JSON.parse(readFileSync(PRE_MAILING_LIST_FILE, "utf8")).mailer_otp_exp;
    if (!Number.isInteger(target)) throw new Error("no mailer_otp_exp in the rollback file");
    const before = await getAuthConfig();
    console.log(`rollback copy: ${saveRollback(before, ["mailer_otp_exp"], "auth-otp-exp-pre-restore").replace(process.env.HOME, "~")}`);
    await patchAuthConfig({ mailer_otp_exp: target });
    const after = await getAuthConfig();
    console.log(`mailer_otp_exp: ${before.mailer_otp_exp} -> ${after.mailer_otp_exp} (${after.mailer_otp_exp === target ? "OK" : "MISMATCH"})`);
    if (after.mailer_otp_exp !== target) process.exit(1);
    return;
  }
  const livePage = await fetch(`${SITE_URL}/`).then((r) => r.text()).catch(() => "");
  const pageReady = livePage.includes(PAGE_HANDLER_MARKER);
  if (argv.includes("--apply")) {
    const before = await getAuthConfig();
    if (!before.smtp_host) throw new Error("custom SMTP is not set: run scripts/auth-smtp.mjs --apply first");
    if (before.site_url !== SITE_URL) throw new Error(`site_url is ${before.site_url}, not ${SITE_URL}: the email links would go elsewhere`);
    if (!pageReady) throw new Error(`the live page at ${SITE_URL} has no email-link handler yet: merge and deploy the archive/classic-ui/index.html change first`);
    console.log(`rollback copy: ${saveRollback(before, [...Object.keys(TEMPLATES), "mailer_otp_exp"], "auth-templates-pre").replace(process.env.HOME, "~")}`);
    await patchAuthConfig({ ...TEMPLATES, mailer_otp_exp: LAUNCH_OTP_EXP });
  }
  const j = await getAuthConfig();
  console.log("smtp_host set:", !!j.smtp_host, "| rate_limit_email_sent:", j.rate_limit_email_sent, "| site_url ok:", j.site_url === SITE_URL);
  console.log("live page verifies email links:", pageReady);
  console.log("mailer_otp_length:", j.mailer_otp_length, "| mailer_otp_exp:", j.mailer_otp_exp, j.mailer_otp_exp === LAUNCH_OTP_EXP ? "(launch value)" : "");
  for (const k of Object.keys(TEMPLATES)) console.log(k, j[k] === TEMPLATES[k] ? "= applied" : "not applied");
  const has = (k, re) => re.test(j[k] ?? "");
  console.log("confirmation shows {{ .Token }} and its link:", has("mailer_templates_confirmation_content", /\{\{\s*\.Token\s*\}\}/) && has("mailer_templates_confirmation_content", /\{\{\s*\.(TokenHash|ConfirmationURL)\s*\}\}/),
    "| magic link shows {{ .Token }}:", has("mailer_templates_magic_link_content", /\{\{\s*\.Token\s*\}\}/),
    "| recovery has its link:", has("mailer_templates_recovery_content", /\{\{\s*\.(TokenHash|ConfirmationURL)\s*\}\}/));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
