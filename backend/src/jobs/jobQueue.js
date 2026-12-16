// Background jobs: long-running work (evaluations, document ingestion, data
// cleanup) runs outside the HTTP request, from a queue stored in PostgreSQL.
//
//   API request ──► enqueueJob() ──► jobs table (QUEUED) ──► 202 Accepted + job id
//                                          │
//   worker (every JOB_POLL_MS) ── claims one ─► RUNNING ─► handler(payload)
//                                          ├─ ok     ─► COMPLETED (+ result)
//                                          └─ error  ─► QUEUED again after a delay (retry)
//                                                       or FAILED after maxAttempts
//
// Why a database queue: jobs survive a restart or a crash, and
// "FOR UPDATE SKIP LOCKED" lets several backend instances share one queue
// without two of them taking the same job.
//
// Assumption: on startup, RUNNING jobs older than JOB_STALE_MINUTES were
// interrupted (the process that ran them died) and are retried or failed.

import { randomUUID } from "node:crypto";
import { pool, SCHEMA, isDatabaseReady } from "../db/database.js";
import { logger } from "../observability/logger.js";
import { recordError } from "../observability/metrics.js";
import { runInContext } from "../observability/requestContext.js";

const POLL_MS = Number(process.env.JOB_POLL_MS) || 2000;
const CONCURRENCY = Number(process.env.JOB_CONCURRENCY) || 1;
const STALE_MINUTES = Number(process.env.JOB_STALE_MINUTES ?? 0);
const WORKER_ID = `worker-${randomUUID().slice(0, 8)}`;

const handlers = new Map(); // type -> { run(payload, job), onInterrupted?(job) }
export const registerJobHandler = (type, handler) => handlers.set(type, handler);

const toJob = (row) => ({
  id: row.id,
  type: row.type,
  status: row.status,
  payload: row.payload,
  result: row.result,
  error: row.error,
  attempts: row.attempts,
  maxAttempts: row.max_attempts,
  createdAt: row.created_at,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
  durationMs: row.finished_at && row.started_at ? new Date(row.finished_at) - new Date(row.started_at) : null,
});

export const enqueueJob = async (type, payload = {}, { maxAttempts = 3, delayMs = 0 } = {}) => {
  const id = `JOB-${randomUUID().slice(0, 8).toUpperCase()}`;
  const { rows } = await pool.query(
    `INSERT INTO ${SCHEMA}.jobs (id, type, payload, max_attempts, run_after)
     VALUES ($1, $2, $3, $4, now() + ($5 || ' milliseconds')::interval) RETURNING *`,
    [id, type, JSON.stringify(payload), maxAttempts, String(delayMs)],
  );
  logger.info("Job queued", { jobId: id, type });
  return toJob(rows[0]);
};

export const listJobs = async (limit = 50) => {
  const { rows } = await pool.query(`SELECT * FROM ${SCHEMA}.jobs ORDER BY created_at DESC LIMIT $1`, [limit]);
  return rows.map(toJob);
};

export const hasActiveJob = async (type) => {
  const { rows } = await pool.query(`SELECT 1 FROM ${SCHEMA}.jobs WHERE type = $1 AND status IN ('QUEUED', 'RUNNING') LIMIT 1`, [type]);
  return rows.length > 0;
};

// Atomically takes the oldest due job, so no other worker can take it too.
const claimJob = async () => {
  const { rows } = await pool.query(
    `UPDATE ${SCHEMA}.jobs
        SET status = 'RUNNING', attempts = attempts + 1, started_at = now(), finished_at = NULL, locked_by = $1
      WHERE id = (
        SELECT id FROM ${SCHEMA}.jobs
         WHERE status = 'QUEUED' AND run_after <= now()
         ORDER BY created_at
         FOR UPDATE SKIP LOCKED
         LIMIT 1)
      RETURNING *`,
    [WORKER_ID],
  );
  return rows[0] ? toJob(rows[0]) : null;
};

