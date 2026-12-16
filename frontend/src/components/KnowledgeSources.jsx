import { Link } from "react-router-dom";
import { humanize } from "../format.js";

// The knowledge base passages an AI answer was based on (RAG source references).
// sources: [{ number?, title, category, pageNumber, relevance, excerpt, cited? }]
export const KnowledgeSources = ({ sources, emptyText = null }) => {
  if (!sources?.length) return emptyText ? <p className="muted">{emptyText}</p> : null;
  return (
    <ol className="sources">
      {sources.map((s, i) => (
        <li key={s.chunkId ?? s.sourceId ?? i} className={s.cited === false ? "source-unused" : ""}>
          <div className="source-head">
            <span className="source-number">{s.number ?? i + 1}</span>
            <strong>{s.title}</strong>
            {s.pageNumber && <span className="muted">page {s.pageNumber}</span>}
            <span className="badge badge-neutral">{humanize(s.category)}</span>
            {s.relevance != null && <span className="muted">relevance {s.relevance}/10</span>}
            {s.cited === false && <span className="muted">· not cited</span>}
          </div>
          <details>
            <summary>Show passage</summary>
            <p className="source-excerpt">{s.excerpt}</p>
          </details>
        </li>
      ))}
    </ol>
  );
};

export const KnowledgeSourcesFooter = () => (
  <p className="muted">
    From the <Link to="/knowledge">knowledge base</Link>.
  </p>
);
