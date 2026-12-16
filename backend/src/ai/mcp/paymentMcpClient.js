// MCP client: connects our AI application to the Payment Operations MCP server.
//
//   agent / workflow ──► LangChain tools (made here) ──► MCP client ══ stdio ══► paymentMcpServer.js
//
// - Starts the MCP server as a separate child process the first time it is
//   needed, and reconnects if that process stops.
// - Asks the server which tools it has (tools/list) and turns each one into a
//   LangChain tool, so createAgent, bindTools and ToolNode can use it.
// - Calls tools on the server (tools/call). The conversation id and question go
//   in the request's _meta, which the AI never sees or controls.
// - Checks tool permissions (guardrails/toolPolicy.js) before every call.
// - Keeps a log of the latest tool calls for the MCP Tools page.

import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { tool } from "langchain";
import { getCurrentTaskInput } from "@langchain/langgraph";
import { TOOL_POLICY, PERMISSION_LEVELS, FORBIDDEN_FOR_AI, allowedTools, checkToolPermission } from "../guardrails/toolPolicy.js";
import { recordToolCall, recordError } from "../../observability/metrics.js";
import { getContext } from "../../observability/requestContext.js";
import { logger } from "../../observability/logger.js";

const SERVER_FILE = fileURLToPath(new URL("./paymentMcpServer.js", import.meta.url));
const MAX_LOGS = 100;

export const REFUND_TOOL_NAME = "prepare_refund_request";

// ---------------------------------------------------------------------------
// Connection
// ---------------------------------------------------------------------------
let connecting = null; // Promise<{ client, tools }> while connected
let connected = false;
export const isMcpConnected = () => connected;

const connect = async () => {
  const transport = new StdioClientTransport({
    command: process.execPath, // the same node that runs the backend
    args: [SERVER_FILE],
    env: process.env, // DATABASE_URL etc. for the server's services
    stderr: "inherit", // the server's logs appear in the backend console
  });
  const client = new Client({ name: "payment-operations-backend", version: "1.0.0" });
  client.onclose = () => {
    connecting = null; // the server process stopped: start a new one next time
    connected = false;
  };
  await client.connect(transport); // starts the process and does the MCP handshake
  connected = true;
  const { tools } = await client.listTools();
  return { client, tools };
};

const getConnection = () => {
  connecting ??= connect().catch((error) => {
    connecting = null;
    throw new Error(`Could not start the MCP server: ${error.message}`);
  });
  return connecting;
};

// ---------------------------------------------------------------------------
// Execution log (in memory, newest first, cleared when the backend restarts)
// ---------------------------------------------------------------------------
const logs = [];
let nextLogId = 1;

// Also saved in PostgreSQL (tool_calls) for the AI Monitoring page.
const addLog = (entry) => {
  logs.unshift({ id: nextLogId++, at: new Date().toISOString(), ...entry });
  logs.length = Math.min(logs.length, MAX_LOGS);
  recordToolCall(entry);
  logger.debug("Tool call", { tool: entry.tool, agent: entry.agent, ok: entry.ok, blocked: entry.blocked, durationMs: entry.durationMs });
};

// ---------------------------------------------------------------------------
// Calling a tool
// ---------------------------------------------------------------------------
// Checks the agent's permission (guardrails/toolPolicy.js), then calls the tool
// on the MCP server. Returns the tool's text result. Throws if the tool is not
// allowed or the server reports an error; the LangChain ToolNode turns that
// into an error ToolMessage for the AI to read.
export const callMcpTool = async (name, args, { agent, threadId = null, question = null, callsThisQuestion = 0 } = {}) => {
  const started = Date.now();
  const permission = TOOL_POLICY[name]?.permission ?? "NONE";
  const log = (fields) =>
    addLog({ tool: name, args, agent, permission, threadId, durationMs: Date.now() - started, blocked: false, ...fields });

  try {
    checkToolPermission(name, agent, callsThisQuestion);
  } catch (error) {
    log({ ok: false, blocked: true, error: error.message });
    throw error;
  }

  let result;
  try {
    const { client } = await getConnection();
    result = await client.callTool({ name, arguments: args, _meta: { threadId, question, requestId: getContext().requestId ?? null } });
  } catch (error) {
    log({ ok: false, error: error.message });
    recordError({ source: "tool", error, route: name }); // the MCP server itself failed, not just the tool input
    throw error;
  }

  const text = result.content?.filter((part) => part.type === "text").map((part) => part.text).join("\n") ?? "";
  if (result.isError) {
    log({ ok: false, error: text });
    throw new Error(text);
  }
  log({ ok: true, result: result.structuredContent ?? text });
  return text;
};

