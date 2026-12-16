// AI endpoints. All of them use the LangChain chat model picked by AI_PROVIDER
// in .env (Gemini by default).
//   analyze-payment     -> LangChain chain (prompt template + structured output)
//   ask                 -> LangChain createAgent (ready-made tool-calling agent)
//   investigate-payment -> our own LangGraph workflow with conversation memory
// Every endpoint runs through the guardrails (ai/guardrails/index.js).

import { randomUUID } from "node:crypto";
import { analyzePayment } from "../services/paymentAnalysisService.js";
import { askPaymentAssistant } from "../ai/agents/paymentAssistantAgent.js";
import { runPaymentInvestigation } from "../ai/workflows/paymentInvestigationWorkflow.js";
import { guardUserInput, runWithGuardrails } from "../ai/guardrails/index.js";
import { setContextFields } from "../observability/requestContext.js";

// Sends the error's HTTP status (or 500), message and code (e.g. PROMPT_INJECTION).
const sendError = (res, label, error) => {
  res.locals.error = error; // 5xx errors are recorded by the request middleware (observability)
  const status = error.statusCode ?? 500;
  res.status(status).json({
    success: false,
    message: status === 500 ? "Something went wrong on the server. Please try again." : error.message,
    ...(error.code ? { code: error.code } : {}),
  });
};

// POST /api/ai/analyze-payment  { "transactionId": "TXN1002" }
export const analyzePaymentHandler = async (req, res) => {
  const transactionId = req.body?.transactionId;
  if (typeof transactionId !== "string" || !/^TXN\d{1,10}$/.test(transactionId)) {
    return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: "transactionId must look like TXN1002" });
  }

  try {
    const { result, guardrails } = await runWithGuardrails([], () => analyzePayment(transactionId), { input: transactionId });
    if (!result.analysis) {
      return res.status(404).json({ success: false, message: `Transaction with id '${transactionId}' not found` });
    }
    res.json({ success: true, provider: result.provider, model: result.model, data: result.analysis, usage: result.usage, guardrails });
  } catch (error) {
    sendError(res, "analyze-payment", error);
  }
};

// POST /api/ai/ask  { "question": "Why did transaction TXN1002 fail?" }
export const askHandler = async (req, res) => {
  try {
    const { text: question, warnings } = guardUserInput(req.body?.question);
    const { result, guardrails } = await runWithGuardrails(warnings, () => askPaymentAssistant(question), { input: question });
    res.json({
      success: true,
      provider: result.provider,
      model: result.model,
      data: { question, answer: result.answer, toolCalls: result.toolCalls, knowledgeSources: result.knowledgeSources, rounds: result.rounds, guardrails },
      usage: result.usage,
    });
  } catch (error) {
    sendError(res, "ask", error);
  }
};

// POST /api/ai/investigate-payment
//   { "question": "Why did transaction TXN1002 fail?" }                  -> starts a conversation
//   { "question": "What should we tell the customer?", "threadId": "…" } -> follow-up in it
// Runs the LangGraph workflow. The response's meta.threadId identifies the conversation.
const THREAD_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

export const investigatePaymentHandler = async (req, res) => {
  const { threadId } = req.body ?? {};
  try {
    const { text: question, warnings } = guardUserInput(req.body?.question);
    if (threadId !== undefined && (typeof threadId !== "string" || !THREAD_ID_PATTERN.test(threadId))) {
      return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: "threadId must be the value returned by a previous investigation" });
    }
    const conversationId = threadId ?? randomUUID();
    setContextFields({ threadId: conversationId }); // AI calls, tool calls and the run record get the thread id
    const { result, guardrails } = await runWithGuardrails(
      warnings,
      () => runPaymentInvestigation({ question, threadId: conversationId }),
      { input: question },
    );
    const { meta, ...investigation } = result;
    res.json({ success: true, data: { ...investigation, guardrails }, meta });
  } catch (error) {
    sendError(res, "investigate-payment", error);
  }
};
