// Summaries for the AI Monitoring page, computed in SQL from the tables the
// observability code fills (ai_calls, tool_calls, agent_runs, error_events, jobs).

import { pool, SCHEMA, isDatabaseReady } from "../db/database.js";
import { httpError } from "./aiService.js";
import { pricingTable } from "../config/aiPricing.js";
import { cacheStats } from "../utils/ttlCache.js";
import { listJobs, jobCounts } from "../jobs/jobQueue.js";
import { isMcpConnected } from "../ai/mcp/paymentMcpClient.js";

// range -> how far back, and the size of one bar on the charts
export const RANGES = {
  "1h": { interval: "1 hour", bucket: "5 minutes" },
  "24h": { interval: "24 hours", bucket: "1 hour" },
  "7d": { interval: "7 days", bucket: "12 hours" },
  "30d": { interval: "30 days", bucket: "1 day" },
};

const rangeOf = (range = "24h") => {
  if (!RANGES[range]) throw httpError(`range must be one of ${Object.keys(RANGES).join(", ")}`, 400, "VALIDATION_ERROR");
  return RANGES[range];
};

const requireDatabase = () => {
  if (!isDatabaseReady()) throw httpError("PostgreSQL is not available, so monitoring data can't be read", 503);
};

const n = (v) => (v === null || v === undefined ? null : Number(v));

export const getOverview = async (range) => {
  requireDatabase();
  const { interval, bucket } = rangeOf(range);
  const since = `now() - interval '${interval}'`; // interval comes from RANGES, never from the request

  const [totals, runs, errors, timeline, byModel, byFeature, tools, awaiting] = await Promise.all([
    pool.query(`
      SELECT count(*)::int AS ai_calls, count(*) FILTER (WHERE NOT ok)::int AS failed_calls,
             coalesce(sum(input_tokens), 0)::int AS input_tokens, coalesce(sum(output_tokens), 0)::int AS output_tokens,
             coalesce(sum(cost_usd), 0) AS cost_usd, avg(latency_ms) AS avg_latency_ms,
             percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) AS p95_latency_ms
        FROM ${SCHEMA}.ai_calls WHERE created_at >= ${since}`),
    pool.query(`
      SELECT count(*)::int AS runs, count(*) FILTER (WHERE status = 'ERROR')::int AS failed,
             percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms, avg(cost_usd) AS avg_cost
        FROM ${SCHEMA}.agent_runs WHERE started_at >= ${since}`),
    pool.query(`SELECT count(*)::int AS errors FROM ${SCHEMA}.error_events WHERE created_at >= ${since}`),
    // One row per bucket, also the empty ones (generate_series), so the chart has no gaps.
    pool.query(`
      WITH buckets AS (
        SELECT generate_series(date_bin('${bucket}', ${since}, 'epoch'), now(), interval '${bucket}') AS bucket
      ), calls AS (
        SELECT date_bin('${bucket}', created_at, 'epoch') AS bucket, count(*) AS calls, sum(input_tokens) AS input_tokens,
               sum(output_tokens) AS output_tokens, sum(cost_usd) AS cost_usd, avg(latency_ms) AS avg_latency_ms,
               count(*) FILTER (WHERE NOT ok) AS failures
          FROM ${SCHEMA}.ai_calls WHERE created_at >= ${since} GROUP BY 1
      )
      SELECT b.bucket, coalesce(c.calls, 0)::int AS calls, coalesce(c.input_tokens, 0)::int AS input_tokens,
             coalesce(c.output_tokens, 0)::int AS output_tokens, coalesce(c.cost_usd, 0) AS cost_usd,
             c.avg_latency_ms, coalesce(c.failures, 0)::int AS failures
        FROM buckets b LEFT JOIN calls c USING (bucket) ORDER BY b.bucket`),
    pool.query(`
      SELECT provider, model, count(*)::int AS calls, count(*) FILTER (WHERE NOT ok)::int AS failures,
             sum(input_tokens)::int AS input_tokens, sum(output_tokens)::int AS output_tokens, coalesce(sum(cost_usd), 0) AS cost_usd,
             avg(latency_ms) AS avg_latency_ms, percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) AS p95_latency_ms
        FROM ${SCHEMA}.ai_calls WHERE created_at >= ${since} GROUP BY provider, model ORDER BY cost_usd DESC, calls DESC`),
    pool.query(`
      SELECT feature, count(*)::int AS calls, sum(input_tokens)::int AS input_tokens, sum(output_tokens)::int AS output_tokens,
             coalesce(sum(cost_usd), 0) AS cost_usd, avg(latency_ms) AS avg_latency_ms
        FROM ${SCHEMA}.ai_calls WHERE created_at >= ${since} GROUP BY feature ORDER BY cost_usd DESC, calls DESC`),
    pool.query(`
      SELECT tool, count(*)::int AS calls, count(*) FILTER (WHERE NOT ok AND NOT blocked)::int AS failures,
             count(*) FILTER (WHERE blocked)::int AS blocked, avg(duration_ms) AS avg_ms,
             percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms
        FROM ${SCHEMA}.tool_calls WHERE created_at >= ${since} GROUP BY tool ORDER BY calls DESC`),
    pool.query(`SELECT count(*)::int AS n FROM ${SCHEMA}.refund_requests WHERE status = 'PENDING_APPROVAL'`),
  ]);

  const t = totals.rows[0];
  const r = runs.rows[0];
  const jobs = await jobCounts();
  return {
    range,
    totals: {
      aiCalls: t.ai_calls,
      failedCalls: t.failed_calls,
      inputTokens: t.input_tokens,
      outputTokens: t.output_tokens,
      costUsd: n(t.cost_usd),
      avgLatencyMs: n(t.avg_latency_ms),
      p95LatencyMs: n(t.p95_latency_ms),
      agentRuns: r.runs,
      failedRuns: r.failed,
      p95RunMs: n(r.p95_ms),
      costPerRunUsd: n(r.avg_cost),
      errors: errors.rows[0].errors,
    },
    timeline: timeline.rows.map((row) => ({
      bucket: row.bucket,
      calls: row.calls,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      costUsd: n(row.cost_usd),
      avgLatencyMs: n(row.avg_latency_ms),
      failures: row.failures,
    })),
    byModel: byModel.rows.map((row) => ({
      provider: row.provider,
      model: row.model,
      calls: row.calls,
      failures: row.failures,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      costUsd: n(row.cost_usd),
      avgLatencyMs: n(row.avg_latency_ms),
      p95LatencyMs: n(row.p95_latency_ms),
    })),
    byFeature: byFeature.rows.map((row) => ({
      feature: row.feature,
      calls: row.calls,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      costUsd: n(row.cost_usd),
      avgLatencyMs: n(row.avg_latency_ms),
    })),
    tools: tools.rows.map((row) => ({ tool: row.tool, calls: row.calls, failures: row.failures, blocked: row.blocked, avgMs: n(row.avg_ms), p95Ms: n(row.p95_ms) })),
    workflow: { awaitingApproval: awaiting.rows[0].n, jobsQueued: jobs.QUEUED ?? 0, jobsRunning: jobs.RUNNING ?? 0 },
    caches: cacheStats(),
    pricing: pricingTable().filter((p) => byModel.rows.some((row) => row.model === p.model)),
    health: await getHealth(),
  };
};

