import { Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout.jsx";
import { PageHeader } from "./components/ui.jsx";
import Dashboard from "./pages/Dashboard.jsx";
import Transactions from "./pages/Transactions.jsx";
import TransactionDetail from "./pages/TransactionDetail.jsx";
import Customers from "./pages/Customers.jsx";
import CustomerDetail from "./pages/CustomerDetail.jsx";
import Gateways from "./pages/Gateways.jsx";
import Investigate from "./pages/Investigate.jsx";
import Refunds from "./pages/Refunds.jsx";
import McpTools from "./pages/McpTools.jsx";
import Knowledge from "./pages/Knowledge.jsx";
import Evaluation from "./pages/Evaluation.jsx";
import Monitoring from "./pages/Monitoring.jsx";

const NotFound = () => <PageHeader title="Page not found" subtitle="Use the menu to pick a page." />;

export default function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Dashboard />} />
        <Route path="transactions" element={<Transactions />} />
        <Route path="transactions/:id" element={<TransactionDetail />} />
        <Route path="customers" element={<Customers />} />
        <Route path="customers/:id" element={<CustomerDetail />} />
        <Route path="gateways" element={<Gateways />} />
        <Route path="investigate" element={<Investigate />} />
        <Route path="refunds" element={<Refunds />} />
        <Route path="knowledge" element={<Knowledge />} />
        <Route path="mcp" element={<McpTools />} />
        <Route path="evaluation" element={<Evaluation />} />
        <Route path="monitoring" element={<Monitoring />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
