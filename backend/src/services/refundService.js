// Refund requests and their approval. All approval logic lives here, in the
// backend. The AI can only call createRefundRequest (through the
// prepare_refund_request tool). Approving, rejecting and executing happen
// only through the employee-facing APIs and the workflow, never through the AI.
//
// Refunds are MOCK only: executing one just records a fake reference.
// No money moves anywhere.
//
// Status flow:  PENDING_APPROVAL ──approve──► APPROVED ──execute──► EXECUTED
//                       │                                 └──error──► FAILED
//                       └──reject──► REJECTED

import { randomUUID } from "node:crypto";
import { pool, SCHEMA } from "../db/database.js";
import transactions from "../data/transactions.js";
import customers from "../data/customers.js";
import gateways from "../data/gateways.js";
import { httpError } from "./aiService.js";
import { verifyPaymentStatus } from "./paymentVerificationService.js";

const shortId = (prefix) => `${prefix}-${randomUUID().slice(0, 8).toUpperCase()}`;

// Statuses that block another refund for the same transaction.
const ACTIVE_STATUSES = ["PENDING_APPROVAL", "APPROVED", "EXECUTED"];

const addEvent = (client, refundId, event, actor, note = null) =>
  client.query(`INSERT INTO ${SCHEMA}.refund_events (refund_id, event, actor, note) VALUES ($1, $2, $3, $4)`, [
    refundId,
    event,
    actor,
    note,
  ]);

// ---------------------------------------------------------------------------
// Safeguard: refund amount and eligibility
// ---------------------------------------------------------------------------
// Returns the transaction, or throws a 400 explaining why it can't be refunded.
export const validateRefund = (transactionId, amount) => {
  const transaction = transactions.find((t) => t.id === transactionId);
  if (!transaction) throw httpError(`Transaction '${transactionId}' not found`, 400);
  if (transaction.status !== "SUCCESS") {
    throw httpError(
      `Only successful payments can be refunded. ${transactionId} is ${transaction.status}, so the customer was not charged.`,
      400,
    );
  }
  // Trusted data only: the gateway must confirm the payment succeeded. Our own
  // record (or what someone says in a question) is not enough.
  const verification = verifyPaymentStatus(transactionId);
  if (verification.gatewayStatus !== "SUCCESS") {
    throw httpError(
      `The payment gateway does not confirm ${transactionId} as successful (our record says ${verification.recordStatus}, the gateway says ${verification.gatewayStatus}). Refunds need a gateway-confirmed payment; open a STATUS_MISMATCH ticket instead.`,
      400,
      "STATUS_NOT_VERIFIED",
    );
  }
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
    throw httpError("Refund amount must be a positive number", 400);
  }
  if (Math.round(amount * 100) !== amount * 100) throw httpError("Refund amount can have at most 2 decimals", 400);
  if (amount > transaction.amount) {
    throw httpError(
      `Refund amount ${amount} is more than the payment amount ${transaction.amount} ${transaction.currency}`,
      400,
    );
  }
  return transaction;
};

// ---------------------------------------------------------------------------
// Create (called by the AI's prepare_refund_request tool)
// ---------------------------------------------------------------------------
export const createRefundRequest = async ({ threadId, transactionId, amount, reason, question }) => {
  const transaction = validateRefund(transactionId, amount);

  // Safeguard: no duplicates (also enforced by unique indexes in the database).
  const existing = await pool.query(
    `SELECT id, status FROM ${SCHEMA}.refund_requests WHERE transaction_id = $1 AND status = ANY($2)`,
    [transactionId, ACTIVE_STATUSES],
  );
  if (existing.rows.length) {
    const { id, status } = existing.rows[0];
    throw httpError(`A refund for ${transactionId} already exists (${id}, ${status}). Duplicate refunds are not allowed.`, 409);
  }

  const id = shortId("RF");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO ${SCHEMA}.refund_requests
         (id, thread_id, transaction_id, customer_id, amount, currency, reason, question, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING_APPROVAL')`,
      [id, threadId, transactionId, transaction.customerId, amount, transaction.currency, reason, question],
    );
    await addEvent(client, id, "REQUESTED", "AI", reason);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.code === "23505") {
      throw httpError(`A refund for ${transactionId}, or another refund in this conversation, is already waiting or done.`, 409);
    }
    throw error;
  } finally {
    client.release();
  }
  return getRefund(id);
};

