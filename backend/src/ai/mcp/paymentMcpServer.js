// Payment Operations MCP server.
//
// MCP (Model Context Protocol) is a standard way to offer tools to AI
// applications. This file is a stand-alone program: it does not know about
// Gemini, Claude, LangChain or LangGraph. Any MCP client can start it and use
// its tools. Our backend starts it as a child process (see paymentMcpClient.js)
// and talks to it over stdin/stdout ("stdio transport") with JSON-RPC messages.
//
//   AI workflow ──► MCP client ══ stdio ══► MCP server (this file) ──► services / data
//
// What this file does:
// - Starts an McpServer and registers 8 tools (7 for payments, 1 for the knowledge base).
// - Gives each tool a zod input schema. The SDK checks every call against it
//   before our code runs, and turns a bad call into an error result.
// - Runs the tool by calling the existing services (no business logic here).
// - Returns structured results: JSON text for the AI plus structuredContent.
// - Turns any error into an MCP error result ({ isError: true }).
//
// Protection for sensitive operations:
// - There is NO tool that approves or executes a refund. prepare_refund_request
//   only saves a PENDING_APPROVAL request; an employee must approve it in the app.
// - prepare_refund_request and create_investigation_ticket need the
//   investigation's thread id. The app sends it in the request's _meta (hidden
//   from the AI), so these records always belong to a real conversation.
//
// Run it on its own (e.g. with the MCP Inspector) from the backend folder:
//   npx @modelcontextprotocol/inspector node src/ai/mcp/paymentMcpServer.js

// stdout carries the MCP messages, so anything else printed there would break
// the protocol. Send ordinary logs to stderr instead.
console.log = console.error;

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

// When started by our backend, the env vars are passed in. When started on its
// own, read backend/.env (existing values are not overwritten).
try {
  process.loadEnvFile();
} catch {
  // no .env in the current folder: fine
}

const { default: transactions } = await import("../../data/transactions.js");
const { default: customers } = await import("../../data/customers.js");
const { getGatewayStatus, getGatewayTransactionStatus } = await import("../../services/mockGatewayService.js");
const { generateTransactionHistory } = await import("../../services/transactionHistoryService.js");
const { createRefundRequest } = await import("../../services/refundService.js");
const { createTicket } = await import("../../services/ticketService.js");
const { searchKnowledge } = await import("../../services/knowledgeSearchService.js");
const { runInContext } = await import("../../observability/requestContext.js");
const { logger } = await import("../../observability/logger.js");

// ---------------------------------------------------------------------------
// Input fields shared by several tools. refine (not regex) keeps the JSON
// schema a plain string field, which every AI provider accepts.
// ---------------------------------------------------------------------------
const transactionIdField = z
  .string()
  .refine((value) => /^TXN\d+$/.test(value), "must look like TXN1002")
  .describe("Transaction id, for example TXN1002");

const customerIdField = z
  .string()
  .refine((value) => /^CUS\d+$/.test(value), "must look like CUS001")
  .describe("Customer id, for example CUS001");

// Contact details are masked: the AI never needs a full email or phone number.
const maskEmail = (email) => email.replace(/^(.).*(@.*)$/, "$1***$2");
const maskPhone = (phone) => phone.replace(/.(?=.{4})/g, "*");

// ---------------------------------------------------------------------------
// Result helpers
// ---------------------------------------------------------------------------
// A successful result: the same data as JSON text (what the AI reads) and as
// structuredContent (for clients that want an object).
const ok = (data) => ({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data });
const notFound = (message) => ok({ found: false, message });

// The thread id the app sent in _meta. Required for tools that write records.
const requireThreadId = (extra, toolName) => {
  const threadId = extra?._meta?.threadId;
  if (typeof threadId !== "string" || !threadId) {
    throw new Error(`${toolName} can only be used from an investigation conversation (missing thread id).`);
  }
  return threadId;
};

// Every handler runs inside this, so a thrown error (e.g. a refund safeguard)
// becomes an MCP error result that the AI can read, instead of a crash.
// Errors become isError results. The request id from _meta labels any AI call
// a tool makes (e.g. reranking), so the AI Monitoring page can tie it to the request.
const safely = (handler) => async (args, extra) =>
  runInContext({ requestId: extra?._meta?.requestId ?? null, threadId: extra?._meta?.threadId ?? null, feature: "mcp-tool" }, async () => {
    try {
      return await handler(args, extra);
    } catch (error) {
      return { content: [{ type: "text", text: error.message }], isError: true };
    }
  });

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

