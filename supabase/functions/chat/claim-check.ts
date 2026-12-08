import type { ChoiceAnswer, JevQuestion, JevResult } from "./jev.ts";
import { evidenceView, splitResult } from "./jev-evidence.ts";
import { estateWideSeries, indexEvidence, scopeOffer, ungroundedIn } from "./claim-rules.ts";

// Background claim check (docs/jev-integration.md, "A"). After the stream has
// closed, the finished answer is split into sentences in code; Jev marks each
// as a checkable claim or not, then judges each claim supported / unsupported
// / contradicted against THIS turn's evidence only: the tool results exactly
// as the caller's RLS returned them (timestamps shown to Jev in Pacific
// time), the server-rendered dashboard context, and the server's standing
// facts. Never the system prompt, prior turns, the question, or anything
// about the user. Two deterministic checks run alongside Jev
// (claim-rules.ts). Nothing here can delay or change the answer.

export type Verdict = "supported" | "unsupported" | "contradicted";
export type Check = "jev_unsupported" | "jev_contradicted" | "ungrounded_number" | "scope_offer";
export type EvidenceItem = { id: string; tool: string; input: Record<string, unknown> | null; content: string };
export type ClaimFlag = { sentence: string; checks: Check[]; verdict: Verdict | null; p: number | null; ungrounded: string[]; evidence_row_ids: string[] };
export type SentenceResult = { sentence: string; claim: boolean; verdict: Verdict | null; checks: Check[]; ungrounded: string[] };
export type ClaimCheckResult = {
  sentences: number; claims: number; supported: number; unsupported: number; contradicted: number;
  ungrounded_number: number; scope_offer: number; flagged: number;
  flags: ClaimFlag[]; verdicts: SentenceResult[];
  jev_ms: number; jev_input_tokens: number; jev_cost_usd: number;
};
export type AskFn = (state: unknown, questions: Record<string, JevQuestion>, signal: AbortSignal) => Promise<JevResult>;

export const CLAIM_TIMEOUT_MS = 10_000;
// One evidence state per request while it fits; Jev's default limit is 32k
// tokens per question (docs.typesafe.ai/models), ~48 KB of these results.
const EVIDENCE_CHARS = 48_000;

