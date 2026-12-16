import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api.js";
import { useApi } from "../hooks/useApi.js";
import { Card, EmptyState, ErrorBox, Field, Loading, PageHeader, StatusBadge } from "../components/ui.jsx";
import { formatDateTime, formatMoney, humanize } from "../format.js";

// Refund Approval Dashboard: the "human" in human-in-the-loop.
// The AI only prepares refund requests. An employee approves or rejects each
// one here; the backend records the decision, resumes the paused LangGraph
// workflow, and (if approved) executes a MOCK refund. No real money moves.

const APPROVER_KEY = "payops.approverId";
const ROLE_LABELS = { OPS_MANAGER: "Ops manager", OPS_AGENT: "Ops agent", VIEWER: "Viewer" };

const loadRefunds = async () => {
  const [pending, history] = await Promise.all([api.pendingRefunds(), api.refundHistory()]);
  return { pending, history };
};

const EventTrail = ({ events }) => (
  <span className="event-trail">
    {events.map((e, i) => (
      <span key={i} title={`${formatDateTime(e.at)}${e.note ? ` · ${e.note}` : ""}`}>
        {i > 0 && " → "}
        {humanize(e.event)} <span className="muted">({e.actor})</span>
      </span>
    ))}
  </span>
);

// One pending request with its details, the AI's reasoning and the decision form.
const PendingRefund = ({ refund, approver, agentLimit, busy, onDecide }) => {
  const [note, setNote] = useState("");
  const [formError, setFormError] = useState(null);
  const t = refund.transaction;
  const c = refund.customer;

  const decide = (decision) => {
    if (!approver) return setFormError("Choose who you are above before deciding.");
    if (decision === "reject" && !note.trim()) return setFormError("Give a reason for rejecting.");
    setFormError(null);
    onDecide(refund, decision, note.trim());
  };

  return (
    <Card
      title={
        <>
          <span className="mono">{refund.id}</span> · {formatMoney(refund.amount, refund.currency)}
        </>
      }
      actions={
        <>
          <span className="muted">requested {formatDateTime(refund.requestedAt)}</span>
          <StatusBadge status={refund.status} />
        </>
      }
    >
      <div className="stack">
        <div className="grid grid-2">
          <dl className="fields">
            <Field label="Transaction">
              <Link to={`/transactions/${refund.transactionId}`} className="mono">
                {refund.transactionId}
              </Link>
            </Field>
            <Field label="Payment">{t && `${formatMoney(t.amount, t.currency)} · ${t.paymentMethod}`}</Field>
            <Field label="Payment status">{t && <StatusBadge status={t.status} />}</Field>
            <Field label="Gateway">{t && `${t.gateway} · ${t.gatewayReference ?? "no reference"}`}</Field>
            <Field label="Paid at">{t && formatDateTime(t.createdAt)}</Field>
          </dl>
          <dl className="fields">
            <Field label="Customer">{c && <Link to={`/customers/${c.id}`}>{c.name}</Link>}</Field>
            <Field label="Customer id">
              <span className="mono">{c?.id}</span>
            </Field>
            <Field label="Email">{c?.email}</Field>
            <Field label="Phone">{c?.phone}</Field>
            <Field label="Refund amount">
              <strong>{formatMoney(refund.amount, refund.currency)}</strong>
            </Field>
          </dl>
        </div>

        <div className="callout callout-warning">
          <h3>✦ AI recommendation</h3>
          <p>{refund.reason}</p>
          {refund.question && <p className="muted">Asked: “{refund.question}”</p>}
        </div>

        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Note (optional for approval, required to reject)"
          maxLength={1000}
          aria-label={`Decision note for ${refund.id}`}
          rows={2}
        />
        {agentLimit != null && refund.amount > agentLimit && (
          <p className="muted">🔒 Above ₹{agentLimit.toLocaleString("en-IN")}: only an ops manager can approve this refund.</p>
        )}
        {formError && <p className="error">{formError}</p>}
        <div className="page-actions">
          <button className="btn btn-primary" disabled={busy} onClick={() => decide("approve")}>
            {busy === "approve" ? "Approving…" : "✓ Approve refund"}
          </button>
          <button className="btn btn-danger" disabled={busy} onClick={() => decide("reject")}>
            {busy === "reject" ? "Rejecting…" : "✕ Reject"}
          </button>
          <span className="muted">Mock refund only. No real money moves.</span>
        </div>
      </div>
    </Card>
  );
};

// Outcome of a decision made on this page: execution status + the AI's final report.
const DecisionResult = ({ result }) => {
  const { refund, investigation } = result.data;
  const executed = refund.status === "EXECUTED";
  return (
    <div className={`callout ${executed ? "callout-success" : "callout-warning"}`}>
      <h3>
        <span className="mono">{refund.id}</span> · <StatusBadge status={refund.status} />
      </h3>
      <p>
        {executed && (
          <>
            Mock refund of <strong>{formatMoney(refund.amount, refund.currency)}</strong> executed · reference{" "}
            <span className="mono">{refund.refundReference}</span>.{" "}
          </>
        )}
        {refund.status === "REJECTED" && <>Rejected by {refund.decidedBy}. Nothing was refunded. </>}
        {refund.status === "FAILED" && <>Approved, but the refund failed: {refund.failureReason}. </>}
      </p>
      {investigation && (
        <p>
          <strong>AI follow-up:</strong> {investigation.summary} {investigation.recommendedAction}
        </p>
      )}
      {result.warning && <p className="muted">{result.warning}</p>}
    </div>
  );
};

