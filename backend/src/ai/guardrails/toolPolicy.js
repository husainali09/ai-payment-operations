// Tool permissions: which AI agent may run which tool, enforced in code.
//
// The model only *asks* for a tool. Before anything runs, the MCP client checks
// this policy (paymentMcpClient.js). Deny by default: a tool that isn't listed
// here is never given to an agent and can't be called, even if the MCP server
// offers it.
//
// Permission levels:
//   READ      looks data up, changes nothing
//   WRITE     creates a record that needs no approval (a ticket)
//   APPROVAL  creates a request that a human must approve before anything happens
// Some operations are never available to the AI at any level: they exist only
// in employee-facing APIs (see FORBIDDEN_FOR_AI).

import { httpError } from "../../services/aiService.js";

export const PERMISSION_LEVELS = {
  READ: "Read only",
  WRITE: "Writes a record",
  APPROVAL: "Needs human approval",
};

// Agents: "ask" = quick answer (/api/ai/ask), "investigation" = the LangGraph workflow.
export const TOOL_POLICY = {
  get_transaction_details: { permission: "READ", agents: ["ask", "investigation"] },
  get_customer_details: { permission: "READ", agents: ["ask", "investigation"] },
  check_gateway_status: { permission: "READ", agents: ["ask", "investigation"] },
  get_transaction_history: { permission: "READ", agents: ["ask", "investigation"] },
  get_customer_payment_history: { permission: "READ", agents: ["ask", "investigation"] },
  search_payment_knowledge: { permission: "READ", agents: ["ask", "investigation"] },
  // Duplicate-action limits per question: the AI can't flood the team with tickets
  // or ask for several refunds in one go.
  create_investigation_ticket: { permission: "WRITE", agents: ["investigation"], maxPerQuestion: 2 },
  prepare_refund_request: { permission: "APPROVAL", agents: ["investigation"], maxPerQuestion: 1 },
};

export const FORBIDDEN_FOR_AI = [
  "Approve or reject a refund (employees only, on the Refund approvals page)",
  "Execute a refund or move money (the backend does it only after approval)",
  "Change a transaction's status",
  "Contact a customer",
];

// Tools an agent may be given.
export const allowedTools = (agent, toolNames) => toolNames.filter((name) => TOOL_POLICY[name]?.agents.includes(agent));

// Throws 403 FORBIDDEN unless the agent may run this tool now.
// callsThisQuestion: how many successful calls of this tool the agent already made for the current question.
export const checkToolPermission = (toolName, agent, callsThisQuestion = 0) => {
  const policy = TOOL_POLICY[toolName];
  if (!policy) throw httpError(`Permission denied: ${toolName} is not an approved tool.`, 403, "FORBIDDEN");
  if (!policy.agents.includes(agent)) {
    throw httpError(`Permission denied: the ${agent} agent may not use ${toolName} (${PERMISSION_LEVELS[policy.permission]}).`, 403, "FORBIDDEN");
  }
  if (policy.maxPerQuestion && callsThisQuestion >= policy.maxPerQuestion) {
    throw httpError(`Limit reached: ${toolName} may be used at most ${policy.maxPerQuestion} time(s) per question.`, 429, "TOOL_LIMIT");
  }
  return policy;
};