// ---------------------------------------------------------------------------
// Application-side checks (they need the conversation, which the server can't see)
// ---------------------------------------------------------------------------
// The graph state when called inside LangGraph (ToolNode / createAgent), else null.
const graphState = () => {
  try {
    return getCurrentTaskInput();
  } catch {
    return null;
  }
};

// Messages of the current question (the investigation state marks where it starts).
const currentQuestionMessages = (state) => (state?.messages ?? []).slice(state?.turnStart ?? 0);

// True if an earlier tool result in this conversation already gave the AI
// this transaction's record, so the refund amount isn't a guess.
const hasSeenTransaction = (state, transactionId) =>
  (state?.messages ?? []).some(
    (m) => m.type === "tool" && m.name === "get_transaction_details" && m.status !== "error" && m.text.includes(`"id":"${transactionId}"`),
  );

// Successful calls of a tool for the current question (for the per-question limits).
const successfulCalls = (state, toolName) =>
  currentQuestionMessages(state).filter((m) => m.type === "tool" && m.name === toolName && m.status !== "error").length;

// ---------------------------------------------------------------------------
// MCP tools as LangChain tools
// ---------------------------------------------------------------------------
// The server's JSON schema becomes the tool schema the model sees. The server
// validates every call against its own zod schema.
const toLangChainTool = (mcpTool, agent) =>
  tool(
    async (args, config) => {
      const state = graphState();
      const threadId = config?.configurable?.thread_id ?? null;
      if (mcpTool.name === REFUND_TOOL_NAME && !hasSeenTransaction(state, args.transactionId)) {
        const message = `Look up ${args.transactionId} with get_transaction_details first and wait for the result, then request the refund using the real payment amount.`;
        addLog({ tool: mcpTool.name, args, agent, permission: "APPROVAL", threadId, durationMs: 0, ok: false, blocked: true, error: `Blocked by the app: ${message}` });
        throw new Error(message);
      }
      return callMcpTool(mcpTool.name, args, {
        agent,
        threadId,
        question: state?.question ?? null,
        callsThisQuestion: successfulCalls(state, mcpTool.name),
      });
    },
    { name: mcpTool.name, description: mcpTool.description, schema: mcpTool.inputSchema },
  );

// LangChain tools for one agent: only the tools its permissions allow
// ("ask" or "investigation", see guardrails/toolPolicy.js).
export const getMcpTools = async (agent) => {
  const { tools } = await getConnection();
  const allowed = allowedTools(agent, tools.map((t) => t.name));
  return tools.filter((t) => allowed.includes(t.name)).map((t) => toLangChainTool(t, agent));
};

// ---------------------------------------------------------------------------
// For the MCP Tools page
// ---------------------------------------------------------------------------
export const listMcpTools = async () => {
  const { client, tools } = await getConnection();
  return {
    server: client.getServerVersion(), // { name, version } from the handshake
    tools: tools.map(({ name, title, description, inputSchema, annotations }) => ({
      name,
      title,
      description,
      inputSchema,
      annotations,
      // The app's permission policy for this tool (null = not allowed for any agent)
      policy: TOOL_POLICY[name] ? { ...TOOL_POLICY[name], label: PERMISSION_LEVELS[TOOL_POLICY[name].permission] } : null,
    })),
    forbiddenForAi: FORBIDDEN_FOR_AI,
  };
};

export const getMcpLogs = () => logs;

// Graceful shutdown: stops the MCP server child process.
export const closeMcpClient = async () => {
  if (!connecting) return;
  try {
    const { client } = await connecting;
    await client.close();
  } catch {
    // already closed
  }
};