const HistoryTable = ({ history }) =>
  history.length === 0 ? (
    <EmptyState>No decisions yet.</EmptyState>
  ) : (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Request</th>
            <th>Transaction</th>
            <th>Customer</th>
            <th className="num">Amount</th>
            <th>Status</th>
            <th>Decided by</th>
            <th>Note</th>
            <th>Refund reference</th>
            <th>Audit trail</th>
          </tr>
        </thead>
        <tbody>
          {history.map((r) => (
            <tr key={r.id}>
              <td className="mono">{r.id}</td>
              <td>
                <Link to={`/transactions/${r.transactionId}`} className="mono">
                  {r.transactionId}
                </Link>
              </td>
              <td>{r.customer?.name ?? r.customer?.id}</td>
              <td className="num">{formatMoney(r.amount, r.currency)}</td>
              <td>
                <StatusBadge status={r.status} />
              </td>
              <td>
                {r.decidedBy}
                <div className="muted">{formatDateTime(r.decidedAt)}</div>
              </td>
              <td>{r.decisionNote ?? <span className="muted">—</span>}</td>
              <td className="mono">
                {r.refundReference ?? <span className="muted">—</span>}
                {r.executedAt && <div className="muted">{formatDateTime(r.executedAt)}</div>}
                {r.failureReason && <div className="error">{r.failureReason}</div>}
              </td>
              <td>
                <EventTrail events={r.events} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

export default function Refunds() {
  const { data, error, loading, reload } = useApi(loadRefunds);
  const staff = useApi(() => api.employees());
  const [approverId, setApproverId] = useState(() => localStorage.getItem(APPROVER_KEY) ?? "");
  const approver = staff.data?.employees.find((e) => e.id === approverId) ?? null;
  const [busy, setBusy] = useState({}); // refundId -> "approve" | "reject"
  const [results, setResults] = useState([]); // decisions made on this page, newest first
  const [decisionError, setDecisionError] = useState(null);

  const changeApprover = (value) => {
    setApproverId(value);
    localStorage.setItem(APPROVER_KEY, value);
  };

  const onDecide = async (refund, decision, note) => {
    setBusy((b) => ({ ...b, [refund.id]: decision }));
    setDecisionError(null);
    try {
      // The backend checks this employee's role may take the decision (403 if not).
      const result =
        decision === "approve"
          ? await api.approveRefund(refund.id, approverId, note || undefined)
          : await api.rejectRefund(refund.id, approverId, note);
      setResults((r) => [result, ...r]);
    } catch (err) {
      setDecisionError(err);
    } finally {
      setBusy((b) => ({ ...b, [refund.id]: undefined }));
      reload();
    }
  };

  return (
    <div className="stack">
      <PageHeader
        title="Refund approvals"
        subtitle="The AI can only prepare refund requests. Each one waits here until an employee approves or rejects it. Refunds are simulated: no real money moves."
        actions={
          <button className="btn" onClick={reload} disabled={loading}>
            ↻ Refresh
          </button>
        }
      />

      <Card title="Who is deciding?" actions={<span className="muted">Simulated sign-in: this project has no login</span>}>
        <div className="grid grid-2">
          <label className="approver">
            <span>Employee (recorded with every decision)</span>
            <select value={approverId} onChange={(e) => changeApprover(e.target.value)}>
              <option value="">Choose…</option>
              {staff.data?.employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name} · {ROLE_LABELS[e.role]}
                </option>
              ))}
            </select>
          </label>
          <div>
            <h3 className="section-title">Approval permissions</h3>
            <ul className="findings">
              {staff.data?.rules.map((rule) => (
                <li key={rule}>{rule}</li>
              ))}
            </ul>
          </div>
        </div>
      </Card>

      <ErrorBox error={decisionError} />
      {results.length > 0 && (
        <Card title="Your decisions">
          <div className="stack">
            {results.map((result) => (
              <DecisionResult key={result.data.refund.id} result={result} />
            ))}
          </div>
        </Card>
      )}

      {loading && !data && <Loading />}
      <ErrorBox error={error} onRetry={reload} />

      {data && (
        <>
          <h2 className="section-title">
            Waiting for approval <span className="muted">({data.pending.length})</span>
          </h2>
          {data.pending.length === 0 ? (
            <Card>
              <EmptyState>
                Nothing to approve. Ask the <Link to="/investigate">AI Investigator</Link> something like “TXN1006 was
                charged but the order was cancelled. Please refund the customer.”
              </EmptyState>
            </Card>
          ) : (
            data.pending.map((refund) => (
              <PendingRefund
                key={refund.id}
                refund={refund}
                approver={approver}
                agentLimit={staff.data?.agentApprovalLimit}
                busy={busy[refund.id]}
                onDecide={onDecide}
              />
            ))
          )}

          <Card title={`Approval history (${data.history.length})`}>
            <HistoryTable history={data.history} />
          </Card>
        </>
      )}
    </div>
  );
}
