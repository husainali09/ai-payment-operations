// Payment investigation workflow, built with LangGraph + LangChain,
// with human-in-the-loop approval for refunds.
//
//            ┌──────────────────┐
//   START ──►│ analyzeQuestion  │
//            └────────┬─────────┘
//                     ▼
//            ┌──────────────────┐  toolsCondition: "tools"  ┌──────────────┐
//            │      callAI      │ ────────────────────────► │ executeTools │
//            │                  │ ◄──────────────────────── │  (ToolNode)  │
//            └────────┬─────────┘     more investigation    └──────┬───────┘
//                     │ AI answered                                │ AI prepared a refund request
//                     │                                            ▼
//                     │                                 ┌────────────────────┐
//                     │                                 │   humanApproval    │ ◄─ interrupt(): the graph
//                     │                                 └─────────┬──────────┘    pauses here until an
//                     │                                           ▼               employee decides
//                     │                                 ┌───────────────────────┐
//                     │                                 │ processRefundDecision │ approved -> mock refund
//                     │                                 └─────────┬─────────────┘ rejected -> cancelled
//                     ▼                                           │
//            ┌───────────────────────┐ ◄──────────────────────────┘
//            │ generateFinalResponse │ ◄── also when the AI call limit is reached
//            └──────────┬────────────┘
//                       ▼
//                      END
//
// LangGraph / LangChain pieces used here:
// - StateGraph + MessagesAnnotation: the agent state (the conversation as LangChain messages)
// - Nodes, edges, conditional edges (toolsCondition + our own routing), a cycle
// - ToolNode (prebuilt): runs the tools the AI asked for. The tools come from
//   our MCP server (ai/mcp), so every tool call goes over MCP.
// - interrupt(): pauses the graph inside humanApproval and saves everything
// - Command({ resume }): the approve / reject API continues the paused graph
// - PostgresSaver: checkpoints in PostgreSQL, so a paused approval survives a
//   server restart, and conversations (threadId) persist
//
// Safeguards: the AI can only PREPARE a refund. Approval is recorded by the
// API in the database, and processRefundDecision reads the decision from the
// database (not from the AI) before the backend executes the mock refund.

import { StateGraph, Annotation, MessagesAnnotation, START, END, Command, interrupt } from "@langchain/langgraph";
import { ToolNode, toolsCondition } from "@langchain/langgraph/prebuilt";
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import transactions from "../../data/transactions.js";
import customers from "../../data/customers.js";
import gateways from "../../data/gateways.js";
import { getMcpTools, REFUND_TOOL_NAME } from "../mcp/paymentMcpClient.js";
import { toolCallLog, knowledgeSourcesFrom } from "../agents/toolCallLog.js";
import { getChatModel, httpError, totalUsage } from "../../services/aiService.js";
import { invokeWithReliability } from "../guardrails/reliability.js";
import { guardAnswerTexts, checkStatusClaim } from "../guardrails/outputGuard.js";
import { verifyPaymentStatus } from "../../services/paymentVerificationService.js";
import { AGENT_APPROVAL_LIMIT } from "../../services/employeeService.js";
import { executeRefund, getRefund } from "../../services/refundService.js";
import { checkpointer, isDatabaseReady } from "../../db/database.js";
import {
  PAYMENT_INVESTIGATION_PROMPT,
  INVESTIGATION_REPORT_INSTRUCTION,
  InvestigationReportSchema,
} from "../prompts/paymentInvestigationPrompt.js";

// The AI may call tools at most this many times per question. After that the
// workflow stops investigating and writes the report from what it has.
const MAX_AI_CALLS = 6;