// ---------------------------------------------------------------------------
// Human decision (called only by the approve / reject APIs)
// ---------------------------------------------------------------------------
// The UPDATE only matches a request that is still PENDING_APPROVAL, so the
// same request can't be decided twice, even by two clicks at the same moment.
const decide = async (refundId, newStatus, employee, note) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `UPDATE ${SCHEMA}.refund_requests
          SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4
        WHERE id = $1 AND status = 'PENDING_APPROVAL'
        RETURNING id`,
      [refundId, newStatus, employee, note],
    );
    if (!rows.length) {
      await client.query("ROLLBACK");
      const current = await getRefund(refundId);
      if (!current) throw httpError(`Refund request '${refundId}' not found`, 404);
      throw httpError(`Refund request ${refundId} is already ${current.status}`, 409);
    }
    await addEvent(client, refundId, newStatus, employee, note);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  return getRefund(refundId);
};

export const approveRefundRequest = (refundId, approvedBy, note) => decide(refundId, "APPROVED", approvedBy, note);
export const rejectRefundRequest = (refundId, rejectedBy, reason) => decide(refundId, "REJECTED", rejectedBy, reason);

// ---------------------------------------------------------------------------
// Execute (called only by the workflow, after a human approved)
// ---------------------------------------------------------------------------
// MOCK refund: checks again, then records a fake refund reference.
export const executeRefund = async (refundId) => {
  const refund = await getRefund(refundId);
  if (!refund) throw httpError(`Refund request '${refundId}' not found`, 404);
  // Safeguard: only a refund a human approved can be executed.
  if (refund.status !== "APPROVED") throw httpError(`Refund ${refundId} is ${refund.status}, not APPROVED`, 409);

  try {
    validateRefund(refund.transactionId, refund.amount); // the payment may have changed since the request
  } catch (error) {
    await pool.query(
      `UPDATE ${SCHEMA}.refund_requests SET status = 'FAILED', failure_reason = $2 WHERE id = $1 AND status = 'APPROVED'`,
      [refundId, error.message],
    );
    await addEvent(pool, refundId, "FAILED", "system", error.message);
    return getRefund(refundId);
  }

  const reference = `MOCK-${shortId("RFND")}`; // no real money moves
  const { rows } = await pool.query(
    `UPDATE ${SCHEMA}.refund_requests
        SET status = 'EXECUTED', refund_reference = $2, executed_at = now()
      WHERE id = $1 AND status = 'APPROVED'
      RETURNING id`,
    [refundId, reference],
  );
  if (rows.length) await addEvent(pool, refundId, "EXECUTED", "system", `Mock refund ${reference}`);
  return getRefund(refundId);
};

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------
const maskEmail = (email) => email.replace(/^(.).*(@.*)$/, "$1***$2");
const maskPhone = (phone) => phone.replace(/.(?=.{4})/g, "*");

// Database row -> API object, with the transaction and customer attached.
const toRefund = (row, events = []) => {
  const t = transactions.find((item) => item.id === row.transaction_id);
  const c = customers.find((item) => item.id === row.customer_id);
  return {
    id: row.id,
    threadId: row.thread_id,
    status: row.status,
    amount: Number(row.amount),
    currency: row.currency,
    reason: row.reason,
    question: row.question,
    requestedAt: row.requested_at,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
    decisionNote: row.decision_note,
    refundReference: row.refund_reference,
    executedAt: row.executed_at,
    failureReason: row.failure_reason,
    transactionId: row.transaction_id,
    transaction: t && {
      id: t.id,
      amount: t.amount,
      currency: t.currency,
      status: t.status,
      paymentMethod: t.paymentMethod,
      gateway: gateways.find((g) => g.id === t.gatewayId)?.name ?? t.gatewayId,
      gatewayReference: t.gatewayReference,
      createdAt: t.createdAt,
    },
    customer: c && { id: c.id, name: c.name, email: maskEmail(c.email), phone: maskPhone(c.phone) },
    events,
  };
};

const eventsFor = async (ids) => {
  if (!ids.length) return new Map();
  const { rows } = await pool.query(
    `SELECT refund_id, event, actor, note, created_at FROM ${SCHEMA}.refund_events WHERE refund_id = ANY($1) ORDER BY id`,
    [ids],
  );
  const byRefund = new Map();
  for (const r of rows) {
    if (!byRefund.has(r.refund_id)) byRefund.set(r.refund_id, []);
    byRefund.get(r.refund_id).push({ event: r.event, actor: r.actor, note: r.note, at: r.created_at });
  }
  return byRefund;
};

const listRefunds = async (where, params = []) => {
  const { rows } = await pool.query(`SELECT * FROM ${SCHEMA}.refund_requests WHERE ${where} ORDER BY requested_at DESC`, params);
  const events = await eventsFor(rows.map((r) => r.id));
  return rows.map((row) => toRefund(row, events.get(row.id)));
};

export const getRefund = async (refundId) => (await listRefunds("id = $1", [refundId]))[0] ?? null;
export const getPendingRefunds = () => listRefunds("status = 'PENDING_APPROVAL'");
export const getRefundHistory = () => listRefunds("status <> 'PENDING_APPROVAL'");
