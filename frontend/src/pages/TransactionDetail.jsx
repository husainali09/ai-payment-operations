import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api.js";
import { useApi } from "../hooks/useApi.js";
import { Card, ErrorBox, Field, Loading, PageHeader, StatusBadge } from "../components/ui.jsx";
import { formatDateTime, formatMoney, formatTime, humanize } from "../format.js";
import { GuardrailsPanel } from "../components/Guardrails.jsx";

const loadTransaction = async (id) => {
  const transaction = await api.transaction(id);
  const [customer, history, gatewayReport, gateways] = await Promise.all([
    api.transactionCustomer(id).catch(() => null),
    api.transactionHistory(id),
    api.gatewayPaymentStatus(id),
    api.gateways(),
  ]);
  const gateway = gateways.find((g) => g.id === transaction.gatewayId) ?? null;
  const gatewayHealth = gateway ? await api.gatewayHealth(gateway.id) : null;
  return { transaction, customer, history, gatewayReport, gateway, gatewayHealth };
};

// Our PROCESSING maps to the gateway's PENDING, so those two agree.
const statusesAgree = (internal, gateway) => internal === gateway || (internal === "PROCESSING" && gateway === "PENDING");

const AiAnalysis = ({ transactionId }) => {
  const [state, setState] = useState({ loading: false, error: null, result: null });

  const run = async () => {
    setState({ loading: true, error: null, result: null });
    try {
      setState({ loading: false, error: null, result: await api.analyzePayment(transactionId) });
    } catch (error) {
      setState({ loading: false, error, result: null });
    }
  };

  const analysis = state.result?.data;

  return (
    <Card
      title="AI analysis"
      className={analysis ? "ai-result" : ""}
      actions={
        <button className="btn btn-primary btn-small" onClick={run} disabled={state.loading}>
          {state.loading ? "Analyzing…" : analysis ? "Run again" : "✦ Analyze with AI"}
        </button>
      }
    >
      {!analysis && !state.loading && !state.error && (
        <p className="empty">Sends this payment's details to the AI provider set in backend/.env for a structured analysis.</p>
      )}
      {state.loading && <Loading label="The AI is reviewing this payment…" />}
      <ErrorBox error={state.error} />
      {analysis && (
        <div className="stack">
          <div className="callout callout-warning">
            <h3>Issue</h3>
            <p>{analysis.issue}</p>
          </div>
          <div className="callout">
            <h3>Possible reason</h3>
            <p>{analysis.possibleReason}</p>
          </div>
          <div className="callout callout-success">
            <h3>Recommended action</h3>
            <p>{analysis.recommendedAction}</p>
          </div>
          <p style={{ margin: 0 }}>{analysis.explanation}</p>
          <GuardrailsPanel guardrails={state.result.guardrails} />
          <span className="ai-meta">
            {state.result.provider} · {state.result.model}
            {state.result.usage?.inputTokens != null &&
              ` · ${state.result.usage.inputTokens} in / ${state.result.usage.outputTokens} out tokens`}
          </span>
        </div>
      )}
    </Card>
  );
};

export default function TransactionDetail() {
  const { id } = useParams();
  const { data, error, loading, reload } = useApi(() => loadTransaction(id), [id]);

  if (loading) return <Loading />;
  if (error)
    return (
      <>
        <Link className="back-link" to="/transactions">
          ← All transactions
        </Link>
        <ErrorBox error={error} onRetry={error.status === 404 ? null : reload} />
      </>
    );

  const { transaction: t, customer, history, gatewayReport, gateway, gatewayHealth } = data;
  const agree = statusesAgree(t.status, gatewayReport.gatewayStatus);
  const question =
    t.status === "FAILED" ? `Why did transaction ${t.id} fail?` : t.status === "SUCCESS" ? `Summarize transaction ${t.id}.` : `Why is transaction ${t.id} still ${t.status.toLowerCase()}?`;

  return (
    <div className="stack">
      <div>
        <Link className="back-link" to="/transactions">
          ← All transactions
        </Link>
        <PageHeader
          title={
            <>
              <span className="mono" style={{ fontSize: 22 }}>
                {t.id}
              </span>{" "}
              <StatusBadge status={t.status} />
            </>
          }
          subtitle={`${formatMoney(t.amount, t.currency)} via ${gateway?.name ?? t.gatewayId} · ${formatDateTime(t.createdAt)}`}
          actions={
            <Link className="btn" to={`/investigate?q=${encodeURIComponent(question)}`}>
              ✦ Investigate with AI agent
            </Link>
          }
        />
      </div>

      <div className="grid grid-2">
        <Card title="Payment details">
          <dl className="fields">
            <Field label="Amount">{formatMoney(t.amount, t.currency)}</Field>
            <Field label="Payment method">{t.paymentMethod}</Field>
            <Field label="Status">
              <StatusBadge status={t.status} />
            </Field>
            <Field label="Failure reason">{t.failureReason ? humanize(t.failureReason) : null}</Field>
            <Field label="Gateway">{gateway?.name ?? t.gatewayId}</Field>
            <Field label="Gateway reference">{t.gatewayReference && <span className="mono">{t.gatewayReference}</span>}</Field>
            <Field label="Customer">
              {customer ? <Link to={`/customers/${customer.id}`}>{customer.name}</Link> : t.customerId}
            </Field>
            <Field label="Created">{formatDateTime(t.createdAt)}</Field>
          </dl>
        </Card>

        <Card title="Status history">
          <ol className="timeline">
            {history.history.map((step) => (
              <li key={step.status + step.timestamp}>
                <div className="timeline-row">
                  <StatusBadge status={step.status} />
                  <span className="muted mono">{formatTime(step.timestamp)}</span>
                </div>
                <p>
                  {step.note}
                  {step.failureReason && <span className="muted"> · {humanize(step.failureReason)}</span>}
                </p>
              </li>
            ))}
          </ol>
        </Card>

        <Card
          title="Gateway report"
          actions={<span className="badge badge-neutral">Simulated</span>}
        >
          <div className="stack">
            <div className={`callout ${agree ? "callout-success" : "callout-warning"}`}>
              <h3>{agree ? "Statuses match" : "Status mismatch"}</h3>
              <p>
                Our record says <strong>{humanize(t.status)}</strong>, the gateway reports{" "}
                <strong>{humanize(gatewayReport.gatewayStatus)}</strong>.
              </p>
            </div>
            <dl className="fields">
              <Field label="Gateway status">
                <StatusBadge status={gatewayReport.gatewayStatus} />
              </Field>
              <Field label="Response code">
                <span className="mono">{gatewayReport.responseCode}</span>
              </Field>
              <Field label="Message">{gatewayReport.responseMessage}</Field>
              <Field label="Gateway health">
                {gatewayHealth && (
                  <>
                    <StatusBadge status={gatewayHealth.health} />{" "}
                    <span className="muted">
                      {gatewayHealth.successRate}% · {gatewayHealth.avgLatencyMs} ms
                    </span>
                  </>
                )}
              </Field>
            </dl>
          </div>
        </Card>

        <AiAnalysis transactionId={t.id} />
      </div>
    </div>
  );
}
