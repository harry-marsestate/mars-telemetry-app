// TypeSafe Jev (docs/jev-integration.md): a decision model that answers typed
// questions about a `state`. Two providers, one request shape:
//   typesafe   POST https://api.typesafe.ai/v1/systemone, model "jev-latest"
//   openrouter POST https://openrouter.ai/api/alpha/decisions, model "~typesafe/jev-latest"
// Both take {model, state, questions} and return {model, answers, usage};
// OpenRouter adds usage.cost (USD). The key is never logged, and errors carry
// the HTTP status only -- a response body could echo request content.

export type NoulQuestion = { type: "noul"; instructions: string; criteria?: { true?: string; false?: string } };
export type ChoiceQuestion = { type: "choice"; instructions?: string; criteria: Record<string, string> };
export type JevQuestion = NoulQuestion | ChoiceQuestion;
export type NoulAnswer = { type: "noul"; noul: number };
export type ChoiceAnswer = { type: "choice"; choice: string; confidence: number; probabilities: Record<string, number> };
export type JevAnswer = NoulAnswer | ChoiceAnswer;
export type JevResult = { model: string; answers: Record<string, JevAnswer>; inputTokens: number; costUsd: number };

export type JevConfig = { apiKey: string; provider: "typesafe" | "openrouter"; fetch?: typeof fetch };

// $0.042 per million input tokens, output free (docs.typesafe.ai/models,
// read 2026-10-24); used when the provider does not report cost itself.
export const JEV_USD_PER_INPUT_TOKEN = 0.042 / 1_000_000;
export const JEV_PRICING_VERSION = "typesafe-2026-10-24";

const PROVIDERS = {
  typesafe: { url: "https://api.typesafe.ai/v1/systemone", model: "jev-latest" },
  openrouter: { url: "https://openrouter.ai/api/alpha/decisions", model: "~typesafe/jev-latest" },
} as const;

export function jevConfigFromEnv(get: (k: string) => string | undefined): JevConfig | null {
  const apiKey = get("JEV_API_KEY");
  if (!apiKey) return null;
  return { apiKey, provider: get("JEV_PROVIDER") === "openrouter" ? "openrouter" : "typesafe" };
}

export class JevError extends Error {
  reason: "timeout" | "http" | "network" | "shape";
  constructor(reason: "timeout" | "http" | "network" | "shape", message: string) {
    super(message);
    this.reason = reason;
  }
}

export async function askJev(
  cfg: JevConfig,
  state: unknown,
  questions: Record<string, JevQuestion>,
  signal?: AbortSignal,
): Promise<JevResult> {
  const p = PROVIDERS[cfg.provider];
  let resp: Response;
  try {
    resp = await (cfg.fetch ?? fetch)(p.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: p.model, state, questions }),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw new JevError("timeout", "jev: deadline reached");
    throw new JevError("network", `jev: request failed (${err instanceof Error ? err.name : "error"})`);
  }
  if (!resp.ok) {
    await resp.body?.cancel().catch(() => {});
    throw new JevError("http", `jev: HTTP ${resp.status}`);
  }
  let body: { model?: string; answers?: Record<string, JevAnswer>; usage?: { input_tokens?: number; cost?: number } };
  try {
    body = await resp.json();
  } catch {
    throw new JevError(signal?.aborted ? "timeout" : "shape", "jev: unreadable response");
  }
  const answers = body.answers ?? {};
  for (const [name, q] of Object.entries(questions)) {
    const a = answers[name];
    const ok = q.type === "noul"
      ? a?.type === "noul" && Number.isFinite((a as NoulAnswer).noul)
      : a?.type === "choice" && typeof (a as ChoiceAnswer).choice === "string";
    if (!ok) throw new JevError("shape", "jev: answer missing or mistyped");
  }
  const inputTokens = Number(body.usage?.input_tokens ?? 0);
  return {
    model: String(body.model ?? p.model),
    answers,
    inputTokens,
    costUsd: typeof body.usage?.cost === "number" ? body.usage.cost : inputTokens * JEV_USD_PER_INPUT_TOKEN,
  };
}