// Sentences, in order. Markdown structure (bullets, headings, table rows) is
// split on line breaks first; emphasis markers are dropped.
export function splitSentences(answer: string): string[] {
  const seg = new Intl.Segmenter("en", { granularity: "sentence" });
  const out: string[] = [];
  for (const line of answer.split(/\n+/)) {
    const clean = line.replace(/^\s*(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/, "").replace(/\*\*|__|`/g, "").trim();
    if (!clean || /^\|?[\s:|-]+\|?$/.test(clean)) continue; // empty or a table rule
    for (const s of seg.segment(clean)) {
      // Intl.Segmenter does not break before a sentence that starts with a
      // digit ("... 2550.4 GDD. 2025 finished ..."); split those too.
      for (const part of s.segment.split(/(?<=[A-Za-z%°)]{2}[.!?])\s+(?=\d)/)) {
        const t = part.trim();
        if (t.length >= 3 && /[A-Za-z0-9]/.test(t)) out.push(t);
      }
    }
  }
  return out;
}

const CLAIM_Q = (id: string): JevQuestion => ({
  type: "choice",
  instructions: `Is sentence ${id} a checkable factual assertion about the estate's data?`,
  criteria: {
    claim: "It asserts a checkable fact about the data: a number, date, ranking, comparison, named data source or provenance, scope (estate-wide, per block, per lot), that some data exists or does not exist, or that one measured thing caused or explains another measured thing (even when hedged with 'likely' or 'probably').",
    not_claim: "It is a general domain tendency or advice (what conditions usually do to vines or wine) that names no cause for a specific measured change, an inference the sentence itself labels as inference or as not shown by the data, an offer or question to the user, a suggestion of what to look at next, a greeting, or a restatement of the system's own caveats (for example that a change is not evidence of its cause).",
  },
});
const VERDICT_Q = (id: string): JevQuestion => ({
  type: "choice",
  instructions: `Judge claim ${id} against the evidence in this state only.`,
  criteria: {
    supported: "The evidence states it, or it follows directly from values, server-computed notes or standing facts in the evidence.",
    unsupported: "The evidence neither states it nor shows it to be wrong.",
    contradicted: "The evidence shows a different value, date, source, scope, status or conclusion.",
  },
});

// Evidence as Jev reads it: tool results with timestamps in Pacific time,
// rows keyed by id ("e0:r12") so flags map back to rows. Everything in one
// state while it fits; otherwise one group per item, with a large row result
// split into row chunks that each carry the result's server notes. The
// standing facts and the dashboard context ride in every group.
export function evidenceGroups(items: EvidenceItem[], shared: EvidenceItem[] = []): Record<string, unknown>[] {
  const view = (e: EvidenceItem, only?: number[]) => {
    const v = evidenceView(e.tool, e.content);
    if ("text" in v) return { id: e.id, tool: e.tool, arguments: e.input, content: v.text };
    const idx = only ?? v.rows.map((_, i) => i);
    return { id: e.id, tool: e.tool, arguments: e.input, content: { rows: Object.fromEntries(idx.map((i) => [`${e.id}:r${i}`, v.rows[i]])), notes: v.notes } };
  };
  const base = shared.map((e) => view(e));
  const total = items.reduce((t, e) => t + e.content.length, 0);
  if (total <= EVIDENCE_CHARS) return [{ evidence: [...base, ...items.map((e) => view(e))] }];
  const groups: Record<string, unknown>[] = [];
  for (const e of items) {
    const s = splitResult(e.content);
    if (!s || e.content.length <= EVIDENCE_CHARS) { groups.push({ evidence: [...base, view(e)] }); continue; }
    let cur: number[] = [], size = s.notes.length;
    const flush = () => { if (cur.length) groups.push({ evidence: [...base, view(e, cur)] }); cur = []; size = s.notes.length; };
    s.rows.forEach((r, i) => {
      const n = JSON.stringify(r).length + 16;
      if (cur.length && size + n > EVIDENCE_CHARS) flush();
      cur.push(i); size += n;
    });
    flush();
  }
  return groups;
}

const rowIdsIn = (group: Record<string, unknown>): string[] =>
  ((group.evidence as { content: unknown }[]) ?? []).flatMap((e) =>
    e.content && typeof e.content === "object" && "rows" in (e.content as object) ? Object.keys((e.content as { rows: object }).rows) : []);

// `evidence`: this turn's tool results. `shared`: the dashboard context and
// the standing facts (jev-evidence.ts standingFacts), when there are any.
export async function checkClaims(o: {
  answer: string; evidence: EvidenceItem[]; shared?: EvidenceItem[]; ask: AskFn; timeoutMs?: number; maxRowIds?: number;
}): Promise<ClaimCheckResult> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), o.timeoutMs ?? CLAIM_TIMEOUT_MS);
  const t0 = performance.now();
  let tokens = 0, cost = 0;
  const ask = async (state: unknown, qs: Record<string, JevQuestion>) => {
    const r = await o.ask(state, qs, ctl.signal);
    tokens += r.inputTokens; cost += r.costUsd;
    return r;
  };
  const shared = o.shared ?? [];
  // The deterministic checks read the evidence both as the model saw it and
  // as Jev sees it, so a UTC or a Pacific form of a date both ground.
  const texts = [...o.evidence, ...shared].flatMap((e) => {
    const v = evidenceView(e.tool, e.content);
    return [e.content, "text" in v ? v.text : JSON.stringify(v.rows) + "\n" + v.notes];
  });
  const idx = indexEvidence(texts);
  const scoped = estateWideSeries([...o.evidence, ...shared]);
  try {
    const sentences = splitSentences(o.answer);
    const sid = sentences.map((_, i) => `s${i}`);
    const verdicts: SentenceResult[] = sentences.map((s) => ({ sentence: s, claim: false, verdict: null, checks: [], ungrounded: [] }));
    if (sentences.length) {
      // 1. Claim or not: the answer only, no evidence.
      const c = await ask({ answer_sentences: Object.fromEntries(sentences.map((s, i) => [sid[i], s])) },
        Object.fromEntries(sid.map((id) => [id, CLAIM_Q(id)])));
      sid.forEach((id, i) => { verdicts[i].claim = (c.answers[id] as ChoiceAnswer).choice === "claim"; });
    }
    // Scope offers are checked on every sentence: an offer is not a claim,
    // and the Solar-as-B2 failure was an offer.
    verdicts.forEach((v) => { if (scopeOffer(v.sentence, scoped)) v.checks.push("scope_offer"); });
    const claimIdx = verdicts.flatMap((v, i) => (v.claim ? [i] : []));
    const probs = new Map<number, number>();
    const groups = evidenceGroups(o.evidence, shared);
    if (claimIdx.length) {
      // 2. Each claim against each evidence group, in parallel.
      const claims = Object.fromEntries(claimIdx.map((i) => [`c${i}`, sentences[i]]));
      const judged = await Promise.all(groups.map((g) =>
        ask({ ...g, claims }, Object.fromEntries(claimIdx.map((i) => [`c${i}`, VERDICT_Q(`c${i}`)])))));
      for (const i of claimIdx) {
        const ps = judged.map((j) => (j.answers[`c${i}`] as ChoiceAnswer).probabilities);
        const sup = Math.max(...ps.map((p) => p.supported ?? 0));
        const con = Math.max(...ps.map((p) => p.contradicted ?? 0));
        // Supported anywhere wins (a claim may rest on one tool result of
        // several); contradicted needs a confident contradiction.
        const verdict: Verdict = sup >= 0.5 ? "supported" : con >= 0.5 ? "contradicted" : "unsupported";
        verdicts[i].verdict = verdict;
        if (verdict !== "supported") { verdicts[i].checks.push(verdict === "contradicted" ? "jev_contradicted" : "jev_unsupported"); probs.set(i, verdict === "contradicted" ? con : 1 - sup); }
        verdicts[i].ungrounded = ungroundedIn(sentences[i], idx);
        if (verdicts[i].ungrounded.length) verdicts[i].checks.push("ungrounded_number");
      }
    }
    // 3. Flagged sentences only (rare): which evidence rows they are about.
    const flags: ClaimFlag[] = [];
    for (const [i, v] of verdicts.entries()) {
      if (!v.checks.length) continue;
      const rowIds: string[] = [];
      for (const g of groups) {
        const ids = rowIdsIn(g);
        if (!ids.length) continue;
        const r = await ask({ ...g, sentence: sentences[i] },
          Object.fromEntries(ids.map((id, k) => [`q${k}`, { type: "noul", instructions: `Row ${id} is about the same thing as the sentence.` } as JevQuestion])));
        ids.forEach((id, k) => { const a = r.answers[`q${k}`]; if (a?.type === "noul" && a.noul >= 0.5) rowIds.push(id); });
      }
      flags.push({ sentence: v.sentence, checks: v.checks, verdict: v.verdict, p: probs.get(i) ?? null, ungrounded: v.ungrounded, evidence_row_ids: rowIds.slice(0, o.maxRowIds ?? 20) });
    }
    const count = (x: Verdict) => verdicts.filter((v) => v.verdict === x).length;
    return {
      sentences: sentences.length, claims: claimIdx.length,
      supported: count("supported"), unsupported: count("unsupported"), contradicted: count("contradicted"),
      ungrounded_number: verdicts.filter((v) => v.checks.includes("ungrounded_number")).length,
      scope_offer: verdicts.filter((v) => v.checks.includes("scope_offer")).length,
      flagged: flags.length, flags, verdicts,
      jev_ms: Math.round(performance.now() - t0), jev_input_tokens: tokens, jev_cost_usd: cost,
    };
  } finally {
    clearTimeout(timer);
  }
}
