// Express middleware for observability.
//
// requestContext: gives every request an id (or keeps a valid incoming
//   X-Request-Id from a proxy), returns it in the X-Request-Id header, runs the
//   request inside that context, and logs one structured line when it ends.
//   5xx responses are also recorded as errors (res.locals.error holds the cause).
//
// feature(name): labels which AI feature a route runs, so AI calls, tokens and
//   costs can be broken down by feature on the AI Monitoring page.

import { runInContext, setContextFields, newRequestId } from "./requestContext.js";
import { logger } from "./logger.js";
import { recordError } from "./metrics.js";

// Frequent polling requests are logged at debug level so they don't flood the logs.
const QUIET = /^\/api\/(health|ready|monitoring|evals\/runs|ai\/mcp\/logs|knowledge\/documents)/;

export const requestContext = (req, res, next) => {
  const incoming = req.get("x-request-id");
  const requestId = incoming && /^[\w-]{8,64}$/.test(incoming) ? incoming : newRequestId();
  res.setHeader("X-Request-Id", requestId);
  const started = process.hrtime.bigint();

  res.on("finish", () => {
    const route = req.originalUrl.split("?")[0];
    const fields = { requestId, method: req.method, route, status: res.statusCode, durationMs: Math.round(Number(process.hrtime.bigint() - started) / 1e6) };
    runInContext({ requestId }, () => {
      // AI_UNAVAILABLE was already recorded where it happened (reliability.js).
      if (res.statusCode >= 500 && res.locals.error?.code !== "AI_UNAVAILABLE") recordError({ source: "http", error: res.locals.error ?? new Error(`HTTP ${res.statusCode}`), route });
      const level = res.statusCode >= 500 ? "warn" : res.statusCode >= 400 ? "info" : QUIET.test(route) ? "debug" : "info";
      logger[level]("HTTP request", fields);
    });
  });

  runInContext({ requestId }, next);
};

export const feature = (name) => (_req, _res, next) => {
  setContextFields({ feature: name });
  next();
};
