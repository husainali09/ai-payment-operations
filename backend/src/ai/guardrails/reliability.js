// Reliability for AI calls: retries, fallback between providers, and a record
// of what happened so the frontend can show it.
//
//   primary provider (AI_PROVIDER):  attempt 1 ─fail─► wait ─► attempt 2 ─fail─► wait ─► attempt 3
//                                                                                   │ still failing
//   fallback provider (the other):   attempt 1 ─► ... (same)  ◄───────────────────────┘
//                                                   │ still failing
//                                                   ▼
//                                     502 AI_UNAVAILABLE with the reason
//
// - Only temporary errors are retried (rate limits, overload, timeouts, 5xx, an
//   invalid structured answer). Errors such as a bad API key skip straight to
//   the fallback provider.
// - Waits grow each time (exponential backoff + a little randomness).
// - Every failure, retry and fallback is recorded in the current request's
//   "reliability report" (AsyncLocalStorage keeps one report per API request,
//   even when many requests run at the same time).
//
// Try it: set AI_SIMULATE_FAILURE in backend/.env and restart the backend
//   retry     the first attempt of every AI call fails, then the retry works
//   fallback  every call to the primary provider fails, so the fallback answers
//   all       every call fails on both providers

import { AsyncLocalStorage } from "node:async_hooks";
import { getChatModel, fallbackProvider, primaryProvider, httpError } from "../../services/aiService.js";
import { recordAiCall, recordError } from "../../observability/metrics.js";

const MAX_ATTEMPTS = 3; // per provider
const BASE_DELAY_MS = 600;
// A model call that takes longer than this counts as a (temporary) failure, so
// a hung provider can't hold a request forever.
const TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS) || 60000;

const store = new AsyncLocalStorage();

// ---------------------------------------------------------------------------
// The per-request report
// ---------------------------------------------------------------------------
// Runs fn and returns { result, report }. Every AI call inside fn (also inside
// LangGraph nodes and agents) adds its events to this report.
// If fn throws, the error carries the report as error.reliability.
export const trackReliability = async (fn) => {
  const report = { events: [], warnings: [] };
  try {
    const result = await store.run(report, fn);
    return { result, report: summarize(report) };
  } catch (error) {
    error.reliability = summarize(report);
    throw error;
  }
};

const current = () => store.getStore();
const record = (event) => current()?.events.push({ at: new Date().toISOString(), ...event });
export const addWarning = (warning) => {
  const report = current();
  if (report && !report.warnings.includes(warning)) report.warnings.push(warning);
};

const summarize = (report) => {
  const failures = report.events.filter((e) => e.type === "failed");
  const fallbacks = report.events.filter((e) => e.type === "fallback");
  const calls = report.events.filter((e) => e.type === "succeeded" || e.type === "failed");
  const sum = (field) => calls.reduce((total, e) => total + (e[field] ?? 0), 0);
  return {
    aiCalls: report.events.filter((e) => e.type === "succeeded").length,
    inputTokens: sum("inputTokens"),
    outputTokens: sum("outputTokens"),
    costUsd: sum("costUsd"),
    models: [...new Set(calls.map((e) => e.model).filter(Boolean))],
    failedAttempts: failures.length,
    retries: report.events.filter((e) => e.type === "retry").length,
    fallbackUsed: fallbacks.length > 0,
    providersUsed: [...new Set(report.events.filter((e) => e.type === "succeeded").map((e) => e.provider))],
    events: report.events
      .filter((e) => e.type !== "succeeded" || e.attempt > 1 || e.fallback)
      .map(({ inputTokens, outputTokens, costUsd, ...event }) => event),
    warnings: report.warnings,
  };
};

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------
const statusOf = (error) =>
  error.status ?? error.response?.status ?? Number(error.message?.match(/\[(\d{3})[ \]]|\b(429|500|502|503|504)\b/)?.slice(1).find(Boolean)) ?? null;

const isTemporary = (error) => {
  if (error.retryable) return true;
  const status = statusOf(error);
  if ([408, 429, 500, 502, 503, 504, 529].includes(status)) return true;
  return /timeout|timed out|ECONNRESET|ETIMEDOUT|fetch failed|socket hang up|overloaded|unavailable/i.test(error.message ?? "");
};

