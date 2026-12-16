// Command line: runs the evaluation suite and prints the scores.
//   npm run eval                         all cases, every provider with an API key
//   npm run eval -- RAG HALLUCINATION    only these categories (or case ids)
// Results are saved like the dashboard's, so they appear there too.

import "dotenv/config";
import { setupDatabase, pool } from "../db/database.js";
import { startEvaluation, getRun } from "./evalRunner.js";

const percent = (value) => (value === null ? "-" : `${Math.round(value * 100)}%`);

await setupDatabase();
const { runs } = await startEvaluation({
  only: process.argv.slice(2),
  wait: true,
  onProgress: (run, r) => {
    console.log(`${run.provider.padEnd(7)} ${r.passed ? "PASS" : "FAIL"}  ${r.caseId.padEnd(30)} score ${percent(r.score).padStart(4)}  ${r.latencyMs} ms`);
    for (const c of r.checks.filter((c) => !c.passed)) console.log(`          ✗ ${c.name}: ${c.detail}`);
  },
});

console.log("\nSummary");
for (const { id } of runs) {
  const run = await getRun(id, { withResults: false });
  console.log(
    `  ${run.provider.padEnd(7)} ${run.model.padEnd(28)} ${run.status.padEnd(9)} passed ${run.passed}/${run.totalCases} (${percent(run.passRate)})  avg score ${percent(run.avgScore)}  avg ${run.avgLatencyMs} ms  tokens ${run.inputTokens + run.outputTokens}`,
  );
}
await pool.end();
process.exit(0); // the MCP server child process would keep Node running