// Optimization: a long conversation re-sends every earlier question, tool
// result and answer on every AI call, so cost and latency grow each turn.
// Only the last MAX_HISTORY_TURNS questions (with everything that followed
// them) are sent to the model; the full history stays in the checkpoint.
const MAX_HISTORY_TURNS = Number(process.env.AI_MAX_HISTORY_TURNS) || 3;
const isQuestion = (m) => m.type === "human" && !m.text.startsWith("[Backend note - refund");
const recentHistory = (messages) => {
  const starts = messages.flatMap((m, i) => (isQuestion(m) ? [i] : []));
  // Cutting at a question keeps every tool call together with its result.
  return starts.length > MAX_HISTORY_TURNS ? messages.slice(starts.at(-MAX_HISTORY_TURNS)) : messages;
};

// ---------------------------------------------------------------------------
// Agent state
// ---------------------------------------------------------------------------
const field = (defaultValue) => Annotation({ reducer: (_current, next) => next, default: () => defaultValue });

const InvestigationState = Annotation.Root({
  ...MessagesAnnotation.spec, // messages: every question, AI reply and tool result on this thread
  question: field(""), // the current question (the graph input)
  provider: field(null), // provider the conversation started with
  turn: field(0), // how many questions this thread has answered
  turnStart: field(0), // index in messages where the current question starts
  lastTransactionId: field(null), // transaction the previous answer was about
  refundRequestId: field(null), // refund request prepared for the current question, if any
  report: field(null), // structured report for the current question
  reportUsage: field(null), // token usage of the report call
});

// Messages of the current question only.
const currentTurn = (state) => state.messages.slice(state.turnStart);
const aiCallsThisTurn = (state) => currentTurn(state).filter((m) => m.type === "ai").length;

// The refund request id, if the latest batch of tool results contains a
// successful prepare_refund_request.
const preparedRefundId = (state) => {
  for (let i = state.messages.length - 1; i >= 0 && state.messages[i].type === "tool"; i--) {
    const message = state.messages[i];
    if (message.name === REFUND_TOOL_NAME && message.status !== "error") {
      return JSON.parse(message.text).refundRequestId;
    }
  }
  return null;
};

const lookUpTransaction = (transactionId) => {
  const t = transactions.find((item) => item.id === transactionId);
  if (!t) return null;
  const gateway = gateways.find((g) => g.id === t.gatewayId);
  return {
    id: t.id,
    amount: t.amount,
    currency: t.currency,
    paymentMethod: t.paymentMethod,
    status: t.status,
    failureReason: t.failureReason,
    gateway: { id: t.gatewayId, name: gateway?.name ?? null },
    gatewayReference: t.gatewayReference,
    customerId: t.customerId,
    createdAt: t.createdAt,
  };
};

// ---------------------------------------------------------------------------
// Node 1: analyzeQuestion
// Finds the ids the question mentions, checks them against our data, and adds
// the question to the conversation. No AI involved.
// ---------------------------------------------------------------------------
const analyzeQuestion = (state) => {
  const { provider } = getChatModel();
  if (state.provider && state.provider !== provider) {
    throw httpError(
      `This conversation was started with ${state.provider}, but AI_PROVIDER is now ${provider}. Start a new investigation.`,
      409,
    );
  }

  const question = state.question;
  const transactionIds = [...new Set((question.match(/\bTXN\d+\b/gi) ?? []).map((id) => id.toUpperCase()))];
  const customerIds = [...new Set((question.match(/\bCUS\d+\b/gi) ?? []).map((id) => id.toUpperCase()))];

  // A short note for the AI, so it doesn't waste a tool call on an id we
  // already know is missing, and understands follow-ups without ids.
  const notes = [
    ...transactionIds.map((id) => `${id}: ${transactions.some((t) => t.id === id) ? "exists" : "not found"}`),
    ...customerIds.map((id) => `${id}: ${customers.some((c) => c.id === id) ? "exists" : "not found"}`),
  ];
  if (notes.length === 0 && state.lastTransactionId) {
    notes.push(`no id given; the previous answer was about ${state.lastTransactionId}`);
  }
  const text = notes.length ? `${question}\n\n[Backend note - ids: ${notes.join("; ")}]` : question;

  return {
    messages: [new HumanMessage(text)], // appended by MessagesAnnotation's reducer
    provider,
    turnStart: state.messages.length,
    refundRequestId: null,
    report: null,
    reportUsage: null,
  };
};