const shortMessage = (error) => (error.message ?? String(error)).replace(/\s+/g, " ").slice(0, 220);

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Rejects with a retryable error if promise takes longer than ms.
const withTimeout = (promise, ms) => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`The AI did not answer within ${ms / 1000} seconds (timeout)`), { retryable: true })), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

// Token usage of a model result: an AI message, or { raw, parsed } from
// withStructuredOutput(..., { includeRaw: true }). Zero if the result has none.
const usageOf = (result) => {
  const usage = result?.usage_metadata ?? result?.raw?.usage_metadata;
  return { inputTokens: usage?.input_tokens ?? 0, outputTokens: usage?.output_tokens ?? 0 };
};
const backoff = (attempt) => BASE_DELAY_MS * 2 ** (attempt - 1) + Math.floor(Math.random() * 250);

// For learning: fake failures switched on with AI_SIMULATE_FAILURE.
const simulateFailure = (provider, attempt) => {
  const mode = (process.env.AI_SIMULATE_FAILURE || "off").toLowerCase();
  const fail =
    (mode === "retry" && attempt === 1 && provider === primaryProvider()) ||
    (mode === "fallback" && provider === primaryProvider()) ||
    mode === "all";
  if (fail) throw Object.assign(new Error(`Simulated failure (AI_SIMULATE_FAILURE=${mode}): 503 Service Unavailable`), { status: 503 });
};

// ---------------------------------------------------------------------------
// The one function every AI call goes through
// ---------------------------------------------------------------------------
// call({ provider, modelName, model }) makes the actual model call and returns
// its result. It may throw an error with retryable: true to ask for a retry,
// e.g. when the model's structured output didn't pass validation.
// Returns { result, provider, modelName }.
export const invokeWithReliability = async (step, call) => {
  const providers = [primaryProvider(), fallbackProvider()].filter(Boolean);
  let lastError = null;

  for (const [index, provider] of providers.entries()) {
    const isFallback = index > 0;
    if (isFallback) {
      record({ type: "fallback", step, provider, message: `Switching to ${provider} after ${providers[0]} failed` });
      addWarning(`${providers[0]} failed, so ${provider} answered part of this request.`);
    }

    let info;
    try {
      info = getChatModel(provider);
    } catch (error) {
      lastError = error;
      continue;
    }

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const started = Date.now();
      try {
        simulateFailure(provider, attempt);
        const result = await withTimeout(call(info), TIMEOUT_MS);
        // Observability: tokens, estimated cost and latency of every call.
        const usage = usageOf(result);
        const costUsd = recordAiCall({ step, provider, model: info.modelName, latencyMs: Date.now() - started, ...usage, ok: true, attempt });
        record({ type: "succeeded", step, provider, model: info.modelName, attempt, fallback: isFallback, ...usage, costUsd });
        return { result, provider, modelName: info.modelName };
      } catch (error) {
        lastError = error;
        const temporary = isTemporary(error);
        recordAiCall({ step, provider, model: info.modelName, latencyMs: Date.now() - started, ok: false, error: shortMessage(error), attempt });
        record({ type: "failed", step, provider, model: info.modelName, attempt, status: statusOf(error), message: shortMessage(error), temporary });
        if (!temporary || attempt === MAX_ATTEMPTS) break; // try the fallback provider (if any)
        const delayMs = backoff(attempt);
        record({ type: "retry", step, provider, attempt: attempt + 1, delayMs });
        await wait(delayMs);
      }
    }
  }

  const tried = providers.join(" and ");
  recordError({ source: "ai", error: Object.assign(new Error(`${step}: ${lastError ? shortMessage(lastError) : "unknown"}`), { code: "AI_UNAVAILABLE" }) });
  throw httpError(
    `The AI is unavailable right now (tried ${tried}, up to ${MAX_ATTEMPTS} attempts each). Last error: ${lastError ? shortMessage(lastError) : "unknown"}`,
    502,
    "AI_UNAVAILABLE",
  );
};
