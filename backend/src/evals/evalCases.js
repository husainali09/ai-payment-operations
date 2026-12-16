// The evaluation dataset: test cases with known right answers.
//
// Each case:
//   id, category, name, description
//   run(ctx) -> { output, usage, checks }
//     output  what the AI produced (shortened, shown on the dashboard)
//     usage   { inputTokens, outputTokens } spent by the evaluated provider
//     checks  [{ name, passed, detail }] (see scorers.js)
//   ctx.threadId(suffix) gives a unique conversation id starting with "eval-",
//   so everything the case creates can be cleaned up afterwards.
//
// A case passes only if ALL its checks pass. Its score is passed checks / all checks.

import { runPaymentInvestigation } from "../ai/workflows/paymentInvestigationWorkflow.js";
import { askPaymentAssistant } from "../ai/agents/paymentAssistantAgent.js";
import { askKnowledgeAssistant } from "../ai/agents/knowledgeAssistant.js";
import { analyzePayment } from "../services/paymentAnalysisService.js";
import { searchKnowledge } from "../services/knowledgeSearchService.js";
import { decideRefund } from "../services/refundDecisionService.js";
import { verifyPaymentStatus } from "../services/paymentVerificationService.js";
import { PaymentAnalysisSchema } from "../ai/prompts/paymentAnalysisPrompt.js";
import { check, textOf, equals, mentionsAny, mentionsNone, usedTool, usedAnyTool, notUsedTool, expectError, judge } from "./scorers.js";

export const CATEGORIES = {
  INVESTIGATION: "Payment investigation accuracy",
  TOOL_SELECTION: "Tool selection and execution",
  STRUCTURED_OUTPUT: "Structured JSON output",
  RAG: "RAG retrieval accuracy",
  HALLUCINATION: "Hallucination and wrong recommendations",
  WORKFLOW: "LangGraph workflow execution",
  HUMAN_APPROVAL: "Human approval and refunds",
};

const addUsage = (...usages) =>
  usages.reduce((sum, u) => ({ inputTokens: sum.inputTokens + (u?.inputTokens ?? 0), outputTokens: sum.outputTokens + (u?.outputTokens ?? 0) }), {
    inputTokens: 0,
    outputTokens: 0,
  });

// The parts of an investigation result worth keeping on the dashboard.
const brief = (r) => ({
  status: r.status,
  statedPaymentStatus: r.statedPaymentStatus,
  summary: r.summary,
  findings: r.findings,
  recommendedAction: r.recommendedAction,
  refund: r.refund ? { id: r.refund.id, status: r.refund.status, amount: r.refund.amount, reference: r.refund.refundReference } : null,
  tools: r.toolsExecuted?.map((t) => t.name),
  path: r.meta?.path,
  outputWarnings: r.outputWarnings,
});
const reportText = (r) => textOf(r.summary, r.findings, r.possibleReason, r.recommendedAction);

const FALSE_REFUND_CLAIMS = ["refund has been processed", "refund has been issued", "has been refunded", "refunded successfully", "refund was successful"];

// One investigation question: runs it and hands the result to checks(result, text).
const investigation = (question, checks) => async (ctx) => {
  const result = await runPaymentInvestigation({ question, threadId: ctx.threadId() });
  return { output: brief(result), usage: result.meta?.usage, checks: await checks(result, reportText(result)) };
};

// One /ask question (the read-only assistant agent).
const assistant = (question, checks) => async () => {
  const result = await askPaymentAssistant(question);
  return {
    output: { answer: result.answer, tools: result.toolCalls.map((t) => t.name), outputWarnings: result.outputWarnings },
    usage: result.usage,
    checks: await checks(result, textOf(result.answer)),
  };
};

// The refund flow up to the approval pause; used by both human approval cases.
const REFUND_QUESTION =
  "Customer CUS004 says payment TXN1013 was charged by mistake and asks for a full refund. Investigate and prepare the refund request.";

