import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api.js";
import { useApi } from "../hooks/useApi.js";
import { Card, EmptyState, ErrorBox, Loading, PageHeader, StatusBadge } from "../components/ui.jsx";
import { formatDateTime, humanize } from "../format.js";

// AI Evaluation dashboard. The backend runs the same test cases (src/evals)
// on every provider that has an API key and saves the scores. This page
// starts a run, compares Claude and Gemini, and shows the history.

const PROVIDER_LABELS = { gemini: "Gemini", claude: "Claude" };
const percent = (value) => (value === null || value === undefined ? "—" : `${Math.round(value * 100)}%`);
const seconds = (ms) => (ms === null || ms === undefined ? "—" : `${(ms / 1000).toFixed(1)} s`);

// Newest run of each provider: the latest batch (one run per provider).
const latestPerProvider = (runs) => {
  const latest = {};
  for (const run of runs) latest[run.provider] ??= run; // runs come newest first
  return Object.values(latest).sort((a, b) => a.provider.localeCompare(b.provider));
};

// ---------------------------------------------------------------------------
// Claude vs Gemini
// ---------------------------------------------------------------------------
const ProviderSummary = ({ run }) => (
  <Card
    title={
      <span className="eval-provider">
        <span className={`eval-swatch eval-swatch-${run.provider}`} aria-hidden="true" />
        {PROVIDER_LABELS[run.provider] ?? run.provider}
      </span>
    }
    actions={<StatusBadge status={run.status} />}
  >
    <p className="muted mono" style={{ marginTop: 0 }}>{run.model}</p>
    <div className="eval-stats">
      <div>
        <span className="stat-label">Pass rate</span>
        <strong className="eval-big">{percent(run.passRate)}</strong>
        <span className="muted">
          {run.passed} passed · {run.failed} failed{run.status === "RUNNING" && ` · ${run.completedCases}/${run.totalCases} done`}
        </span>
      </div>
      <div>
        <span className="stat-label">Average score</span>
        <strong className="eval-big">{percent(run.avgScore)}</strong>
        <span className="muted">share of checks passed</span>
      </div>
      <div>
        <span className="stat-label">Avg time per case</span>
        <strong className="eval-big">{seconds(run.avgLatencyMs)}</strong>
      </div>
      <div>
        <span className="stat-label">Tokens</span>
        <strong className="eval-big">{(run.inputTokens + run.outputTokens).toLocaleString("en-IN")}</strong>
        <span className="muted">
          {run.inputTokens.toLocaleString("en-IN")} in · {run.outputTokens.toLocaleString("en-IN")} out
        </span>
      </div>
    </div>
    {run.error && <p className="error">{run.error}</p>}
  </Card>
);

