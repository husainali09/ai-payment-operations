// Rate limiting: protects the AI provider budget and the server from floods
// (a stuck script, a double-clicking user, or abuse). Counted per IP address.
//
//   aiLimiter       AI endpoints (each request can make several paid AI calls)
//   decisionLimiter refund approve / reject
//   apiLimiter      everything else under /api
//
// When a limit is hit the client gets 429 with code RATE_LIMITED and
// retryAfterSeconds, plus the standard RateLimit / Retry-After headers.

import { rateLimit } from "express-rate-limit";

const limiter = (limit, windowSeconds, what) =>
  rateLimit({
    windowMs: windowSeconds * 1000,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (req, res, _next, options) => {
      const retryAfterSeconds = Math.max(1, Math.ceil((req.rateLimit.resetTime - Date.now()) / 1000) || windowSeconds);
      res.status(options.statusCode).json({
        success: false,
        code: "RATE_LIMITED",
        message: `Too many ${what} requests (limit ${limit} per ${windowSeconds} seconds). Try again in ${retryAfterSeconds} seconds.`,
        retryAfterSeconds,
      });
    },
  });

export const aiLimiter = limiter(Number(process.env.AI_RATE_LIMIT_PER_MINUTE) || 15, 60, "AI");
export const decisionLimiter = limiter(30, 60, "refund decision");
export const apiLimiter = limiter(300, 60, "API");
