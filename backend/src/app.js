import path from "node:path";
import express from "express";
import cors from "cors";
import helmet from "helmet";

import transactionRoutes from "./routes/transactionRoutes.js";
import customerRoutes from "./routes/customerRoutes.js";
import gatewayRoutes from "./routes/gatewayRoutes.js";
import dashboardRoutes from "./routes/dashboardRoutes.js";
import aiRoutes from "./routes/aiRoutes.js";
import knowledgeRoutes from "./routes/knowledgeRoutes.js";
import evalRoutes from "./routes/evalRoutes.js";
import monitoringRoutes from "./routes/monitoringRoutes.js";
import { aiLimiter, decisionLimiter, apiLimiter } from "./middleware/rateLimits.js";
import { requestContext, feature } from "./observability/httpMiddleware.js";
import { isDatabaseReady, pool } from "./db/database.js";
import { config, shouldServeFrontend } from "./config/env.js";

const app = express();

app.disable("x-powered-by");
if (config.trustProxy) app.set("trust proxy", config.trustProxy); // real client IPs behind the hosting proxy

// Request id + one structured log line per request (observability/httpMiddleware.js)
app.use(requestContext);
// Security headers (Content-Security-Policy, no sniffing, HSTS ...)
app.use(helmet());
// CORS: in development any origin; in production only CORS_ORIGIN (the
// frontend served by this backend is the same origin and needs no CORS).
app.use(cors({ origin: config.corsOrigins.length ? config.corsOrigins : !config.isProduction }));
app.use(express.json({ limit: "100kb" })); // bigger JSON bodies are refused (413)

// Rate limits (middleware/rateLimits.js). The AI ones are stricter because
// every AI request costs money and time.
app.use("/api", apiLimiter);
app.use(["/api/ai/analyze-payment", "/api/ai/ask", "/api/ai/investigate-payment"], aiLimiter);
app.use(["/api/knowledge/ask", "/api/knowledge/search", "/api/knowledge/upload"], aiLimiter);
app.use(["/api/ai/refunds/approve", "/api/ai/refunds/reject"], decisionLimiter);

// Which AI feature each route runs: AI calls, tokens and costs are grouped by it.
app.use("/api/ai/analyze-payment", feature("analyze-payment"));
app.use("/api/ai/ask", feature("ask"));
app.use("/api/ai/investigate-payment", feature("investigation"));
app.use(["/api/ai/refunds/approve", "/api/ai/refunds/reject"], feature("refund-decision"));
app.use("/api/knowledge/ask", feature("knowledge-ask"));
app.use("/api/knowledge/search", feature("knowledge-search"));

// Liveness: the process is up (the host restarts it if this fails).
app.get("/api/health", (req, res) => {
  res.json({ status: "ok", service: "payment-operations-backend" });
});

// Readiness: the process can serve traffic (database reachable).
app.get("/api/ready", async (req, res) => {
  try {
    if (!isDatabaseReady()) throw new Error("database not set up");
    await pool.query("SELECT 1");
    res.json({ status: "ready", database: "ok" });
  } catch {
    res.status(503).json({ status: "not ready", database: "unavailable" });
  }
});

app.use("/api/transactions", transactionRoutes);
app.use("/api/customers", customerRoutes);
app.use("/api/gateways", gatewayRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/ai", aiRoutes);
app.use("/api/knowledge", knowledgeRoutes);
app.use("/api/evals", evalRoutes);
app.use("/api/monitoring", monitoringRoutes);

// Unknown API routes return JSON instead of Express's default HTML page
app.use("/api", (req, res) => {
  res.status(404).json({ success: false, message: `Route ${req.originalUrl} not found` });
});

// Production: the backend also serves the built React app, so frontend and API
// share one origin (no CORS, one service to deploy). Any other path returns
// index.html, so React Router can handle /transactions etc. on reload.
if (shouldServeFrontend()) {
  app.use(express.static(config.frontendDist, { maxAge: "1h", index: false }));
  app.use("/assets", express.static(path.join(config.frontendDist, "assets"), { immutable: true, maxAge: "1y" }));
  app.get(/^(?!\/api\/).*/, (req, res) => res.sendFile(path.join(config.frontendDist, "index.html")));
}

app.use((req, res) => {
  res.status(404).json({ success: false, message: `Route ${req.originalUrl} not found` });
});

// Last-resort error handler: bad JSON, too-large bodies and unexpected errors
// all come back as JSON with a code, and internal details are never exposed.
// Unexpected errors are recorded by the request middleware (res.locals.error).
app.use((error, req, res, _next) => {
  if (error.type === "entity.parse.failed") {
    return res.status(400).json({ success: false, code: "INVALID_JSON", message: "The request body is not valid JSON" });
  }
  if (error.type === "entity.too.large") {
    return res.status(413).json({ success: false, code: "PAYLOAD_TOO_LARGE", message: "The request body is too large" });
  }
  res.locals.error = error;
  res.status(500).json({ success: false, code: "SERVER_ERROR", message: "Something went wrong on the server. Please try again." });
});

export default app;
