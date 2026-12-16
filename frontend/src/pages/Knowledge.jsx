import { useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import { useApi } from "../hooks/useApi.js";
import { Card, EmptyState, ErrorBox, Loading, PageHeader, StatusBadge } from "../components/ui.jsx";
import { KnowledgeSources } from "../components/KnowledgeSources.jsx";
import { GuardrailsPanel } from "../components/Guardrails.jsx";
import { formatDateTime, humanize } from "../format.js";

// Knowledge Base: the documents the AI uses for RAG (retrieval-augmented generation).
// Upload PDF/TXT files, watch them being processed (extract → chunk → embed →
// store in pgvector), try the search on its own, and ask questions that are
// answered from the documents with source references.

const CATEGORIES = ["GATEWAY_DOCS", "FAILURE_REASONS", "TROUBLESHOOTING", "REFUND_POLICY", "RECONCILIATION", "OTHER"];
const SEARCH_MODES = {
  hybrid: "Hybrid (keyword + meaning)",
  semantic: "Semantic (meaning)",
  keyword: "Keyword (words)",
};
const EXAMPLE_QUESTIONS = [
  "A customer was charged twice. What should I do?",
  "What does gateway response code U30 mean?",
  "How long can a UPI payment stay pending?",
  "When should we escalate to a gateway?",
];

const formatSize = (bytes) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------
const UploadForm = ({ onUploaded }) => {
  const fileInput = useRef(null);
  const [file, setFile] = useState(null);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("TROUBLESHOOTING");
  const [state, setState] = useState({ busy: false, error: null });

  const submit = async (event) => {
    event.preventDefault();
    if (!file) return;
    const form = new FormData();
    form.append("file", file);
    form.append("category", category);
    if (title.trim()) form.append("title", title.trim());

    setState({ busy: true, error: null });
    try {
      await api.uploadKnowledge(form);
      setFile(null);
      setTitle("");
      fileInput.current.value = "";
      setState({ busy: false, error: null });
      onUploaded();
    } catch (error) {
      setState({ busy: false, error });
    }
  };

  return (
    <form className="stack" onSubmit={submit}>
      <div className="grid grid-3">
        <label className="approver">
          <span>File (PDF or TXT, up to 10 MB)</span>
          <input ref={fileInput} type="file" accept=".pdf,.txt,.md" onChange={(e) => setFile(e.target.files[0] ?? null)} />
        </label>
        <label className="approver">
          <span>Title (optional)</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Defaults to the file name" maxLength={200} />
        </label>
        <label className="approver">
          <span>Category</span>
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {humanize(c)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="page-actions">
        <button className="btn btn-primary" type="submit" disabled={!file || state.busy}>
          {state.busy ? "Uploading…" : "Upload"}
        </button>
        <span className="muted">Processing continues in the background; the status updates below.</span>
      </div>
      <ErrorBox error={state.error} />
    </form>
  );
};

// ---------------------------------------------------------------------------
// Document list
// ---------------------------------------------------------------------------
const DocumentStatus = ({ doc }) => (
  <>
    <StatusBadge status={doc.status} />
    {doc.status === "PROCESSING" && doc.stage && <div className="muted">{humanize(doc.stage)}…</div>}
    {doc.error && <div className="error">{doc.error}</div>}
  </>
);

const DocumentTable = ({ documents, onDelete, deleting }) =>
  documents.length === 0 ? (
    <EmptyState>No documents yet. Upload one above.</EmptyState>
  ) : (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Document</th>
            <th>Category</th>
            <th>Type</th>
            <th className="num">Size</th>
            <th className="num">Chunks</th>
            <th>Status</th>
            <th>Added</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {documents.map((doc) => (
            <tr key={doc.id}>
              <td>
                <strong>{doc.title}</strong>
                <div className="muted mono">
                  {doc.filename} · {doc.id}
                </div>
              </td>
              <td>{humanize(doc.category)}</td>
              <td>
                {doc.fileType.toUpperCase()}
                {doc.pageCount && <div className="muted">{doc.pageCount} pages</div>}
              </td>
              <td className="num">{formatSize(doc.sizeBytes)}</td>
              <td className="num">{doc.status === "READY" ? doc.chunkCount : "—"}</td>
              <td>
                <DocumentStatus doc={doc} />
              </td>
              <td>
                {formatDateTime(doc.createdAt)}
                <div className="muted">{doc.source === "seed" ? "starter document" : "uploaded"}</div>
              </td>
              <td>
                <button className="btn btn-danger" onClick={() => onDelete(doc)} disabled={deleting === doc.id}>
                  {deleting === doc.id ? "Deleting…" : "Delete"}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

// ---------------------------------------------------------------------------
// Ask (retrieval + AI answer with references)
// ---------------------------------------------------------------------------
const AskPanel = () => {
  const [question, setQuestion] = useState("");
  const [state, setState] = useState({ loading: false, error: null, result: null });

  const submit = async (event) => {
    event.preventDefault();
    setState({ loading: true, error: null, result: null });
    try {
      const { data } = await api.askKnowledge(question.trim());
      setState({ loading: false, error: null, result: data });
    } catch (error) {
      setState({ loading: false, error, result: null });
    }
  };

  const r = state.result;
  return (
    <div className="stack">
      <form className="stack" onSubmit={submit}>
        <textarea value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Ask about a policy, procedure or code" maxLength={500} aria-label="Question" />
        <div className="chips">
          {EXAMPLE_QUESTIONS.map((q) => (
            <button type="button" key={q} className="chip" onClick={() => setQuestion(q)}>
              {q}
            </button>
          ))}
        </div>
        <div className="page-actions">
          <button className="btn btn-primary" type="submit" disabled={state.loading || !question.trim()}>
            {state.loading ? "Searching and answering…" : "✦ Ask the knowledge base"}
          </button>
        </div>
      </form>
      {state.loading && <Loading label="Retrieving passages, then asking the AI…" />}
      <ErrorBox error={state.error} />
      {r && (
        <div className="stack">
          <div className="callout">
            <h3>Answer</h3>
            <p className="knowledge-answer">{r.answer}</p>
          </div>
          <GuardrailsPanel guardrails={r.guardrails} />
          <span className="ai-meta">
            {r.provider} · {r.model} · {r.retrieval.mode} search{r.retrieval.reranked ? " + reranking" : ""} · retrieval {r.retrieval.timings.totalMs} ms
            {r.usage && ` · ${r.usage.inputTokens} in / ${r.usage.outputTokens} out tokens`}
          </span>
          <h3 className="section-title">Sources</h3>
          <KnowledgeSources sources={r.sources} emptyText="No relevant passages were found, so the AI was not asked." />
        </div>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Search only (no AI answer): shows how retrieval ranks the chunks
// ---------------------------------------------------------------------------
const Score = ({ label, value, digits = 3 }) =>
  value == null ? null : (
    <span className="muted">
      {label} <span className="mono">{Number(value).toFixed(digits)}</span>
    </span>
  );

const SearchPanel = () => {
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState("hybrid");
  const [rerank, setRerank] = useState(true);
  const [state, setState] = useState({ loading: false, error: null, result: null });

  const submit = async (event) => {
    event.preventDefault();
    setState({ loading: true, error: null, result: null });
    try {
      const { data } = await api.searchKnowledge(query.trim(), mode, rerank);
      setState({ loading: false, error: null, result: data });
    } catch (error) {
      setState({ loading: false, error, result: null });
    }
  };

  const r = state.result;
  return (
    <div className="stack">
      <form className="stack" onSubmit={submit}>
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="e.g. money taken twice" maxLength={500} aria-label="Search query" />
        <div className="page-actions">
          <div className="segmented" role="tablist" aria-label="Search mode">
            {Object.entries(SEARCH_MODES).map(([key, label]) => (
              <button key={key} type="button" role="tab" aria-selected={mode === key} className={mode === key ? "active" : ""} onClick={() => setMode(key)}>
                {label}
              </button>
            ))}
          </div>
          <label className="muted">
            <input type="checkbox" checked={rerank} onChange={(e) => setRerank(e.target.checked)} /> Rerank with AI
          </label>
          <button className="btn btn-primary" type="submit" disabled={state.loading || !query.trim()}>
            {state.loading ? "Searching…" : "Search"}
          </button>
        </div>
      </form>
      <ErrorBox error={state.error} />
      {r && (
        <div className="stack">
          <span className="ai-meta">
            {r.candidatesFound} candidates · {r.results.length} shown · search {r.timings.searchMs} ms · total {r.timings.totalMs} ms
            {r.reranked && " · reranked by AI (results below 3/10 removed)"}
          </span>
          {r.rerankError && <p className="error">{r.rerankError}</p>}
          <GuardrailsPanel guardrails={r.guardrails} />
          {r.results.length === 0 ? (
            <EmptyState>No relevant passages.</EmptyState>
          ) : (
            <ol className="sources">
              {r.results.map((x, i) => (
                <li key={x.chunkId}>
                  <div className="source-head">
                    <span className="source-number">{i + 1}</span>
                    <strong>{x.title}</strong>
                    <span className="muted">chunk {x.chunkIndex + 1}</span>
                    <Score label="semantic" value={x.scores.semantic} />
                    <Score label="keyword" value={x.scores.keyword} />
                    <Score label="hybrid" value={x.scores.hybrid} digits={4} />
                    <Score label="rerank" value={x.scores.rerank} digits={0} />
                  </div>
                  <p className="source-excerpt">{x.content}</p>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------
export default function Knowledge() {
  const docs = useApi(() => api.knowledgeDocuments());
  const [deleting, setDeleting] = useState(null);
  const [deleteError, setDeleteError] = useState(null);
  const [tab, setTab] = useState("ask");

  // While a document is processing, refresh the list every 2 seconds.
  const processing = docs.data?.some((d) => d.status === "PROCESSING");
  useEffect(() => {
    if (!processing) return undefined;
    const timer = setInterval(docs.reload, 2000);
    return () => clearInterval(timer);
  }, [processing, docs.reload]);

  const remove = async (doc) => {
    if (!window.confirm(`Delete "${doc.title}" and its ${doc.chunkCount} chunks? The AI will no longer use it.`)) return;
    setDeleting(doc.id);
    setDeleteError(null);
    try {
      await api.deleteKnowledge(doc.id);
      docs.reload();
    } catch (error) {
      setDeleteError(error);
    } finally {
      setDeleting(null);
    }
  };

  const ready = docs.data?.filter((d) => d.status === "READY") ?? [];
  return (
    <div className="stack">
      <PageHeader
        title="Knowledge base"
        subtitle={
          docs.data
            ? `${ready.length} documents ready · ${ready.reduce((n, d) => n + d.chunkCount, 0)} chunks · used by the AI Investigator and the assistant below`
            : "Documents the AI uses to answer with company rules and procedures"
        }
      />

      <Card>
        <div className="stack">
          <div className="segmented" role="tablist" aria-label="Tool">
            <button type="button" role="tab" aria-selected={tab === "ask"} className={tab === "ask" ? "active" : ""} onClick={() => setTab("ask")}>
              Ask the knowledge base
            </button>
            <button type="button" role="tab" aria-selected={tab === "search"} className={tab === "search" ? "active" : ""} onClick={() => setTab("search")}>
              Search only (no AI answer)
            </button>
          </div>
          {tab === "ask" ? <AskPanel /> : <SearchPanel />}
        </div>
      </Card>

      <Card title="Upload a document">
        <UploadForm onUploaded={docs.reload} />
      </Card>

      <Card title="Documents" actions={processing && <span className="muted">Processing… refreshing</span>}>
        {docs.loading && !docs.data && <Loading />}
        <ErrorBox error={docs.error ?? deleteError} onRetry={docs.error ? docs.reload : undefined} />
        {docs.data && <DocumentTable documents={docs.data} onDelete={remove} deleting={deleting} />}
      </Card>
    </div>
  );
}
