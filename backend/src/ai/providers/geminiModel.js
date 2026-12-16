// Gemini as a LangChain chat model. Used when AI_PROVIDER=gemini (the default).
// Set GEMINI_MODEL in .env to try another model when this one is busy.

import { ChatGoogleGenerativeAI } from "@langchain/google-genai";

export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

export const createGeminiModel = () =>
  new ChatGoogleGenerativeAI({
    model: process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL,
    apiKey: process.env.GOOGLE_API_KEY,
    maxOutputTokens: 8192, // cost guard: caps a runaway response (thinking counts too)
    maxRetries: 0, // retries and fallback are handled in ai/guardrails/reliability.js
  });
