#!/usr/bin/env node
// Click through the mailing-list code sign-in yourself, before SMTP exists
// (docs/SECURITY.md, "Mailing-list sign-in"). Nothing is emailed and
// production's flag stays off.
//
//   node scripts/mailing-list-try-it.mjs [--email <address>] [--port 8790]
//   node scripts/mailing-list-try-it.mjs --dry-run      # no server; checks setup + cleanup
//
// 1. Serves a LOCAL copy of archive/classic-ui/index.html with MAILING_LIST_SIGNIN_ENABLED =
//    true (the committed file is untouched), against production Supabase as
//    usual. One extra script in that copy sends the page's "Send code" to this
//    process instead of the Edge Function.
// 2. Makes ONE throwaway mailing-list row for the email (default: a new
//    +mltest address). Refuses any email that already has a Telemetry account
//    or a mailing-list row.
// 3. On "Send code", calls the DEPLOYED mailing-list-signin in test mode
//    (secret key, x-mailing-list-test: no-send): the real throttle, lookup and
//    account creation, everything except the email. It then prints the
//    6-digit code from the Admin API's generate_link. Only that email is
//    forwarded; any other address gets the generic reply and nothing happens.
// 4. Enter (or Ctrl-C) deletes the throwaway account, list row and throttle
//    rows (scripts/mailing-list-test-users.mjs cleanup()).
// Prints the local URL and codes only; never a key.
//
// Confirming the code is a real email confirmation, so notify-admin-approval
// sends the usual "New sign-up" notice for the throwaway address.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { addMember, cleanup, codeFor, emailFor, origin, secretKey, sql, userByEmail } from "./mailing-list-test-users.mjs";

const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] : undefined; };
const DRY = process.argv.includes("--dry-run");
const PORT = Number(arg("port") ?? 8790);
const EMAIL = (arg("email") ?? emailFor("tryit")).trim().toLowerCase();
const GENERIC = "If that email is on our mailing list, a code is on its way. Just joined? It can take a few minutes. Not on the list? Join at marsestates.com, or create an account below.";
const FLAG_OFF = "const MAILING_LIST_SIGNIN_ENABLED = false;";

// The page's "Send code" -> this process (same origin), shaped like
// supabase-js's FunctionsHttpError so the page's own error handling runs.
const SHIM = `<script>
(() => {
  const proto = Object.getPrototypeOf(sb.functions), real = proto.invoke;
  proto.invoke = async function (name, opts) {
    if (name !== 'mailing-list-signin') return real.call(this, name, opts);
    const r = await fetch('/__try/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opts.body) });
    return r.ok ? { data: await r.json(), error: null } : { data: null, error: { message: 'HTTP ' + r.status, context: r } };
  };
})();
</script>
</body>`;

let SECRET;
async function sendViaFunction(email) {
  const r = await fetch(`${origin}/functions/v1/mailing-list-signin`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: SECRET, "x-mailing-list-test": "no-send" },
    body: JSON.stringify({ email }),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

let finished = false;
async function finish(code = 0) {
  if (finished) return;
  finished = true;
  await cleanup();
  process.exit(code);
}

try {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(EMAIL)) throw new Error("that doesn't look like an email address");
  const [acct] = await sql("select 1 from auth.users where lower(email) = $1", [EMAIL]);
  const [member] = await sql("select 1 from public.mailing_list_members where email = $1", [EMAIL]);
  if (acct || member) {
    console.log(`Refusing: ${EMAIL} already has a ${acct ? "Telemetry account" : "mailing-list row"}. Use a new address (or omit --email).`);
    process.exit(1);
  }
  SECRET = await secretKey();
  await addMember("tryit", "Try", "It", EMAIL);

  if (DRY) {
    const r = await sendViaFunction(EMAIL);
    const u = await userByEmail(EMAIL);
    const code = await codeFor(EMAIL);
    console.log(`dry run: function HTTP ${r.status}, outcome ${r.body.outcome}; throwaway account ${u ? "created" : "MISSING"} (unconfirmed: ${u && !u.confirmed}, no password: ${u && !u.has_password}); code obtained: ${/^\d{6}$/.test(code)}`);
    const html = readFileSync(new URL("../archive/classic-ui/index.html", import.meta.url), "utf8");
    console.log(`dry run: page copy has the flag on: ${html.includes(FLAG_OFF) && html.replace(FLAG_OFF, "x").includes("</body>")}`);
    await finish(0);
  }

  const html = readFileSync(new URL("../archive/classic-ui/index.html", import.meta.url), "utf8");
  if (!html.includes(FLAG_OFF) || html.lastIndexOf("</body>") < 0) throw new Error("archive/classic-ui/index.html is not in the expected shape");
  const page = html.replace(FLAG_OFF, "const MAILING_LIST_SIGNIN_ENABLED = true;").replace(/<\/body>(?![\s\S]*<\/body>)/, SHIM);

  const server = createServer(async (req, res) => {
    try {
      if (req.method === "POST" && req.url === "/__try/send") {
        let raw = ""; for await (const c of req) raw += c;
        const email = String(JSON.parse(raw || "{}").email ?? "").trim().toLowerCase();
        if (email !== EMAIL) {
          console.log("(another address was entered: generic reply, nothing done)");
          res.writeHead(200, { "content-type": "application/json" });
          return res.end(JSON.stringify({ ok: true, message: GENERIC }));
        }
        const r = await sendViaFunction(email);
        if (r.status === 200 && /test_no_send$/.test(r.body.outcome ?? "")) console.log(`Code: ${await codeFor(email)}`);
        else if (r.status === 429) console.log(`(throttled: wait ${r.body.retry_after}s)`);
        res.writeHead(r.status, { "content-type": "application/json" });
        const { outcome: _o, ...pub } = r.body;
        return res.end(JSON.stringify(pub));
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(page);
    } catch (e) {
      console.log(`(local server error: ${e.message})`);
      res.writeHead(500); res.end();
    }
  });
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`Open http://127.0.0.1:${PORT}/  -> "Sign in with mailing list" -> ${EMAIL}`);
    console.log("The code prints here after you press Send code. Press Enter to finish and clean up.");
  });
  process.on("SIGINT", () => { server.close(); finish(0); });
  createInterface({ input: process.stdin }).once("line", () => { server.close(); finish(0); });
} catch (e) {
  console.log(`Stopped: ${e.message}`);
  await finish(1);
}
