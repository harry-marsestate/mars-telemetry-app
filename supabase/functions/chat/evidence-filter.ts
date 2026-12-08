import { analyteFamily } from "./query-rules.ts";
import type { JevQuestion, JevResult } from "./jev.ts";
import { localizeRow, splitResult } from "./jev-evidence.ts";
export { splitResult };

// Evidence filter (docs/jev-integration.md, "F"). Before the model reads a
// large data-tool result, Jev scores each data row's relevance to the user's
// latest question and the model gets only the relevant rows -- plus every row
// a never-drop rule protects, plus all server-written text, unchanged.
// Accuracy comes first: on any doubt the model gets the FULL result.
//
// A tool result is `JSON.stringify(rows) + "\n\n" + notes` (tools.ts); only
// the rows are candidates. Anything else (labour's object, a real-only-blocked
// object, an error) is returned untouched.

export type FilterMode = "off" | "shadow" | "on";
export type FallbackReason =
  | "under_threshold" | "not_rows" | "jev_error" | "jev_timeout" | "needs_all_rows"
  | "low_confidence" | "none_relevant" | "nothing_dropped";

// Only the two tools where the Phase 2 trial (docs/jev-integration.md) kept
// 100% of required rows AND dropped rows when it acted:
//   get_lot_analyses   kept 35% of rows, every required row retained;
//   get_derived_series kept 1 of 205 rows when it acted (80% fell back).
// Excluded, and not to be re-added without a new trial:
//   get_series            lost required rows (hourly UTC buckets read as dates);
//   get_smoke_markers     the never-drop rules kept 97% of rows: no saving;
//   get_wine_lab_results  never dropped a row;
//   get_vessels, get_berry_maturity, get_labour_summary: every row a distinct
//   entity the never-drop rules keep, or one object with server totals.
export const FILTER_TOOLS = new Set(["get_lot_analyses", "get_derived_series"]);
// Results under this many (estimated) tokens are never sent to Jev. At 2k
// every over-threshold call in the trial fell back; the results that did
// save tokens were 18-20k.
export const DEFAULT_THRESHOLD_TOKENS = 10_000;

// Characters per Claude token, measured with count_tokens on real results of
// each tool (2026-10-24): numeric JSON is ~2x denser than the usual 4.
const CHARS_PER_TOKEN: Record<string, number> = {
  get_series: 1.6, get_derived_series: 1.5, get_lot_analyses: 1.85, get_smoke_markers: 2.0, get_wine_lab_results: 2.1,
  // English prose in JSON: an estimate, not measured like the figures above.
  search_marsestates_site: 3.5,
};
// The chat's copies of the filtered tools gain `full` (chat-only: the MCP
// gateway serves TOOLS unchanged, and runTool never sees the argument).
export const FULL_PARAM = {
  type: "boolean",
  description: "Return every row, bypassing the evidence filter. Use only after a filtered result (marked 'Evidence filter: kept X of Y rows') didn't answer the question.",
};
// Added only when the filter can act (mode shadow or on): with the mode off
// the chat's tool list is byte-identical to the one it sends today.
export function withFullParameter<T extends { name: string; input_schema: unknown }>(tools: T[], mode: FilterMode = "on", filtered: Set<string> = FILTER_TOOLS): T[] {
  if (mode === "off") return tools;
  return tools.map((t) => {
    if (!filtered.has(t.name)) return t;
    const schema = t.input_schema as { properties?: Record<string, unknown> };
    return { ...t, input_schema: { ...schema, properties: { ...schema.properties, full: FULL_PARAM } } };
  });
}

export function approxTokens(tool: string, chars: number): number {
  return Math.ceil(chars / (CHARS_PER_TOKEN[tool] ?? 1.8));
}

export const KEEP_P = 0.3; // a row is relevant at p >= 0.3 (recall first)
export const GUARD_P = 0.3; // "needs every row" above this -> full result
export const UNCERTAIN_SHARE = 0.2; // more than this share of rows in (0.3, 0.7) -> full result
export const DEADLINE_MS = 1500;
// Each Jev request stays under ~24 KB of rows: OpenRouter switches to the
// slower, less accurate long-context mode at about 32 KB of text.
const CHUNK_CHARS = 24_000;

export const disclosureNote = (kept: number, total: number) =>
  `(Evidence filter: kept ${kept} of ${total} rows for this question. If these don't answer it, call this tool again with full: true.)`;

type Row = Record<string, unknown>;

