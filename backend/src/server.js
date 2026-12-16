import "dotenv/config";
import app from "./app.js";
import { setupDatabase, pool } from "./db/database.js";
import { seedKnowledgeBase } from "./services/knowledgeDocumentService.js";
import { config, checkEnvironment, shouldServeFrontend } from "./config/env.js";
import { logger } from "./observability/logger.js";
import { recordError } from "./observability/metrics.js";
import { registerJobHandlers, scheduleCleanup } from "./jobs/jobHandlers.js";
import { startJobWorker, stopJobWorker } from "./jobs/jobQueue.js";
import { closeMcpClient } from "./ai/mcp/paymentMcpClient.js";

// 1. Check the environment. In production, missing required settings stop the server.
const { errors, warnings } = checkEnvironment();
for (const warning of warnings) logger.warn(`Config: ${warning}`);
if (errors.length) {
  for (const error of errors) logger.error(`Config: ${error}`);
  if (config.isProduction) process.exit(1);
}

// 2. Errors nothing else caught are recorded (AI Monitoring page) instead of vanishing.
process.on("unhandledRejection", (reason) => recordError({ source: "process", error: reason instanceof Error ? reason : new Error(String(reason)) }));
process.on("uncaughtException", (error) => {
  recordError({ source: "process", error });
  setTimeout(() => process.exit(1), 500); // the process state is unknown: restart (the host does it)
});

// 3. Database, background jobs, starter documents.
// The database is needed only by the workflows, refunds, knowledge base,
// evaluations and monitoring. If it isn't reachable, the rest of the API still runs.
try {
  await setupDatabase();
  logger.info("PostgreSQL ready", { schema: "payment_ops" });

  registerJobHandlers();
  await startJobWorker();
  scheduleCleanup();

  // First start only: load the starter documents from backend/knowledge/.
  seedKnowledgeBase()
    .then((count) => count && logger.info("Knowledge base: starter documents queued", { count }))
    .catch((error) => recordError({ source: "ingestion", error }));
} catch (error) {
  logger.error("PostgreSQL not available: investigation, refunds, the knowledge base and monitoring are disabled", { error: error.message });
}

// 4. HTTP server.
const server = app.listen(config.port, () => {
  logger.info("Server running", { port: config.port, environment: config.env, servesFrontend: shouldServeFrontend() });
});

// 5. Graceful shutdown: hosts send SIGTERM before stopping or redeploying.
// Finish in-flight requests, let a running job finish (or it is recovered
// on the next start), stop the MCP server, close the database pool.
let shuttingDown = false;
const shutdown = async (signal) => {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info("Shutting down", { signal });
  const force = setTimeout(() => process.exit(1), 25000);
  force.unref();
  server.close();
  const stillRunning = await stopJobWorker(15000);
  if (stillRunning) logger.warn("Jobs still running at shutdown will be recovered on the next start", { count: stillRunning });
  await closeMcpClient();
  await pool.end().catch(() => {});
  process.exit(0);
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
