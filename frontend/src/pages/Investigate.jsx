import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../api.js";
import { Card, ErrorBox, Field, Loading, PageHeader, StatusBadge } from "../components/ui.jsx";
import { formatDateTime, formatMoney, humanize } from "../format.js";
import { KnowledgeSources, KnowledgeSourcesFooter } from "../components/KnowledgeSources.jsx";
import { GuardrailsPanel, PermissionBadge } from "../components/Guardrails.jsx";

const EXAMPLES = [
  "Why did transaction TXN1002 fail?",
  "Why is transaction TXN1003 still pending?",
  "Did TXN1004 fail because of the customer or the gateway?",
  "Has customer CUS001 had repeated payment problems?",
  "Is PhonePe causing problems for TXN1002?",
  "TXN1003 is still pending. How long should we wait according to our procedure?",
  "TXN1006 was charged but the order was cancelled. Please refund the customer.",
];

const MODES = {
  investigate: {
    label: "Full investigation",
    hint: "The AI agent looks up whatever it needs and returns a structured report.",
    call: api.investigatePayment,
  },
  ask: {
    label: "Quick answer",
    hint: "The AI uses the same tools but answers in a short paragraph.",
    call: api.ask,
  },
};

const TOOL_LABELS = {
  get_transaction_details: "Looked up transaction",
  get_customer_details: "Looked up customer",
  check_gateway_status: "Checked gateway",
  get_transaction_history: "Read status history",
  get_customer_payment_history: "Read customer's payment history",
  prepare_refund_request: "Prepared refund request",
  create_investigation_ticket: "Opened ticket",
  search_payment_knowledge: "Searched knowledge base",
};

// Refund status for this question: paused for approval, or the decision outcome.
const RefundStatus = ({ data }) => {
  const refund = data.refund;
  if (!refund) return null;
  if (data.status === "AWAITING_APPROVAL") {
    return (
      <div className="callout callout-warning">
        <h3>⏸ Human approval required</h3>
        <p>
          Refund request <span className="mono">{refund.id}</span> for {formatMoney(refund.amount, refund.currency)} is
          waiting on the <Link to="/refunds">Refund approvals</Link> page. The AI cannot refund anything itself; the
          investigation continues once an employee approves or rejects it.
        </p>
        {data.humanApproval && (
          <p className="muted" style={{ marginTop: 6 }}>
            🔒 Who can approve: {data.humanApproval.whoCanApprove}.
          </p>
        )}
      </div>
    );
  }
  return (
    <div className={`callout ${refund.status === "EXECUTED" ? "callout-success" : "callout-warning"}`}>
      <h3>
        Refund <span className="mono">{refund.id}</span> · <StatusBadge status={refund.status} />
      </h3>
      <p>
        {refund.status === "EXECUTED" && `Approved by ${refund.decidedBy}; mock refund ${refund.refundReference}.`}
        {refund.status === "REJECTED" && `Rejected by ${refund.decidedBy}${refund.decisionNote ? `: ${refund.decisionNote}` : "."}`}
        {refund.status === "FAILED" && `Approved, but failed: ${refund.failureReason}`}
      </p>
    </div>
  );
};

// Was the status confirmed by the gateway (the trusted source)?
const StatusVerification = ({ verification: v }) => {
  if (!v) return null;
  return v.consistent ? (
    <div className="muted">✓ Verified with the gateway ({v.responseCode})</div>
  ) : (
    <div className="error">
      ⚠ Gateway says {v.gatewayStatus}: our record is not trusted
    </div>
  );
};