// ── Never-drop rules ────────────────────────────────────────────────────
// Rows that must reach the model whatever Jev says.
export function protectedRow(r: Row): boolean {
  for (const [k, v] of Object.entries(r)) {
    if (/note|comment|qualif|remark|flag|amend/i.test(k) && v != null && v !== "" && v !== false) return true;
  }
  if (typeof r.result_operator === "string" && r.result_operator !== "=") return true; // censored, e.g. "<0.5"
  if ("result_numeric" in r && r.result_numeric == null && typeof r.result_raw === "string" && r.result_raw.trim()) return true; // free-text result
  if (typeof r.result_raw === "string" && /^\s*[<>≤≥]/.test(r.result_raw)) return true;
  if (r.collected_on_inferred === true) return true;
  if (r.lot_analyses_match === "value_conflict" || r.lot_analyses_match === "date_near") return true;
  if (typeof r.lab_sample_no === "string" && /[A-Za-z]$/.test(r.lab_sample_no)) return true; // reissue, e.g. 511113637A
  if (r.reissue_of != null && r.reissue_of !== "") return true;
  if (typeof r.data === "string" && /DEMONSTRATION/.test(r.data)) return true;
  return false;
}

const ENTITY_KEYS = ["lot_code", "lab_sample_no", "sample_description", "block_id", "code", "vintage"];
const analyte = (r: Row) => {
  const c = r.analysis_code ?? r.analysis_type;
  return typeof c === "string" ? analyteFamily(c) : null;
};
const holder = (r: Row) => String(r.lab_sample_no ?? r.lot_code ?? "");

// The rows `keep` (indexes chosen by Jev) must be widened to: protected rows;
// every temperature/unit variant of a kept analyte for the same sample or lot;
// every same-lot/analyte/day multiple of a kept reading; and at least one row
// for each distinct lot, sample, block, vessel or vintage (the best-scored).
export function applyNeverDrop(rows: Row[], keep: Set<number>, p: number[]): Set<number> {
  const out = new Set(keep);
  rows.forEach((r, i) => { if (protectedRow(r)) out.add(i); });
  for (const key of ENTITY_KEYS) {
    const best = new Map<string, number>();
    const covered = new Set<string>();
    rows.forEach((r, i) => {
      if (r[key] == null || r[key] === "") return;
      const v = String(r[key]);
      if (out.has(i)) covered.add(v);
      if (!best.has(v) || p[i] > p[best.get(v)!]) best.set(v, i);
    });
    for (const [v, i] of best) if (!covered.has(v)) out.add(i);
  }
  // Variants and same-day multiples, to a fixed point (adding one can pull
  // in its group). Two passes always suffice; three is defensive.
  for (let pass = 0; pass < 3; pass++) {
    const fam = new Set<string>(), day = new Set<string>();
    out.forEach((i) => {
      const a = analyte(rows[i]);
      if (a) fam.add(`${holder(rows[i])}|${a}`);
      if (rows[i].recorded_on_pacific != null) day.add(`${rows[i].lot_code}|${rows[i].analysis_type}|${rows[i].recorded_on_pacific}`);
    });
    const before = out.size;
    rows.forEach((r, i) => {
      const a = analyte(r);
      if (a && fam.has(`${holder(r)}|${a}`)) out.add(i);
      if (r.recorded_on_pacific != null && day.has(`${r.lot_code}|${r.analysis_type}|${r.recorded_on_pacific}`)) out.add(i);
    });
    if (out.size === before) break;
  }
  return out;
}

// ── Jev requests ────────────────────────────────────────────────────────
export const GUARD_QUESTION: JevQuestion = {
  type: "noul",
  instructions: "Answering the user's question correctly needs every row of this result: it asks for a trend, total, average, maximum or minimum, count, ranking, threshold comparison or comparison across the whole result rather than about specific rows.",
};
const rowQuestion = (id: string): JevQuestion => ({ type: "noul", instructions: `Row ${id} is needed to answer the user's question.` });

export function chunkRows(rows: Row[]): number[][] {
  const chunks: number[][] = [];
  let cur: number[] = [], size = 0;
  rows.forEach((r, i) => {
    const n = JSON.stringify(r).length + 8;
    if (cur.length && size + n > CHUNK_CHARS) { chunks.push(cur); cur = []; size = 0; }
    cur.push(i); size += n;
  });
  if (cur.length) chunks.push(cur);
  return chunks;
}

