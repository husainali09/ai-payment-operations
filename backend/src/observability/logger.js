// Structured logging: every log line is one JSON object (in production), so a
// log platform (Render, Railway, Datadog, Loki, CloudWatch ...) can search and
// filter by field: level, requestId, feature, route, status, durationMs ...
//
//   LOG_LEVEL   debug | info | warn | error   (default: info in production, debug otherwise)
//   LOG_FORMAT  json | pretty                 (default: json in production, pretty otherwise)
//
// Secrets never reach the logs: fields whose name looks like a key, token,
// password or connection string are replaced with "[redacted]".

import { getContext } from "./requestContext.js";

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const production = process.env.NODE_ENV === "production";
const minLevel = LEVELS[(process.env.LOG_LEVEL || (production ? "info" : "debug")).toLowerCase()] ?? LEVELS.info;
const asJson = (process.env.LOG_FORMAT || (production ? "json" : "pretty")).toLowerCase() === "json";

const SECRET_FIELD = /key|token|password|secret|authorization|cookie|database_url|connectionstring/i;

const clean = (value, depth = 0) => {
  if (value instanceof Error) {
    return { message: value.message, code: value.code, status: value.statusCode ?? value.status, ...(production ? {} : { stack: value.stack }) };
  }
  if (depth > 4 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => clean(v, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET_FIELD.test(k) ? "[redacted]" : clean(v, depth + 1)]));
};

const COLORS = { debug: "\x1b[90m", info: "\x1b[36m", warn: "\x1b[33m", error: "\x1b[31m" };

const write = (level, message, fields = {}) => {
  if (LEVELS[level] < minLevel) return;
  const { requestId, feature } = getContext();
  const entry = clean({ time: new Date().toISOString(), level, msg: message, requestId, feature, ...fields });
  // console.* is looked up on every call: the MCP server redirects console.log
  // to stderr, because its stdout carries the MCP protocol.
  const out = level === "error" || level === "warn" ? console.error : console.log;
  if (asJson) return out(JSON.stringify(entry));
  const { time, level: _l, msg, ...rest } = entry;
  const extras = Object.entries(rest)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : v}`)
    .join(" ");
  out(`${COLORS[level]}${time.slice(11, 19)} ${level.toUpperCase().padEnd(5)}\x1b[0m ${msg}${extras ? ` \x1b[90m${extras}\x1b[0m` : ""}`);
};

export const logger = {
  debug: (msg, fields) => write("debug", msg, fields),
  info: (msg, fields) => write("info", msg, fields),
  warn: (msg, fields) => write("warn", msg, fields),
  error: (msg, fields) => write("error", msg, fields),
};
