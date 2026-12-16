import { TOOL_POLICY } from "../guardrails/toolPolicy.js";

// Errors that mean a guardrail stopped the call (not that the tool broke).
const BLOCKED = /Permission denied|Limit reached|Blocked by the app|Look up .* first/i;

// Turns a list of LangChain messages into the tool log the frontend shows:
// [{ round, name, input, ok, permission, blocked, error? }], where round is the AI call that asked for it.
export const toolCallLog = (messages) => {
  const results = new Map(messages.filter((m) => m.type === "tool").map((m) => [m.tool_call_id, m]));
  const log = [];
  let round = 0;

  for (const message of messages) {
    if (message.type !== "ai") continue;
    round += 1;
    for (const call of message.tool_calls ?? []) {
      const result = results.get(call.id);
      const ok = result?.status !== "error";
      log.push({
        round,
        name: call.name,
        input: call.args,
        ok,
        permission: TOOL_POLICY[call.name]?.permission ?? "NONE",
        blocked: !ok && BLOCKED.test(result?.text ?? ""),
        ...(ok ? {} : { error: result?.text }),
      });
    }
  }
  return log;
};

// The knowledge base sources the AI read in these messages: every result of
// search_payment_knowledge, without duplicates. Shown as source references.
export const knowledgeSourcesFrom = (messages) => {
  const sources = new Map();
  for (const m of messages) {
    if (m.type !== "tool" || m.name !== "search_payment_knowledge" || m.status === "error") continue;
    try {
      for (const r of JSON.parse(m.text).results ?? []) if (!sources.has(r.sourceId)) sources.set(r.sourceId, r);
    } catch {
      // not JSON: ignore
    }
  }
  return [...sources.values()];
};
