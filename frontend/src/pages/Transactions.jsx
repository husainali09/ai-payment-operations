import { useState } from "react";
import { api } from "../api.js";
import { useApi } from "../hooks/useApi.js";
import { Card, ErrorBox, Loading, PageHeader } from "../components/ui.jsx";
import { TransactionsTable } from "../components/TransactionsTable.jsx";
import { humanize } from "../format.js";

const STATUSES = ["ALL", "SUCCESS", "FAILED", "PENDING", "PROCESSING"];

const loadTransactions = async () => {
  const [transactions, customers, gateways] = await Promise.all([api.transactions(), api.customers(), api.gateways()]);
  return { transactions, customers, gateways };
};

export default function Transactions() {
  const { data, error, loading, reload } = useApi(loadTransactions);
  const [status, setStatus] = useState("ALL");
  const [search, setSearch] = useState("");

  if (loading) return <Loading />;
  if (error) return <ErrorBox error={error} onRetry={reload} />;

  const { transactions, customers, gateways } = data;
  const term = search.trim().toLowerCase();
  const filtered = transactions.filter((t) => {
    if (status !== "ALL" && t.status !== status) return false;
    if (!term) return true;
    const customer = customers.find((c) => c.id === t.customerId)?.name ?? "";
    return [t.id, t.customerId, customer, t.gatewayReference ?? ""].some((v) => v.toLowerCase().includes(term));
  });

  const countFor = (s) => (s === "ALL" ? transactions.length : transactions.filter((t) => t.status === s).length);

  return (
    <div className="stack">
      <PageHeader title="Transactions" subtitle="Click a transaction to see its history, gateway report and AI analysis." />
      <Card
        title={`${filtered.length} of ${transactions.length}`}
        actions={
          <>
            <input
              type="search"
              placeholder="Search id, customer, reference"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search transactions"
            />
          </>
        }
      >
        <div className="chips" style={{ marginBottom: 14 }}>
          {STATUSES.map((s) => (
            <button key={s} className={`chip${status === s ? " active" : ""}`} onClick={() => setStatus(s)}>
              {s === "ALL" ? "All" : humanize(s)} ({countFor(s)})
            </button>
          ))}
        </div>
        <TransactionsTable transactions={filtered} customers={customers} gateways={gateways} />
      </Card>
    </div>
  );
}
