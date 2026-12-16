// Picks the LangChain chat model from AI_PROVIDER in .env (Gemini by default).
// Every AI feature gets its model here, so the rest of the code never cares
// which provider is behind it.

import { AsyncLocalStorage } from "node:async_hooks";
import { createGeminiModel, DEFAULT_GEMINI_MODEL } from "../ai/providers/geminiModel.js";
import { createClaudeModel, DEFAULT_CLAUDE_MODEL } from "../ai/providers/claudeModel.js";

// An error with an HTTP status and an optional machine-readable code
// (e.g. PROMPT_INJECTION, FORBIDDEN, AI_UNAVAILABLE) the frontend can react to.
export const httpError = (message, statusCode, code) => Object.assign(new Error(message), { statusCode, code });

const PROVIDERS = {
  gemini: { key: "GOOGLE_API_KEY", modelName: () => process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL, create: createGeminiModel },
  claude: { key: "ANTHROPIC_API_KEY", modelName: () => process.env.CLAUDE_MODEL || DEFAULT_CLAUDE_MODEL, create: createClaudeModel },
};

export const PROVIDER_NAMES = Object.keys(PROVIDERS);
export const hasApiKey = (provider) => Boolean(process.env[PROVIDERS[provider]?.key]);

// Evaluation only (src/evals): runs fn with one fixed provider, so Claude and
// Gemini can be measured separately. Never set from an API request; normal
// requests always use AI_PROVIDER from .env.
const providerOverride = new AsyncLocalStorage();
export const withProvider = (provider, fn) => providerOverride.run(provider, fn);

export const primaryProvider = () => providerOverride.getStore() ?? (process.env.AI_PROVIDER || "gemini").toLowerCase();

// The other provider, used as a fallback when the primary one keeps failing.
// null if fallback is switched off (AI_FALLBACK=off) or its API key is missing,
// and during an evaluation (a fallback would mix the two providers' scores).
export const fallbackProvider = () => {
  if (providerOverride.getStore()) return null;
  if ((process.env.AI_FALLBACK || "on").toLowerCase() === "off") return null;
  const other = primaryProvider() === "gemini" ? "claude" : "gemini";
  return process.env[PROVIDERS[other].key] ? other : null;
};

// Returns { provider, modelName, model } where model is a LangChain chat model.
// Without an argument: the primary provider from AI_PROVIDER.
export const getChatModel = (provider = primaryProvider()) => {
  const config = PROVIDERS[provider];
  if (!config) throw httpError(`AI_PROVIDER in .env must be "claude" or "gemini", not "${provider}"`, 500);
  if (!process.env[config.key]) throw httpError(`${config.key} is missing in .env`, 503, "AI_UNAVAILABLE");
  return { provider, modelName: config.modelName(), model: config.create() };
};

// Sums token usage over LangChain AI messages (each carries usage_metadata).
export const totalUsage = (messages) =>
  messages.reduce(
    (sum, message) => ({
      inputTokens: sum.inputTokens + (message.usage_metadata?.input_tokens ?? 0),
      outputTokens: sum.outputTokens + (message.usage_metadata?.output_tokens ?? 0),
    }),
    { inputTokens: 0, outputTokens: 0 },
  );
