// Thin client for the backend API. Every function returns the response's
// `data` field, or throws an ApiError carrying the HTTP status and message.

// code: the backend's machine-readable reason, e.g. PROMPT_INJECTION,
// RATE_LIMITED, FORBIDDEN, AI_UNAVAILABLE (see ErrorBox in components/ui.jsx).
export class ApiError extends Error {
  constructor(message, status, code = null, retryAfterSeconds = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const request = async (path, options = {}) => {
  let response;
  try {
    response = await fetch(`/api${path}`, {
      headers: { "Content-Type": "application/json" },
      ...options,
    });
  } catch {
    throw new ApiError("Cannot reach the backend. Is it running on port 3000?", 0);
  }

  const body = await response.json().catch(() => null);
  if (!response.ok || body?.success === false) {
    throw new ApiError(body?.message ?? `Request failed with status ${response.status}`, response.status, body?.code, body?.retryAfterSeconds);
  }
  return body;
};

const get = async (path) => (await request(path)).data;
const post = (path, payload) => request(path, { method: "POST", body: JSON.stringify(payload) });

export const api = {
  // Payment data
  dashboardSummary: () => get("/dashboard/summary"),
  transactions: () => get("/transactions"),
  transaction: (id) => get(`/transactions/${encodeURIComponent(id)}`),
  transactionHistory: (id) => get(`/transactions/${encodeURIComponent(id)}/history`),
  transactionCustomer: (id) => get(`/transactions/${encodeURIComponent(id)}/customer`),
  customers: () => get("/customers"),
  customer: (id) => get(`/customers/${encodeURIComponent(id)}`),
  gateways: () => get("/gateways"),
  gatewayHealth: (id) => get(`/gateways/${encodeURIComponent(id)}/status`),
  gatewayPaymentStatus: (transactionId) => get(`/gateways/transactions/${encodeURIComponent(transactionId)}`),

  // AI: the backend uses the provider set in backend/.env (AI_PROVIDER).
  // These return the whole body, because provider/model/usage sit next to data.
  analyzePayment: (transactionId) => post("/ai/analyze-payment", { transactionId }),
  ask: (question) => post("/ai/ask", { question }),
  // Pass the threadId from a previous answer's meta to ask a follow-up in the same conversation.
  investigatePayment: (question, threadId) => post("/ai/investigate-payment", { question, threadId }),

  // Refund approvals (human in the loop). All approval logic runs in the backend.
  pendingRefunds: () => get("/ai/refunds/pending"),
  refundHistory: () => get("/ai/refunds/history"),
  approveRefund: (refundId, approvedBy, note) => post("/ai/refunds/approve", { refundId, approvedBy, note }),
  rejectRefund: (refundId, rejectedBy, reason) => post("/ai/refunds/reject", { refundId, rejectedBy, reason }),
  tickets: () => get("/ai/tickets"),
  employees: () => get("/ai/employees"), // who may decide refunds, and the rules

  // Model Context Protocol: the tools our MCP server offers, and the latest tool calls.
  mcpTools: () => get("/ai/mcp/tools"),
  mcpLogs: () => get("/ai/mcp/logs"),

  // AI evaluation: the backend runs every provider that has an API key (never chosen here).
  evalCases: () => get("/evals/cases"),
  evalRuns: () => get("/evals/runs"),
  evalRun: (id) => get(`/evals/runs/${encodeURIComponent(id)}`),
  startEval: () => post("/evals/runs", {}),

  // AI monitoring (observability)
  monitoringOverview: (range) => get(`/monitoring/overview?range=${encodeURIComponent(range)}`),
  agentRuns: () => get("/monitoring/agent-runs"),
  systemErrors: (range) => get(`/monitoring/errors?range=${encodeURIComponent(range)}`),
  backgroundJobs: () => get("/monitoring/jobs"),

  // Knowledge base (RAG)
  knowledgeDocuments: () => get("/knowledge/documents"),
  // formData: file, category, title. No JSON header, so the browser sets the multipart boundary.
  uploadKnowledge: (formData) => request("/knowledge/upload", { method: "POST", body: formData, headers: {} }),
  deleteKnowledge: (id) => request(`/knowledge/documents/${encodeURIComponent(id)}`, { method: "DELETE" }),
  searchKnowledge: (query, mode, rerank) => post("/knowledge/search", { query, mode, rerank }),
  askKnowledge: (question) => post("/knowledge/ask", { question }),
};
