// AI evaluation API (the suite itself is in src/evals).
//
//   GET  /api/evals/cases      the test cases, categories, judge and providers
//   POST /api/evals/runs       start an evaluation { only?: [category or case id] }
//                              runs every provider that has an API key (202)
//   GET  /api/evals/runs       evaluation history (newest first)
//   GET  /api/evals/runs/:id   one run with every case result and check
//
// The provider is never chosen by the request: the runner evaluates every
// provider that has an API key in .env, so they can be compared.

import { startEvaluation, listRuns, getRun, listCases } from "../evals/evalRunner.js";
import { CATEGORIES, EVAL_CASES } from "../evals/evalCases.js";

const sendError = (res, label, error) => {
  res.locals.error = error; // 5xx errors are recorded by the request middleware (observability)
  res.status(error.statusCode ?? 500).json({
    success: false,
    message: error.statusCode ? error.message : "Something went wrong on the server. Please try again.",
    ...(error.code ? { code: error.code } : {}),
  });
};

const handle = (label, fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    sendError(res, label, error);
  }
};

const VALID_FILTERS = new Set([...Object.keys(CATEGORIES), ...EVAL_CASES.map((c) => c.id)]);

export const casesHandler = handle("evals/cases", async (_req, res) => res.json({ success: true, data: await listCases() }));

export const startRunHandler = handle("evals/start", async (req, res) => {
  const only = req.body?.only ?? [];
  if (!Array.isArray(only) || only.some((v) => !VALID_FILTERS.has(v))) {
    return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: "only must be a list of category names or case ids" });
  }
  res.status(202).json({ success: true, data: await startEvaluation({ only }) });
});

export const listRunsHandler = handle("evals/runs", async (_req, res) => res.json({ success: true, data: await listRuns() }));

export const getRunHandler = handle("evals/run", async (req, res) => res.json({ success: true, data: await getRun(req.params.id) }));
