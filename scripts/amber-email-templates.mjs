#!/usr/bin/env node
// Amber versions of the three Supabase auth emails (Confirm signup, Magic
// Link = the 6-digit code, Reset password). Same subjects, wording, links
// ({{ .SiteURL }}/?token_hash=…&type=…), {{ .Token }} and 15-minute expiry as
// the live templates (scripts/auth-email-templates.mjs); only the look
// changes: Amber's dark archive palette by default (inline styles and bgcolor,
// so clients that ignore <style> show it too), IBM Plex Mono labels, Space
// Grotesk headings, the code in the sign-in screen's code box (amber on dark).
//
//   node scripts/amber-email-templates.mjs           # write supabase/templates/amber/* (+ previews)
//   node scripts/amber-email-templates.mjs --check   # which templates are live
//   node scripts/amber-email-templates.mjs --apply   # owner-approved: set the three template bodies
//
// --apply saves the current bodies to ~/mars-telemetry-rollback first
// (auth-templates-pre-amber-*.json); subjects and the code lifetime are not
// touched. Revert: node scripts/auth-email-templates.mjs --apply (the
// previous design), or patch the saved bodies back.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SUBJECTS, fill, plainText, PAGE_HANDLER_MARKER, SITE_URL } from "./auth-email-templates.mjs";
import { getAuthConfig, patchAuthConfig, saveRollback } from "./auth-config.mjs";

const OUT = join(new URL("..", import.meta.url).pathname, "supabase/templates/amber");
// Amber (web/amber/css/archive.css :root): bg, panel, line, amber, ink, muted, soft.
const A = { bg: "#100B07", panel: "#171009", line: "#50341E", amber: "#FFB45F", ink: "#F0D5A9", muted: "#BD9367", soft: "#27190E", box: "#0C0906", boxLine: "#59412A" };
const MONO = "'IBM Plex Mono','SF Mono',Menlo,Consolas,'Courier New',monospace";
const DISPLAY = "'Space Grotesk',-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
const ABOUT = "Mars Telemetry, the private vineyard data dashboard for Mars Estate, Howell Mountain";

const p = (s, style = "") => `<p style="margin:0 0 16px;font-family:${MONO};font-size:14px;line-height:1.75;color:${A.ink};${style}">${s}</p>`;
const small = (s) => p(s, `font-size:12px;color:${A.muted}`);
const ignore = (extra = "") => small(`If you didn't ask for this, you can ignore this email.${extra}`);
const link = (type) => `{{ .SiteURL }}/?token_hash={{ .TokenHash }}&amp;type=${type}`;
const eyebrow = (s) => `<div style="font-family:${MONO};font-size:11px;letter-spacing:2px;text-transform:uppercase;color:${A.amber};margin:0 0 14px">${s}</div>`;
// The sign-in screen's solid amber button.
const button = (href, label) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px"><tr>` +
  `<td bgcolor="${A.amber}" style="background:${A.amber}">` +
  `<a href="${href}" style="display:inline-block;padding:15px 26px;font-family:${MONO};font-size:13px;font-weight:600;letter-spacing:1.5px;text-transform:uppercase;line-height:1.2;color:${A.bg};text-decoration:none">${label} &rarr;</a>` +
  `</td></tr></table>` +
  small(`Button not working? Copy this link into your browser:<br><a href="${href}" style="color:${A.amber};word-break:break-all">${href}</a>`);
// The sign-in screen's code box (.amb-otp-box): dark box, amber digits.
const code =
  eyebrow("Sign-in code") +
  `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px"><tr>` +
  `<td bgcolor="${A.box}" style="padding:18px 28px;background:${A.box};border:1px solid ${A.amber};font-family:${MONO};font-size:34px;font-weight:500;letter-spacing:12px;color:${A.amber}">{{ .Token }}</td>` +
  `</tr></table>`;

