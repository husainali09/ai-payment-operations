import { useNavigate } from "react-router-dom";
import { StatusBadge, EmptyState } from "./ui.jsx";
import { formatDateTime, formatMoney, humanize } from "../format.js";

// Shared transactions table. `customers` and `gateways` are optional lookup
// lists used to show names instead of ids.
export const TransactionsTable = ({ transactions, customers = [], gateways = [], hideCustomer = false }) => {
  const navigate = useNavigate();
  const customerName = (id) => customers.find((c) => c.id === id)?.name ?? id;
  const gatewayName = (id) => gateways.find((g) => g.id === id)?.name ?? id;

  if (!transactions.length) return <EmptyState>No transactions match.</EmptyState>;

  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Transaction</th>
            {!hideCustomer && <th>Customer</th>}
            <th>Gateway</th>
            <th className="num">Amount</th>
            <th>Status</th>
            <th>Failure reason</th>
            <th>Created</th>
          </tr>
        </thead>
        <tbody>
          {transactions.map((t) => (
            <tr key={t.id} className="clickable" onClick={() => navigate(`/transactions/${t.id}`)}>
              <td className="mono">{t.id}</td>
              {!hideCustomer && <td>{customerName(t.customerId)}</td>}
              <td>{gatewayName(t.gatewayId)}</td>
              <td className="num">{formatMoney(t.amount, t.currency)}</td>
              <td>
                <StatusBadge status={t.status} />
              </td>
              <td className="muted">{t.failureReason ? humanize(t.failureReason) : "—"}</td>
              <td className="muted">{formatDateTime(t.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