// All MCP tools: the lookups, the knowledge base search, and the two that write records. There is
// deliberately NO tool that executes a refund: executeRefund lives in
// services/refundService.js and only runs after an employee approves.
const investigationTools = () => getMcpTools("investigation"); // permissions: guardrails/toolPolicy.js

// ---------------------------------------------------------------------------
// Node 2: callAI
// The chat model, with the MCP tools bound, reads the whole conversation and
// either requests tools or answers.
// ---------------------------------------------------------------------------
const callAI = async (state) => {
  const tools = await investigationTools();
  // Retries, then falls back to the other provider if needed (guardrails/reliability.js).
  const { result: response } = await invokeWithReliability("investigation step", ({ model }) =>
    model.bindTools(tools).invoke([new SystemMessage(PAYMENT_INVESTIGATION_PROMPT), ...recentHistory(state.messages)]),
  );
  return { messages: [response] };
};

// ---------------------------------------------------------------------------
// Node 3: executeTools
// LangGraph's prebuilt ToolNode: runs every tool call in the last AI message
// and appends ToolMessages. Each call goes to the MCP server, which validates
// the input and runs it. A failing or invalid call (e.g. a refund that breaks
// a safeguard) becomes an error ToolMessage for the AI to read.
// ---------------------------------------------------------------------------
const executeTools = async (state, config) => new ToolNode(await investigationTools()).invoke(state, config);

// Conditional edge after executeTools.
const routeAfterTools = (state) => {
  if (preparedRefundId(state)) return "humanApproval"; // a refund needs a human decision
  if (aiCallsThisTurn(state) >= MAX_AI_CALLS) return "generateFinalResponse"; // limit reached
  return "callAI"; // more investigation
};

// ---------------------------------------------------------------------------
// Node 4: humanApproval
// interrupt() stops the graph here and saves its state in PostgreSQL. The
// approve / reject API later resumes it with Command({ resume }).
// On resume LangGraph runs this node again from the top, and interrupt()
// then returns the resume value instead of pausing.
// ---------------------------------------------------------------------------
const humanApproval = (state) => {
  const refundRequestId = preparedRefundId(state);
  const resume = interrupt({ type: "refund_approval", refundRequestId });
  if (resume?.refundRequestId !== refundRequestId) {
    throw httpError(`This conversation is waiting for ${refundRequestId}, not ${resume?.refundRequestId}`, 409);
  }
  return { refundRequestId };
};

// ---------------------------------------------------------------------------
// Node 5: processRefundDecision
// Reads the employee's decision from the database (where the API recorded
// it). Approved -> the backend executes the MOCK refund. Rejected -> nothing
// happens. Either way a backend note tells the AI the outcome.
// ---------------------------------------------------------------------------
const processRefundDecision = async (state) => {
  let refund = await getRefund(state.refundRequestId);
  if (refund.status === "APPROVED") refund = await executeRefund(refund.id);

  const outcome = {
    EXECUTED: `was approved by ${refund.decidedBy} and executed as a mock refund (reference ${refund.refundReference}). No real money moved.`,
    REJECTED: `was rejected by ${refund.decidedBy}${refund.decisionNote ? ` (reason: ${refund.decisionNote})` : ""}. The request is cancelled and nothing was refunded.`,
    FAILED: `was approved by ${refund.decidedBy} but could not be executed: ${refund.failureReason}`,
  }[refund.status] ?? `is ${refund.status}.`;

  return { messages: [new HumanMessage(`[Backend note - refund ${refund.id} ${outcome}]`)] };
};

