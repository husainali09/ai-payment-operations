# Deploying PayOps

One service: the Express backend serves the API **and** the built React app
(same origin, so no CORS). PostgreSQL stays on Supabase.

```
Browser ──► https://your-app (one container: Dockerfile)
              ├─ /           React app (frontend/dist)
              ├─ /api/...    Express API + LangGraph + MCP server (child process)
              └─ background job worker (evaluations, document ingestion, cleanup)
                     │
                     ▼
            Supabase PostgreSQL + pgvector (data, checkpoints, monitoring, jobs)
```

## 1. Before you deploy

- **Database URL:** use Supabase's **Session pooler** connection string
  (Project → Connect → Session pooler). The direct `db.<project>.supabase.co`
  host is IPv6-only, and most hosts (Render, Railway) connect over IPv4.
- **There is no login.** Anyone with the URL can run AI requests (your API
  bill) and approve the mock refunds. Rate limits help, but keep the URL
  private or add authentication before sharing it.
- **One instance.** In-memory caches, rate-limit counters, the per-conversation
  lock and job recovery assume a single backend instance. Scaling out needs
  Redis (caches, rate limits) and job heartbeats.

## 2. Environment variables (set in the host, never commit them)

Required: `NODE_ENV=production`, `DATABASE_URL`, `AI_PROVIDER`, the key for it
(`GOOGLE_API_KEY` and/or `ANTHROPIC_API_KEY`). `GOOGLE_API_KEY` is also needed
for knowledge-base embeddings. All options: `backend/.env.example`.

In production the server **refuses to start** if a required one is missing,
and logs JSON lines (one object per line) that the host's log viewer can search.

## 3. Deploy (Render, Docker)

1. Put the project in a GitHub repository (`.env` files are git-ignored).
2. Render → New → Web Service → connect the repository → Runtime **Docker**.
3. Health check path: `/api/ready`.
4. Add the environment variables from step 2.
5. Deploy. The first start creates the tables and queues the starter documents.

Other hosts (Railway, Fly.io, a VM) work the same way: build the `Dockerfile`,
set the variables, expose `PORT`.

## 4. Test the deployment

```powershell
npm run smoke --prefix backend -- https://your-app.onrender.com
```

12 checks: health, database, frontend, API, every AI flow (analysis, agent +
MCP tools, RAG, LangGraph workflow), a guardrail, and that monitoring recorded
the calls. Then open **AI monitoring** in the app.

## 5. Operating it

| Need | Where |
|---|---|
| Is it up? | `/api/health` (process) and `/api/ready` (database) |
| What did a request do? | Every response has an `X-Request-Id`; search the logs for it |
| Cost, tokens, latency, errors | AI monitoring page |
| Quality after a prompt / model change | AI evaluation page (or `npm run eval`) |
| Old monitoring data | Deleted daily after `MONITORING_RETENTION_DAYS` (30) |