const ToolSteps = ({ calls }) =>
  calls.length === 0 ? (
    <p className="empty">The AI answered without using any tools.</p>
  ) : (
    <ol className="tool-steps">
      {calls.map((call, i) => (
        <li key={i} className={call.blocked ? "tool-blocked" : ""}>
          <span className="round">R{call.round}</span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <strong>{TOOL_LABELS[call.name] ?? call.name}</strong>{" "}
            <span className="muted mono">{Object.values(call.input ?? {}).join(", ")}</span>
            {!call.ok && (
              <div className="error">
                {call.blocked && "🛡 Blocked by a guardrail: "}
                {call.error}
              </div>
            )}
          </div>
          {call.permission && <PermissionBadge permission={call.permission} />}
          <span className={`badge ${call.ok ? "badge-success" : "badge-danger"}`}>{call.ok ? "Done" : call.blocked ? "Blocked" : "Refused"}</span>
        </li>
      ))}
    </ol>
  );

// The LangGraph nodes this question went through, e.g. analyzeQuestion → callAI → executeTools → callAI → …
const WorkflowPath = ({ path }) => (
  <div className="chips" aria-label="Workflow steps">
    {path.map((node, i) => (
      <span key={i} className="muted mono">
        {i > 0 && "→ "}
        {node}
      </span>
    ))}
  </div>
);

const InvestigationResult = ({ result }) => {
  const { data, meta } = result;
  const t = data.transactionDetails;

  return (
    <div className="stack">
      <h2 style={{ margin: 0, fontSize: 16 }}>
        Q{meta.turn + (data.status === "AWAITING_APPROVAL" ? 1 : 0)}: {data.question}
      </h2>
      <Card title="Investigation summary" className="ai-result">
        <div className="stack">
          <p style={{ margin: 0, fontSize: 16 }}>{data.summary}</p>
          <RefundStatus data={data} />
          <div className="grid grid-2">
            <div className="callout callout-warning">
              <h3>Possible reason</h3>
              <p>{data.possibleReason}</p>
            </div>
            <div className="callout callout-success">
              <h3>Recommended action</h3>
              <p>{data.recommendedAction}</p>
            </div>
          </div>
          <GuardrailsPanel guardrails={data.guardrails} />
          <span className="ai-meta">
            {meta.provider} · {meta.model} · {meta.aiCalls} AI calls · {data.toolsExecuted.length} tool calls
            {meta.usage && ` · ${meta.usage.inputTokens} in / ${meta.usage.outputTokens} out tokens`}
          </span>
        </div>
      </Card>

      <div className="grid grid-2">
        <Card title="Findings">
          {data.findings.length ? (
            <ul className="findings">
              {data.findings.map((f, i) => (
                <li key={i}>{f}</li>
              ))}
            </ul>
          ) : (
            <p className="empty">No separate findings were returned.</p>
          )}
        </Card>

        <Card title="Transaction details" actions={t && <Link to={`/transactions/${t.id}`}>Open</Link>}>
          {t ? (
            <dl className="fields">
              <Field label="Transaction">
                <span className="mono">{t.id}</span>
              </Field>
              <Field label="Status">
                <StatusBadge status={t.status} />
                <StatusVerification verification={data.statusVerification} />
              </Field>
              <Field label="Amount">{formatMoney(t.amount, t.currency)}</Field>
              <Field label="Gateway">{t.gateway?.name ?? t.gateway?.id}</Field>
              <Field label="Failure reason">{t.failureReason ? humanize(t.failureReason) : null}</Field>
              <Field label="Created">{formatDateTime(t.createdAt)}</Field>
            </dl>
          ) : (
            <p className="empty">This question wasn't about a single transaction.</p>
          )}
        </Card>
      </div>

      {data.knowledgeSources?.length > 0 && (
        <Card title="Knowledge sources" actions={<KnowledgeSourcesFooter />}>
          <KnowledgeSources sources={data.knowledgeSources} />
        </Card>
      )}

      <Card title="Tools executed" actions={<span className="muted">limit {meta.maxAiCalls} AI calls</span>}>
        <div className="stack">
          <ToolSteps calls={data.toolsExecuted} />
          <WorkflowPath path={meta.path} />
        </div>
      </Card>
    </div>
  );
};

