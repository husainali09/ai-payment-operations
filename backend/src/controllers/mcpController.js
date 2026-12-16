// Read-only APIs for the MCP Tools page. Tools are only executed by the AI
// workflows, never directly from these endpoints.

import { listMcpTools, getMcpLogs } from "../ai/mcp/paymentMcpClient.js";

// GET /api/ai/mcp/tools - the tools the MCP server offers (tools/list)
export const mcpToolsHandler = async (_req, res) => {
  try {
    res.json({ success: true, data: await listMcpTools() });
  } catch (error) {
    res.status(503).json({ success: false, message: error.message });
  }
};

// GET /api/ai/mcp/logs - the latest MCP tool calls, newest first
export const mcpLogsHandler = (_req, res) => {
  res.json({ success: true, data: getMcpLogs() });
};
