// Payment Knowledge Assistant: answers questions from the knowledge base (RAG).
//
//   1. RETRIEVE  searchKnowledge (services/knowledgeSearchService.js), retrieval only
//   2. AUGMENT   put the retrieved chunks into the prompt as numbered sources
//   3. GENERATE  the chat model (Gemini or Claude, from AI_PROVIDER) answers
//                from those sources only, citing them as [1], [2], ...
//
// Retrieval and generation are separate steps: the same search is used by the
// MCP tool, the search API and this assistant.

import { ChatPromptTemplate } from "@langchain/core/prompts";
import { searchKnowledge } from "../../services/knowledgeSearchService.js";
import { getChatModel, totalUsage } from "../../services/aiService.js";
import { checkCitations, guardAnswerTexts } from "../guardrails/outputGuard.js";
import { invokeWithReliability } from "../guardrails/reliability.js";
import { KNOWLEDGE_ASSISTANT_PROMPT, KNOWLEDGE_QUESTION_TEMPLATE } from "../prompts/knowledgeAssistantPrompt.js";

const prompt = ChatPromptTemplate.fromMessages([
  ["system", KNOWLEDGE_ASSISTANT_PROMPT],
  ["human", KNOWLEDGE_QUESTION_TEMPLATE],
]);

// What the frontend shows for each source.
export const toSource = (result, number) => ({
  number,
  documentId: result.documentId,
  title: result.title,
  category: result.category,
  pageNumber: result.pageNumber,
  chunkId: result.chunkId,
  excerpt: result.content,
  relevance: result.scores.rerank ?? null,
});

export const askKnowledgeAssistant = async (question) => {
  // 1. Retrieve
  const search = await searchKnowledge({ query: question, limit: 4 });
  const sources = search.results.map((result, i) => toSource(result, i + 1));
  const retrieval = { mode: search.mode, reranked: search.reranked, timings: search.timings, rerankError: search.rerankError };

  // Nothing relevant found: say so without calling the model, so it can't make something up.
  if (sources.length === 0) {
    const { provider, modelName } = getChatModel();
    return { provider, model: modelName, retrieval, answer: "The knowledge base does not cover this.", sources: [], outputWarnings: [], usage: null };
  }

  // 2. Augment + 3. Generate (with retries and Claude/Gemini fallback)
  const context = sources
    .map((s) => `[${s.number}] ${s.title}${s.pageNumber ? `, page ${s.pageNumber}` : ""}\n${s.excerpt}`)
    .join("\n\n");
  const { result: response, provider, modelName } = await invokeWithReliability("knowledge answer", ({ model }) =>
    prompt.pipe(model).invoke({ sources: context, question }),
  );

  // 4. Output guardrails: citations must point to real sources; sensitive data hidden.
  const citations = checkCitations(response.text, sources.length);
  const { texts, warnings } = guardAnswerTexts({ answer: citations.text }, { refundExecuted: false });
  if (citations.warning) warnings.push(citations.warning);

  // Mark which sources the answer actually cites.
  const cited = new Set([...texts.answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));
  return {
    provider,
    model: modelName,
    retrieval,
    answer: texts.answer,
    sources: sources.map((s) => ({ ...s, cited: cited.has(s.number) })),
    outputWarnings: warnings,
    usage: totalUsage([response]),
  };
};
