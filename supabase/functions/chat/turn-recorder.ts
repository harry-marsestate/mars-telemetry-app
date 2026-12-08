import { approxTokens, FILTER_TOOLS, type FilterLog, filterToolResult } from "./evidence-filter.ts";
import { splitResult, standingFacts } from "./jev-evidence.ts";
import { checkClaims, type EvidenceItem } from "./claim-check.ts";
import { askJev } from "./jev.ts";
import type { JevSettings } from "./jev-settings.ts";
import { estimateClaudeCost, PRICING_VERSION } from "./pricing.ts";
import type { DomainReality } from "./tools.ts";

// One chat turn's Jev work and metrics (docs/jev-integration.md):
//   F  wrap(): tool results through the evidence filter when it is on;
//   B  size and cost rows for every turn and tool call, no content;
//   A  finish(): the background claim check, when it is on.
// Everything Jev-related is fail-safe: an error or timeout leaves the tool
// result and the answer exactly as they would be without Jev. finish() runs
// after the stream has closed and never throws.

type RunAny = (name: string, input: Record<string, unknown>) => Promise<{ content: string; isError: boolean }>;
type Provider = "claude" | "kimi";
// deno-lint-ignore no-explicit-any
type Supabase = any;

export type ToolMetric = {
  turn_id: string; iteration: number; provider: Provider; tool: string; row_count: number | null; approx_tokens: number;
  truncated: boolean | null; is_error: boolean; filter_mode: string; rows_in: number | null; rows_kept: number | null;
  rows_forced: number | null; fallback_reason: string | null; jev_ms: number | null; full_requested: boolean; full_rerequest: boolean;
};

