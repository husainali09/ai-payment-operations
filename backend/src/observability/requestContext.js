// Request context: an id and labels that follow one API request through every
// async call it makes (AsyncLocalStorage), so logs, AI-call records, tool-call
// records and errors can all be tied back to the request that caused them.
//
//   { requestId, feature, threadId }
//   feature: which AI feature is running, e.g. "investigation", "ask", "evaluation"

import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

const store = new AsyncLocalStorage();

export const getContext = () => store.getStore() ?? {};

// Runs fn with these fields added to the current context.
export const runInContext = (fields, fn) => store.run({ ...getContext(), ...fields }, fn);

// Adds fields to the current context (e.g. the threadId once it is known).
export const setContextFields = (fields) => {
  const context = store.getStore();
  if (context) Object.assign(context, fields);
};

export const newRequestId = () => randomUUID();