// ---------------------------------------------------------------------------
// Server and tools
// ---------------------------------------------------------------------------
const server = new McpServer({ name: "payment-operations", version: "1.0.0" });

server.registerTool(
  "get_transaction_details",
  {
    title: "Transaction details",
    description:
      "Get the stored record of one payment transaction: amount, currency, payment method, current status, gateway id, customer id, gateway reference, failure reason and creation time. Use this first when a question is about a specific transaction.",
    inputSchema: { transactionId: transactionIdField },
    annotations: READ_ONLY,
  },
  safely(async ({ transactionId }) => {
    const transaction = transactions.find((t) => t.id === transactionId);
    if (!transaction) return notFound(`Transaction '${transactionId}' not found`);
    return ok({ found: true, transaction });
  }),
);

server.registerTool(
  "get_customer_details",
  {
    title: "Customer details",
    description:
      "Get a customer's profile by customer id: name and masked contact details. Use it when the question is about who made a payment.",
    inputSchema: { customerId: customerIdField },
    annotations: READ_ONLY,
  },
  safely(async ({ customerId }) => {
    const customer = customers.find((c) => c.id === customerId);
    if (!customer) return notFound(`Customer '${customerId}' not found`);
    return ok({
      found: true,
      customer: { id: customer.id, name: customer.name, email: maskEmail(customer.email), phone: maskPhone(customer.phone) },
    });
  }),
);

server.registerTool(
  "check_gateway_status",
  {
    title: "Gateway status",
    description:
      "Ask the payment gateway (simulated) what it reports for a transaction: its status, response code and message, plus the gateway's current health (UP or DEGRADED, success rate, latency). Use it to confirm a failure cause or to spot a mismatch between our status and the gateway's.",
    inputSchema: { transactionId: transactionIdField },
    annotations: READ_ONLY,
  },
  safely(async ({ transactionId }) => {
    const report = getGatewayTransactionStatus(transactionId);
    if (!report) return notFound(`Transaction '${transactionId}' not found`);
    const health = report.gateway ? getGatewayStatus(report.gateway.id) : null;
    return ok({
      found: true,
      gatewayReport: {
        gateway: report.gateway,
        gatewayStatus: report.gatewayStatus,
        responseCode: report.responseCode,
        responseMessage: report.responseMessage,
        failureReason: report.failureReason ?? null,
        internalStatus: report.internalStatus,
      },
      gatewayHealth: health && {
        health: health.health,
        successRate: health.successRate,
        avgLatencyMs: health.avgLatencyMs,
        message: health.message,
      },
      simulated: true,
    });
  }),
);

server.registerTool(
  "get_transaction_history",
  {
    title: "Transaction history",
    description:
      "Get the timeline of status changes for a transaction (created, initiated, processing, then the final or current status) with timestamps. Use it to see how a payment reached its status and how long each step took.",
    inputSchema: { transactionId: transactionIdField },
    annotations: READ_ONLY,
  },
  safely(async ({ transactionId }) => {
    const transaction = transactions.find((t) => t.id === transactionId);
    if (!transaction) return notFound(`Transaction '${transactionId}' not found`);
    return ok({ found: true, transactionId, currentStatus: transaction.status, history: generateTransactionHistory(transaction) });
  }),
);

server.registerTool(
  "get_customer_payment_history",
  {
    title: "Customer payment history",
    description:
      "Get every transaction made by one customer, with a count per status. Use it to see whether a customer's problem is a one-off or a pattern, for example repeated failures or a duplicate charge.",
    inputSchema: { customerId: customerIdField },
    annotations: READ_ONLY,
  },
  safely(async ({ customerId }) => {
    if (!customers.some((c) => c.id === customerId)) return notFound(`Customer '${customerId}' not found`);
    const list = transactions.filter((t) => t.customerId === customerId);
    const statusCounts = list.reduce((counts, { status }) => ({ ...counts, [status]: (counts[status] ?? 0) + 1 }), {});
    return ok({ found: true, customerId, totalTransactions: list.length, statusCounts, transactions: list });
  }),
);

