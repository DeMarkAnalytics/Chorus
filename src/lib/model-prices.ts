// src/lib/model-prices.ts
// API-equivalent USD prices per million tokens, for the agent dashboard's cost estimate (C5).

export type PriceProvider = "anthropic" | "openai";

export interface ModelPrice {
  provider: PriceProvider;
  inputPerMTok: number;
  outputPerMTok: number;
  cacheReadPerMTok: number;
  /** Anthropic 5-minute cache write. OpenAI has none: its cached input is part of input. */
  cacheWritePerMTok: number | null;
}

export interface UsageTokens {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheCreationTokens: number | null;
  cacheReadTokens: number | null;
}

export const PRICE_SOURCES: Record<PriceProvider, { asOf: string; sourceUrl: string }> = {
  anthropic: { asOf: "2026-12-09", sourceUrl: "https://platform.claude.com/docs/en/about-claude/pricing" },
  openai: { asOf: "2026-12-09", sourceUrl: "https://developers.openai.com/api/docs/pricing" },
};

const claude = (input: number, output: number, cacheRead?: number, cacheWrite?: number): ModelPrice => ({
  provider: "anthropic",
  inputPerMTok: input,
  outputPerMTok: output,
  cacheReadPerMTok: cacheRead ?? input * 0.1,
  cacheWritePerMTok: cacheWrite ?? input * 1.25,
});

// Covers every model in staging turns (30 days to 2026-12-09) and the fleet survey (task 995b697c).
// Haiku 5.5 and gpt-6.2-sol long-context tiers are not modelled: a turn's usage spans many requests.
export const MODEL_PRICES: Record<string, ModelPrice> = {
  "claude-opus-5-5": claude(4, 20, 0.2, 5),
  "claude-sonnet-5-5": claude(2, 10, 0.1, 2.5),
  "claude-haiku-5-5": claude(0.1, 0.5, 0.01, 0.125),
  "<synthetic>": claude(0, 0, 0, 0),
  "gpt-6.2-sol": { provider: "openai", inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.1, cacheWritePerMTok: null },
};

// Claude Code reports these short aliases for subagent turns.
export const MODEL_ALIASES: Record<string, string> = {
  opus: "claude-opus-5-5",
  sonnet: "claude-sonnet-5-5",
  haiku: "claude-haiku-5-5",
};

export function normalizeModel(model: string | null | undefined): string | null {
  if (typeof model !== "string") return null;
  const trimmed = model.trim();
  if (!trimmed) return null;
  return MODEL_ALIASES[trimmed.toLowerCase()] ?? trimmed;
}

export function priceFor(model: string | null | undefined): ModelPrice | null {
  const normalized = normalizeModel(model);
  return normalized ? MODEL_PRICES[normalized] ?? null : null;
}

/** Estimated USD for one usage record; null when the model is unknown, never 0. */
export function estimateUsd(model: string | null | undefined, usage: UsageTokens): number | null {
  const price = priceFor(model);
  if (!price) return null;
  const input = usage.inputTokens ?? 0;
  const output = usage.outputTokens ?? 0;
  const cacheRead = usage.cacheReadTokens ?? 0;
  const cacheWrite = usage.cacheCreationTokens ?? 0;
  let usd: number;
  if (price.provider === "openai") {
    // OpenAI input_tokens already includes the cached tokens.
    usd =
      Math.max(0, input - cacheRead) * price.inputPerMTok +
      cacheRead * price.cacheReadPerMTok +
      output * price.outputPerMTok;
  } else {
    usd =
      input * price.inputPerMTok +
      output * price.outputPerMTok +
      cacheRead * price.cacheReadPerMTok +
      cacheWrite * (price.cacheWritePerMTok ?? price.inputPerMTok * 1.25);
  }
  return usd / 1_000_000;
}
