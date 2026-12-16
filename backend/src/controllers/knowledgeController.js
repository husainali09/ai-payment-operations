// Knowledge base APIs (RAG).

import { isDatabaseReady } from "../db/database.js";
import { addDocument, listDocuments, deleteDocument, CATEGORIES } from "../services/knowledgeDocumentService.js";
import { searchKnowledge } from "../services/knowledgeSearchService.js";
import { askKnowledgeAssistant } from "../ai/agents/knowledgeAssistant.js";
import { guardUserInput, runWithGuardrails } from "../ai/guardrails/index.js";

const sendError = (res, error) => {
  res.locals.error = error; // 5xx errors are recorded by the request middleware (observability)
  const status = error.statusCode ?? 500;
  res.status(status).json({
    success: false,
    message: status === 500 ? "Something went wrong on the server. Please try again." : error.message,
    ...(error.code ? { code: error.code } : {}),
  });
};

// Wraps a handler: checks the database first and turns errors into JSON.
const handle = (fn) => async (req, res) => {
  if (!isDatabaseReady()) {
    return res.status(503).json({ success: false, message: "PostgreSQL is not available, so the knowledge base is disabled" });
  }
  try {
    await fn(req, res);
  } catch (error) {
    sendError(res, error);
  }
};

// POST /api/knowledge/upload  (multipart form: file, category, title?)
// Answers 202 at once; processing continues in the background.
export const uploadHandler = handle(async (req, res) => {
  if (!req.file) return res.status(400).json({ success: false, message: "Choose a PDF or TXT file to upload (form field 'file')" });
  // multer reads file names as latin1; convert so non-English names survive
  const filename = Buffer.from(req.file.originalname, "latin1").toString("utf8");
  const document = await addDocument({
    filename,
    buffer: req.file.buffer,
    title: req.body?.title,
    category: req.body?.category || "OTHER",
  });
  res.status(202).json({ success: true, data: document });
});

// GET /api/knowledge/documents
export const listHandler = handle(async (_req, res) => {
  res.json({ success: true, data: await listDocuments(), categories: CATEGORIES });
});

// DELETE /api/knowledge/documents/:id
export const deleteHandler = handle(async (req, res) => {
  res.json({ success: true, data: await deleteDocument(req.params.id) });
});

// POST /api/knowledge/search  { query, mode?: hybrid|semantic|keyword, rerank?: boolean, limit? }
// Retrieval only: returns the matching chunks with their scores, no AI answer.
export const searchHandler = handle(async (req, res) => {
  const { mode, rerank, limit } = req.body ?? {};
  const { text: query, warnings } = guardUserInput(req.body?.query, { field: "query", maxLength: 500 });
  const { result, guardrails } = await runWithGuardrails(warnings, () => searchKnowledge({ query, mode, rerank: rerank !== false, limit }), { input: query });
  res.json({ success: true, data: { ...result, guardrails } });
});

// POST /api/knowledge/ask  { question }
// Retrieval + generation: an answer with numbered source references.
export const askHandler = handle(async (req, res) => {
  const { text: question, warnings } = guardUserInput(req.body?.question, { maxLength: 500 });
  const { result, guardrails } = await runWithGuardrails(warnings, () => askKnowledgeAssistant(question), { input: question });
  res.json({ success: true, data: { ...result, guardrails } });
});
