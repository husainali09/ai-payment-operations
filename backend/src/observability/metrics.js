// Records what the AI did, in PostgreSQL, for the AI Monitoring page:
//
//   ai_calls     every model call: provider, model, step, tokens, estimated cost, latency, ok/error
//   tool_calls   every MCP tool call: tool, agent, ok / failed / blocked, duration
//   agent_runs   every AI request: feature, status, AI calls, tool calls, tokens, cost, duration
//   error_events every error worth looking at (HTTP 5xx, AI unavailable, tool and job failures)
//
// Writes are fire-and-forget: monitoring must never slow down or break the
// request it is watching. If the database is down, the record is skipped.

import { pool, SCHEMA } from "../db/database.js";
import { estimateCost } from "../config/aiPricing.js";
import { getContext } from "./requestContext.js";
import { logger } from "./logger.js";

const canWrite = () => Boolean(process.env.DATABASE_URL) && process.env.METRICS !== "off";

const insert = (sql, values) => {
  if (!canWrite()) return;
  pool.query(sql, values).catch((error) => logger.warn("Could not save a monitoring record", { error: error.message }));
};

const short = (text, max = 500) => (text ? String(text).replace(/\s+/g, " ").slice(0, max) : null);

export const recordAiCall = ({ step, provider, model, latencyMs, inputTokens = 0, outputTokens = 0, ok, error, attempt = 1 }) => {
  const { requestId, feature, threadId } = getContext();
  const costUsd = estimateCost(model, inputTokens, outputTokens);
  insert(
    `INSERT INTO ${SCHEMA}.ai_calls (request_id, feature, thread_id, step, provider, model, attempt, ok, latency_ms, input_tokens, output_tokens, cost_usd, error)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [requestId ?? null, feature ?? "other", threadId ?? null, step, provider, model, attempt, ok, Math.round(latencyMs), inputTokens, outputTokens, costUsd, short(error)],
  );
  return costUsd;
};

export const recordToolCall = ({ tool, agent, ok, blocked, durationMs, error, threadId }) => {
  const context = getContext();
  insert(
    `INSERT INTO ${SCHEMA}.tool_calls (request_id, thread_id, tool, agent, ok, blocked, duration_ms, error)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [context.requestId ?? null, threadId ?? context.threadId ?? null, tool, agent ?? null, ok, Boolean(blocked), Math.round(durationMs ?? 0), short(error)],
  );
};

export const recordAgentRun = ({ feature, status, startedAt, durationMs, provider, model, aiCalls, toolCalls, inputTokens, outputTokens, costUsd, input, error }) => {
  const { requestId, threadId } = getContext();
  insert(
    `INSERT INTO ${SCHEMA}.agent_runs (request_id, feature, thread_id, status, started_at, duration_ms, provider, model, ai_calls, tool_calls, input_tokens, output_tokens, cost_usd, input, error)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
    [requestId ?? null, feature ?? "other", threadId ?? null, status, startedAt, Math.round(durationMs), provider ?? null, model ?? null, aiCalls ?? 0, toolCalls ?? 0, inputTokens ?? 0, outputTokens ?? 0, costUsd ?? 0, short(input, 200), short(error)],
  );
};

// source: http | ai | tool | job | ingestion | process
export const recordError = ({ source, error, route = null }) => {
  const { requestId } = getContext();
  const message = short(error?.message ?? error, 1000) ?? "Unknown error";
  const code = error?.code ?? null;
  // Errors that differ only in ids or numbers are grouped as one problem.
  // Ids like TXN1002 / RFND-9A3F and plain numbers become "#".
  const fingerprint = `${source}:${code ?? ""}:${message.replace(/\b[A-Z]{2,}[-_]?[\dA-F]{3,}\b/g, "#").replace(/\d+/g, "#").slice(0, 200)}`;
  logger.error(message, { source, code, route, error: error instanceof Error ? error : undefined });
  insert(
    `INSERT INTO ${SCHEMA}.error_events (fingerprint, source, code, message, route, request_id, stack)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [fingerprint, source, code, message, route, requestId ?? null, short(error?.stack, 4000)],
  );
};