export function createTurnRecorder(o: {
  supabase: Supabase; role: string | null; settings: JevSettings; reality: DomainReality;
  question: string; context: string | null; startedAt: number; fetch?: typeof fetch;
}) {
  const turnId = crypto.randomUUID();
  const s = o.settings;
  const cfg = s.cfg && o.fetch ? { ...s.cfg, fetch: o.fetch } : s.cfg;
  const ask = (state: unknown, questions: Record<string, unknown>, signal: AbortSignal) =>
    // deno-lint-ignore no-explicit-any
    askJev(cfg!, state, questions as any, signal);
  let iteration = 0;
  let provider: Provider = "claude";
  let answer = "";
  const tools: ToolMetric[] = [];
  let evidence: EvidenceItem[] = [];
  const filteredEarlier = new Set<string>(); // tools whose result had rows removed this turn
  const usage = { claude: { input: 0, cache_write: 0, cache_read: 0, output: 0, thinking: 0 }, kimi: { input: 0, cache_write: 0, cache_read: 0, output: 0, thinking: 0 } };
  const models: Record<Provider, string | null> = { claude: null, kimi: null };
  let iterations = 0, jevCalls = 0, jevTokens = 0, jevCost = 0;

  return {
    turnId,
    setIteration(i: number) { iteration = i; iterations++; },
    setProvider(p: Provider) { provider = p; },
    // The Kimi attempt failed and Claude re-runs the question from scratch:
    // its tool results are not the evidence the final answer rests on.
    resetEvidence() { evidence = []; filteredEarlier.clear(); answer = ""; },
    text(delta: string) { answer += delta; },
    usage(p: Provider, model: string, u: { input: number; cache_write: number; cache_read: number; output: number; thinking: number }) {
      models[p] = model;
      for (const k of Object.keys(u) as (keyof typeof u)[]) usage[p][k] += u[k] ?? 0;
    },

    wrap(run: RunAny): RunAny {
      return async (name, input) => {
        // `full` exists in the chat's schema only while the filter can act;
        // with the mode off the input reaches runTool exactly as sent, as today.
        const filterable = s.filterMode !== "off" && FILTER_TOOLS.has(name);
        const { full, ...rest } = (input ?? {}) as Record<string, unknown>;
        const args = filterable ? rest : input;
        const r = await run(name, args);
        let content = r.content;
        let log: FilterLog | null = null;
        if (filterable && full !== true && !r.isError) {
          try {
            const f = await filterToolResult({ tool: name, input: rest, content: r.content, question: o.question, context: o.context, mode: s.filterMode, thresholdTokens: s.thresholdTokens, ask });
            content = f.content;
            log = f.log;
            if (log.jev_ms != null) { jevCalls++; jevTokens += log.jev_input_tokens; jevCost += log.jev_cost_usd; }
            if (s.filterMode === "on" && !log.fallback_reason) filteredEarlier.add(name);
          } catch (err) {
            content = r.content;
            console.error("chat: evidence filter failed; full result used", { reason: err instanceof Error ? err.name : "error" });
          }
        }
        const split = splitResult(content);
        const trunc = /truncated: (true|false)/.exec(split?.notes ?? content);
        tools.push({
          turn_id: turnId, iteration, provider, tool: name, row_count: split ? split.rows.length : null,
          approx_tokens: approxTokens(name, content.length), truncated: trunc ? trunc[1] === "true" : null, is_error: r.isError,
          filter_mode: filterable ? s.filterMode : "off", rows_in: log?.rows_in ?? null, rows_kept: log?.rows_kept ?? null,
          rows_forced: log?.rows_forced ?? null, fallback_reason: log?.fallback_reason ?? null, jev_ms: log?.jev_ms ?? null,
          full_requested: filterable && full === true, full_rerequest: filterable && full === true && filteredEarlier.has(name),
        });
        evidence.push({ id: `e${evidence.length}`, tool: name, input: args, content });
        return { content, isError: r.isError };
      };
    },

    // Called once, after controller.close(), via background(). Never throws.
    async finish(f: { stopReason: string | null; sawText: boolean; usedFallback: boolean; turnIndex: number | null; surface: "widget" | "tab" | null }) {
      try {
        const claudeCost = models.claude ? estimateClaudeCost(models.claude, usage.claude) : null;
        let claim: Awaited<ReturnType<typeof checkClaims>> | null = null;
        let claimFailed: string | null = null;
        if (s.claimCheck && f.sawText && f.stopReason !== "refusal" && answer.trim()) {
          try {
            const shared: EvidenceItem[] = [{ id: "facts", tool: "standing_facts", input: null, content: standingFacts(o.role, o.reality) }];
            if (o.context) shared.unshift({ id: "ctx", tool: "dashboard_context", input: null, content: o.context });
            claim = await checkClaims({ answer, evidence, shared, ask });
            jevCalls++; jevTokens += claim.jev_input_tokens; jevCost += claim.jev_cost_usd;
          } catch (err) {
            claimFailed = err instanceof Error && /deadline|timeout|abort/i.test(err.message + err.name) ? "timeout" : "error";
            console.error("chat: claim check failed", { reason: claimFailed });
          }
        }
        const answeredBy: Provider = f.usedFallback || provider === "claude" ? "claude" : "kimi";
        const u = usage[answeredBy];
        const turn = {
          turn_id: turnId, role: o.role === "operator" || o.role === "customer" ? o.role : "pending",
          provider: answeredBy, kimi_fallback: f.usedFallback, model: models[answeredBy],
          iterations, input_tokens: u.input, output_tokens: u.output,
          cache_read_tokens: u.cache_read, cache_write_tokens: u.cache_write, thinking_tokens: u.thinking,
          // A failed Kimi attempt before a Claude fallback, kept apart.
          kimi_input_tokens: f.usedFallback ? usage.kimi.input : null, kimi_output_tokens: f.usedFallback ? usage.kimi.output : null,
          total_ms: Math.round(performance.now() - o.startedAt),
          est_cost_usd: claudeCost, pricing_version: PRICING_VERSION,
          jev_calls: jevCalls, jev_input_tokens: jevTokens, jev_cost_usd: jevCalls ? Number(jevCost.toFixed(6)) : null,
          stop_reason: f.stopReason, tool_calls: tools.length,
        };
        const writes: Promise<unknown>[] = [
          insert(o.supabase, "chat_turn_metrics", turn),
          tools.length ? insert(o.supabase, "chat_tool_metrics", tools) : Promise.resolve(),
        ];
        if (claim || claimFailed) {
          writes.push(insert(o.supabase, "chat_events", {
            surface: f.surface, event: "claim_check", turn_index: f.turnIndex,
            details: claim
              ? { sentences: claim.sentences, claims: claim.claims, supported: claim.supported, unsupported: claim.unsupported, contradicted: claim.contradicted,
                ungrounded_number: claim.ungrounded_number, scope_offer: claim.scope_offer, flagged: claim.flagged, jev_ms: claim.jev_ms,
                filter_active: s.filterMode !== "off", stored_flags: s.storeFlagText && claim.flags.length > 0 }
              : { failed: true, timeout: claimFailed === "timeout", filter_active: s.filterMode !== "off" },
          }));
          // Sentence text only for operators, or customers with
          // JEV_STORE_CUSTOMER_FLAGS on; otherwise the counts above are all.
          if (claim && claim.flags.length && s.storeFlagText) {
            writes.push(insert(o.supabase, "chat_claim_flags", claim.flags.map((fl) => ({
              turn_id: turnId, role: turn.role, sentence: fl.sentence.slice(0, 1000), checks: fl.checks, verdict: fl.verdict,
              p: fl.p == null ? null : Number(fl.p.toFixed(3)), evidence_row_ids: fl.evidence_row_ids,
            }))));
          }
        }
        await Promise.all(writes);
      } catch (err) {
        console.error("chat: turn recording failed", { reason: err instanceof Error ? err.name : "error" });
      }
    },
  };
}

// Inserts as the caller (ctx.supabase, the user's own JWT and RLS: never the
// admin client). Failures are logged by table name only and swallowed.
async function insert(supabase: Supabase, table: string, rows: unknown): Promise<void> {
  try {
    const { error } = await supabase.from(table).insert(rows);
    if (error) console.error(`chat: ${table} insert failed`, { code: error.code ?? null });
  } catch (err) {
    console.error(`chat: ${table} insert failed`, { reason: err instanceof Error ? err.name : "error" });
  }
}

// Work after the response: EdgeRuntime.waitUntil keeps the isolate alive
// without holding the stream open; elsewhere (tests) it just runs.
export function background(p: Promise<unknown>): void {
  const rt = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(p);
  else p.catch(() => {});
}
