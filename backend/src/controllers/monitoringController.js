// AI monitoring API (read-only).
//   GET /api/monitoring/overview?range=24h   totals, charts, per model / feature / tool, caches, health
//   GET /api/monitoring/agent-runs           latest AI requests (agent execution history)
//   GET /api/monitoring/errors?range=24h     errors grouped by problem
//   GET /api/monitoring/jobs                 latest background jobs

import { getOverview, getAgentRuns, getErrors, getJobs } from "../services/monitoringService.js";

const handle = (fn) => async (req, res) => {
  try {
    res.json({ success: true, data: await fn(req) });
  } catch (error) {
    res.locals.error = error;
    const status = error.statusCode ?? 500;
    res.status(status).json({
      success: false,
      message: status === 500 ? "Something went wrong on the server. Please try again." : error.message,
      ...(error.code ? { code: error.code } : {}),
    });
  }
};

export const overviewHandler = handle((req) => getOverview(req.query.range ?? "24h"));
export const agentRunsHandler = handle(() => getAgentRuns());
export const errorsHandler = handle((req) => getErrors(req.query.range ?? "24h"));
export const jobsHandler = handle(() => getJobs());
