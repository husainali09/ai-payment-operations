import { Link, useParams } from "react-router-dom";
import { api } from "../api.js";
import { useApi } from "../hooks/useApi.js";
import { Card, ErrorBox, Field, Loading, PageHeader } from "../components/ui.jsx";
import { TransactionsTable } from "../components/TransactionsTable.jsx";
import { formatMoney } from "../format.js";

const loadCustomer = async (id) => {
  const customer = await api.customer(id);
  const [transactions, gateways] = await Promise.all([api.transactions(), api.gateways()]);
  return { customer, transactions: transactions.filter((t) => t.customerId === id), gateways };
};

export default function CustomerDetail() {
  const { id } = useParams();
  const { data, error, loading, reload } = useApi(() => loadCustomer(id), [id]);

  if (loading) return <Loading />;
  if (error)
    return (
      <>
        <Link className="back-link" to="/customers">
          ← All customers
        </Link>
        <ErrorBox error={error} onRetry={error.status === 404 ? null : reload} />
      </>
    );

  const { customer, transactions, gateways } = data;
  const failed = transactions.filter((t) => t.status === "FAILED").length;
  const question = `Has customer ${customer.id} had repeated payment problems?`;

  return (
    <div className="stack">
      <div>
        <Link className="back-link" to="/customers">
          ← All customers
        </Link>
        <PageHeader
          title={customer.name}
          subtitle={<span className="mono">{customer.id}</span>}
          actions={
            <Link className="btn" to={`/investigate?q=${encodeURIComponent(question)}`}>
              ✦ Ask AI about this customer
            </Link>
          }
        />
      </div>

      <div className="grid grid-2">
        <Card title="Profile">
          <dl className="fields">
            <Field label="Email">{customer.email}</Field>
            <Field label="Phone">{customer.phone}</Field>
          </dl>
        </Card>
        <Card title="Payment summary">
          <dl className="fields">
            <Field label="Payments">{transactions.length}</Field>
            <Field label="Total value">{formatMoney(transactions.reduce((sum, t) => sum + t.amount, 0))}</Field>
            <Field label="Failed">{failed}</Field>
            <Field label="Success rate">
              {transactions.length
                ? `${Math.round((transactions.filter((t) => t.status === "SUCCESS").length / transactions.length) * 100)}%`
                : null}
            </Field>
          </dl>
        </Card>
      </div>

      <Card title="Payment history">
        <TransactionsTable transactions={transactions} gateways={gateways} hideCustomer />
      </Card>
    </div>
  );
}
