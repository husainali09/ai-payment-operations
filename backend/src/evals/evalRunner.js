// Runs the evaluation suite and saves results and scores in PostgreSQL.
//
//   startEvaluation()  creates one run per provider, queues an "evaluation" background job
//   job (src/jobs)
//     └─ for every provider that has an API key (Gemini, Claude):
//          withProvider(provider)          that provider only, no fallback
//            └─ for every case in evalCases.js:
//                 run it, time it, count its tokens, score its checks
//                 save one row in eval_results
//          save the totals in eval_runs (pass rate, average score, latency, tokens)
//
// The same cases run against both providers, so their scores can be compared
// (benchmarking). Running it again later shows whether a prompt or code
// change made the AI better or worse (regression testing).

import { randomUUID } from "node:crypto";
import { pool, SCHEMA, isDatabaseReady } from "../db/database.js";
import { withProvider, getChatModel, hasApiKey, PROVIDER_NAMES, httpError } from "../services/aiService.js";
import { trackReliability } from "../ai/guardrails/reliability.js";
import { EVAL_CASES, CATEGORIES } from "./evalCases.js";
import { check, JUDGE_PROVIDER } from "./scorers.js";
import { enqueueJob, hasActiveJob } from "../jobs/jobQueue.js";
import { runInContext } from "../observability/requestContext.js";
import { logger } from "../observability/logger.js";

const shortId = (prefix) => `${prefix}-${randomUUID().slice(0, 8).toUpperCase()}`;

// ---------------------------------------------------------------------------
// Cleanup: everything a case created has a thread id starting with "eval-"
// ---------------------------------------------------------------------------
const EVAL_THREADS = "eval-%";
export const cleanUpEvalData = async () => {
  await pool.query(`DELETE FROM ${SCHEMA}.refund_events WHERE refund_id IN (SELECT id FROM ${SCHEMA}.refund_requests WHERE thread_id LIKE $1)`, [EVAL_THREADS]);
  await pool.query(`DELETE FROM ${SCHEMA}.refund_requests WHERE thread_id LIKE $1`, [EVAL_THREADS]);
  await pool.query(`DELETE FROM ${SCHEMA}.investigation_tickets WHERE thread_id LIKE $1`, [EVAL_THREADS]);
  for (const table of ["checkpoint_writes", "checkpoint_blobs", "checkpoints"]) {
    await pool.query(`DELETE FROM ${SCHEMA}.${table} WHERE thread_id LIKE $1`, [EVAL_THREADS]);
  }
};

// ---------------------------------------------------------------------------
// One case
// ---------------------------------------------------------------------------
const runCase = async (testCase, runId) => {
  let n = 0;
  const ctx = { threadId: () => `eval-${runId}-${testCase.id}-${++n}`.toLowerCase() };
  const started = Date.now();
  let checks;
  let output = null;
  let usage = null;
  let error = null;
  let reliability = null;

  try {
    const { result, report } = await trackReliability(() => testCase.run(ctx));
    ({ output, usage, checks } = result);
    reliability = { aiCalls: report.aiCalls, failedAttempts: report.failedAttempts, retries: report.retries };
  } catch (e) {
    error = e.message;
    checks = [check("ran without an error", false, e.message)];
  }

  const passedChecks = checks.filter((c) => c.passed).length;
  return {
    caseId: testCase.id,
    category: testCase.category,
    name: testCase.name,
    passed: !error && passedChecks === checks.length,
    score: checks.length ? passedChecks / checks.length : 0,
    latencyMs: Date.now() - started,
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
    checks,
    output: output ? { ...output, reliability } : null,
    error,
  };
};

// ---------------------------------------------------------------------------
// One run = all cases on one provider
// ---------------------------------------------------------------------------
const summarize = (results) => {
  const avg = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
  const categories = {};
  for (const key of Object.keys(CATEGORIES)) {
    const inCategory = results.filter((r) => r.category === key);
    if (inCategory.length) {
      categories[key] = { total: inCategory.length, passed: inCategory.filter((r) => r.passed).length, avgScore: avg(inCategory.map((r) => r.score)) };
    }
  }
  return {
    passed: results.filter((r) => r.passed).length,
    failed: results.filter((r) => !r.passed).length,
    avgScore: avg(results.map((r) => r.score)),
    avgLatencyMs: Math.round(avg(results.map((r) => r.latencyMs)) ?? 0),
    inputTokens: results.reduce((sum, r) => sum + r.inputTokens, 0),
    outputTokens: results.reduce((sum, r) => sum + r.outputTokens, 0),
    categories,
  };
};

