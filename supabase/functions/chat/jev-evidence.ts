import { DASHBOARD_GUIDE } from "../_shared/dashboard-guide.generated.ts";
import { panelsFor, provenanceByVintage, SCOPE_LINE } from "./dashboard-guide.ts";
import { allVintages, type DomainReality, seriesSourceNote } from "./tools.ts";

// What Jev reads (docs/jev-integration.md). Shared by the evidence filter (F)
// and the claim check (A). The text the chat model sees is never changed:
// these are separate views built for Jev only.

// A tool result is `JSON.stringify(rows) + "\n\n" + notes` (tools.ts); null
// for anything else (labour's object, a real-only-blocked object, an error).
export function splitResult(content: string): { rows: Record<string, unknown>[]; notes: string } | null {
  const cut = content.indexOf("\n\n");
  const head = cut < 0 ? content : content.slice(0, cut);
  if (!head.startsWith("[")) return null;
  try {
    const rows = JSON.parse(head);
    if (!Array.isArray(rows) || !rows.every((r) => r && typeof r === "object" && !Array.isArray(r))) return null;
    return { rows, notes: cut < 0 ? "" : content.slice(cut + 2) };
  } catch {
    return null;
  }
}

const TZ = "America/Los_Angeles";
const ISO_INSTANT = /\b(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})(?![\d:])/g;

// One UTC instant as the estate's local time, e.g. "2026-09-10 21:00 PDT".
// Jev reads dates as text (docs.typesafe.ai, jev-1.13 jaggedness): a UTC
// stamp of 2026-09-11T04:00Z is the evening of September 10 at the estate,
// and Jev treated it as September 11 in the Phase 2 trial.
export function pacificStamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short",
  }).formatToParts(d).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} ${parts.timeZoneName}`;
}

// daily_derived.day is a Pacific day label stored as wall-clock midnight
// "+00" (tools.ts getDerivedSeries), not an instant: it becomes the bare date.
// Every other ISO instant (series t, recorded_at, analyzed_at) is a real UTC
// instant and becomes Pacific local time.
const WALLCLOCK_KEYS = new Set(["day"]);
const wallclockTool = (tool: string) => tool === "get_derived_series";

const HAS_INSTANT = new RegExp(ISO_INSTANT.source);

function localizeValue(key: string, v: unknown, tool: string): unknown {
  if (typeof v !== "string" || !HAS_INSTANT.test(v)) return v;
  if (WALLCLOCK_KEYS.has(key)) return v.slice(0, 10);
  return v.replace(ISO_INSTANT, (m, date) => (wallclockTool(tool) ? date : pacificStamp(m)));
}

export function localizeRow(row: Record<string, unknown>, tool: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, localizeValue(k, v, tool)]));
}

// Server notes for Jev: instants to Pacific time; the derived series' own
// wall-clock day bounds to bare dates.
export function localizeText(text: string, tool: string): string {
  return text.replace(ISO_INSTANT, (m, date) => (wallclockTool(tool) ? date : pacificStamp(m)));
}

// A tool result as Jev sees it: the same rows in the same order (so row ids
// r0..rN map straight back), timestamps localized, server notes alongside.
export function evidenceView(tool: string, content: string): { rows: Record<string, unknown>[]; notes: string } | { text: string } {
  const s = splitResult(content);
  if (!s) return { text: localizeText(content, tool) };
  return { rows: s.rows.map((r) => localizeRow(r, tool)), notes: localizeText(s.notes, tool) };
}

// ── Standing facts ──────────────────────────────────────────────────────
// Facts the server states about the data on every request, built from the
// same code and generated guide that write the tool notes and guide entries
// (seriesSourceNote, SCOPE_LINE, provenanceByVintage, HARVEST_BAND): where
// each dashboard series comes from per vintage, its scope, the harvest band,
// and which vintages' GDD is calibrated. Role decides only which panels are
// listed (a customer's never names operator-only panels); nothing in it is
// about the user. Never the system prompt or prior turns.
const SERIES_METRICS = ["air_temp", "humidity", "precipitation", "soil_moisture", "soil_temp", "solar", "wind_speed", "uv"];

export function standingFacts(role: string | null, reality: DomainReality): string {
  const [lo, hi] = DASHBOARD_GUIDE.harvestBand;
  const gdd = DASHBOARD_GUIDE.panels.find((p) => p.id === "gdd");
  const calibrated = DASHBOARD_GUIDE.vintages.filter((v) => /calibrated to/.test(gdd?.provenance[String(v)]?.real ?? ""))
    .map((v) => /provisionally calibrated/.test(gdd?.provenance[String(v)]?.real ?? "") ? `${v} (provisional)` : String(v));
  const lines = [
    `GDD harvest band for this site: ${lo}-${hi} GDD.`,
    gdd ? `GDD definition (the dashboard's own words): ${gdd.what}` : null,
    `GDD is calibrated against Napa Valley Grapegrowers reports for ${calibrated.length ? calibrated.join(", ") : "no vintage yet"}; any other vintage's GDD is uncalibrated.`,
    ...SERIES_METRICS.map((m) => `get_series ${m}: ${seriesSourceNote(m, allVintages(), reality, null)}`),
    ...panelsFor(role).filter((p) => p.tab === "vineyard" || role === "operator").map((p) =>
      `Panel ${p.title} [${p.id}]: ${p.scope ? (SCOPE_LINE[p.scope] ?? `Scope: ${p.scope}.`) : "Scope: not stated."} Source by vintage: ${provenanceByVintage(p, reality)}.`),
  ];
  return lines.filter(Boolean).join("\n");
}
