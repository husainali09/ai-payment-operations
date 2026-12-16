// Embedding model for the knowledge base (RAG).
//
// An embedding turns text into a list of numbers (a vector) that captures its
// meaning: texts about the same thing get vectors that point the same way.
//
// Embeddings ALWAYS use Gemini, whichever provider (AI_PROVIDER) writes the
// answers: Claude has no embedding model, and stored chunks and search queries
// must be embedded by the same model to be comparable.
//
// taskType tells Gemini how the vector will be used, which improves search:
//   RETRIEVAL_DOCUMENT for the chunks we store, RETRIEVAL_QUERY for questions.

import { GoogleGenerativeAIEmbeddings } from "@langchain/google-genai";
import { EMBEDDING_DIMENSIONS } from "../../db/database.js";
import { createCache } from "../../utils/ttlCache.js";
import { recordAiCall } from "../../observability/metrics.js";

const EMBEDDING_MODEL = "gemini-embedding-001";

const create = (taskType) => {
  if (!process.env.GOOGLE_API_KEY) {
    throw new Error("GOOGLE_API_KEY is missing in .env. The knowledge base needs it for embeddings, even when AI_PROVIDER=claude.");
  }
  return new GoogleGenerativeAIEmbeddings({
    model: EMBEDDING_MODEL,
    apiKey: process.env.GOOGLE_API_KEY,
    outputDimensionality: EMBEDDING_DIMENSIONS, // 768 instead of the default 3072: smaller, faster, indexable
    taskType,
  });
};

// LangChain may return an empty vector for a batch that failed, so check every one.
const checked = (vectors) => {
  for (const vector of vectors) {
    if (vector?.length !== EMBEDDING_DIMENSIONS) throw new Error("The embedding model did not return a vector for every chunk");
  }
  return vectors;
};

// Embedding calls are recorded for the AI Monitoring page. The API reports no
// token counts for embeddings, so they are estimated (about 4 characters per token).
const tracked = async (step, texts, embed) => {
  const started = Date.now();
  const inputTokens = Math.ceil(texts.reduce((n, t) => n + t.length, 0) / 4);
  try {
    const vectors = checked(await embed());
    recordAiCall({ step, provider: "gemini", model: EMBEDDING_MODEL, latencyMs: Date.now() - started, inputTokens, ok: true });
    return vectors;
  } catch (error) {
    recordAiCall({ step, provider: "gemini", model: EMBEDDING_MODEL, latencyMs: Date.now() - started, ok: false, error: error.message });
    throw error;
  }
};

export const embedDocuments = (texts) => tracked("embed documents", texts, () => create("RETRIEVAL_DOCUMENT").embedDocuments(texts));

// Cache: the same question gets the same vector, so it is embedded only once
// per hour (saves an API call and ~300 ms on every repeated search).
const queryCache = createCache({ name: "Query embeddings", description: "Vector of each search query", ttlMs: 60 * 60 * 1000, maxEntries: 1000 });
export const embedQuery = async (text) =>
  (await queryCache.wrap(text, async () => (await tracked("embed query", [text], async () => [await create("RETRIEVAL_QUERY").embedQuery(text)]))[0])).value;
export const embeddingModelName = () => `${EMBEDDING_MODEL} (${EMBEDDING_DIMENSIONS} dimensions)`;