server.registerTool(
  "create_investigation_ticket",
  {
    title: "Open investigation ticket",
    description:
      "Open a follow-up ticket for the operations team when a problem needs human follow-up, for example a gateway timeout to escalate, a mismatch between our status and the gateway's, or a customer complaint. Do not use it for refunds; use prepare_refund_request for those.",
    inputSchema: {
      transactionId: transactionIdField.optional(),
      customerId: customerIdField.optional(),
      category: z.enum(["GATEWAY_ISSUE", "STATUS_MISMATCH", "CUSTOMER_COMPLAINT", "REFUND_FOLLOW_UP", "OTHER"]),
      priority: z.enum(["LOW", "MEDIUM", "HIGH"]),
      title: z.string().min(5).max(120).describe("Short title for the ticket"),
      description: z.string().min(10).max(2000).describe("What happened and what the team should check"),
    },
    // Writes a record, but asking twice reuses the open ticket.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  safely(async (input, extra) => {
    const threadId = requireThreadId(extra, "create_investigation_ticket");
    const { ticket, alreadyExisted } = await createTicket({ ...input, threadId });
    return ok({
      ticketId: ticket.id,
      status: ticket.status,
      alreadyExisted,
      message: alreadyExisted ? "An open ticket for this already exists; no new ticket was created." : "Ticket created.",
    });
  }),
);

server.registerTool(
  "prepare_refund_request",
  {
    title: "Prepare refund request (needs human approval)",
    description:
      "Prepare a refund request for a successful payment that should be given back to the customer (for example a confirmed duplicate charge or an order that was cancelled after payment). This does NOT refund anything: it creates a request that an employee must approve. Only one refund per transaction is allowed, and the amount cannot exceed the payment amount.",
    inputSchema: {
      transactionId: transactionIdField,
      amount: z.number().describe("Amount to refund, in the payment's currency. At most the payment amount."),
      reason: z
        .string()
        .min(10)
        .max(1000)
        .describe("Why a refund is recommended, based on the facts you found. The approving employee reads this."),
    },
    // Writes a record and can't simply be repeated (duplicates are refused).
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  safely(async ({ transactionId, amount, reason }, extra) => {
    const threadId = requireThreadId(extra, "prepare_refund_request");
    // createRefundRequest checks: the payment exists and is SUCCESS, the amount
    // is valid and not too large, and there is no other refund for it.
    const refund = await createRefundRequest({ threadId, transactionId, amount, reason, question: extra._meta.question ?? null });
    return ok({
      refundRequestId: refund.id,
      status: refund.status,
      amount: refund.amount,
      currency: refund.currency,
      message: "Refund request saved. It now waits for an employee to approve or reject it. No money has moved.",
    });
  }),
);

server.registerTool(
  "search_payment_knowledge",
  {
    title: "Search knowledge base",
    description:
      "Search the company's payment knowledge base: gateway documentation, UPI failure reasons, troubleshooting procedures, the refund policy and reconciliation guidelines. Use it when the answer depends on a rule, policy, procedure or the meaning of a code, for example what to do about a duplicate charge, how long a pending payment may take, or whether a refund is allowed. Write the query as a short question.",
    inputSchema: { query: z.string().min(3).max(300).describe("What to look up, for example 'what to do when a customer is charged twice'") },
    annotations: READ_ONLY,
  },
  safely(async ({ query }) => {
    // Hybrid search + AI reranking (services/knowledgeSearchService.js)
    const { results } = await searchKnowledge({ query, limit: 4 });
    if (results.length === 0) return ok({ found: false, message: "Nothing relevant in the knowledge base." });
    return ok({
      found: true,
      results: results.map((r) => ({
        sourceId: r.chunkId,
        documentId: r.documentId,
        title: r.title,
        category: r.category,
        pageNumber: r.pageNumber,
        relevance: r.scores.rerank ?? null,
        excerpt: r.content,
      })),
    });
  }),
);

// ---------------------------------------------------------------------------
// Start: listen for MCP messages on stdin, answer on stdout.
// ---------------------------------------------------------------------------
await server.connect(new StdioServerTransport());
logger.info("Payment Operations MCP server running on stdio");
