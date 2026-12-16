// Gathers everything known about a transaction and asks the AI model set
// in .env for a structured analysis. Read-only: nothing is changed.
//
// LangChain chain:  prompt template  ->  chat model with structured output
// (one AI call; no tools, because all the data is already in the prompt)

import { ChatPromptTemplate } from "@langchain/core/prompts";
import { SystemMessage } from "@langchain/core/messages";
import transactions from "../data/transactions.js";
import gateways from "../data/gateways.js";
import { generateTransactionHistory } from "./transactionHistoryService.js";
import { getGatewayStatus, getGatewayTransactionStatus } from "./mockGatewayService.js";
import { createHash } from "node:crypto";
import { totalUsage, primaryProvider } from "./aiService.js";
import { createCache } from "../utils/ttlCache.js";
import { logger } from "../observability/logger.js";
import { invokeWithReliability } from "../ai/guardrails/reliability.js";
import { guardAnswerTexts, checkStatusClaim } from "../ai/guardrails/outputGuard.js";
import { verifyPaymentStatus } from "./paymentVerificationService.js";
import { PAYMENT_ANALYSIS_PROMPT, PaymentAnalysisSchema } from "../ai/prompts/paymentAnalysisPrompt.js";

// {context} is filled in per request. The system prompt is passed as a
// ready-made message so its text is never treated as a template.
const analysisPrompt = ChatPromptTemplate.fromMessages([
  new SystemMessage(PAYMENT_ANALYSIS_PROMPT),
  ["human", "Analyze this payment:\n\n{context}"],
]);

// Builds the data sent to the AI. Customer contact details (name, email,
// phone) are left out on purpose: the analysis doesn't need them.
export const buildPaymentContext = (transaction) => {
  const gateway = gateways.find((g) => g.id === transaction.gatewayId) ?? null;
  const gatewayReport = getGatewayTransactionStatus(transaction.id);
  const gatewayHealth = getGatewayStatus(transaction.gatewayId);

  return {
    transaction,
    statusHistory: generateTransactionHistory(transaction),
    gateway,
    gatewayReport: gatewayReport && {
      gatewayStatus: gatewayReport.gatewayStatus,
      responseCode: gatewayReport.responseCode,
      responseMessage: gatewayReport.responseMessage,
      failureReason: gatewayReport.failureReason ?? null,
    },
    gatewayHealth: gatewayHealth && {
      health: gatewayHealth.health,
      successRate: gatewayHealth.successRate,
      avgLatencyMs: gatewayHealth.avgLatencyMs,
      message: gatewayHealth.message,
    },
  };
};

const analysisCache = createCache({ name: "Payment analysis", description: "AI analysis per payment (same data = same answer)", ttlMs: 10 * 60 * 1000, maxEntries: 200 });

// Returns null if the transaction doesn't exist.
export const analyzePayment = async (transactionId) => {
  const transaction = transactions.find((t) => t.id === transactionId);
  if (!transaction) return null;

  const context = buildPaymentContext(transaction);
  const contextJson = JSON.stringify(context, null, 2);
  logger.debug("Payment analysis context built", { transactionId, contextChars: contextJson.length });

  // Cache: the key is a hash of exactly what the AI would read (plus the
  // provider), so a cached analysis is reused only while the payment data is
  // unchanged. A repeat costs no tokens and answers in milliseconds.
  const key = `${primaryProvider()}:${createHash("sha256").update(contextJson).digest("hex")}`;
  const { value, cached } = await analysisCache.wrap(key, () =>
    // prompt -> model; includeRaw keeps the raw AI message for token usage.
    // invokeWithReliability retries and falls back to the other provider; an
    // answer that doesn't match the schema counts as a failure and is retried.
    invokeWithReliability("payment analysis", async ({ model }) => {
      const chain = analysisPrompt.pipe(
        model.withStructuredOutput(PaymentAnalysisSchema, { name: "payment_analysis", method: "jsonSchema", includeRaw: true }),
      );
      const output = await chain.invoke({ context: contextJson });
      if (!output.parsed) throw Object.assign(new Error("The AI did not return a valid analysis"), { retryable: true });
      return output;
    }),
  );
  const { result, provider, modelName } = value;
  logger.debug("Payment analysis done", { transactionId, cached, paymentStatus: result.parsed.paymentStatus });

  // Output guardrails: the status shown is the trusted one from the gateway;
  // the AI's text is checked for sensitive data and false refund claims.
  const statusVerification = verifyPaymentStatus(transaction.id);
  const statusWarning = checkStatusClaim(result.parsed.paymentStatus, statusVerification);
  const { texts, warnings } = guardAnswerTexts(
    Object.fromEntries(Object.entries(result.parsed).filter(([key]) => key !== "paymentStatus")),
    { refundExecuted: false },
  );
  if (statusWarning) warnings.push(statusWarning);
  if (!statusVerification.consistent) {
    warnings.push(`Status mismatch: our record says ${statusVerification.recordStatus} but the gateway says ${statusVerification.gatewayStatus}.`);
  }

  return {
    // Ids and status come from trusted data, so the AI can't misreport them.
    analysis: { ...texts, transactionId: transaction.id, paymentStatus: statusVerification.gatewayStatus, statusVerification },
    outputWarnings: warnings,
    provider,
    model: modelName,
    cached,
    usage: cached ? { inputTokens: 0, outputTokens: 0 } : totalUsage([result.raw]),
  };
};