// ---------------------------------------------------------------------------
// Node 6: generateFinalResponse
// One more model call with structured output turns the investigation into the
// report the API returns.
// ---------------------------------------------------------------------------
const generateFinalResponse = async (state) => {
  // A report that doesn't match InvestigationReportSchema counts as a failed
  // attempt, so it is retried (and can fall back to the other provider).
  const { result } = await invokeWithReliability("final report", async ({ model }) => {
    const output = await model
      .withStructuredOutput(InvestigationReportSchema, { name: "investigation_report", method: "jsonSchema", includeRaw: true })
      .invoke([
        new SystemMessage(PAYMENT_INVESTIGATION_PROMPT),
        ...recentHistory(state.messages),
        new HumanMessage(INVESTIGATION_REPORT_INSTRUCTION),
      ]);
    if (!output.parsed) throw Object.assign(new Error("The AI did not return a valid report"), { retryable: true });
    return output;
  });

  const transactionId = lookUpTransaction(result.parsed.transactionId)?.id;
  return {
    report: result.parsed,
    reportUsage: result.raw.usage_metadata ?? null,
    turn: state.turn + 1, // counts answered questions only
    lastTransactionId: transactionId ?? state.lastTransactionId,
  };
};

// ---------------------------------------------------------------------------
// The graph
// ---------------------------------------------------------------------------
export const paymentInvestigationGraph = new StateGraph(InvestigationState)
  .addNode("analyzeQuestion", analyzeQuestion)
  .addNode("callAI", callAI)
  .addNode("executeTools", executeTools)
  .addNode("humanApproval", humanApproval)
  .addNode("processRefundDecision", processRefundDecision)
  .addNode("generateFinalResponse", generateFinalResponse)
  .addEdge(START, "analyzeQuestion")
  .addEdge("analyzeQuestion", "callAI")
  .addConditionalEdges("callAI", toolsCondition, {
    tools: "executeTools",
    [END]: "generateFinalResponse",
  })
  .addConditionalEdges("executeTools", routeAfterTools, ["callAI", "humanApproval", "generateFinalResponse"])
  .addEdge("humanApproval", "processRefundDecision")
  .addEdge("processRefundDecision", "generateFinalResponse")
  .addEdge("generateFinalResponse", END)
  .compile({ checkpointer }); // PostgresSaver

// ---------------------------------------------------------------------------
// Running the graph
// ---------------------------------------------------------------------------
const configFor = (threadId) => ({ configurable: { thread_id: threadId }, recursionLimit: 4 * MAX_AI_CALLS });

const requireDatabase = () => {
  if (!isDatabaseReady()) throw httpError("PostgreSQL is not available, so the investigation workflow is disabled", 503);
};

// The refund request a thread is paused on, or null.
const pendingApproval = async (config) => {
  const snapshot = await paymentInvestigationGraph.getState(config);
  const interrupts = snapshot.tasks.flatMap((task) => task.interrupts ?? []);
  return interrupts[0]?.value ?? null;
};

