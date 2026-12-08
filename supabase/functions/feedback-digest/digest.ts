// The weekly feedback digest's email, built from rows only (no I/O), so it is
// unit-tested in tests/feedback-digest.test.mjs and rendered for review
// without sending. Plain text only: the message text is untrusted and is never
// put into HTML. Control characters other than line breaks and tabs are
// removed, so a message cannot fake headers or reorder the email.

export interface FeedbackRow {
  id: number;
  created_at: string;
  role: string;
  customer_account_id: string | null;
  page: string | null;
  vintage: number | null;
  message: string;
  name?: string | null;
}

const ROLE_ORDER = ["customer", "operator"];
const CONTROL = new RegExp("[\\u0000-\\u0008\\u000b-\\u001f\\u007f\\u2028\\u2029]", "g");
const clean = (s: unknown) => String(s ?? "").replace(/\r\n?/g, "\n").replace(CONTROL, "");
const one = (s: unknown) => clean(s).replace(/\s+/g, " ").trim();

// "Mon 17 Nov 2026, 14:05 ET"
export function etTime(iso: string): string {
  const d = new Date(iso);
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute} ET`;
}

// Whether `now` is the Monday 08:00 hour in New York (the job fires at 12:00 and 13:00 UTC).
export function isDigestHour(now: Date): boolean {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "2-digit", hour12: false }).formatToParts(now).map((x) => [x.type, x.value]));
  return p.weekday === "Mon" && Number(p.hour) === 8;
}

export function buildDigest(rows: FeedbackRow[], now: Date = new Date()): { subject: string; text: string } {
  const n = rows.length;
  const subject = `Mars Telemetry feedback: ${n} new this week`;
  const sorted = [...rows].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const roles = [...new Set(sorted.map((r) => r.role))].sort((a, b) => (ROLE_ORDER.indexOf(a) + 1 || 99) - (ROLE_ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b));
  const lines = [
    "MARS TELEMETRY / USER FEEDBACK",
    `Weekly digest, ${etTime(now.toISOString())}`,
    "",
    `${n} new message${n === 1 ? "" : "s"} since the last digest, newest first, grouped by role.`,
    "Message text is shown exactly as the user typed it.",
  ];
  for (const role of roles) {
    const group = sorted.filter((r) => r.role === role);
    lines.push("", `== ${one(role).toUpperCase()} (${group.length}) ==`);
    for (const r of group) {
      const who = [one(r.name) || "(no name)", one(r.role), r.customer_account_id ? `account ${one(r.customer_account_id)}` : null].filter(Boolean).join(" / ");
      const where = [r.page ? one(r.page) : "page unknown", r.vintage != null ? `vintage ${r.vintage}` : null].filter(Boolean).join(", ");
      lines.push("", `${etTime(r.created_at)}  #${r.id}`, `From:  ${who}`, `Page:  ${where}`, "", ...clean(r.message).trim().split("\n").map((l) => `  | ${l}`));
    }
  }
  lines.push("", "--", "Sent once a week when there is new feedback. Each message is included once.");
  return { subject, text: lines.join("\n") };
}
