// Guardrails in one place. Every AI endpoint does:
//   1. guardUserInput      sanitize, validate, block prompt injection   (inputGuard.js)
//   2. runWithGuardrails   run the AI work, tracking retries/fallbacks   (reliability.js)
//      - tool permissions are checked on every tool call                (toolPolicy.js)
//      - answers are checked before they are returned                   (outputGuard.js)
//   3. the response carries a `guardrails` object for the frontend:
//      { inputWarnings, outputWarnings, reliability }
// runWithGuardrails also records the run for the AI Monitoring page
// (status, duration, AI calls, tool calls, tokens, estimated cost).

import { trackReliability } from "./reliability.js";
import { recordAgentRun } from "../../observability/metrics.js";
import { getContext } from "../../observability/requestContext.js";

export { guardUserInput } from "./inputGuard.js";

const runFields = (report) => ({
  aiCalls: report?.aiCalls ?? 0,
  inputTokens: report?.inputTokens ?? 0,
  outputTokens: report?.outputTokens ?? 0,
  costUsd: report?.costUsd ?? 0,
  provider: report?.providersUsed?.[0] ?? null,
  model: report?.models?.[0] ?? null,
});

// fn returns the AI result; result.outputWarnings (if any) are moved into the report.
// input: the user's question (shortened in the run history).
export const runWithGuardrails = async (inputWarnings, fn, { input = null } = {}) => {
  const startedAt = new Date();
  const feature = getContext().feature;
  let outcome;
  try {
    outcome = await trackReliability(fn);
  } catch (error) {
    recordAgentRun({ feature, status: "ERROR", startedAt, durationMs: Date.now() - startedAt, input, error: error.message, ...runFields(error.reliability) });
    throw error;
  }

  const { result, report } = outcome;
  const { warnings: reliabilityWarnings, inputTokens, outputTokens, costUsd, models, ...reliability } = report;
  const { outputWarnings = [], ...rest } = result ?? {};
  recordAgentRun({
    feature,
    status: rest.status ?? "COMPLETED",
    startedAt,
    durationMs: Date.now() - startedAt,
    toolCalls: (rest.toolsExecuted ?? rest.toolCalls ?? []).length,
    input,
    ...runFields(report),
  });
  return {
    result: rest,
    guardrails: { inputWarnings, outputWarnings: [...outputWarnings, ...reliabilityWarnings], reliability: { ...reliability, inputTokens, outputTokens, costUsd } },
  };
};