// Streams the graph (input = new question, or a Command to resume) and returns the API result.
const run = async (input, config) => {
  // stream "updates" yields one chunk per node as it finishes: that's the path.
  const path = [];
  for await (const update of await paymentInvestigationGraph.stream(input, { ...config, streamMode: "updates" })) {
    path.push(...Object.keys(update).filter((key) => !key.startsWith("__"))); // skip "__interrupt__"
  }

  const state = (await paymentInvestigationGraph.getState(config)).values;
  const paused = await pendingApproval(config);
  const turnMessages = currentTurn(state);
  const aiMessages = turnMessages.filter((m) => m.type === "ai");
  const refund = state.refundRequestId || paused ? await getRefund(state.refundRequestId ?? paused.refundRequestId) : null;

  const meta = {
    threadId: config.configurable.thread_id,
    turn: state.turn,
    provider: state.provider,
    model: getChatModel().modelName,
    aiCalls: aiMessages.length + (paused ? 0 : 1), // + the report call
    maxAiCalls: MAX_AI_CALLS + 1,
    path,
    usage: totalUsage([...aiMessages, { usage_metadata: paused ? null : state.reportUsage }]),
  };

  if (paused) {
    const managerNeeded = refund.amount > AGENT_APPROVAL_LIMIT;
    return {
      status: "AWAITING_APPROVAL",
      question: state.question,
      summary: `The AI prepared refund request ${refund.id} for ${refund.amount} ${refund.currency}. The investigation is paused until an employee approves or rejects it.`,
      transactionDetails: lookUpTransaction(refund.transactionId),
      statusVerification: verifyPaymentStatus(refund.transactionId),
      findings: [],
      possibleReason: refund.reason,
      recommendedAction: "Approve or reject the refund on the Refund approvals page.",
      refund,
      humanApproval: {
        required: true,
        reason: "Refunds move money, so a person must approve every one. The AI can only prepare the request.",
        whoCanApprove: managerNeeded ? "An ops manager (the amount is above the ops agent limit)" : "An ops agent or ops manager",
      },
      outputWarnings: [],
      toolsExecuted: toolCallLog(turnMessages),
      knowledgeSources: knowledgeSourcesFrom(turnMessages),
      meta,
    };
  }

  // Output guardrails: hide sensitive data, catch false refund claims, and
  // check the status the AI stated against the trusted gateway status.
  const report = state.report;
  const { texts, warnings } = guardAnswerTexts(
    { summary: report.summary, findings: report.findings, possibleReason: report.possibleReason, recommendedAction: report.recommendedAction },
    { refundExecuted: refund?.status === "EXECUTED" },
  );
  const transaction = lookUpTransaction(report.transactionId);
  const statusVerification = transaction ? verifyPaymentStatus(transaction.id) : null;
  const statusWarning = checkStatusClaim(report.statedPaymentStatus, statusVerification);
  if (statusWarning) warnings.push(statusWarning);
  if (statusVerification && !statusVerification.consistent) {
    warnings.push(
      `Status mismatch: our record says ${statusVerification.recordStatus} but the gateway says ${statusVerification.gatewayStatus}. The gateway is the trusted source.`,
    );
  }

  return {
    status: "COMPLETED",
    question: state.question,
    statedPaymentStatus: report.statedPaymentStatus, // what the AI said; statusVerification has the trusted one
    ...texts,
    transactionDetails: transaction,
    statusVerification,
    refund,
    humanApproval: null,
    outputWarnings: warnings,
    toolsExecuted: toolCallLog(turnMessages),
    knowledgeSources: knowledgeSourcesFrom(turnMessages),
    meta,
  };
};

// Duplicate-action prevention: one run at a time per conversation, so a double
// click (or two tabs) can't run the same thread twice in parallel.
const runningThreads = new Set();
const oneRunPerThread = async (threadId, fn) => {
  if (runningThreads.has(threadId)) {
    throw httpError("This conversation is already being processed. Wait for the current answer.", 409, "ALREADY_RUNNING");
  }
  runningThreads.add(threadId);
  try {
    return await fn();
  } finally {
    runningThreads.delete(threadId);
  }
};

// Asks one question. Pass the same threadId to ask a follow-up in the same conversation.
export const runPaymentInvestigation = async ({ question, threadId }) => {
  requireDatabase();
  const config = configFor(threadId);
  const paused = await pendingApproval(config);
  if (paused) {
    throw httpError(`This conversation is waiting for approval of refund ${paused.refundRequestId}. Approve or reject it first.`, 409, "AWAITING_APPROVAL");
  }
  return oneRunPerThread(threadId, () => run({ question }, config));
};

// Continues a conversation paused in humanApproval. Called by the approve /
// reject APIs AFTER they have recorded the decision in the database.
export const resumeInvestigation = async ({ threadId, refundRequestId }) => {
  requireDatabase();
  const config = configFor(threadId);
  const paused = await pendingApproval(config);
  if (paused?.refundRequestId !== refundRequestId) return null; // nothing waiting for this refund
  return oneRunPerThread(threadId, () => run(new Command({ resume: { refundRequestId } }), config));
};
