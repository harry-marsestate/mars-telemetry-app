// Estimated per-turn cost for chat_turn_metrics (docs/jev-integration.md,
// "B"). From docs.claude.com pricing, read 2026-10-24
// (platform.claude.com/docs/en/about-claude/pricing), USD per million tokens.
// Keyed by model: a model this table doesn't know gets no estimate rather
// than a wrong one (tests/chat-jev.test.ts fails when ANTHROPIC_MODEL changes
// without a row here). Kimi turns record tokens with no cost estimate.
export const PRICING_VERSION = "claude-pricing-2026-10-24";
export const CLAUDE_PRICING: Record<string, { input: number; cache_write_5m: number; cache_read: number; output: number }> = {
  "claude-sonnet-5-5": { input: 2, cache_write_5m: 2.5, cache_read: 0.1, output: 10 },
};

export type TokenUsage = { input: number; cache_write: number; cache_read: number; output: number };

export function estimateClaudeCost(model: string, u: TokenUsage): number | null {
  const p = CLAUDE_PRICING[model];
  if (!p) return null;
  return (u.input * p.input + u.cache_write * p.cache_write_5m + u.cache_read * p.cache_read + u.output * p.output) / 1_000_000;
}
