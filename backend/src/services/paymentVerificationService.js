// Trusted payment status.
//
// A payment's status is only trusted when it comes from the payment gateway's
// own report (here: the simulated gateway). Our stored record can be wrong
// (see reconciliation), and anything a user or the AI says about a status is
// only a claim. Refund checks and AI output checks use this function.

import transactions from "../data/transactions.js";
import { getGatewayTransactionStatus } from "./mockGatewayService.js";

// Our internal statuses expressed as gateway statuses.
const AS_GATEWAY_STATUS = { SUCCESS: "SUCCESS", FAILED: "FAILED", PENDING: "PENDING", PROCESSING: "PENDING" };

// Returns null if the transaction doesn't exist.
export const verifyPaymentStatus = (transactionId) => {
  const transaction = transactions.find((t) => t.id === transactionId);
  if (!transaction) return null;
  const gateway = getGatewayTransactionStatus(transactionId);
  return {
    transactionId,
    recordStatus: transaction.status, // what our database says
    gatewayStatus: gateway.gatewayStatus, // what the gateway says: the trusted value
    responseCode: gateway.responseCode,
    consistent: AS_GATEWAY_STATUS[transaction.status] === gateway.gatewayStatus,
    source: "payment gateway (simulated)",
  };
};

// Do two statuses mean the same thing? (PROCESSING and PENDING do.)
export const sameStatus = (a, b) => (AS_GATEWAY_STATUS[a] ?? a) === (AS_GATEWAY_STATUS[b] ?? b);
