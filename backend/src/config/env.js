// Environment configuration, read once at startup and checked.
//
// In production (NODE_ENV=production) a missing required setting stops the
// server with a clear message instead of failing later on the first request.
// Values are never printed, only the names of missing ones.

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const list = (value) => (value ? value.split(",").map((v) => v.trim()).filter(Boolean) : []);

export const config = {
  env: process.env.NODE_ENV || "development",
  isProduction: process.env.NODE_ENV === "production",
  port: Number(process.env.PORT) || 3000,
  // Browser origins allowed to call the API from another domain (CORS). Not
  // needed when the backend serves the frontend itself (same origin).
  corsOrigins: list(process.env.CORS_ORIGIN),
  // Behind a hosting proxy (Render, Railway, Fly ...) the client IP is in
  // X-Forwarded-For; rate limiting needs the real IP. Number of proxy hops.
  trustProxy: Number(process.env.TRUST_PROXY ?? (process.env.NODE_ENV === "production" ? 1 : 0)),
  // The built React app (frontend/dist), served by the backend in production.
  frontendDist: process.env.FRONTEND_DIST || fileURLToPath(new URL("../../../frontend/dist", import.meta.url)),
};

export const shouldServeFrontend = () => process.env.SERVE_FRONTEND !== "false" && existsSync(config.frontendDist);

// Returns { errors, warnings } (lists of messages).
export const checkEnvironment = () => {
  const errors = [];
  const warnings = [];
  const provider = (process.env.AI_PROVIDER || "gemini").toLowerCase();
  const keyFor = { gemini: "GOOGLE_API_KEY", claude: "ANTHROPIC_API_KEY" };

  if (!keyFor[provider]) errors.push(`AI_PROVIDER must be "gemini" or "claude"`);
  else if (!process.env[keyFor[provider]]) errors.push(`${keyFor[provider]} is missing (needed for AI_PROVIDER=${provider})`);
  if (!process.env.GOOGLE_API_KEY) warnings.push("GOOGLE_API_KEY is missing: the knowledge base needs it for embeddings");
  if (!process.env.DATABASE_URL) {
    (config.isProduction ? errors : warnings).push("DATABASE_URL is missing: workflows, refunds, the knowledge base and monitoring need PostgreSQL");
  }
  if (process.env.AI_SIMULATE_FAILURE && process.env.AI_SIMULATE_FAILURE !== "off" && config.isProduction) {
    errors.push("AI_SIMULATE_FAILURE must be off in production");
  }
  if (config.isProduction && !shouldServeFrontend() && config.corsOrigins.length === 0) {
    warnings.push("The frontend is not served by this backend and CORS_ORIGIN is empty: browsers on another domain will be refused");
  }
  return { errors, warnings };
};
