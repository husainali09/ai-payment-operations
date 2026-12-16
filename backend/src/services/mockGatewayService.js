// Mock payment gateway service.
// Simulates what Google Pay / PhonePe / Paytm would answer. No real gateway is
// ever contacted, and the original transaction data is never modified.

import gateways from "../data/gateways.js";
import transactions from "../data/transactions.js";

// Dummy health information each gateway reports about itself.
const gatewayHealth = {
  GW001: { health: "UP", successRate: 98.4, avgLatencyMs: 320, message: "All systems operational" },
  GW002: { health: "DEGRADED", successRate: 81.2, avgLatencyMs: 2850, message: "High latency, intermittent timeouts" },
  GW003: { health: "UP", successRate: 96.7, avgLatencyMs: 410, message: "All systems operational" },
};

// Dummy gateway replies for each simulated payment state.
const gatewayResponses = {
  SUCCESS: { gatewayStatus: "SUCCESS", responseCode: "00", responseMessage: "Payment completed successfully" },
  FAILED: { gatewayStatus: "FAILED", responseCode: "U30", responseMessage: "Payment failed at gateway" },
  PENDING: { gatewayStatus: "PENDING", responseCode: "01", responseMessage: "Payment is awaiting confirmation" },
};

// Test data: payments where the gateway disagrees with our record (a status
// mismatch). The gateway is the trusted source, so its answer wins.
const gatewayDisagreements = {
  TXN1012: "FAILED", // our record says SUCCESS
};

// Maps our internal transaction status to what the gateway would report.
const internalToGatewayStatus = {
  SUCCESS: "SUCCESS",
  FAILED: "FAILED",
  PENDING: "PENDING",
  PROCESSING: "PENDING",
};

const failureMessages = {
  GATEWAY_TIMEOUT: "Gateway did not respond in time",
  INSUFFICIENT_FUNDS: "Insufficient funds in payer account",
};

const summarizeGateway = ({ id, name, code }) => ({ id, name, code });

export const getGatewayStatus = (gatewayId) => {
  const gateway = gateways.find((g) => g.id === gatewayId);
  if (!gateway) return null;

  const health = gatewayHealth[gateway.id] ?? { health: "UNKNOWN", message: "No health data available" };

  return {
    gateway: summarizeGateway(gateway),
    configuredStatus: gateway.status,
    ...health,
    simulated: true,
    checkedAt: new Date().toISOString(),
  };
};

export const getGatewayTransactionStatus = (transactionId) => {
  const transaction = transactions.find((t) => t.id === transactionId);
  if (!transaction) return null;

  const gateway = gateways.find((g) => g.id === transaction.gatewayId);
  const gatewayStatus = gatewayDisagreements[transaction.id] ?? internalToGatewayStatus[transaction.status] ?? "PENDING";
  const response = { ...gatewayResponses[gatewayStatus] };

  if (gatewayStatus === "FAILED" && transaction.failureReason) {
    response.responseMessage = failureMessages[transaction.failureReason] ?? response.responseMessage;
    response.failureReason = transaction.failureReason;
  }

  return {
    transactionId: transaction.id,
    gateway: gateway ? summarizeGateway(gateway) : null,
    gatewayReference: transaction.gatewayReference,
    amount: transaction.amount,
    currency: transaction.currency,
    ...response,
    internalStatus: transaction.status, // read-only, for comparison
    simulated: true,
    checkedAt: new Date().toISOString(),
  };
};
