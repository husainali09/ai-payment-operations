// Knowledge base documents: upload, processing (ingestion), listing, deleting.
//
// Ingestion pipeline for one document:
//   1. EXTRACTING  read the text out of the PDF (page by page) or TXT file
//   2. CHUNKING    split it into overlapping pieces of ~800 characters
//   3. EMBEDDING   turn every chunk into a vector with Gemini
//   4. STORING     save chunks + vectors in PostgreSQL (pgvector)
// The upload API saves the file and returns at once with status PROCESSING;
// the pipeline runs as a background job (src/jobs), so it survives a restart
// and is retried if it fails, and the document becomes READY (or FAILED).

import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { PDFParse } from "pdf-parse";
import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";
import { pool, SCHEMA } from "../db/database.js";
import { embedDocuments } from "../ai/providers/embeddingModel.js";
import { httpError } from "./aiService.js";
import { detectPromptInjection } from "../ai/guardrails/inputGuard.js";
import { enqueueJob } from "../jobs/jobQueue.js";
import { clearSearchCache } from "./knowledgeSearchService.js";
import { recordError } from "../observability/metrics.js";
import { logger } from "../observability/logger.js";

export const CATEGORIES = ["GATEWAY_DOCS", "FAILURE_REASONS", "TROUBLESHOOTING", "REFUND_POLICY", "RECONCILIATION", "OTHER"];
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

const SEED_FOLDER = new URL("../../knowledge/", import.meta.url);
const SEED_FILES = {
  "gateway-documentation.txt": { title: "Payment Gateway Integration Guide", category: "GATEWAY_DOCS" },
  "upi-failure-reasons.txt": { title: "Common UPI Failure Reasons", category: "FAILURE_REASONS" },
  "troubleshooting-procedures.txt": { title: "Payment Troubleshooting Procedures", category: "TROUBLESHOOTING" },
  "refund-policy.txt": { title: "Refund Policy", category: "REFUND_POLICY" },
  "reconciliation-guidelines.txt": { title: "Reconciliation Guidelines", category: "RECONCILIATION" },
};

// Chunking: RecursiveCharacterTextSplitter splits on paragraphs first, then
// lines, then sentences, then words, so chunks break at natural places. The
// overlap repeats the end of one chunk at the start of the next, so a sentence
// cut at a boundary still appears whole somewhere.
const splitter = new RecursiveCharacterTextSplitter({ chunkSize: 800, chunkOverlap: 120 });

const fileTypeOf = (filename) => {
  const ext = filename.toLowerCase().split(".").pop();
  if (ext === "pdf") return "pdf";
  if (ext === "txt" || ext === "md") return "txt";
  return null;
};

// ---------------------------------------------------------------------------
// Pipeline steps
// ---------------------------------------------------------------------------
// Step 1: [{ pageNumber, text }]. TXT files are one "page" without a number.
const extractText = async (buffer, fileType) => {
  if (fileType === "txt") return [{ pageNumber: null, text: buffer.toString("utf8") }];
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try {
    const parsed = await parser.getText();
    return parsed.pages.map((page) => ({ pageNumber: page.num, text: page.text }));
  } finally {
    await parser.destroy();
  }
};

// Step 2: [{ pageNumber, content }], page by page so every chunk keeps its page.
const chunkPages = async (pages) => {
  const chunks = [];
  for (const page of pages) {
    for (const content of await splitter.splitText(page.text.replace(/[ \t]+/g, " ").trim())) {
      if (content.trim().length > 30) chunks.push({ pageNumber: page.pageNumber, content: content.trim() });
    }
  }
  return chunks;
};

const setStage = (id, stage) => pool.query(`UPDATE ${SCHEMA}.knowledge_documents SET stage = $2 WHERE id = $1`, [id, stage]);

const processDocument = async (doc, buffer) => {
  try {
    await setStage(doc.id, "EXTRACTING");
    const pages = await extractText(buffer, doc.fileType);

    // Guardrail against indirect prompt injection: a document that tries to
    // give the AI instructions is rejected, because its text would later be
    // put in front of the AI as a "source".
    const injection = detectPromptInjection(pages.map((p) => p.text).join("\n"));
    if (injection.risk === "high") {
      throw new Error(`Blocked by AI guardrails: the document contains text that tries to instruct the AI (${injection.reasons.join("; ")}).`);
    }

    await setStage(doc.id, "CHUNKING");
    const chunks = await chunkPages(pages);
    if (chunks.length === 0) throw new Error("No text found in the file (a scanned PDF has no text to extract)");

    // Step 3: the title goes in front of each chunk before embedding, so a
    // chunk like "Step 2. ..." still carries what document it belongs to.
    await setStage(doc.id, "EMBEDDING");
    const vectors = await embedDocuments(chunks.map((c) => `${doc.title}\n\n${c.content}`));

    // Step 4: all chunks in one transaction, then mark the document READY.
    await setStage(doc.id, "STORING");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const [i, chunk] of chunks.entries()) {
        await client.query(
          `INSERT INTO ${SCHEMA}.knowledge_chunks (document_id, chunk_index, page_number, content, embedding)
           VALUES ($1, $2, $3, $4, $5::vector)`,
          [doc.id, i, chunk.pageNumber, chunk.content, `[${vectors[i].join(",")}]`],
        );
      }
      await client.query(
        `UPDATE ${SCHEMA}.knowledge_documents
         SET status = 'READY', stage = NULL, page_count = $2, chunk_count = $3, processed_at = now()
         WHERE id = $1`,
        [doc.id, doc.fileType === "pdf" ? pages.length : null, chunks.length],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    clearSearchCache(); // cached search results don't include this document yet
    logger.info("Document ready", { documentId: doc.id, chunks: chunks.length });
  } catch (error) {
    // The document may have been deleted meanwhile; then this updates nothing.
    await pool
      .query(`UPDATE ${SCHEMA}.knowledge_documents SET status = 'FAILED', stage = NULL, error = $2, processed_at = now() WHERE id = $1`, [
        doc.id,
        error.message.slice(0, 500),
      ])
      .catch(() => {});
    recordError({ source: "ingestion", error, route: doc.id });
    throw error; // the job queue retries it (a temporary embedding API error may pass)
  }
};

