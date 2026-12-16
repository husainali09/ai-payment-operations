import { useCallback, useEffect, useState } from "react";
import { api } from "../api.js";
import { Card, EmptyState, ErrorBox, Loading, PageHeader, StatusBadge } from "../components/ui.jsx";
import { formatDateTime, humanize } from "../format.js";

// AI Monitoring: what the AI costs, how fast it is, what failed.
// Every AI call, tool call, agent run, error and background job is recorded by
// the backend (src/observability) in PostgreSQL; this page reads the summaries.

const RANGES = [
  { value: "1h", label: "Last hour" },
  { value: "24h", label: "Last 24 hours" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
];

const FEATURE_LABELS = {
  "analyze-payment": "Payment analysis",
  ask: "Quick answer agent",
  investigation: "Investigation workflow",
  "refund-decision": "Refund decision (resume)",
  "knowledge-ask": "Knowledge assistant",
  "knowledge-search": "Knowledge search",
  "knowledge-ingest": "Document ingestion",
  evaluation: "Evaluation",
  "mcp-tool": "MCP tool (rerank)",
};

const num = (n) => (n ?? 0).toLocaleString("en-IN");
const usd = (n) => (n === null || n === undefined ? "—" : n < 0.01 && n > 0 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`);
const ms = (n) => (n === null || n === undefined ? "—" : n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)} ms`);
const pct = (n) => (n === null || n === undefined ? "—" : `${(n * 100).toFixed(n > 0 && n < 0.01 ? 1 : 0)}%`);
const featureName = (f) => FEATURE_LABELS[f] ?? humanize(f);

// ---------------------------------------------------------------------------
// KPI tiles
// ---------------------------------------------------------------------------
const Tile = ({ label, value, sub }) => (
  <div className="card mon-tile">
    <span className="stat-label">{label}</span>
    <strong className="mon-tile-value">{value}</strong>
    {sub && <span className="muted">{sub}</span>}
  </div>
);

// ---------------------------------------------------------------------------
// One-series column chart (tokens, cost or latency over time). One series per
// chart: two measures with different units never share an axis.
// ---------------------------------------------------------------------------
const Columns = ({ title, points, value, format, unitLabel }) => {
  const [hover, setHover] = useState(null);
  const max = Math.max(...points.map(value), 0);
  return (
    <Card title={title}>
      {max === 0 ? (
        <EmptyState>No data in this period.</EmptyState>
      ) : (
        <>
          <div className="mon-chart" role="img" aria-label={`${title} over time, highest ${format(max)}`}>
            <span className="mon-chart-max">{format(max)}</span>
            {points.map((p, i) => {
              const v = value(p);
              return (
                <div
                  key={p.bucket}
                  className="mon-col-hit"
                  onMouseEnter={() => setHover(i)}
                  onMouseLeave={() => setHover(null)}
                  title={`${formatDateTime(p.bucket)}: ${format(v)} ${unitLabel ?? ""}`}
                >
                  {v > 0 && <span className={`mon-col${hover === i ? " mon-col-hover" : ""}`} style={{ height: `${Math.max(2, (v / max) * 100)}%` }} />}
                </div>
              );
            })}
          </div>
          <div className="mon-chart-axis muted">
            <span>{formatDateTime(points[0]?.bucket)}</span>
            <span>{hover !== null ? `${formatDateTime(points[hover].bucket)} · ${format(value(points[hover]))}` : ""}</span>
            <span>{formatDateTime(points.at(-1)?.bucket)}</span>
          </div>
        </>
      )}
    </Card>
  );
};

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------
const ModelTable = ({ rows }) => (
  <Card title="By provider and model">
    {rows.length === 0 ? (
      <EmptyState>No AI calls in this period.</EmptyState>
    ) : (
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Model</th>
              <th className="num">Calls</th>
              <th className="num">Failed</th>
              <th className="num">Input tokens</th>
              <th className="num">Output tokens</th>
              <th className="num">Est. cost</th>
              <th className="num">Avg latency</th>
              <th className="num">p95 latency</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.provider}-${r.model}`}>
                <td>
                  <strong>{humanize(r.provider)}</strong>
                  <div className="muted mono">{r.model}</div>
                </td>
                <td className="num">{num(r.calls)}</td>
                <td className="num">{num(r.failures)}</td>
                <td className="num">{num(r.inputTokens)}</td>
                <td className="num">{num(r.outputTokens)}</td>
                <td className="num">{usd(r.costUsd)}</td>
                <td className="num">{ms(r.avgLatencyMs)}</td>
                <td className="num">{ms(r.p95LatencyMs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </Card>
);

const FeatureTable = ({ rows }) => (
  <Card title="By feature">
    {rows.length === 0 ? (
      <EmptyState>No AI calls in this period.</EmptyState>
    ) : (
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Feature</th>
              <th className="num">AI calls</th>
              <th className="num">Tokens</th>
              <th className="num">Est. cost</th>
              <th className="num">Avg latency</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.feature}>
                <td>{featureName(r.feature)}</td>
                <td className="num">{num(r.calls)}</td>
                <td className="num">{num(r.inputTokens + r.outputTokens)}</td>
                <td className="num">{usd(r.costUsd)}</td>
                <td className="num">{ms(r.avgLatencyMs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </Card>
);

const ToolTable = ({ rows }) => (
  <Card title="Tool execution (MCP)">
    {rows.length === 0 ? (
      <EmptyState>No tool calls in this period.</EmptyState>
    ) : (
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Tool</th>
              <th className="num">Calls</th>
              <th className="num">Failed</th>
              <th className="num">Blocked</th>
              <th className="num">Avg time</th>
              <th className="num">p95 time</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.tool}>
                <td className="mono">{r.tool}</td>
                <td className="num">{num(r.calls)}</td>
                <td className="num">{num(r.failures)}</td>
                <td className="num">{num(r.blocked)}</td>
                <td className="num">{ms(r.avgMs)}</td>
                <td className="num">{ms(r.p95Ms)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </Card>
);

const RUN_TONE = { COMPLETED: "SUCCESS", AWAITING_APPROVAL: "AWAITING_APPROVAL", ERROR: "FAILED", BLOCKED: "FAILED" };

const AgentRuns = ({ runs }) => (
  <Card title="Agent execution history">
    {runs.length === 0 ? (
      <EmptyState>No agent runs yet. Use the AI Investigator or the knowledge assistant.</EmptyState>
    ) : (
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Feature</th>
              <th>Status</th>
              <th>Model</th>
              <th className="num">AI calls</th>
              <th className="num">Tools</th>
              <th className="num">Tokens</th>
              <th className="num">Est. cost</th>
              <th className="num">Took</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id}>
                <td>
                  {formatDateTime(r.startedAt)}
                  {r.threadId && <div className="muted mono">{r.threadId.slice(0, 12)}</div>}
                </td>
                <td>
                  {featureName(r.feature)}
                  {r.input && <div className="muted mon-question">{r.input}</div>}
                </td>
                <td>
                  <StatusBadge status={RUN_TONE[r.status] ?? r.status} />
                  {r.status !== "COMPLETED" && <div className="muted">{humanize(r.status)}</div>}
                  {r.error && <div className="error mon-question">{r.error}</div>}
                </td>
                <td className="mono muted">{r.model ?? (r.aiCalls === 0 && r.status === "COMPLETED" ? "cache (no AI call)" : "—")}</td>
                <td className="num">{num(r.aiCalls)}</td>
                <td className="num">{num(r.toolCalls)}</td>
                <td className="num">{num(r.inputTokens + r.outputTokens)}</td>
                <td className="num">{usd(r.costUsd)}</td>
                <td className="num">{ms(r.durationMs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </Card>
);

const Errors = ({ errors }) => (
  <Card title="System errors">
    {errors.length === 0 ? (
      <EmptyState>No errors recorded. 🎉</EmptyState>
    ) : (
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Last seen</th>
              <th>Where</th>
              <th>Error</th>
              <th className="num">Times</th>
            </tr>
          </thead>
          <tbody>
            {errors.map((e) => (
              <tr key={e.fingerprint}>
                <td>{formatDateTime(e.lastSeen)}</td>
                <td>
                  <span className="badge badge-neutral">{e.source}</span>
                  {e.route && <div className="muted mono">{e.route}</div>}
                </td>
                <td>
                  {e.code && <span className="mono">{e.code} </span>}
                  <span className="error">{e.message}</span>
                  {e.requestId && <div className="muted mono">request {e.requestId}</div>}
                </td>
                <td className="num">{num(e.count)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </Card>
);

const Jobs = ({ jobs }) => (
  <Card title="Background jobs">
    {jobs.length === 0 ? (
      <EmptyState>No background jobs yet.</EmptyState>
    ) : (
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Queued</th>
              <th>Job</th>
              <th>Status</th>
              <th className="num">Attempts</th>
              <th className="num">Took</th>
            </tr>
          </thead>
          <tbody>
            {jobs.map((j) => (
              <tr key={j.id}>
                <td>{formatDateTime(j.createdAt)}</td>
                <td>
                  {humanize(j.type)}
                  <div className="muted mono">{j.id}</div>
                </td>
                <td>
                  <StatusBadge status={j.status} />
                  {j.error && <div className="error mon-question">{j.error}</div>}
                </td>
                <td className="num">{j.attempts}</td>
                <td className="num">{ms(j.durationMs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </Card>
);

const Health = ({ health, workflow, caches }) => (
  <Card title="System and workflow status">
    <div className="mon-health">
      <div>
        <span className="stat-label">Database</span>
        <StatusBadge status={health.database ? "UP" : "DOWN"} />
      </div>
      <div>
        <span className="stat-label">MCP server</span>
        <StatusBadge status={health.mcpServer ? "UP" : "DOWN"} />
      </div>
      <div>
        <span className="stat-label">Uptime</span>
        <strong>{ms(health.uptimeSeconds * 1000)}</strong>
      </div>
      <div>
        <span className="stat-label">Memory</span>
        <strong>{health.memoryMb} MB</strong>
      </div>
      <div>
        <span className="stat-label">Waiting for approval</span>
        <strong>{num(workflow.awaitingApproval)}</strong>
      </div>
      <div>
        <span className="stat-label">Jobs queued / running</span>
        <strong>
          {num(workflow.jobsQueued)} / {num(workflow.jobsRunning)}
        </strong>
      </div>
    </div>
    <h3 className="section-title">Caches</h3>
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Cache</th>
            <th className="num">Entries</th>
            <th className="num">Hits</th>
            <th className="num">Misses</th>
            <th className="num">Hit rate</th>
          </tr>
        </thead>
        <tbody>
          {caches.map((c) => (
            <tr key={c.name}>
              <td>
                {c.name}
                <div className="muted">{c.description}</div>
              </td>
              <td className="num">{num(c.size)}</td>
              <td className="num">{num(c.hits)}</td>
              <td className="num">{num(c.misses)}</td>
              <td className="num">{pct(c.hits + c.misses ? c.hits / (c.hits + c.misses) : null)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    <p className="muted" style={{ marginBottom: 0 }}>
      {health.environment} · Node {health.nodeVersion} · caches are per server process and cleared on restart
    </p>
  </Card>
);

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------
export default function Monitoring() {
  const [range, setRange] = useState("24h");
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [autoRefresh, setAutoRefresh] = useState(true);

  const load = useCallback(() => {
    Promise.all([api.monitoringOverview(range), api.agentRuns(), api.systemErrors(range), api.backgroundJobs()])
      .then(([overview, runs, errors, jobs]) => {
        setData({ overview, runs, errors, jobs });
        setError(null);
      })
      .catch(setError);
  }, [range]);

  useEffect(load, [load]);
  useEffect(() => {
    if (!autoRefresh) return undefined;
    const timer = setInterval(load, 10000);
    return () => clearInterval(timer);
  }, [autoRefresh, load]);

  const o = data?.overview;
  const t = o?.totals;

  return (
    <>
      <PageHeader
        title="AI monitoring"
        subtitle="Token usage, estimated cost, latency, tool calls, agent runs and errors"
        actions={
          <div className="mon-filters">
            <select value={range} onChange={(e) => setRange(e.target.value)} aria-label="Time range">
              {RANGES.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
            <label className="eval-toggle">
              <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} /> Auto refresh
            </label>
            <button className="btn" onClick={load}>
              Refresh
            </button>
          </div>
        }
      />

      {error && <ErrorBox error={error} onRetry={load} />}
      {!data && !error && <Loading />}

      {o && (
        <>
          <div className="mon-tiles">
            <Tile label="AI calls" value={num(t.aiCalls)} sub={`${num(t.failedCalls)} failed (${pct(t.aiCalls ? t.failedCalls / t.aiCalls : null)})`} />
            <Tile label="Tokens" value={num(t.inputTokens + t.outputTokens)} sub={`${num(t.inputTokens)} in · ${num(t.outputTokens)} out`} />
            <Tile label="Estimated cost" value={usd(t.costUsd)} sub={`${usd(t.costPerRunUsd)} per agent run`} />
            <Tile label="AI latency" value={ms(t.avgLatencyMs)} sub={`p95 ${ms(t.p95LatencyMs)} per call`} />
            <Tile label="Agent runs" value={num(t.agentRuns)} sub={`${num(t.failedRuns)} failed · p95 ${ms(t.p95RunMs)}`} />
            <Tile label="Errors" value={num(t.errors)} sub={`in ${RANGES.find((r) => r.value === range)?.label.toLowerCase()}`} />
          </div>
          <p className="muted mon-note">
            Costs are estimates: tokens × list price per million tokens ({o.pricing.map((p) => `${p.model} $${p.inputPerMillion}/$${p.outputPerMillion}`).join(", ")}).
            Free-tier usage is not billed. Check the provider's billing page for real charges.
          </p>

          <div className="grid grid-3">
            <Columns title="Tokens" points={o.timeline} value={(p) => p.inputTokens + p.outputTokens} format={num} unitLabel="tokens" />
            <Columns title="Estimated cost (USD)" points={o.timeline} value={(p) => p.costUsd} format={usd} />
            <Columns title="Average AI latency" points={o.timeline} value={(p) => p.avgLatencyMs ?? 0} format={ms} />
          </div>

          <div className="grid grid-2">
            <ModelTable rows={o.byModel} />
            <FeatureTable rows={o.byFeature} />
          </div>
          <div className="grid grid-2">
            <ToolTable rows={o.tools} />
            <Health health={o.health} workflow={o.workflow} caches={o.caches} />
          </div>
          <AgentRuns runs={data.runs} />
          <div className="grid grid-2">
            <Errors errors={data.errors} />
            <Jobs jobs={data.jobs} />
          </div>
        </>
      )}
    </>
  );
}
