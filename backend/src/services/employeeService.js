// Who may decide refunds. A sensitive operation needs both a human (the AI
// can never decide) and the right role for that human.

import employees from "../data/employees.js";
import { httpError } from "./aiService.js";

// Refunds above this amount need an OPS_MANAGER.
export const AGENT_APPROVAL_LIMIT = 5000;

export const APPROVAL_RULES = [
  "Viewers can't approve or reject refunds.",
  `Ops agents can approve refunds up to ₹${AGENT_APPROVAL_LIMIT.toLocaleString("en-IN")} and reject any refund.`,
  "Ops managers can approve and reject any refund.",
  "The AI can't approve, reject or execute refunds at all.",
];

export const listEmployees = () => employees;

// Returns the employee, or throws 403 if they may not take this decision.
// decision: "approve" | "reject"; refund: the refund request being decided.
export const authorizeRefundDecision = (employeeId, decision, refund) => {
  const employee = employees.find((e) => e.id === employeeId);
  if (!employee) throw httpError(`Unknown employee '${employeeId}'. Choose who you are on the Refund approvals page.`, 403, "FORBIDDEN");
  if (employee.role === "VIEWER") {
    throw httpError(`${employee.name} is a viewer and can't ${decision} refunds.`, 403, "FORBIDDEN");
  }
  if (decision === "approve" && employee.role === "OPS_AGENT" && refund.amount > AGENT_APPROVAL_LIMIT) {
    throw httpError(
      `${employee.name} (ops agent) can approve refunds up to ₹${AGENT_APPROVAL_LIMIT.toLocaleString("en-IN")}. This one is ₹${refund.amount.toLocaleString("en-IN")}, so an ops manager must approve it.`,
      403,
      "FORBIDDEN",
    );
  }
  return employee;
};

// How the employee appears in the refund record and audit trail.
export const displayName = (employee) => `${employee.name} (${employee.role === "OPS_MANAGER" ? "Ops manager" : "Ops agent"})`;
