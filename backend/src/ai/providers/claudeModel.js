// Claude as a LangChain chat model. Used when AI_PROVIDER=claude.
// Set CLAUDE_MODEL in .env to use another Claude model.

import { ChatAnthropic } from "@langchain/anthropic";

export const DEFAULT_CLAUDE_MODEL = "claude-opus-5-5";

export const createClaudeModel = () =>
  new ChatAnthropic({
    model: process.env.CLAUDE_MODEL || DEFAULT_CLAUDE_MODEL,
    apiKey: process.env.ANTHROPIC_API_KEY,
    maxTokens: 16000,
    outputConfig: { effort: "medium" },
    maxRetries: 0, // retries and fallback are handled in ai/guardrails/reliability.js
  });