// Background job "knowledge-ingest": processes a stored upload.
export const ingestDocumentJob = {
  feature: "knowledge-ingest",
  run: async ({ documentId }) => {
    const { rows } = await pool.query(`SELECT * FROM ${SCHEMA}.knowledge_documents WHERE id = $1`, [documentId]);
    if (!rows[0]) return { skipped: "document was deleted" };
    if (rows[0].status === "READY") return { skipped: "already processed" };
    await pool.query(`UPDATE ${SCHEMA}.knowledge_documents SET status = 'PROCESSING', error = NULL WHERE id = $1`, [documentId]);
    await processDocument(toDocument(rows[0]), rows[0].file_data);
    return { documentId };
  },
};

// ---------------------------------------------------------------------------
// Public functions
// ---------------------------------------------------------------------------
const toDocument = (row) => ({
  id: row.id,
  title: row.title,
  filename: row.filename,
  fileType: row.file_type,
  category: row.category,
  sizeBytes: row.size_bytes,
  source: row.source,
  status: row.status,
  stage: row.stage,
  error: row.error,
  pageCount: row.page_count,
  chunkCount: row.chunk_count,
  createdAt: row.created_at,
  processedAt: row.processed_at,
});

// Saves the document as PROCESSING and starts the pipeline in the background.
export const addDocument = async ({ filename, buffer, title, category = "OTHER", source = "upload" }) => {
  const fileType = fileTypeOf(filename);
  if (!fileType) throw httpError("Only PDF and TXT files can be uploaded", 400);
  if (!CATEGORIES.includes(category)) throw httpError(`category must be one of ${CATEGORIES.join(", ")}`, 400);
  if (buffer.length === 0) throw httpError("The file is empty", 400);

  const contentHash = createHash("sha256").update(buffer).digest("hex");
  const existing = await pool.query(`SELECT id, title FROM ${SCHEMA}.knowledge_documents WHERE content_hash = $1`, [contentHash]);
  if (existing.rows[0]) throw httpError(`This file is already in the knowledge base as "${existing.rows[0].title}"`, 409);

  const id = `DOC-${randomUUID().slice(0, 8).toUpperCase()}`;
  const cleanTitle = (title?.trim() || filename.replace(/\.[^.]+$/, "")).slice(0, 200);
  // The file itself is stored too, so the background job can read it (and re-run).
  const { rows } = await pool.query(
    `INSERT INTO ${SCHEMA}.knowledge_documents (id, title, filename, file_type, category, size_bytes, content_hash, source, status, stage, file_data)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PROCESSING', 'QUEUED', $9) RETURNING *`,
    [id, cleanTitle, filename, fileType, category, buffer.length, contentHash, source, buffer],
  );

  await enqueueJob("knowledge-ingest", { documentId: id }, { maxAttempts: 3 });
  return toDocument(rows[0]);
};

export const listDocuments = async () => {
  const { rows } = await pool.query(
    `SELECT id, title, filename, file_type, category, size_bytes, source, status, stage, error, page_count, chunk_count, created_at, processed_at
     FROM ${SCHEMA}.knowledge_documents ORDER BY created_at DESC`,
  );
  return rows.map(toDocument);
};

// Deleting a document deletes its chunks too (ON DELETE CASCADE).
export const deleteDocument = async (id) => {
  const { rows } = await pool.query(`DELETE FROM ${SCHEMA}.knowledge_documents WHERE id = $1 RETURNING id, title, filename, file_type, category, size_bytes, source, status, stage, error, page_count, chunk_count, created_at, processed_at`, [id]);
  if (!rows[0]) throw httpError(`Document '${id}' not found`, 404);
  clearSearchCache(); // cached results may contain the deleted document
  return toDocument(rows[0]);
};

// On startup: if the knowledge base is empty, load the starter documents from
// backend/knowledge/. Processed by the background job worker like any upload.
export const seedKnowledgeBase = async () => {
  const { rows } = await pool.query(`SELECT count(*)::int AS n FROM ${SCHEMA}.knowledge_documents`);
  if (rows[0].n > 0) return 0;
  const files = (await readdir(SEED_FOLDER)).filter((name) => SEED_FILES[name]);
  for (const filename of files) {
    const buffer = await readFile(new URL(filename, SEED_FOLDER));
    await addDocument({ filename, buffer, ...SEED_FILES[filename], source: "seed" });
  }
  return files.length;
};
