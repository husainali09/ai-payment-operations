# AI Payment Operations & Reconciliation Agent

An AI agent that investigates failed payments, gateway issues and refunds for a payment operations team.

Ask a question such as *"Why did transaction TXN1002 fail?"*. The agent looks up the payment, checks the gateway, searches the company's payment policies and writes a report with its sources. If a refund is needed, the agent can only **prepare** it. An employee must approve it before anything happens.

> This is a demo project. The payments, customers and gateways are sample data, and refunds are simulated. No real gateway is contacted and no money moves.

## What it does

- **AI Investigator:** investigates a payment step by step and writes a structured report. Follow-up questions remember the conversation.
- **Refund approvals:** employees approve or reject the refunds the AI prepared, based on their role.
- **Knowledge base:** upload PDF or text policies, search them, and get answers that cite their sources.
- **Operations pages:** dashboard, transactions, customers and gateway health.
- **MCP tools:** shows the tools the AI can use, their permissions and the latest calls.
- **AI evaluation:** tests the AI with 19 cases and scores the results.
- **AI monitoring:** tokens, estimated cost, response times, errors and background jobs.

## How an investigation works

```mermaid
flowchart TD
    Q[Question] --> A[Find and check the IDs]
    A --> B[AI decides what to look up]
    B -->|needs data| T[Run MCP tools]
    T -->|more to check| B
    T -->|refund prepared| H{{Paused: an employee decides}}
    H --> D[Approved: simulated refund runs<br/>Rejected: refund is cancelled]
    B -->|has the answer| R[Final report]
    D --> R
    T -->|AI call limit reached| R
```

The workflow is built with LangGraph. Its state is saved in PostgreSQL, so a refund waiting for approval survives a server restart.

## The AI parts

| Part | How it is used |
| --- | --- |
| **LangGraph** | The investigation workflow: tool loop, pause for human approval, saved state |
| **LangChain** | A quick-answer agent with read-only tools, and structured output checked with Zod |
| **MCP** | A custom MCP server with 8 payment tools, running as its own process |
| **RAG** | Semantic search (pgvector) and keyword search combined, then reranked by the AI, with source citations |
| **Guardrails** | Prompt injection checks, masked contact details, tool permissions enforced in code, and payment status checked against the gateway |
| **Reliability** | Retries, then a switch to the other AI provider (Gemini or Claude) when its key is set |
| **Evaluation** | Code checks plus an LLM judge, covering tool choice, RAG, hallucination, workflow and human approval |

**Why the AI can't send money by itself:** no tool exists for approving or executing a refund. The backend runs a refund only after reading an employee's approval from the database, never from the AI's reply.

### The 8 MCP tools

| Tool | Permission |
| --- | --- |
| `get_transaction_details` | Read |
| `get_transaction_history` | Read |
| `get_customer_details` | Read |
| `get_customer_payment_history` | Read |
| `check_gateway_status` | Read |
| `search_payment_knowledge` | Read |
| `create_investigation_ticket` | Write |
| `prepare_refund_request` | Needs human approval |

## Tech stack

| Layer | Technology |
| --- | --- |
| Frontend | React 19, React Router 7, Vite 8 |
| Backend | Node.js, Express 5, Zod |
| AI | LangGraph, LangChain, Model Context Protocol SDK, Gemini, Claude |
| Database | PostgreSQL with pgvector (Supabase works) |
| Deployment | Docker: one container serves the API and the website |

## Project structure

```text
ai-payment-operations/
├── backend/
│   ├── knowledge/          Starter policy documents
│   ├── scripts/            Smoke test for a running server
│   └── src/
│       ├── ai/             Agents, workflow, MCP server and client, guardrails, prompts
│       ├── controllers/    Request handlers
│       ├── data/           Sample payments, customers, gateways and employees
│       ├── db/             Database setup (tables are created automatically)
│       ├── evals/          AI test cases and scoring
│       ├── jobs/           Background jobs
│       ├── observability/  Logs and metrics
│       ├── routes/         API routes
│       └── services/       Business logic
├── frontend/
│   └── src/                Pages, components and API calls
├── Dockerfile
└── DEPLOYMENT.md
```

## Run it on your computer

**You need**

- Node.js 22.12 or newer
- A PostgreSQL database with pgvector, such as a free Supabase project
- A Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey)
- Optional: an Anthropic API key, to use Claude

**1. Start the backend**

```bash
cd backend
npm install
cp .env.example .env
```

Open `backend/.env` and fill in `DATABASE_URL` and `GOOGLE_API_KEY`. Then run:

```bash
npm run dev
```

The backend runs on http://localhost:3000. The first start creates the tables and loads the starter documents.

**2. Start the frontend, in a second terminal**

```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:5173.

### Try these questions

- Why did transaction TXN1002 fail?
- Is TXN1003 still pending, and what should we do?
- What does our refund policy say about failed payments?

## Settings

Set these in `backend/.env`. All options are listed in [backend/.env.example](backend/.env.example).

| Name | What it is for |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string |
| `AI_PROVIDER` | `gemini` (default) or `claude` |
| `GOOGLE_API_KEY` | Gemini answers. The knowledge base always needs it |
| `ANTHROPIC_API_KEY` | Claude answers |

## Test it

Run these in the `backend` folder. Both make real AI calls.

```bash
npm run smoke   # 12 checks against the running backend
npm run eval    # the AI evaluation cases
```

## Deploy it

See [DEPLOYMENT.md](DEPLOYMENT.md). The app has no login, so add one before sharing a public link.

## Author

**Husain Aalwala**, [husainaalwala.tech](https://husainaalwala.tech)
