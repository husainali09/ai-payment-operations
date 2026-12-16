import { Link } from "react-router-dom";
import { api } from "../api.js";
import { useApi } from "../hooks/useApi.js";
import { Card, ErrorBox, Loading, PageHeader, StatusBadge } from "../components/ui.jsx";
import { TransactionsTable } from "../components/TransactionsTable.jsx";
import { formatMoney, humanize } from "../format.js";

const loadDashboard = async () => {
  const [summary, transactions, customers, gateways] = await Promise.all([
    api.dashboardSummary(),
    api.transactions(),
    api.customers(),
    api.gateways(),
  ]);
  const health = await Promise.all(gateways.map((g) => api.gatewayHealth(g.id)));
  return { summary, transactions, customers, gateways, health };
};

const Stat = ({ label, value, total, tone }) => (
  <Card>
    <div className="stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      {total !== undefined && (
        <div className="stat-bar" aria-hidden="true">
          <span style={{ width: `${total ? (value / total) * 100 : 0}%`, background: `var(--${tone})` }} />
        </div>
      )}
    </div>
  </Card>
);

export default function Dashboard() {
  const { data, error, loading, reload } = useApi(loadDashboard);

  if (loading) return <Loading />;
  if (error) return <ErrorBox error={error} onRetry={reload} />;

  const { summary, transactions, customers, gateways, health } = data;
  const total = summary.totalTransactions;
  const volume = transactions.reduce((sum, t) => sum + t.amount, 0);
  const attention = transactions.filter((t) => t.status !== "SUCCESS");
  const recent = [...transactions].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5);

  return (
    <div className="stack">
      <PageHeader
        title="Dashboard"
        subtitle={`${total} transactions worth ${formatMoney(volume)} across ${gateways.length} gateways`}
        actions={
          <Link className="btn btn-primary" to="/investigate">
            ✦ Ask the AI
          </Link>
        }
      />

      <div className="grid grid-4">
        <Stat label="Total transactions" value={total} />
        <Stat label="Successful" value={summary.successful} total={total} tone="success" />
        <Stat label="Failed" value={summary.failed} total={total} tone="danger" />
        <Stat label="Pending or processing" value={summary.pending} total={total} tone="warning" />
      </div>

      <div className="grid grid-2">
        <Card title="Needs attention" actions={<span className="muted">{attention.length} payments</span>}>
          {attention.length === 0 ? (
            <p className="empty">Every payment succeeded.</p>
          ) : (
            <ul className="tool-steps">
              {attention.map((t) => (
                <li key={t.id}>
                  <StatusBadge status={t.status} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <Link className="mono" to={`/transactions/${t.id}`}>
                      {t.id}
                    </Link>{" "}
                    · {formatMoney(t.amount, t.currency)}
                    <div className="muted">{t.failureReason ? humanize(t.failureReason) : "Waiting for confirmation"}</div>
                  </div>
                  <Link
                    className="btn btn-small"
                    to={`/investigate?q=${encodeURIComponent(
                      t.status === "FAILED" ? `Why did transaction ${t.id} fail?` : `Why is transaction ${t.id} still ${t.status.toLowerCase()}?`,
                    )}`}
                  >
                    Investigate
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Gateway health" actions={<Link to="/gateways">View all</Link>}>
          <ul className="tool-steps">
            {health.map((h) => (
              <li key={h.gateway.id}>
                <div style={{ flex: 1 }}>
                  <strong>{h.gateway.name}</strong>
                  <div className="muted">{h.message}</div>
                </div>
                <div style={{ textAlign: "right" }}>
                  <StatusBadge status={h.health} />
                  <div className="muted">
                    {h.successRate}% · {h.avgLatencyMs} ms
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <Card title="Recent transactions" actions={<Link to="/transactions">View all</Link>}>
        <TransactionsTable transactions={recent} customers={customers} gateways={gateways} />
      </Card>
    </div>
  );
}