function layout({ preheader, kicker, heading, body }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<meta name="supported-color-schemes" content="dark">
<title>Mars Telemetry</title>
<style>
:root { color-scheme: dark; }
@media (max-width: 600px) { .pad { padding: 24px 20px !important; } .code td { font-size: 28px !important; letter-spacing: 8px !important; } }
</style>
</head>
<body style="margin:0;padding:0;background:${A.bg}" bgcolor="${A.bg}">
<!--preheader--><div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:${A.bg}">${preheader}${"&nbsp;&zwnj;".repeat(40)}</div><!--/preheader-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${A.bg}" style="background:${A.bg}">
<tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px">
<tr><td class="pad" style="padding:8px 32px 22px">
<div style="font-family:${DISPLAY};font-size:28px;font-weight:500;line-height:1.05;letter-spacing:-.6px;color:${A.ink}">Mars Telemetry</div>
<div style="font-family:${MONO};font-size:10px;line-height:1.4;letter-spacing:4px;text-transform:uppercase;color:${A.muted};margin-top:8px">Mars Estate &middot; Howell Mountain</div>
</td></tr>
<tr><td class="pad" bgcolor="${A.panel}" style="background:${A.panel};padding:32px;border:1px solid ${A.line};border-left:2px solid ${A.amber}">
${eyebrow(kicker)}
<h1 style="margin:0 0 18px;font-family:${DISPLAY};font-size:30px;font-weight:400;line-height:1.15;letter-spacing:-.8px;color:${A.ink}">${heading}</h1>
${body}
</td></tr>
<tr><td class="pad" style="padding:20px 32px;font-family:${MONO};font-size:11px;line-height:1.8;letter-spacing:.3px;color:${A.muted}">
<a href="${SITE_URL}" style="color:${A.amber};text-decoration:none">TELEMETRY.MARSESTATES.COM</a><br>
Sent to {{ .Email }} because of a request on Mars Telemetry.
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

export const AMBER_TEMPLATES = {
  mailer_templates_confirmation_content: layout({
    preheader: "Confirm your email to finish setting up your Mars Telemetry account.",
    kicker: "Account / Confirm email",
    heading: "Confirm your email",
    body:
      p(`You asked to create an account or sign in on ${ABOUT}. Confirm this email address to finish.`) +
      button(link("signup"), "Confirm my email") +
      p("Signing in with the mailing list option? Enter this code instead:") + code.replace("<table ", '<table class="code" ') +
      p("The link and code expire in 15 minutes.") + ignore(),
  }),
  mailer_templates_magic_link_content: layout({
    preheader: "Your one-time code to sign in to Mars Telemetry. It expires in 15 minutes.",
    kicker: "Sign in / One-time code",
    heading: "Your sign-in code",
    body:
      p(`You asked to sign in to ${ABOUT}. Enter this code on the sign-in page:`) + code.replace("<table ", '<table class="code" ') +
      p("It expires in 15 minutes and works once.") + ignore(),
  }),
  mailer_templates_recovery_content: layout({
    preheader: "Choose a new password for your Mars Telemetry account.",
    kicker: "Account / Password",
    heading: "Reset your password",
    body:
      p(`You asked to reset your password for ${ABOUT}.`) +
      button(link("recovery"), "Choose a new password") +
      p("The link expires in 15 minutes and works once.") + ignore(" Your password won't change."),
  }),
};
const NAMES = { confirmation: 'Authentication → Emails → Templates → "Confirm signup"', magic_link: 'Authentication → Emails → Templates → "Magic Link"', recovery: 'Authentication → Emails → Templates → "Reset Password"' };

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2);
  if (argv.includes("--apply") || argv.includes("--check")) {
    const before = await getAuthConfig();
    if (argv.includes("--apply")) {
      if (before.site_url !== SITE_URL) throw new Error(`site_url is ${before.site_url}, not ${SITE_URL}`);
      const page = await fetch(`${SITE_URL}/`).then((r) => r.text()).catch(() => "");
      const engine = await fetch(`${SITE_URL}/amber/engine/engine.js`).then((r) => r.text()).catch(() => "");
      if (!(page + engine).includes(PAGE_HANDLER_MARKER)) throw new Error("the live site has no email-link handler");
      console.log(`rollback copy: ${saveRollback(before, Object.keys(AMBER_TEMPLATES), "auth-templates-pre-amber").replace(process.env.HOME, "~")}`);
      await patchAuthConfig(AMBER_TEMPLATES);
    }
    const j = await getAuthConfig();
    for (const k of Object.keys(AMBER_TEMPLATES)) console.log(k, j[k] === AMBER_TEMPLATES[k] ? "= Amber (applied)" : "not Amber");
    console.log("subjects unchanged:", Object.entries(SUBJECTS).every(([k, v]) => j[k] === v), "| mailer_otp_exp:", j.mailer_otp_exp);
  } else {
    mkdirSync(OUT, { recursive: true });
    const readme = ["# Amber auth email templates", "",
      "Generated by `scripts/amber-email-templates.mjs` (Amber dark palette). Same subjects, wording, links, `{{ .Token }}` and expiry as `scripts/auth-email-templates.mjs`; only the design changes. Applied with `node scripts/amber-email-templates.mjs --apply` (saves a rollback copy first).", ""];
    for (const [k, html] of Object.entries(AMBER_TEMPLATES)) {
      const key = k.replace(/^mailer_templates_|_content$/g, "");
      writeFileSync(join(OUT, `${key}.html`), html);
      writeFileSync(join(OUT, `${key}.txt`), plainText(html, { Token: "{{ .Token }}", SiteURL: "{{ .SiteURL }}", TokenHash: "{{ .TokenHash }}", Email: "{{ .Email }}" }));
      writeFileSync(join(OUT, `${key}.preview.html`), fill(html));
      readme.push(`- \`${key}.html\`: ${NAMES[key]}. Subject (unchanged): "${SUBJECTS[`mailer_subjects_${key}`]}".`);
    }
    writeFileSync(join(OUT, "README.md"), readme.join("\n") + "\n");
    console.log(`wrote ${Object.keys(AMBER_TEMPLATES).length} templates to ${OUT}`);
  }
}