export const getHealth = async () => {
  let database = false;
  try {
    await pool.query("SELECT 1");
    database = true;
  } catch {
    database = false;
  }
  return {
    database,
    mcpServer: isMcpConnected(),
    uptimeSeconds: Math.round(process.uptime()),
    memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    nodeVersion: process.versions.node,
    environment: process.env.NODE_ENV || "development",
  };
};

export const getAgentRuns = async (limit = 50) => {
  requireDatabase();
  const { rows } = await pool.query(`SELECT * FROM ${SCHEMA}.agent_runs ORDER BY started_at DESC LIMIT $1`, [limit]);
  return rows.map((row) => ({
    id: row.id,
    requestId: row.request_id,
    feature: row.feature,
    threadId: row.thread_id,
    status: row.status,
    startedAt: row.started_at,
    durationMs: row.duration_ms,
    provider: row.provider,
    model: row.model,
    aiCalls: row.ai_calls,
    toolCalls: row.tool_calls,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    costUsd: n(row.cost_usd),
    input: row.input,
    error: row.error,
  }));
};

// Errors grouped by fingerprint (the same problem once, with a count). Stack
// traces stay in the database: they are never sent to the browser.
export const getErrors = async (range) => {
  requireDatabase();
  const { interval } = rangeOf(range);
  const { rows } = await pool.query(`
    SELECT fingerprint, count(*)::int AS count, max(created_at) AS last_seen,
           (array_agg(source ORDER BY created_at DESC))[1] AS source, (array_agg(code ORDER BY created_at DESC))[1] AS code,
           (array_agg(message ORDER BY created_at DESC))[1] AS message, (array_agg(route ORDER BY created_at DESC))[1] AS route,
           (array_agg(request_id ORDER BY created_at DESC))[1] AS request_id
      FROM ${SCHEMA}.error_events WHERE created_at >= now() - interval '${interval}'
     GROUP BY fingerprint ORDER BY last_seen DESC LIMIT 50`);
  return rows.map((row) => ({
    fingerprint: row.fingerprint,
    count: row.count,
    lastSeen: row.last_seen,
    source: row.source,
    code: row.code,
    message: row.message,
    route: row.route,
    requestId: row.request_id,
  }));
};

export const getJobs = async () => {
  requireDatabase();
  return (await listJobs(30)).map(({ payload, result, ...job }) => job);
};
