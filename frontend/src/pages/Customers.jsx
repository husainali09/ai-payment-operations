import { useNavigate } from "react-router-dom";
import { api } from "../api.js";
import { useApi } from "../hooks/useApi.js";
import { Card, ErrorBox, Loading, PageHeader, StatusBadge } from "../components/ui.jsx";
import { formatMoney } from "../format.js";

const loadCustomers = async () => {
  const [customers, transactions] = await Promise.all([api.customers(), api.transactions()]);
  return { customers, transactions };
};

export default function Customers() {
  const navigate = useNavigate();
  const { data, error, loading, reload } = useApi(loadCustomers);

  if (loading) return <Loading />;
  if (error) return <ErrorBox error={error} onRetry={reload} />;

  const { customers, transactions } = data;

  return (
    <div className="stack">
      <PageHeader title="Customers" subtitle="Each customer's payments and how they went." />
      <Card>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Customer</th>
                <th>Email</th>
                <th>Phone</th>
                <th className="num">Payments</th>
                <th className="num">Total value</th>
                <th>Outcomes</th>
              </tr>
            </thead>
            <tbody>
              {customers.map((c) => {
                const own = transactions.filter((t) => t.customerId === c.id);
                const statuses = [...new Set(own.map((t) => t.status))];
                return (
                  <tr key={c.id} className="clickable" onClick={() => navigate(`/customers/${c.id}`)}>
                    <td>
                      <strong>{c.name}</strong>
                      <div className="muted mono">{c.id}</div>
                    </td>
                    <td>{c.email}</td>
                    <td>{c.phone}</td>
                    <td className="num">{own.length}</td>
                    <td className="num">{formatMoney(own.reduce((sum, t) => sum + t.amount, 0))}</td>
                    <td>
                      <div className="chips">
                        {statuses.map((s) => (
                          <StatusBadge key={s} status={s} />
                        ))}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