const finish = (id, status, { result = null, error = null } = {}) =>
  pool.query(`UPDATE ${SCHEMA}.jobs SET status = $2, result = $3, error = $4, finished_at = now(), locked_by = NULL WHERE id = $1`, [
    id,
    status,
    result === null ? null : JSON.stringify(result),
    error,
  ]);

const runJob = async (job) => {
  const handler = handlers.get(job.type);
  const started = Date.now();
  // Everything the job does (AI calls, logs, errors) is labelled with the job id.
  await runInContext({ requestId: job.id, feature: handler?.feature ?? job.type }, async () => {
    try {
      if (!handler) throw new Error(`No handler for job type "${job.type}"`);
      logger.info("Job started", { jobId: job.id, type: job.type, attempt: job.attempts });
      const result = await handler.run(job.payload, job);
      await finish(job.id, "COMPLETED", { result: result ?? null });
      logger.info("Job completed", { jobId: job.id, type: job.type, durationMs: Date.now() - started });
    } catch (error) {
      if (job.attempts < job.maxAttempts) {
        const delayMs = 5000 * 2 ** (job.attempts - 1); // 5 s, 10 s, 20 s ...
        await pool.query(
          `UPDATE ${SCHEMA}.jobs SET status = 'QUEUED', error = $2, locked_by = NULL, run_after = now() + ($3 || ' milliseconds')::interval WHERE id = $1`,
          [job.id, error.message, String(delayMs)],
        );
        logger.warn("Job failed, will retry", { jobId: job.id, type: job.type, attempt: job.attempts, delayMs, error });
      } else {
        await finish(job.id, "FAILED", { error: error.message });
        recordError({ source: "job", error, route: job.type });
      }
    }
  });
};

// ---------------------------------------------------------------------------
// The worker
// ---------------------------------------------------------------------------
let timer = null;
let active = 0;
let stopping = false;

const tick = async () => {
  if (stopping || !isDatabaseReady()) return;
  while (active < CONCURRENCY) {
    let job;
    try {
      job = await claimJob();
    } catch (error) {
      logger.warn("Could not read the job queue", { error: error.message });
      return;
    }
    if (!job) return;
    active++;
    runJob(job).finally(() => active--);
  }
};

const recoverInterruptedJobs = async () => {
  const { rows } = await pool.query(
    `SELECT * FROM ${SCHEMA}.jobs WHERE status = 'RUNNING' AND started_at < now() - ($1 || ' minutes')::interval`,
    [String(STALE_MINUTES)],
  );
  for (const job of rows.map(toJob)) {
    const retry = job.attempts < job.maxAttempts;
    await pool.query(`UPDATE ${SCHEMA}.jobs SET status = $2, locked_by = NULL, error = $3, finished_at = CASE WHEN $2 = 'FAILED' THEN now() END WHERE id = $1`, [
      job.id,
      retry ? "QUEUED" : "FAILED",
      "Interrupted: the server stopped while this job was running",
    ]);
    await handlers.get(job.type)?.onInterrupted?.(job, retry);
    logger.warn("Recovered an interrupted job", { jobId: job.id, type: job.type, retry });
  }
};

export const startJobWorker = async () => {
  await recoverInterruptedJobs();
  stopping = false;
  timer = setInterval(tick, POLL_MS);
  timer.unref(); // the timer alone doesn't keep the process alive
  logger.info("Background job worker started", { workerId: WORKER_ID, concurrency: CONCURRENCY, pollMs: POLL_MS });
};

// Graceful shutdown: take no new jobs, wait up to waitMs for running ones.
export const stopJobWorker = async (waitMs = 10000) => {
  stopping = true;
  clearInterval(timer);
  const deadline = Date.now() + waitMs;
  while (active > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
  return active; // jobs still running are recovered on the next start
};

export const jobCounts = async () => {
  const { rows } = await pool.query(`SELECT status, count(*)::int AS n FROM ${SCHEMA}.jobs WHERE status IN ('QUEUED', 'RUNNING') GROUP BY status`);
  return Object.fromEntries(rows.map((r) => [r.status, r.n]));
};
