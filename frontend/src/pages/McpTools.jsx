import { useEffect, useState } from "react";
import { api } from "../api.js";
import { useApi } from "../hooks/useApi.js";
import { Card, EmptyState, ErrorBox, Loading, PageHeader, StatusBadge } from "../components/ui.jsx";
import { formatDateTime } from "../format.js";
import { PermissionBadge } from "../components/Guardrails.jsx";

// MCP Tools: what our Model Context Protocol server offers, and every tool
// call the AI made through it. Read-only page: tools are only run by the AI
// workflows (AI Investigator), never from here.

// The app's permission policy for the tool (backend: ai/guardrails/toolPolicy.js).
// A tool without a policy is offered by the server but never given to the AI.
const ToolKind = ({ tool }) => <PermissionBadge permission={tool.policy?.permission ?? "NONE"} />;

const AGENT_LABELS = { ask: "Quick answer", investigation: "Investigation" };

// The tool's input schema (JSON Schema from tools/list) as a short list.
const Parameters = ({ schema }) => {
  const properties = Object.entries(schema?.properties ?? {});
  if (properties.length === 0) return <p className="muted">No parameters.</p>;
  const required = new Set(schema.required ?? []);
  return (
    <ul className="mcp-params">
      {properties.map(([name, p]) => (
        <li key={name}>
          <span className="mono">{name}</span>{" "}
          <span className="muted">
            {p.enum ? p.enum.join(" | ") : p.type}
            {required.has(name) ? "" : " · optional"}
          </span>
          {p.description && <div className="muted">{p.description}</div>}
        </li>
      ))}
    </ul>
  );
};

const ToolCard = ({ tool }) => (
  <Card title={tool.title ?? tool.name} actions={<ToolKind tool={tool} />}>
    <div className="stack">
      <span className="mono muted">{tool.name}</span>
      <p>{tool.description}</p>
      <p className="muted" style={{ margin: 0 }}>
        🔑 Allowed for:{" "}
        {tool.policy ? tool.policy.agents.map((a) => AGENT_LABELS[a] ?? a).join(", ") : "no agent (denied by default)"}
        {tool.policy?.maxPerQuestion && ` · at most ${tool.policy.maxPerQuestion} per question`}
      </p>
      <div>
        <h3 className="section-title">Input</h3>
        <Parameters schema={tool.inputSchema} />
      </div>
    </div>
  </Card>
);

const asText = (value) => (typeof value === "string" ? value : JSON.stringify(value, null, 2));

const LogTable = ({ logs }) =>
  logs.length === 0 ? (
    <EmptyState>No tool calls yet. Ask something on the AI Investigator page, then refresh.</EmptyState>
  ) : (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Time</th>
            <th>Tool</th>
            <th>Called by</th>
            <th>Input</th>
            <th>Result</th>
            <th className="num">Took</th>
          </tr>
        </thead>
        <tbody>
          {logs.map((log) => (
            <tr key={log.id}>
              <td>{formatDateTime(log.at)}</td>
              <td>
                <span className="mono">{log.tool}</span>
                <div>
                  {log.blocked ? <span className="badge badge-danger">🛡 Blocked</span> : <StatusBadge status={log.ok ? "SUCCESS" : "FAILED"} />}{" "}
                  {log.permission && <PermissionBadge permission={log.permission} />}
                </div>
              </td>
              <td>
                {AGENT_LABELS[log.agent] ?? log.agent ?? log.source}
                {log.threadId && <div className="muted mono">{log.threadId.slice(0, 8)}…</div>}
              </td>
              <td className="mcp-args">
                {Object.entries(log.args ?? {}).map(([key, value]) => (
                  <div key={key}>
                    <span className="muted">{key}:</span> {String(value)}
                  </div>
                ))}
              </td>
              <td>
                {log.ok ? (
                  <details>
                    <summary>View result</summary>
                    <pre className="mcp-json">{asText(log.result)}</pre>
                  </details>
                ) : (
                  <div className="error">{log.error}</div>
                )}
              </td>
              <td className="num">{log.durationMs} ms</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

export default function McpTools() {
  const tools = useApi(() => api.mcpTools());
  const logs = useApi(() => api.mcpLogs());
  const [autoRefresh, setAutoRefresh] = useState(true);

  // Reload the log every 3 seconds while auto refresh is on.
  useEffect(() => {
    if (!autoRefresh) return undefined;
    const timer = setInterval(logs.reload, 3000);
    return () => clearInterval(timer);
  }, [autoRefresh, logs.reload]);

  return (
    <>
      <PageHeader
        title="MCP tools"
        subtitle={
          tools.data
            ? `Server "${tools.data.server?.name}" v${tools.data.server?.version} · ${tools.data.tools.length} tools · stdio transport`
            : "Model Context Protocol server"
        }
      />

      <div className="callout">
        <h3>How it works</h3>
        <p>
          The AI never runs code itself. It asks for a tool; our backend's MCP client sends the call to the separate MCP
          server process, which checks the input and runs the existing services. Refunds can only be <em>prepared</em>{" "}
          here: there is no tool to approve or execute one, so an employee must approve on the Refund approvals page.
        </p>
      </div>

      {tools.data?.forbiddenForAi && (
        <div className="callout callout-warning">
          <h3>🚫 Never available to the AI</h3>
          <ul className="findings">
            {tools.data.forbiddenForAi.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      )}

      <h2 className="section-title">Available tools</h2>
      {tools.loading && <Loading label="Asking the MCP server for its tools…" />}
      {tools.error && <ErrorBox error={tools.error} onRetry={tools.reload} />}
      {tools.data && (
        <div className="grid grid-2">
          {tools.data.tools.map((tool) => (
            <ToolCard key={tool.name} tool={tool} />
          ))}
        </div>
      )}

      <Card
        title="Execution log"
        actions={
          <>
            <label className="muted">
              <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} /> Auto refresh
            </label>
            <button className="btn" onClick={logs.reload}>
              Refresh
            </button>
          </>
        }
      >
        <p className="muted">Latest 100 calls, newest first. Kept in the backend's memory, so a restart clears them.</p>
        {logs.error && <ErrorBox error={logs.error} onRetry={logs.reload} />}
        {logs.data && <LogTable logs={logs.data} />}
      </Card>
    </>
  );
}
