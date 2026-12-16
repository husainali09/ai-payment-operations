// AI prices, in US dollars per 1 million tokens, used to ESTIMATE cost.
// Real charges come from the provider's billing page (free-tier usage is not
// billed at all). Check the providers' pricing pages and update these when
// prices or models change, or override them without a code change:
//   AI_PRICING_JSON={"my-model":{"input":1,"output":5}}
//
// Sources (checked 2026-12-06):
//   Claude:  https://platform.claude.com/docs/en/about-claude/pricing
//   Gemini:  https://ai.google.dev/gemini-api/docs/pricing

const DEFAULT_PRICES = {
  "claude-opus-5-5": { input: 4.0, output: 20.0 },
  "claude-sonnet-5-5": { input: 2.0, output: 10.0 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "gemini-3.5-flash-lite": { input: 0.3, output: 2.5 },
  "gemini-embedding-001": { input: 0.15, output: 0 },
};

const overrides = (() => {
  try {
    return JSON.parse(process.env.AI_PRICING_JSON || "{}");
  } catch {
    return {};
  }
})();

export const PRICES = { ...DEFAULT_PRICES, ...overrides };

// Estimated cost in USD, or null when the model has no price.
export const estimateCost = (model, inputTokens = 0, outputTokens = 0) => {
  const price = PRICES[model];
  if (!price) return null;
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
};

export const pricingTable = () =>
  Object.entries(PRICES).map(([model, p]) => ({ model, inputPerMillion: p.input, outputPerMillion: p.output }));