// Pass rate per category: one row per category, one thin bar per provider.
const CategoryComparison = ({ runs, categories }) => (
  <Card title="Pass rate by category">
    <div className="eval-legend">
      {runs.map((run) => (
        <span key={run.provider} className="eval-provider">
          <span className={`eval-swatch eval-swatch-${run.provider}`} aria-hidden="true" />
          {PROVIDER_LABELS[run.provider] ?? run.provider}
        </span>
      ))}
    </div>
    <div className="eval-bars">
      {Object.entries(categories).map(([key, label]) => (
        <div key={key} className="eval-bar-row">
          <span className="eval-bar-label">{label}</span>
          <div className="eval-bar-group">
            {runs.map((run) => {
              const c = run.categories[key];
              const rate = c ? c.passed / c.total : null;
              const tip = c ? `${PROVIDER_LABELS[run.provider]}: ${c.passed} of ${c.total} cases passed, average score ${percent(c.avgScore)}` : "not run";
              return (
                <div key={run.provider} className="eval-bar-line" title={tip}>
                  <div className="eval-bar-track">
                    {rate > 0 && <span className={`eval-bar eval-bar-${run.provider}`} style={{ width: `${rate * 100}%` }} />}
                  </div>
                  <span className="eval-bar-value">{c ? `${c.passed}/${c.total}` : "—"}</span>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  </Card>
);

// ---------------------------------------------------------------------------
// One run's results
// ---------------------------------------------------------------------------
const asText = (value) => JSON.stringify(value, null, 2);

const ResultRow = ({ result, categories }) => (
  <tr>
    <td>
      {result.passed ? <span className="badge badge-success">✓ Pass</span> : <span className="badge badge-danger">✗ Fail</span>}
    </td>
    <td>
      <strong>{result.name}</strong>
      <div className="muted mono">{result.caseId}</div>
      <div className="muted">{categories[result.category] ?? humanize(result.category)}</div>
    </td>
    <td>
      <ul className="eval-checks">
        {result.checks.map((c, i) => (
          <li key={i} className={c.passed ? "" : "eval-check-failed"}>
            <span aria-label={c.passed ? "passed" : "failed"}>{c.passed ? "✓" : "✗"}</span> {c.name}
            {(!c.passed || c.name.startsWith("judge")) && c.detail && <div className="muted">{c.detail}</div>}
          </li>
        ))}
      </ul>
      {result.output && (
        <details>
          <summary>AI output</summary>
          <pre className="mcp-json">{asText(result.output)}</pre>
        </details>
      )}
    </td>
    <td className="num">{percent(result.score)}</td>
    <td className="num">{seconds(result.latencyMs)}</td>
    <td className="num">{(result.inputTokens + result.outputTokens).toLocaleString("en-IN")}</td>
  </tr>
);

const RunDetail = ({ runId, categories, refreshKey }) => {
  const { data: run, error, loading, reload } = useApi(() => api.evalRun(runId), [runId, refreshKey]);
  const [onlyFailed, setOnlyFailed] = useState(false);

  if (!run && loading) return <Loading />;
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  const results = onlyFailed ? run.results.filter((r) => !r.passed) : run.results;

  return (
    <Card
      title={`Results: ${PROVIDER_LABELS[run.provider] ?? run.provider} · ${formatDateTime(run.startedAt)}`}
      actions={
        <label className="eval-toggle">
          <input type="checkbox" checked={onlyFailed} onChange={(e) => setOnlyFailed(e.target.checked)} /> Only failed
        </label>
      }
    >
      {results.length === 0 ? (
        <EmptyState>{run.results.length ? "No failed cases." : "No results yet."}</EmptyState>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Result</th>
                <th>Case</th>
                <th>Checks</th>
                <th className="num">Score</th>
                <th className="num">Time</th>
                <th className="num">Tokens</th>
              </tr>
            </thead>
            <tbody>
              {results.map((r) => (
                <ResultRow key={r.caseId} result={r} categories={categories} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
};

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------
const History = ({ runs, selectedId, onSelect }) => (
  <Card title="Evaluation history">
    {runs.length === 0 ? (
      <EmptyState>No evaluations yet. Click "Run evaluation".</EmptyState>
    ) : (
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Started</th>
              <th>Provider</th>
              <th>Status</th>
              <th className="num">Passed</th>
              <th className="num">Pass rate</th>
              <th className="num">Avg score</th>
              <th className="num">Avg time</th>
              <th className="num">Tokens</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {runs.map((run) => (
              <tr key={run.id} className={run.id === selectedId ? "eval-selected" : ""}>
                <td>
                  {formatDateTime(run.startedAt)}
                  <div className="muted mono">{run.batchId}</div>
                </td>
                <td>
                  <span className="eval-provider">
                    <span className={`eval-swatch eval-swatch-${run.provider}`} aria-hidden="true" />
                    {PROVIDER_LABELS[run.provider] ?? run.provider}
                  </span>
                  <div className="muted mono">{run.model}</div>
                </td>
                <td>
                  <StatusBadge status={run.status} />
                </td>
                <td className="num">
                  {run.passed}/{run.totalCases}
                </td>
                <td className="num">{percent(run.passRate)}</td>
                <td className="num">{percent(run.avgScore)}</td>
                <td className="num">{seconds(run.avgLatencyMs)}</td>
                <td className="num">{(run.inputTokens + run.outputTokens).toLocaleString("en-IN")}</td>
                <td>
                  <button className="btn btn-small" onClick={() => onSelect(run.id)} disabled={run.id === selectedId}>
                    View
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </Card>
);

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------
export default function Evaluation() {
  const info = useApi(() => api.evalCases());
  const [runs, setRuns] = useState(null);
  const [runsError, setRunsError] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const loadRuns = useCallback(() => {
    api
      .evalRuns()
      .then((data) => {
        setRuns(data);
        setRunsError(null);
      })
      .catch(setRunsError);
  }, []);
  useEffect(loadRuns, [loadRuns]);

  // While a run is in progress, refresh every 3 seconds (the backend saves each case as it finishes).
  const running = runs?.some((r) => r.status === "RUNNING");
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(() => {
      loadRuns();
      setRefreshKey((k) => k + 1);
    }, 3000);
    return () => clearInterval(timer);
  }, [running, loadRuns]);

  const latest = useMemo(() => latestPerProvider(runs ?? []), [runs]);
  const shownId = selectedId ?? latest[0]?.id ?? null;
  const categories = info.data?.categories ?? {};

  const start = async () => {
    setStarting(true);
    setStartError(null);
    try {
      const { data } = await api.startEval();
      setSelectedId(data.runs[0]?.id ?? null);
      loadRuns();
    } catch (error) {
      setStartError(error);
    } finally {
      setStarting(false);
    }
  };

  return (
    <>
      <PageHeader
        title="AI evaluation"
        subtitle={
          info.data
            ? `${info.data.cases.length} test cases · ${Object.keys(categories).length} categories · AI judge: ${PROVIDER_LABELS[info.data.judgeProvider] ?? info.data.judgeProvider}`
            : "Test the AI against cases with known right answers"
        }
        actions={
          <button className="btn btn-primary" onClick={start} disabled={starting || running}>
            {running ? "Evaluation running…" : starting ? "Starting…" : "Run evaluation"}
          </button>
        }
      />

      <div className="callout">
        <h3>How it works</h3>
        <p>
          Every provider with an API key ({info.data?.providers.filter((p) => p.hasApiKey).map((p) => PROVIDER_LABELS[p.name]).join(" and ") ?? "…"}) answers the same test
          cases, one provider at a time with no fallback. Each case has checks: code checks for facts (status, tools called, JSON schema, retrieved
          document) and an AI judge for judgement calls (safe advice, no invented policy). A case passes only if all its checks pass. A full run takes
          several minutes and makes real AI calls.
        </p>
      </div>

      {startError && <ErrorBox error={startError} />}
      {runsError && <ErrorBox error={runsError} onRetry={loadRuns} />}
      {!runs && !runsError && <Loading />}

      {latest.length > 0 && (
        <>
          <h2 className="section-title">Claude vs Gemini (latest run)</h2>
          <div className="grid grid-2">
            {latest.map((run) => (
              <ProviderSummary key={run.id} run={run} />
            ))}
          </div>
          <CategoryComparison runs={latest} categories={categories} />
        </>
      )}

      {shownId && <RunDetail runId={shownId} categories={categories} refreshKey={running ? refreshKey : 0} />}
      {runs && <History runs={runs} selectedId={shownId} onSelect={setSelectedId} />}
    </>
  );
}
