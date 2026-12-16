// Refund approval endpoints for employees (the human in the loop).
//
//   GET  /api/ai/refunds/pending   requests waiting for a decision
//   GET  /api/ai/refunds/history   decided requests, with their audit events
//   POST /api/ai/refunds/approve   { refundId, approvedBy: employee id, note? }
//   POST /api/ai/refunds/reject    { refundId, rejectedBy: employee id, reason }
//   GET  /api/ai/employees         who can decide, and the approval rules
//   GET  /api/ai/tickets           tickets the AI opened
//
// Approve / reject: services/refundDecisionService.js (role check, record, resume the workflow).

import { isDatabaseReady } from "../db/database.js";
import { getPendingRefunds, getRefundHistory } from "../services/refundService.js";
import { getTickets } from "../services/ticketService.js";
import { listEmployees, APPROVAL_RULES, AGENT_APPROVAL_LIMIT } from "../services/employeeService.js";
import { decideRefund } from "../services/refundDecisionService.js";
import { runWithGuardrails } from "../ai/guardrails/index.js";

const sendError = (res, label, error) => {
  res.locals.error = error; // 5xx errors are recorded by the request middleware (observability)
  res.status(error.statusCode ?? 500).json({ success: false, message: error.message, ...(error.code ? { code: error.code } : {}) });
};

const checkText = (value, field, { required = true, max = 500 } = {}) => {
  if (value === undefined || value === null || value === "") return required ? `${field} is required` : null;
  if (typeof value !== "string" || !value.trim()) return `${field} must be text`;
  if (value.length > max) return `${field} must be at most ${max} characters`;
  return null;
};

const requireDatabase = (res) => {
  if (isDatabaseReady()) return true;
  res.status(503).json({ success: false, message: "PostgreSQL is not available, so refunds are disabled" });
  return false;
};

const list = (label, load) => async (_req, res) => {
  if (!requireDatabase(res)) return;
  try {
    res.json({ success: true, data: await load() });
  } catch (error) {
    sendError(res, label, error);
  }
};

export const pendingRefundsHandler = list("refunds/pending", getPendingRefunds);
export const refundHistoryHandler = list("refunds/history", getRefundHistory);
export const ticketsHandler = list("tickets", getTickets);

// Shared by approve and reject: validate the body, then decideRefund does the work.
const decideHandler = (label, decision, employeeField, noteField, noteRequired) => async (req, res) => {
  if (!requireDatabase(res)) return;
  const body = req.body ?? {};
  const problem =
    checkText(body.refundId, "refundId", { max: 40 }) ??
    checkText(body[employeeField], employeeField, { max: 100 }) ??
    checkText(body[noteField], noteField, { required: noteRequired, max: 1000 });
  if (problem) return res.status(400).json({ success: false, message: problem });

  try {
    // Resuming the workflow runs the AI, so the decision is recorded as an agent run too.
    const { result } = await runWithGuardrails(
      [],
      () =>
        decideRefund({
          refundId: body.refundId.trim(),
          employeeId: body[employeeField].trim(),
          decision,
          note: body[noteField]?.trim() || null,
        }),
      { input: `${decision} ${body.refundId.trim()}` },
    );
    const { refund, investigation, warning } = result;
    res.json({ success: true, data: { refund, investigation }, ...(warning ? { warning } : {}) });
  } catch (error) {
    sendError(res, label, error);
  }
};

export const approveRefundHandler = decideHandler("refunds/approve", "approve", "approvedBy", "note", false);
export const rejectRefundHandler = decideHandler("refunds/reject", "reject", "rejectedBy", "reason", true);

// GET /api/ai/employees
export const employeesHandler = (_req, res) => {
  res.json({ success: true, data: { employees: listEmployees(), rules: APPROVAL_RULES, agentApprovalLimit: AGENT_APPROVAL_LIMIT } });
};