const AskResult = ({ result }) => (
  <div className="stack">
    <Card title="Answer" className="ai-result">
      <div className="stack">
        <p className="answer">{result.data.answer}</p>
        <GuardrailsPanel guardrails={result.data.guardrails} />
        <span className="ai-meta">
          {result.provider} · {result.model} · {result.data.rounds} rounds
          {result.usage && ` · ${result.usage.inputTokens} in / ${result.usage.outputTokens} out tokens`}
        </span>
      </div>
    </Card>
    {result.data.knowledgeSources?.length > 0 && (
      <Card title="Knowledge sources" actions={<KnowledgeSourcesFooter />}>
        <KnowledgeSources sources={result.data.knowledgeSources} />
      </Card>
    )}
    <Card title="Tools executed">
      <ToolSteps calls={result.data.toolCalls} />
    </Card>
  </div>
);

export default function Investigate() {
  const [params] = useSearchParams();
  const [question, setQuestion] = useState(params.get("q") ?? "");
  const [mode, setMode] = useState("investigate");
  const [state, setState] = useState({ loading: false, error: null, result: null, mode: null });
  // Investigation conversation: every answer so far, newest last. The last
  // answer's meta.threadId is sent with the next question as a follow-up.
  const [conversation, setConversation] = useState([]);
  const threadId = conversation.at(-1)?.meta.threadId;
  const isFollowUp = mode === "investigate" && conversation.length > 0;

  const submit = async (event) => {
    event.preventDefault();
    const text = question.trim();
    if (!text) return;
    setState({ loading: true, error: null, result: null, mode });
    try {
      if (mode === "investigate") {
        const result = await api.investigatePayment(text, threadId);
        setConversation((turns) => [...turns, result]);
        setQuestion("");
        setState({ loading: false, error: null, result: null, mode });
      } else {
        setState({ loading: false, error: null, result: await MODES[mode].call(text), mode });
      }
    } catch (error) {
      setState({ loading: false, error, result: null, mode });
    }
  };

  const newInvestigation = () => {
    setConversation([]);
    setState({ loading: false, error: null, result: null, mode });
  };

  return (
    <div className="stack">
      <PageHeader
        title="AI Investigator"
        subtitle="Ask about any payment or customer. The AI requests read-only lookups, the backend runs them, and the AI explains what it found."
      />

      <Card>
        <form className="stack" onSubmit={submit}>
          <div className="segmented" role="tablist" aria-label="Answer style">
            {Object.entries(MODES).map(([key, m]) => (
              <button key={key} type="button" role="tab" aria-selected={mode === key} className={mode === key ? "active" : ""} onClick={() => setMode(key)}>
                {m.label}
              </button>
            ))}
          </div>
          <p className="muted" style={{ margin: 0 }}>
            {MODES[mode].hint}
          </p>
          <textarea
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={isFollowUp ? "Ask a follow-up, e.g. What should we tell the customer?" : "For example: Why did transaction TXN1002 fail?"}
            maxLength={1000}
            aria-label="Your question"
          />
          <div className="chips">
            {EXAMPLES.map((example) => (
              <button type="button" key={example} className="chip" onClick={() => setQuestion(example)}>
                {example}
              </button>
            ))}
          </div>
          <div className="page-actions">
            <button className="btn btn-primary" type="submit" disabled={state.loading || !question.trim()}>
              {state.loading ? "Working…" : isFollowUp ? "✦ Ask follow-up" : mode === "investigate" ? "✦ Investigate" : "✦ Ask"}
            </button>
            {isFollowUp && (
              <button className="btn" type="button" onClick={newInvestigation} disabled={state.loading}>
                New investigation
              </button>
            )}
            <span className="muted">
              Uses the AI provider set in <strong>backend/.env</strong>
            </span>
          </div>
        </form>
      </Card>

      {state.loading && <Loading label="The AI is gathering facts. This can take a little while…" />}
      <ErrorBox error={state.error} />
      {mode === "investigate" &&
        conversation.map((result, i) => <InvestigationResult key={i} result={result} />).reverse()}
      {state.result && state.mode === "ask" && <AskResult result={state.result} />}
    </div>
  );
}
