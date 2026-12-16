// The background job types and what runs them (see jobQueue.js).
//
//   evaluation        the AI evaluation suite (src/evals), several minutes
//   knowledge-ingest  extract, chunk, embed and store an uploaded document
//   cleanup           deletes old monitoring data (daily, see scheduleCleanup)

import { pool, SCHEMA } from "../db/database.js";
import { registerJobHandler, enqueueJob } from "./jobQueue.js";
import { evaluationJob } from "../evals/evalRunner.js";
import { ingestDocumentJob } from "../services/knowledgeDocumentService.js";
import { logger } from "../observability/logger.js";

// Monitoring data older than this is deleted (MONITORING_RETENTION_DAYS).
const RETENTION_DAYS = Number(process.env.MONITORING_RETENTION_DAYS) || 30;
const DAY_MS = 24 * 60 * 60 * 1000;

const cleanupJob = {
  feature: "cleanup",
  run: async () => {
    const deleted = {};
    const tables = { ai_calls: "created_at", tool_calls: "created_at", agent_runs: "started_at", error_events: "created_at", jobs: "created_at" };
    for (const [table, column] of Object.entries(tables)) {
      const extra = table === "jobs" ? " AND status IN ('COMPLETED', 'FAILED')" : "";
      const result = await pool.query(`DELETE FROM ${SCHEMA}.${table} WHERE ${column} < now() - ($1 || ' days')::interval${extra}`, [String(RETENTION_DAYS)]);
      deleted[table] = result.rowCount;
    }
    logger.info("Old monitoring data deleted", { retentionDays: RETENTION_DAYS, deleted });
    return deleted;
  },
};

export const registerJobHandlers = () => {
  registerJobHandler("evaluation", evaluationJob);
  registerJobHandler("knowledge-ingest", ingestDocumentJob);
  registerJobHandler("cleanup", cleanupJob);
};

// Queues the cleanup job now and then once a day.
export const scheduleCleanup = () => {
  const queue = async () => {
    try {
      // Skip if one is queued or ran in the last day (e.g. after a restart).
      const { rows } = await pool.query(
        `SELECT 1 FROM ${SCHEMA}.jobs WHERE type = 'cleanup' AND (status IN ('QUEUED', 'RUNNING') OR created_at > now() - interval '20 hours') LIMIT 1`,
      );
      if (rows.length === 0) await enqueueJob("cleanup", {}, { maxAttempts: 2 });
    } catch (error) {
      logger.warn("Could not queue the cleanup job", { error: error.message });
    }
  };
  queue();
  setInterval(queue, DAY_MS).unref();
};
