import { humanize } from "../format.js";

const STATUS_TONES = {
  SUCCESS: "success",
  FAILED: "danger",
  PENDING: "warning",
  PROCESSING: "info",
  CREATED: "neutral",
  INITIATED: "neutral",
  UP: "success",
  DEGRADED: "warning",
  DOWN: "danger",
  ACTIVE: "success",
  // refunds
  PENDING_APPROVAL: "warning",
  AWAITING_APPROVAL: "warning",
  APPROVED: "info",
  EXECUTED: "success",
  REJECTED: "danger",
  REQUESTED: "neutral",
  // knowledge base documents
  READY: "success",
  // evaluation runs
  RUNNING: "info",
  QUEUED: "neutral",
  COMPLETED: "success",
  // tickets
  OPEN: "info",
  HIGH: "danger",
  MEDIUM: "warning",
  LOW: "neutral",
};

export const StatusBadge = ({ status }) => (
  <span className={`badge badge-${STATUS_TONES[status] ?? "neutral"}`}>{humanize(status)}</span>
);

export const Card = ({ title, actions, children, className = "" }) => (
  <section className={`card ${className}`}>
    {(title || actions) && (
      <header className="card-header">
        {title && <h2>{title}</h2>}
        {actions && <div className="card-actions">{actions}</div>}
      </header>
    )}
    {children}
  </section>
);

export const PageHeader = ({ title, subtitle, actions }) => (
  <div className="page-header">
    <div>
      <h1>{title}</h1>
      {subtitle && <p className="muted">{subtitle}</p>}
    </div>
    {actions && <div className="page-actions">{actions}</div>}
  </div>
);

export const Loading = ({ label = "Loading…" }) => (
  <div className="loading" role="status">
    <span className="spinner" aria-hidden="true" />
    {label}
  </div>
);

// Titles and hints for the backend's error codes (AI guardrails and others).
const ERROR_CODES = {
  PROMPT_INJECTION: { title: "🛡 Blocked by AI guardrails", hint: "Rephrase it as a question about a payment, customer or procedure." },
  VALIDATION_ERROR: { title: "Invalid input" },
  RATE_LIMITED: { title: "⏱ Too many requests" },
  FORBIDDEN: { title: "🔒 Not allowed", hint: "Your role doesn't allow this action." },
  AI_UNAVAILABLE: { title: "AI unavailable", hint: "Every retry and the fallback provider failed. Wait a minute and try again." },
  EVAL_RUNNING: { title: "Evaluation already running", hint: "Wait for it to finish; its results appear below." },
  ALREADY_RUNNING: { title: "Already running", hint: "Wait for the current answer to finish." },
  AWAITING_APPROVAL: { title: "⏸ Waiting for human approval", hint: "Approve or reject the refund on the Refund approvals page first." },
  STATUS_NOT_VERIFIED: { title: "Payment status not verified by the gateway" },
};

export const ErrorBox = ({ error, onRetry }) => {
  if (!error) return null;
  const known = ERROR_CODES[error.code];
  const hint =
    error.code === "RATE_LIMITED" && error.retryAfterSeconds
      ? `You can try again in about ${error.retryAfterSeconds} seconds.`
      : known?.hint ??
        (error.status === 503
          ? "Add the provider's API key to backend/.env and restart the backend."
          : error.status === 0
            ? "Start the backend with npm run dev inside the backend folder."
            : null);
  return (
    <div className="error-box" role="alert">
      {known && <div className="error-code">{known.title}</div>}
      <strong>{error.message}</strong>
      {hint && <p>{hint}</p>}
      {onRetry && (
        <button className="btn btn-small" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
};

export const Field = ({ label, children }) => (
  <div className="field">
    <dt>{label}</dt>
    <dd>{children ?? "—"}</dd>
  </div>
);

export const EmptyState = ({ children }) => <p className="empty">{children}</p>;
