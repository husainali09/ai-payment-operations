import { NavLink, Outlet } from "react-router-dom";

const NAV = [
  { to: "/", label: "Dashboard", icon: "▦", end: true },
  { to: "/transactions", label: "Transactions", icon: "⇄" },
  { to: "/customers", label: "Customers", icon: "◉" },
  { to: "/gateways", label: "Gateways", icon: "◈" },
  { to: "/investigate", label: "AI Investigator", icon: "✦" },
  { to: "/refunds", label: "Refund approvals", icon: "↺" },
  { to: "/knowledge", label: "Knowledge base", icon: "☰" },
  { to: "/mcp", label: "MCP tools", icon: "⚙" },
  { to: "/evaluation", label: "AI evaluation", icon: "✓" },
  { to: "/monitoring", label: "AI monitoring", icon: "◔" },
];

export const Layout = () => (
  <div className="shell">
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-mark">₹</span>
        <div>
          <strong>PayOps</strong>
          <span className="muted">AI payment operations</span>
        </div>
      </div>
      <nav>
        {NAV.map(({ to, label, icon, end }) => (
          <NavLink key={to} to={to} end={end} className={({ isActive }) => `nav-link${isActive ? " active" : ""}`}>
            <span className="nav-icon" aria-hidden="true">
              {icon}
            </span>
            {label}
          </NavLink>
        ))}
      </nav>
      <p className="sidebar-note muted">Sample data · simulated gateways</p>
    </aside>

    <div className="main">
      <main className="content">
        <Outlet />
      </main>
    </div>
  </div>
);
