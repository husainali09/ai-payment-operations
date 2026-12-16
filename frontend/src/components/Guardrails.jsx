// Shows what the AI guardrails did for one answer: warnings from the input and
// output checks, and every failed attempt, retry and provider fallback.
// guardrails = { inputWarnings, outputWarnings, reliability } from the backend.

const PERMISSIONS = {
  READ: { label: "Read only", tone: "success" },
  WRITE: { label: "Writes a record", tone: "info" },
  APPROVAL: { label: "Needs human approval", tone: "warning" },
  NONE: { label: "Not allowed", tone: "danger" },
};

export const PermissionBadge = ({ permission }) => {
  const p = PERMISSIONS[permission] ?? PERMISSIONS.NONE;
  return <span className={`badge badge-${p.tone}`}>{p.label}</span>;
};

const EVENT_TEXT = {
  failed: (e) => `✕ ${e.provider} attempt ${e.attempt} failed${e.status ? ` (${e.status})` : ""}: ${e.message}`,
  retry: (e) => `↻ retrying ${e.provider} (attempt ${e.attempt}) after ${(e.delayMs / 1000).toFixed(1)} s`,
  fallback: (e) => `⇄ ${e.message}`,
  succeeded: (e) => `✓ ${e.provider} succeeded${e.attempt > 1 ? ` on attempt ${e.attempt}` : ""}${e.fallback ? " (fallback)" : ""}`,
};

export const GuardrailsPanel = ({ guardrails }) => {
  if (!guardrails) return null;
  const warnings = [...(guardrails.inputWarnings ?? []), ...(guardrails.outputWarnings ?? [])];
  const r = guardrails.reliability ?? { events: [] };
  const troubled = r.failedAttempts > 0 || r.fallbackUsed;

  return (
    <div className={`guardrails${warnings.length || troubled ? " guardrails-alert" : ""}`}>
      <div className="guardrails-summary">
        <strong>🛡 Guardrails</strong>
        <span>✓ input checked</span>
        <span>✓ output checked</span>
        <span>{r.aiCalls ?? 0} AI calls</span>
        <span className={r.retries ? "warn" : ""}>{r.retries ? `↻ ${r.retries} retries` : "no retries"}</span>
        {r.fallbackUsed && <span className="warn">⇄ fallback used</span>}
        {r.providersUsed?.length > 0 && <span className="muted">answered by {r.providersUsed.join(" + ")}</span>}
      </div>
      {warnings.length > 0 && (
        <ul className="guardrails-warnings">
          {warnings.map((w) => (
            <li key={w}>⚠ {w}</li>
          ))}
        </ul>
      )}
      {r.events?.length > 0 && (
        <details open={troubled}>
          <summary>AI call attempts ({r.events.length} events)</summary>
          <ol className="guardrails-events">
            {r.events.map((e, i) => (
              <li key={i} className={`event-${e.type}`}>
                <span className="muted">{e.step}:</span> {EVENT_TEXT[e.type]?.(e) ?? e.type}
              </li>
            ))}
          </ol>
        </details>
      )}
    </div>
  );
};
