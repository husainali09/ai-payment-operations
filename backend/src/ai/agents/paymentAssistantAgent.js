// Quick-answer agent for POST /api/ai/ask, built with LangChain's createAgent.
//
// createAgent is LangChain's ready-made tool-calling agent (a small LangGraph
// graph inside): model -> tools -> model -> ... until the model answers.
// Middleware adds behaviour around it:
// - modelCallLimitMiddleware stops it after MAX_AI_CALLS model calls.
// - reliabilityMiddleware sends every model call through our retry and
//   Claude/Gemini fallback logic (guardrails/reliability.js).
// Its tools come from the MCP server: only the read-only ones (guardrails/toolPolicy.js).

import { createAgent, createMiddleware, modelCallLimitMiddleware } from "langchain";
import { getMcpTools } from "../mcp/paymentMcpClient.js";
import { toolCallLog, knowledgeSourcesFrom } from "./toolCallLog.js";
import { PAYMENT_ASSISTANT_PROMPT } from "../prompts/paymentAssistantPrompt.js";
import { getChatModel, totalUsage } from "../../services/aiService.js";
import { invokeWithReliability } from "../guardrails/reliability.js";
import { guardAnswerTexts } from "../guardrails/outputGuard.js";

const MAX_AI_CALLS = 6;

// wrapModelCall wraps each model call the agent makes. handler(request) runs
// the call; we run it with the model of whichever provider is being tried.
const reliabilityMiddleware = createMiddleware({
  name: "ReliabilityMiddleware",
  wrapModelCall: async (request, handler) => {
    const { result } = await invokeWithReliability("assistant step", ({ model }) => handler({ ...request, model }));
    return result;
  },
});

export const askPaymentAssistant = async (question) => {
  const { provider, modelName, model } = getChatModel();
  const tools = await getMcpTools("ask"); // read-only tools only

  const agent = createAgent({
    model,
    tools,
    systemPrompt: PAYMENT_ASSISTANT_PROMPT,
    middleware: [modelCallLimitMiddleware({ runLimit: MAX_AI_CALLS, exitBehavior: "end" }), reliabilityMiddleware],
  });

  const state = await agent.invoke({ messages: [{ role: "user", content: question }] });

  // Output guardrails. This agent has no refund tool, so any "refund was made" claim is false.
  const { texts, warnings } = guardAnswerTexts({ answer: state.messages.at(-1).text }, { refundExecuted: false });

  const aiMessages = state.messages.filter((m) => m.type === "ai");
  return {
    provider,
    model: modelName,
    answer: texts.answer,
    outputWarnings: warnings,
    toolCalls: toolCallLog(state.messages),
    knowledgeSources: knowledgeSourcesFrom(state.messages),
    rounds: aiMessages.length,
    usage: totalUsage(aiMessages),
  };
};