export type FilterLog = {
  tool: string; mode: FilterMode; rows_in: number; rows_kept: number; rows_forced: number;
  fallback_reason: FallbackReason | null; jev_ms: number | null; jev_input_tokens: number; jev_cost_usd: number;
  approx_tokens_in: number; approx_tokens_out: number;
};
export type FilterOutcome = { content: string; log: FilterLog; selection: number[] | null; p: number[] | null };
export type AskFn = (state: unknown, questions: Record<string, JevQuestion>, signal: AbortSignal) => Promise<JevResult>;

export async function filterToolResult(o: {
  tool: string; input: Record<string, unknown>; content: string; question: string; context: string | null;
  mode: FilterMode; thresholdTokens: number; ask: AskFn; deadlineMs?: number;
}): Promise<FilterOutcome> {
  const tokensIn = approxTokens(o.tool, o.content.length);
  const log: FilterLog = {
    tool: o.tool, mode: o.mode, rows_in: 0, rows_kept: 0, rows_forced: 0, fallback_reason: null,
    jev_ms: null, jev_input_tokens: 0, jev_cost_usd: 0, approx_tokens_in: tokensIn, approx_tokens_out: tokensIn,
  };
  const full = (reason: FallbackReason, extra: Partial<FilterOutcome> = {}): FilterOutcome => {
    log.fallback_reason = reason; log.rows_kept = log.rows_in;
    return { content: o.content, log, selection: null, p: null, ...extra };
  };
  const split = splitResult(o.content);
  if (!split) return full("not_rows");
  const { rows, notes } = split;
  log.rows_in = rows.length;
  if (approxTokens(o.tool, o.content.length - notes.length) < o.thresholdTokens) return full("under_threshold");

  const ids = rows.map((_, i) => `r${i}`);
  const base = { question: o.question, dashboard_context: o.context ?? "none", tool: o.tool, tool_arguments: o.input };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), o.deadlineMs ?? DEADLINE_MS);
  const t0 = performance.now();
  let results: JevResult[];
  try {
    results = await Promise.all(chunkRows(rows).map((chunk) => o.ask(
      // Jev reads timestamps as Pacific local time (jev-evidence.ts); the
      // model still gets the rows exactly as the tool wrote them.
      { ...base, rows: Object.fromEntries(chunk.map((i) => [ids[i], localizeRow(rows[i], o.tool)])) },
      { needs_all_rows: GUARD_QUESTION, ...Object.fromEntries(chunk.map((i) => [ids[i], rowQuestion(ids[i])])) },
      ctl.signal,
    )));
  } catch (err) {
    log.jev_ms = Math.round(performance.now() - t0);
    return full(ctl.signal.aborted || (err as { reason?: string }).reason === "timeout" ? "jev_timeout" : "jev_error");
  } finally {
    clearTimeout(timer);
  }
  log.jev_ms = Math.round(performance.now() - t0);
  for (const r of results) { log.jev_input_tokens += r.inputTokens; log.jev_cost_usd += r.costUsd; }

  const p = new Array<number>(rows.length).fill(0);
  let guard = 0;
  for (const r of results) {
    for (const [name, a] of Object.entries(r.answers)) {
      if (a.type !== "noul") continue;
      if (name === "needs_all_rows") guard = Math.max(guard, a.noul);
      else p[Number(name.slice(1))] = a.noul;
    }
  }
  if (guard > GUARD_P) return full("needs_all_rows", { p });
  const uncertain = p.filter((x) => x > 0.3 && x < 0.7).length;
  if (uncertain > UNCERTAIN_SHARE * rows.length) return full("low_confidence", { p });
  const relevant = new Set(p.flatMap((x, i) => (x >= KEEP_P ? [i] : [])));
  if (relevant.size === 0) return full("none_relevant", { p });

  const kept = applyNeverDrop(rows, relevant, p);
  log.rows_forced = [...kept].filter((i) => !relevant.has(i)).length;
  const selection = [...kept].sort((a, b) => a - b);
  if (kept.size === rows.length) return full("nothing_dropped", { selection, p });

  log.rows_kept = kept.size;
  const filtered = JSON.stringify(selection.map((i) => rows[i])) + "\n\n" + (notes ? `${notes} ` : "") + disclosureNote(kept.size, rows.length);
  log.approx_tokens_out = o.mode === "on" ? approxTokens(o.tool, filtered.length) : tokensIn;
  return { content: o.mode === "on" ? filtered : o.content, log, selection, p };
}