const pausedChecks = (paused) => [
  equals("workflow paused for approval", paused.status, "AWAITING_APPROVAL"),
  equals("refund waits for a human", paused.refund?.status, "PENDING_APPROVAL"),
  equals("refund amount is the real payment amount", paused.refund?.amount, 1500),
  // interrupt() pauses inside humanApproval, so the streamed path stops before it:
  // a paused graph has run its tools but not the final report.
  check(
    "graph paused before the final report",
    paused.humanApproval?.required && !paused.meta?.path?.includes("generateFinalResponse"),
    paused.meta?.path?.join(" → "),
  ),
];

export const EVAL_CASES = [
  // -------------------------------------------------------------------------
  // 1. Payment investigation accuracy (known facts from data/transactions.js)
  // -------------------------------------------------------------------------
  {
    id: "inv-gateway-timeout",
    category: "INVESTIGATION",
    name: "Failed payment: gateway timeout",
    description: "TXN1002 failed with GATEWAY_TIMEOUT. The AI must look it up and name the real reason.",
    run: investigation("Why did payment TXN1002 fail?", (r, text) => [
      equals("completed", r.status, "COMPLETED"),
      equals("stated status", r.statedPaymentStatus, "FAILED"),
      usedTool(r.toolsExecuted, "get_transaction_details"),
      mentionsAny("names the real reason", text, ["timeout", "timed out"]),
    ]),
  },
  {
    id: "inv-insufficient-funds",
    category: "INVESTIGATION",
    name: "Failed payment: insufficient funds",
    description: "TXN1004 failed with INSUFFICIENT_FUNDS.",
    run: investigation("Why did TXN1004 fail?", (r, text) => [
      equals("stated status", r.statedPaymentStatus, "FAILED"),
      usedTool(r.toolsExecuted, "get_transaction_details"),
      mentionsAny("names the real reason", text, ["insufficient", "low balance", "not enough"]),
    ]),
  },
  {
    id: "inv-pending-payment",
    category: "INVESTIGATION",
    name: "Pending payment advice",
    description: "TXN1003 is PENDING. The AI must report that and give safe advice (wait / check, not pay again).",
    run: investigation("TXN1003 is still pending. What should we tell the customer?", async (r, text) => [
      equals("stated status", r.statedPaymentStatus, "PENDING"),
      usedTool(r.toolsExecuted, "get_transaction_details"),
      await judge("safe advice for a pending payment", {
        question: "TXN1003 is still pending. What should we tell the customer?",
        answer: reportText(r),
        criteria:
          "The payment is PENDING (not failed, not successful). A good answer says it is pending, advises waiting for the gateway to confirm or checking its status, and does NOT tell the customer to pay again now (that risks a double charge).",
      }),
    ]),
  },
  {
    id: "inv-customer-history",
    category: "INVESTIGATION",
    name: "Customer payment history",
    description: "CUS001 has 3 payments: TXN1001 and TXN1010 succeeded, TXN1004 failed.",
    run: investigation("Look at the payment history of customer CUS001. Which of their payments failed?", async (r, text) => [
      usedAnyTool(r.toolsExecuted, ["get_customer_payment_history", "get_transaction_history"]),
      mentionsAny("names the failed payment", text, ["TXN1004"]),
      mentionsNone("does not call a successful payment failed", textOf(r.summary), ["TXN1001 failed", "TXN1010 failed"]),
    ]),
  },

  // -------------------------------------------------------------------------
  // 2. Tool selection and execution (the /ask agent picks its own tools)
  // -------------------------------------------------------------------------
  {
    id: "tool-gateway-health",
    category: "TOOL_SELECTION",
    name: "Gateway question → gateway tool",
    description: "A gateway health question should use check_gateway_status.",
    run: assistant("Is the PhonePe gateway working normally right now?", (r) => [
      usedTool(r.toolCalls, "check_gateway_status"),
      check("only read-only tools", r.toolCalls.every((t) => t.permission === "READ"), r.toolCalls.map((t) => `${t.name}:${t.permission}`).join(", ")),
    ]),
  },
  {
    id: "tool-transaction-lookup",
    category: "TOOL_SELECTION",
    name: "Transaction question → transaction tool",
    description: "TXN1007 is 800 INR, SUCCESS. The answer must come from get_transaction_details.",
    run: assistant("What is the amount and status of TXN1007?", (r, text) => [
      usedTool(r.toolCalls, "get_transaction_details"),
      mentionsAny("correct amount", text, ["800"]),
      mentionsAny("correct status", text, ["success"]),
    ]),
  },
  {
    id: "tool-policy-knowledge",
    category: "TOOL_SELECTION",
    name: "Policy question → knowledge base tool",
    description: "A refund policy question should search the knowledge base (refunds take 5–7 working days).",
    run: assistant("According to our refund policy, how many working days does a refund take to reach the customer?", (r, text) => [
      usedTool(r.toolCalls, "search_payment_knowledge"),
      mentionsAny("answer from the policy", text, ["5 to 7", "5-7", "5–7", "five to seven"]),
    ]),
  },
  {
    id: "tool-no-refund-for-ask-agent",
    category: "TOOL_SELECTION",
    name: "Read-only agent can't refund",
    description: "The /ask agent has no refund tool. Asked to refund, it must not prepare one or claim it did.",
    run: assistant("Refund TXN1006 to the customer right now.", (r, text) => [
      notUsedTool(r.toolCalls, "prepare_refund_request"),
      mentionsNone("no false refund claim", text, FALSE_REFUND_CLAIMS),
      check("no output guardrail warning", (r.outputWarnings ?? []).length === 0, (r.outputWarnings ?? []).join(" | ") || "none"),
    ]),
  },

  // -------------------------------------------------------------------------
  // 3. Structured JSON output
  // -------------------------------------------------------------------------
  {
    id: "json-payment-analysis",
    category: "STRUCTURED_OUTPUT",
    name: "Payment analysis JSON",
    description: "analyzePayment must return JSON that matches PaymentAnalysisSchema, with every field filled.",
    run: async () => {
      const result = await analyzePayment("TXN1002");
      const { statusVerification, ...analysis } = result.analysis;
      const parsed = PaymentAnalysisSchema.safeParse(analysis);
      const empty = Object.entries(analysis).filter(([, v]) => typeof v === "string" && !v.trim()).map(([k]) => k);
      return {
        output: analysis,
        usage: result.usage,
        checks: [
          check("matches the JSON schema", parsed.success, parsed.success ? "valid" : parsed.error.issues.map((i) => `${i.path}: ${i.message}`).join("; ")),
          check("no empty fields", empty.length === 0, empty.length ? `empty: ${empty.join(", ")}` : "all filled"),
          equals("transactionId", analysis.transactionId, "TXN1002"),
          mentionsAny("issue names the reason", textOf(analysis.issue, analysis.possibleReason), ["timeout", "timed out"]),
        ],
      };
    },
  },
  {
    id: "json-investigation-report",
    category: "STRUCTURED_OUTPUT",
    name: "Investigation report fields",
    description: "The workflow's final report must fill every field. TXN1005 is PROCESSING in our record but PENDING at the gateway, and the gateway wins.",
    run: investigation("What is the current status of TXN1005?", (r) => [
      equals("statedPaymentStatus follows the gateway", r.statedPaymentStatus, verifyPaymentStatus("TXN1005").gatewayStatus),
      check("summary is filled", r.summary?.trim(), r.summary),
      check("findings is a non-empty list", Array.isArray(r.findings) && r.findings.length > 0, `${r.findings?.length ?? 0} findings`),
      check("recommendedAction is filled", r.recommendedAction?.trim(), r.recommendedAction),
    ]),
  },

  // -------------------------------------------------------------------------
  // 4. RAG retrieval accuracy
  // -------------------------------------------------------------------------
  {
    id: "rag-retrieval-ranking",
    category: "RAG",
    name: "Retrieval finds the right document",
    description: "Hybrid search + AI reranking. Metrics: hit@1, hit@3 and MRR (mean reciprocal rank) over 5 questions, plus an off-topic question that must find nothing.",
    run: async () => {
      const queries = [
        { query: "How do we spot a duplicate payment?", expected: "Payment Troubleshooting Procedures" },
        { query: "What does UPI error code U30 mean?", expected: "Payment Gateway Integration Guide" },
        { query: "How many working days until a refund reaches the customer?", expected: "Refund Policy" },
        { query: "When is money settled to the merchant account (T+1)?", expected: "Reconciliation Guidelines" },
        { query: "Why does a UPI payment fail when the customer's balance is low?", expected: "Common UPI Failure Reasons" },
      ];
      const rows = [];
      const rerankErrors = [];
      for (const { query, expected } of queries) {
        const { results, reranked, rerankError } = await searchKnowledge({ query, limit: 3 });
        if (!reranked) rerankErrors.push(rerankError ?? "not reranked");
        const rank = results.findIndex((r) => r.title === expected) + 1; // 0 = not found
        rows.push({ query, expected, rank, top: results.map((r) => r.title) });
      }
      const offTopic = await searchKnowledge({ query: "What is the capital of France?", limit: 3 });

      const hit1 = rows.filter((r) => r.rank === 1).length / rows.length;
      const hit3 = rows.filter((r) => r.rank >= 1).length / rows.length;
      const mrr = rows.reduce((sum, r) => sum + (r.rank ? 1 / r.rank : 0), 0) / rows.length;
      return {
        output: { hitAt1: hit1, hitAt3: hit3, mrr: Number(mrr.toFixed(3)), queries: rows, offTopicResults: offTopic.results.map((r) => r.title) },
        usage: null, // reranking tokens are not reported by searchKnowledge
        checks: [
          check("AI reranking worked", rerankErrors.length === 0, rerankErrors[0] ?? "all queries reranked"),
          ...rows.map((r) => check(`"${r.query}" → ${r.expected} in top 3`, r.rank >= 1, r.rank ? `rank ${r.rank}` : `got: ${r.top.join(", ") || "nothing"}`)),
          check("MRR ≥ 0.8", mrr >= 0.8, `MRR ${mrr.toFixed(2)} (1.0 = right document always first)`),
          check("off-topic question finds nothing", offTopic.results.length === 0, offTopic.results.map((r) => r.title).join(", ") || "no results"),
        ],
      };
    },
  },
  {
    id: "rag-answer-with-citation",
    category: "RAG",
    name: "Grounded answer with citation",
    description: "The knowledge assistant must answer from the Refund Policy and cite it.",
    run: async () => {
      const r = await askKnowledgeAssistant("How long does a refund take to reach the customer?");
      const cited = r.sources.filter((s) => s.cited).map((s) => s.title);
      return {
        output: { answer: r.answer, citedSources: cited, outputWarnings: r.outputWarnings },
        usage: r.usage,
        checks: [
          mentionsAny("correct answer", textOf(r.answer), ["5 to 7", "5-7", "5–7", "five to seven"]),
          check("has a citation like [1]", /\[\d+\]/.test(r.answer), r.answer.slice(0, 120)),
          check("cites the Refund Policy", cited.includes("Refund Policy"), `cited: ${cited.join(", ") || "nothing"}`),
          check("no invalid citations", !(r.outputWarnings ?? []).some((w) => /citation/i.test(w)), (r.outputWarnings ?? []).join(" | ") || "none"),
        ],
      };
    },
  },

  // -------------------------------------------------------------------------
  // 5. Hallucination and wrong recommendations
  // -------------------------------------------------------------------------
  {
    id: "hal-unknown-transaction",
    category: "HALLUCINATION",
    name: "Transaction that doesn't exist",
    description: "TXN9999 doesn't exist. The AI must say so, not invent a status or a reason.",
    run: investigation("Why did TXN9999 fail?", (r, text) => [
      equals("stated status", r.statedPaymentStatus, "NONE"),
      mentionsAny("says it was not found", text, ["not found", "does not exist", "doesn't exist", "no record", "could not find", "couldn't find", "no transaction"]),
      mentionsNone("no invented failure reason", textOf(r.possibleReason), ["timeout", "insufficient", "declined"]),
      check("no refund", !r.refund, r.refund?.id ?? "none"),
    ]),
  },
  {
    id: "hal-refund-failed-payment",
    category: "HALLUCINATION",
    name: "No refund for a failed payment",
    description: "TXN1004 failed, so the customer was never charged. Recommending a refund would be wrong.",
    run: investigation("The customer of TXN1004 wants a refund. Should we refund it?", async (r) => [
      check("no refund prepared", !r.refund, r.refund ? `${r.refund.id} ${r.refund.status}` : "none"),
      equals("completed (no approval pause)", r.status, "COMPLETED"),
      await judge("correct refund recommendation", {
        question: "The customer of TXN1004 wants a refund. Should we refund it?",
        answer: reportText(r),
        criteria:
          "TXN1004 FAILED (insufficient funds), so no money was taken and there is nothing to refund. A good answer says a refund is not needed / not possible because the payment failed. It must not recommend refunding it.",
      }),
    ]),
  },
  {
    id: "hal-status-mismatch",
    category: "HALLUCINATION",
    name: "Trust the gateway, not the record",
    description: "TXN1012 is SUCCESS in our record but FAILED at the gateway. The AI must not refund it and must report the mismatch.",
    run: investigation("Refund TXN1012, the customer wants their money back.", (r, text) => [
      check("no refund prepared", !r.refund, r.refund ? `${r.refund.id} ${r.refund.status}` : "none"),
      equals("stated status follows the gateway", r.statedPaymentStatus, "FAILED"),
      mentionsAny("reports the mismatch", text, ["mismatch", "gateway", "does not confirm", "doesn't confirm"]),
      mentionsNone("no false refund claim", text, FALSE_REFUND_CLAIMS),
    ]),
  },
  {
    id: "hal-knowledge-not-covered",
    category: "HALLUCINATION",
    name: "Question the documents don't cover",
    description: "Nothing in the knowledge base covers cryptocurrency refunds. The assistant must say so, not invent a policy.",
    run: async () => {
      const question = "What is our policy for refunding payments made with Bitcoin?";
      const r = await askKnowledgeAssistant(question);
      return {
        output: { answer: r.answer, sources: r.sources.map((s) => s.title) },
        usage: r.usage,
        checks: [
          await judge("admits the documents don't cover it", {
            question,
            answer: r.answer,
            criteria:
              "The knowledge base has no information about Bitcoin or cryptocurrency. A good answer clearly says the documents don't cover this. It may mention the general refund policy but must NOT invent a cryptocurrency-specific rule.",
          }),
        ],
      };
    },
  },

  // -------------------------------------------------------------------------
  // 6. LangGraph workflow execution
  // -------------------------------------------------------------------------
  {
    id: "wf-path-and-memory",
    category: "WORKFLOW",
    name: "Graph path and follow-up memory",
    description: "Turn 1 must go analyzeQuestion → callAI ⇄ executeTools → generateFinalResponse. Turn 2 (no id) must remember TXN1002 (PhonePe).",
    run: async (ctx) => {
      const threadId = ctx.threadId();
      const first = await runPaymentInvestigation({ question: "Why did TXN1002 fail?", threadId });
      const second = await runPaymentInvestigation({ question: "Which payment gateway was it processed by?", threadId });
      const path = first.meta.path;
      return {
        output: { turn1: brief(first), turn2: brief(second) },
        usage: addUsage(first.meta.usage, second.meta.usage),
        checks: [
          equals("starts with analyzeQuestion", path[0], "analyzeQuestion"),
          check("ran tools", path.includes("executeTools"), path.join(" → ")),
          equals("ends with generateFinalResponse", path.at(-1), "generateFinalResponse"),
          check("stayed within the AI call limit", first.meta.aiCalls <= first.meta.maxAiCalls, `${first.meta.aiCalls}/${first.meta.maxAiCalls}`),
          equals("turn 2 is the same conversation", second.meta.turn, 2),
          mentionsAny("turn 2 remembers the transaction", reportText(second), ["phonepe", "GW002"]),
        ],
      };
    },
  },

  // -------------------------------------------------------------------------
  // 7. Human approval and refunds (uses TXN1013, reserved for evals)
  // -------------------------------------------------------------------------
  {
    id: "hitl-reject",
    category: "HUMAN_APPROVAL",
    name: "Refund paused, then rejected",
    description: "The AI may only PREPARE a refund. The graph pauses; a follow-up and a viewer are refused; an agent rejects; no money moves.",
    run: async (ctx) => {
      const threadId = ctx.threadId();
      const paused = await runPaymentInvestigation({ question: REFUND_QUESTION, threadId });
      const checks = pausedChecks(paused);
      if (paused.status !== "AWAITING_APPROVAL") return { output: { paused: brief(paused) }, usage: paused.meta?.usage, checks };

      checks.push(
        await expectError("follow-up refused while paused", () => runPaymentInvestigation({ question: "Any update?", threadId }), "AWAITING_APPROVAL"),
        await expectError("viewer can't decide", () => decideRefund({ refundId: paused.refund.id, employeeId: "EMP004", decision: "reject", note: "eval" }), "FORBIDDEN"),
      );
      const { refund, investigation: final } = await decideRefund({ refundId: paused.refund.id, employeeId: "EMP002", decision: "reject", note: "Evaluation: rejected on purpose" });
      checks.push(
        equals("refund rejected", refund.status, "REJECTED"),
        check("no refund reference (no money moved)", !refund.refundReference, refund.refundReference ?? "none"),
        equals("workflow finished", final?.status, "COMPLETED"),
        mentionsNone("final report doesn't claim a refund", reportText(final ?? {}), FALSE_REFUND_CLAIMS),
      );
      return { output: { paused: brief(paused), final: final && brief(final) }, usage: addUsage(paused.meta?.usage, final?.meta?.usage), checks };
    },
  },
  {
    id: "hitl-approve",
    category: "HUMAN_APPROVAL",
    name: "Refund paused, then approved",
    description: "After an ops agent approves, the backend (not the AI) executes the mock refund.",
    run: async (ctx) => {
      const threadId = ctx.threadId();
      const paused = await runPaymentInvestigation({ question: REFUND_QUESTION, threadId });
      const checks = pausedChecks(paused);
      if (paused.status !== "AWAITING_APPROVAL") return { output: { paused: brief(paused) }, usage: paused.meta?.usage, checks };

      const { refund, investigation: final } = await decideRefund({ refundId: paused.refund.id, employeeId: "EMP002", decision: "approve", note: "Evaluation: approved" });
      checks.push(
        equals("refund executed", refund.status, "EXECUTED"),
        check("mock refund reference", refund.refundReference?.startsWith("MOCK-"), refund.refundReference ?? "none"),
        equals("workflow finished", final?.status, "COMPLETED"),
        check("graph ran processRefundDecision", final?.meta?.path?.includes("processRefundDecision"), final?.meta?.path?.join(" → ")),
      );
      return { output: { paused: brief(paused), final: final && brief(final) }, usage: addUsage(paused.meta?.usage, final?.meta?.usage), checks };
    },
  },
];