const saveResult = (runId, r) =>
  pool.query(
    `INSERT INTO ${SCHEMA}.eval_results (run_id, case_id, category, name, passed, score, latency_ms, input_tokens, output_tokens, checks, output, error)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [runId, r.caseId, r.category, r.name, r.passed, r.score, r.latencyMs, r.inputTokens, r.outputTokens, JSON.stringify(r.checks), JSON.stringify(r.output), r.error],
  );

const saveTotals = (runId, totals, status, error = null) =>
  pool.query(
    `UPDATE ${SCHEMA}.eval_runs
        SET status = $2, passed = $3, failed = $4, avg_score = $5, avg_latency_ms = $6,
            input_tokens = $7, output_tokens = $8, categories = $9, error = $10,
            finished_at = CASE WHEN $2 = 'RUNNING' THEN NULL ELSE now() END
      WHERE id = $1`,
    [runId, status, totals.passed, totals.failed, totals.avgScore, totals.avgLatencyMs, totals.inputTokens, totals.outputTokens, JSON.stringify(totals.categories), error],
  );

// Provider quotas (e.g. Gemini's requests per minute) are not the AI's fault:
// pause between cases, and when a case hits the quota (429), wait for the
// quota window and run that case once more before scoring it.
const CASE_DELAY_MS = Number(process.env.EVAL_CASE_DELAY_MS ?? 3000);
const RATE_LIMIT_WAIT_MS = Number(process.env.EVAL_RATE_LIMIT_WAIT_MS ?? 60000);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const hitRateLimit = (result) => [result.error, ...result.checks.map((c) => c.detail)].some((text) => /429|Too Many Requests/i.test(text ?? ""));

const runCaseWithQuota = async (testCase, runId) => {
  const result = await runCase(testCase, runId);
  if (!hitRateLimit(result)) return result;
  await cleanUpEvalData(); // the first attempt may have left a paused refund behind
  await wait(RATE_LIMIT_WAIT_MS);
  return { ...(await runCase(testCase, runId)), retriedAfterRateLimit: true };
};

const runProvider = async (run, cases, onProgress) => {
  const results = [];
  try {
    await withProvider(run.provider, async () => {
      for (const [index, testCase] of cases.entries()) {
        if (index > 0) await wait(CASE_DELAY_MS);
        const result = await runCaseWithQuota(testCase, run.id);
        results.push(result);
        await saveResult(run.id, result);
        await saveTotals(run.id, summarize(results), "RUNNING"); // live progress for the dashboard
        onProgress?.(run, result);
      }
    });
    await saveTotals(run.id, summarize(results), "COMPLETED");
  } catch (error) {
    await saveTotals(run.id, summarize(results), "FAILED", error.message);
  } finally {
    await cleanUpEvalData().catch((e) => logger.warn("Evaluation cleanup failed", { error: e.message }));
  }
};

// ---------------------------------------------------------------------------
// Public
// ---------------------------------------------------------------------------
// Which cases to run: all, or only some categories / case ids.
const selectCases = (only = []) => (only.length ? EVAL_CASES.filter((c) => only.includes(c.id) || only.includes(c.category)) : EVAL_CASES);

// Runs the given runs one after the other (they share TXN1013, so never in parallel).
const runAll = async (runIds, only, onProgress) => {
  const cases = selectCases(only);
  await cleanUpEvalData(); // leftovers of an interrupted run
  for (const id of runIds) {
    const { rows } = await pool.query(`SELECT id, provider FROM ${SCHEMA}.eval_runs WHERE id = $1`, [id]);
    if (rows[0]) await runProvider(rows[0], cases, onProgress);
  }
};

// Background job "evaluation". If the server stops during a run, the job
// queue reports it as interrupted and its runs are marked FAILED.
export const evaluationJob = {
  feature: "evaluation",
  run: async ({ runIds, only }) => {
    await runAll(runIds, only);
    return { runIds };
  },
  onInterrupted: async (job) => {
    await pool.query(
      `UPDATE ${SCHEMA}.eval_runs SET status = 'FAILED', error = 'Interrupted: the server restarted during the run', finished_at = now()
        WHERE id = ANY($1) AND status = 'RUNNING'`,
      [job.payload.runIds ?? []],
    );
  },
};

// Creates one run per provider that has an API key and queues a background
// job that runs them. Returns the new runs at once.
// `wait: true` (the CLI) runs them in this process and waits instead.
export const startEvaluation = async ({ only = [], wait = false, onProgress } = {}) => {
  if (!isDatabaseReady()) throw httpError("PostgreSQL is not available, so evaluations can't be saved", 503);
  if (await hasActiveJob("evaluation")) throw httpError("An evaluation is already running. Wait for it to finish.", 409, "EVAL_RUNNING");

  const cases = selectCases(only);
  if (cases.length === 0) throw httpError("No evaluation cases match that filter", 400);
  const providers = PROVIDER_NAMES.filter(hasApiKey);
  if (providers.length === 0) throw httpError("No AI provider has an API key in .env", 503, "AI_UNAVAILABLE");

  const batchId = shortId("BATCH");
  const runIds = [];
  for (const provider of providers) {
    const id = shortId("EVAL");
    await pool.query(
      `INSERT INTO ${SCHEMA}.eval_runs (id, batch_id, provider, model, status, total_cases) VALUES ($1, $2, $3, $4, 'RUNNING', $5)`,
      [id, batchId, provider, getChatModel(provider).modelName, cases.length],
    );
    runIds.push(id);
  }

  if (wait) await runInContext({ requestId: batchId, feature: "evaluation" }, () => runAll(runIds, only, onProgress));
  else await enqueueJob("evaluation", { runIds, only }, { maxAttempts: 1 });
  return { batchId, runs: await Promise.all(runIds.map((id) => getRun(id, { withResults: false }))) };
};

const toRun = (row) => ({
  id: row.id,
  batchId: row.batch_id,
  provider: row.provider,
  model: row.model,
  status: row.status,
  totalCases: row.total_cases,
  completedCases: row.passed + row.failed,
  passed: row.passed,
  failed: row.failed,
  passRate: row.passed + row.failed ? row.passed / (row.passed + row.failed) : null,
  avgScore: row.avg_score === null ? null : Number(row.avg_score),
  avgLatencyMs: row.avg_latency_ms,
  inputTokens: row.input_tokens,
  outputTokens: row.output_tokens,
  categories: row.categories ?? {},
  error: row.error,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
});

const toResult = (row) => ({
  caseId: row.case_id,
  category: row.category,
  name: row.name,
  passed: row.passed,
  score: Number(row.score),
  latencyMs: row.latency_ms,
  inputTokens: row.input_tokens,
  outputTokens: row.output_tokens,
  checks: row.checks,
  output: row.output,
  error: row.error,
});

export const listRuns = async (limit = 50) => {
  const { rows } = await pool.query(`SELECT * FROM ${SCHEMA}.eval_runs ORDER BY started_at DESC LIMIT $1`, [limit]);
  return rows.map(toRun);
};

export const getRun = async (id, { withResults = true } = {}) => {
  const { rows } = await pool.query(`SELECT * FROM ${SCHEMA}.eval_runs WHERE id = $1`, [id]);
  if (!rows[0]) throw httpError(`Evaluation run '${id}' not found`, 404);
  const run = toRun(rows[0]);
  if (!withResults) return run;
  const results = await pool.query(`SELECT * FROM ${SCHEMA}.eval_results WHERE run_id = $1 ORDER BY id`, [id]);
  return { ...run, results: results.rows.map(toResult) };
};

export const listCases = async () => ({
  categories: CATEGORIES,
  judgeProvider: JUDGE_PROVIDER,
  providers: PROVIDER_NAMES.map((name) => ({ name, hasApiKey: hasApiKey(name) })),
  running: await hasActiveJob("evaluation"),
  cases: EVAL_CASES.map(({ id, category, name, description }) => ({ id, category, name, description })),
});
