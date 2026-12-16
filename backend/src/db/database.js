// PostgreSQL connection, tables and the LangGraph checkpointer.
//
// Everything this project stores lives in its own schema, payment_ops, so it
// never touches other tables in the same database:
//   refund_requests        refunds the AI prepared, and the human decision on each
//   refund_events          audit trail: requested / approved / rejected / executed / failed
//   investigation_tickets  follow-up tickets the AI opened
//   knowledge_documents    uploaded knowledge base files and their processing status
//   knowledge_chunks       pieces of those files, with an embedding (pgvector) and a full-text index
//   checkpoints, ...       LangGraph's own tables (created by PostgresSaver.setup)

import pg from "pg";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";

export const SCHEMA = "payment_ops";

// Size of each embedding vector. Must match the embedding model's output (see ai/providers/embeddingModel.js).
export const EMBEDDING_DIMENSIONS = 768;

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5 });

// Saves every LangGraph step, so a workflow paused for approval survives a
// server restart and can be resumed later.
export const checkpointer = new PostgresSaver(pool, undefined, { schema: SCHEMA });

const TABLES_SQL = `
CREATE SCHEMA IF NOT EXISTS ${SCHEMA};

CREATE TABLE IF NOT EXISTS ${SCHEMA}.refund_requests (
  id               TEXT PRIMARY KEY,
  thread_id        TEXT NOT NULL,                 -- the investigation conversation that is paused
  transaction_id   TEXT NOT NULL,
  customer_id      TEXT NOT NULL,
  amount           NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  currency         TEXT NOT NULL,
  reason           TEXT NOT NULL,                 -- the AI's reasoning
  question         TEXT,                          -- the question that led to it
  status           TEXT NOT NULL CHECK (status IN ('PENDING_APPROVAL', 'APPROVED', 'EXECUTED', 'REJECTED', 'FAILED')),
  requested_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by       TEXT,
  decided_at       TIMESTAMPTZ,
  decision_note    TEXT,
  refund_reference TEXT,
  executed_at      TIMESTAMPTZ,
  failure_reason   TEXT
);

-- Duplicate protection, enforced by the database itself:
-- a transaction can have only one refund that is waiting, approved or done,
CREATE UNIQUE INDEX IF NOT EXISTS refund_one_active_per_transaction
  ON ${SCHEMA}.refund_requests (transaction_id)
  WHERE status IN ('PENDING_APPROVAL', 'APPROVED', 'EXECUTED');
-- and a conversation can wait on only one approval at a time.
CREATE UNIQUE INDEX IF NOT EXISTS refund_one_pending_per_thread
  ON ${SCHEMA}.refund_requests (thread_id)
  WHERE status = 'PENDING_APPROVAL';

CREATE TABLE IF NOT EXISTS ${SCHEMA}.refund_events (
  id          BIGSERIAL PRIMARY KEY,
  refund_id   TEXT NOT NULL REFERENCES ${SCHEMA}.refund_requests (id),
  event       TEXT NOT NULL,                      -- REQUESTED, APPROVED, REJECTED, EXECUTED, FAILED
  actor       TEXT NOT NULL,                      -- "AI", the employee's name, or "system"
  note        TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ${SCHEMA}.investigation_tickets (
  id              TEXT PRIMARY KEY,
  thread_id       TEXT NOT NULL,
  transaction_id  TEXT,
  customer_id     TEXT,
  category        TEXT NOT NULL,
  priority        TEXT NOT NULL,
  title           TEXT NOT NULL,
  description     TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'OPEN',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---- Knowledge base (RAG) ----
CREATE EXTENSION IF NOT EXISTS vector;            -- pgvector: the vector type and similarity search

CREATE TABLE IF NOT EXISTS ${SCHEMA}.knowledge_documents (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  filename      TEXT NOT NULL,
  file_type     TEXT NOT NULL,                    -- pdf or txt
  category      TEXT NOT NULL,
  size_bytes    INTEGER NOT NULL,
  content_hash  TEXT NOT NULL UNIQUE,             -- the same file can't be uploaded twice
  source        TEXT NOT NULL DEFAULT 'upload',   -- 'seed' (backend/knowledge folder) or 'upload'
  status        TEXT NOT NULL CHECK (status IN ('PROCESSING', 'READY', 'FAILED')),
  stage         TEXT,                             -- while processing: EXTRACTING, CHUNKING, EMBEDDING, STORING
  error         TEXT,
  page_count    INTEGER,
  chunk_count   INTEGER NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at  TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS ${SCHEMA}.knowledge_chunks (
  id           BIGSERIAL PRIMARY KEY,
  document_id  TEXT NOT NULL REFERENCES ${SCHEMA}.knowledge_documents (id) ON DELETE CASCADE,
  chunk_index  INTEGER NOT NULL,
  page_number  INTEGER,                           -- PDFs only
  content      TEXT NOT NULL,
  embedding    vector(${EMBEDDING_DIMENSIONS}) NOT NULL,   -- meaning, for semantic search
  search_text  tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED  -- words, for keyword search
);

-- HNSW: fast approximate nearest-neighbour search by cosine distance
CREATE INDEX IF NOT EXISTS knowledge_chunks_embedding_idx
  ON ${SCHEMA}.knowledge_chunks USING hnsw (embedding vector_cosine_ops);
-- GIN: fast full-text (keyword) search
CREATE INDEX IF NOT EXISTS knowledge_chunks_search_idx
  ON ${SCHEMA}.knowledge_chunks USING gin (search_text);

-- ---- AI evaluation (src/evals) ----
CREATE TABLE IF NOT EXISTS ${SCHEMA}.eval_runs (
  id              TEXT PRIMARY KEY,
  batch_id        TEXT NOT NULL,                  -- runs started together (one per provider)
  provider        TEXT NOT NULL,
  model           TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('RUNNING', 'COMPLETED', 'FAILED')),
  total_cases     INTEGER NOT NULL DEFAULT 0,
  passed          INTEGER NOT NULL DEFAULT 0,
  failed          INTEGER NOT NULL DEFAULT 0,
  avg_score       NUMERIC(5, 4),                  -- 0..1
  avg_latency_ms  INTEGER,
  input_tokens    INTEGER NOT NULL DEFAULT 0,
  output_tokens   INTEGER NOT NULL DEFAULT 0,
  categories      JSONB,                          -- { CATEGORY: { total, passed, avgScore } }
  error           TEXT,
  started_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at     TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS ${SCHEMA}.eval_results (
  id          BIGSERIAL PRIMARY KEY,
  run_id      TEXT NOT NULL REFERENCES ${SCHEMA}.eval_runs (id) ON DELETE CASCADE,
  case_id     TEXT NOT NULL,
  category    TEXT NOT NULL,
  name        TEXT NOT NULL,
  passed      BOOLEAN NOT NULL,
  score       NUMERIC(5, 4) NOT NULL,             -- passed checks / all checks
  latency_ms  INTEGER NOT NULL,
  input_tokens  INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  checks      JSONB NOT NULL,                     -- [{ name, passed, detail }]
  output      JSONB,                              -- what the AI produced (shortened)
  error       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- ---- Observability (src/observability) ----
CREATE TABLE IF NOT EXISTS ${SCHEMA}.ai_calls (
  id             BIGSERIAL PRIMARY KEY,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  request_id     TEXT,                            -- the API request (or job) that made the call
  feature        TEXT NOT NULL,                   -- investigation, ask, knowledge-ask, evaluation ...
  thread_id      TEXT,
  step           TEXT NOT NULL,                   -- "investigation step", "final report", "embed query" ...
  provider       TEXT NOT NULL,
  model          TEXT NOT NULL,
  attempt        INTEGER NOT NULL DEFAULT 1,
  ok             BOOLEAN NOT NULL,
  latency_ms     INTEGER NOT NULL,
  input_tokens   INTEGER NOT NULL DEFAULT 0,
  output_tokens  INTEGER NOT NULL DEFAULT 0,
  cost_usd       NUMERIC(12, 6),                  -- estimate (config/aiPricing.js), NULL if no price
  error          TEXT
);
CREATE INDEX IF NOT EXISTS ai_calls_created_idx ON ${SCHEMA}.ai_calls (created_at);

CREATE TABLE IF NOT EXISTS ${SCHEMA}.tool_calls (
  id           BIGSERIAL PRIMARY KEY,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  request_id   TEXT,
  thread_id    TEXT,
  tool         TEXT NOT NULL,
  agent        TEXT,
  ok           BOOLEAN NOT NULL,
  blocked      BOOLEAN NOT NULL DEFAULT false,    -- stopped by a guardrail
  duration_ms  INTEGER NOT NULL,
  error        TEXT
);
CREATE INDEX IF NOT EXISTS tool_calls_created_idx ON ${SCHEMA}.tool_calls (created_at);

CREATE TABLE IF NOT EXISTS ${SCHEMA}.agent_runs (
  id             BIGSERIAL PRIMARY KEY,
  request_id     TEXT,
  feature        TEXT NOT NULL,
  thread_id      TEXT,
  status         TEXT NOT NULL,                   -- COMPLETED, AWAITING_APPROVAL, ERROR
  started_at     TIMESTAMPTZ NOT NULL,
  duration_ms    INTEGER NOT NULL,
  provider       TEXT,
  model          TEXT,
  ai_calls       INTEGER NOT NULL DEFAULT 0,
  tool_calls     INTEGER NOT NULL DEFAULT 0,
  input_tokens   INTEGER NOT NULL DEFAULT 0,
  output_tokens  INTEGER NOT NULL DEFAULT 0,
  cost_usd       NUMERIC(12, 6) NOT NULL DEFAULT 0,
  input          TEXT,                            -- the question (shortened)
  error          TEXT
);
CREATE INDEX IF NOT EXISTS agent_runs_started_idx ON ${SCHEMA}.agent_runs (started_at);

CREATE TABLE IF NOT EXISTS ${SCHEMA}.error_events (
  id           BIGSERIAL PRIMARY KEY,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  fingerprint  TEXT NOT NULL,                     -- same problem = same fingerprint (grouped on the dashboard)
  source       TEXT NOT NULL,                     -- http, ai, tool, job, ingestion, process
  code         TEXT,
  message      TEXT NOT NULL,
  route        TEXT,
  request_id   TEXT,
  stack        TEXT                               -- never sent to the browser
);
CREATE INDEX IF NOT EXISTS error_events_created_idx ON ${SCHEMA}.error_events (created_at);

-- ---- Background jobs (src/jobs) ----
CREATE TABLE IF NOT EXISTS ${SCHEMA}.jobs (
  id            TEXT PRIMARY KEY,
  type          TEXT NOT NULL,                    -- evaluation, knowledge-ingest, cleanup
  status        TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED')),
  payload       JSONB NOT NULL DEFAULT '{}',
  result        JSONB,
  error         TEXT,
  attempts      INTEGER NOT NULL DEFAULT 0,
  max_attempts  INTEGER NOT NULL DEFAULT 3,
  run_after     TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_by     TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at    TIMESTAMPTZ,
  finished_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS jobs_queue_idx ON ${SCHEMA}.jobs (status, run_after);

-- Uploaded files are kept so ingestion can run (and re-run) as a background job.
ALTER TABLE ${SCHEMA}.knowledge_documents ADD COLUMN IF NOT EXISTS file_data BYTEA;
`;

let ready = false;
export const isDatabaseReady = () => ready;

// Called once when the server starts. Safe to run again: everything is "IF NOT EXISTS".
export const setupDatabase = async () => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is missing in .env");
  await pool.query(TABLES_SQL);
  await checkpointer.setup();
  ready = true;
};
