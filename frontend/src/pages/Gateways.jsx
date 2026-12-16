import { Link } from "react-router-dom";
import { api } from "../api.js";
import { useApi } from "../hooks/useApi.js";
import { Card, ErrorBox, Field, Loading, PageHeader, StatusBadge } from "../components/ui.jsx";
import { formatMoney } from "../format.js";

const loadGateways = async () => {
  const [gateways, transactions] = await Promise.all([api.gateways(), api.transactions()]);
  const health = await Promise.all(gateways.map((g) => api.gatewayHealth(g.id)));
  return { gateways, transactions, health };
};

export default function Gateways() {
  const { data, error, loading, reload } = useApi(loadGateways);

  if (loading) return <Loading />;
  if (error) return <ErrorBox error={error} onRetry={reload} />;

  const { gateways, transactions, health } = data;

  return (
    <div className="stack">
      <PageHeader
        title="Gateways"
        subtitle="Health figures come from the simulated gateway service, not the real Google Pay, PhonePe or Paytm."
        actions={
          <button className="btn" onClick={reload}>
            ↻ Re-check health
          </button>
        }
      />
      <div className="grid grid-3">
        {gateways.map((g) => {
          const h = health.find((x) => x.gateway.id === g.id);
          const own = transactions.filter((t) => t.gatewayId === g.id);
          const failed = own.filter((t) => t.status === "FAILED");
          return (
            <Card
              key={g.id}
              title={g.name}
              actions={h && <StatusBadge status={h.health} />}
            >
              <div className="stack">
                <p className="muted" style={{ margin: 0 }}>
                  {h?.message}
                </p>
                <dl className="fields">
                  <Field label="Code">
                    <span className="mono">{g.code}</span>
                  </Field>
                  <Field label="Type">{g.type}</Field>
                  <Field label="Success rate">{h && `${h.successRate}%`}</Field>
                  <Field label="Avg latency">{h && `${h.avgLatencyMs} ms`}</Field>
                  <Field label="Our payments">
                    {own.length} · {formatMoney(own.reduce((sum, t) => sum + t.amount, 0))}
                  </Field>
                  <Field label="Failed here">
                    {failed.length === 0
                      ? "None"
                      : failed.map((t, i) => (
                          <span key={t.id}>
                            {i > 0 && ", "}
                            <Link className="mono" to={`/transactions/${t.id}`}>
                              {t.id}
                            </Link>
                          </span>
                        ))}
                  </Field>
                </dl>
              </div>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
