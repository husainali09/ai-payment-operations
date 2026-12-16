// Output guardrails: check what the AI wrote before it reaches the user.
//
// The structure of an answer is already checked by zod (withStructuredOutput),
// and an invalid one is retried (reliability.js). These checks look at the
// content:
// 1. Sensitive data: unmasked emails, phone numbers, API keys or database URLs
//    are redacted.
// 2. False refund claims: the AI says a refund was made, but none was executed.
// 3. Payment status: the status the AI states must match the trusted gateway
//    status (paymentVerificationService.js). If not, the trusted one is shown.
// 4. Citations: [n] references must point to a source that was given.
// Each problem becomes a warning the frontend shows.

import { sameStatus } from "../../services/paymentVerificationService.js";

// ---------------------------------------------------------------------------
// 1. Sensitive data
// ---------------------------------------------------------------------------
const REDACTIONS = [
  {
    label: "email address",
    pattern: /\b([A-Za-z0-9])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g,
    replace: (match, first, domain) => (match.includes("***") ? match : `${first}***@${domain}`),
  },
  { label: "phone number", pattern: /(?<![\d*])(?:\+91[\s-]?)?[6-9]\d{5}(\d{4})(?!\d)/g, replace: (_m, last4) => `******${last4}` },
  { label: "API key", pattern: /\b(AIza[0-9A-Za-z_-]{20,}|sk-ant-[A-Za-z0-9_-]{10,}|sk-[A-Za-z0-9]{20,})\b/g, replace: () => "[REDACTED]" },
  { label: "database URL", pattern: /\bpostgres(?:ql)?:\/\/\S+/gi, replace: () => "[REDACTED]" },
];

export const redactSensitive = (text) => {
  let output = text;
  const redacted = [];
  for (const { label, pattern, replace } of REDACTIONS) {
    const next = output.replace(pattern, replace);
    if (next !== output) redacted.push(label);
    output = next;
  }
  return { text: output, redacted };
};

// ---------------------------------------------------------------------------
// 2. False refund claims
// ---------------------------------------------------------------------------
const REFUND_DONE = /\b(refund(ed)?|money)\b[^.]{0,60}\b(has been|have been|was|were|is)\b[^.]{0,20}\b(processed|issued|executed|completed|sent|credited|returned|done)\b|\b(has|have|was|were) (been )?refunded\b/i;
const NOT_DONE = /\b(not|no|never|will|would|once|after|until|pending|awaiting|if|cannot|can't)\b/i;

// True if a sentence says a refund already happened (and doesn't negate it).
const claimsRefundDone = (text) =>
  text.split(/(?<=[.!?])\s+/).some((sentence) => REFUND_DONE.test(sentence) && !NOT_DONE.test(sentence));

// ---------------------------------------------------------------------------
// Checks for a whole answer
// ---------------------------------------------------------------------------
// Redacts each text and checks refund claims. texts: { fieldName: string }.
// refundExecuted: whether a refund really was executed in this request.
// Returns { texts, warnings }.
export const guardAnswerTexts = (texts, { refundExecuted = false } = {}) => {
  const warnings = [];
  const output = {};
  const redactedKinds = new Set();
  for (const [field, value] of Object.entries(texts)) {
    if (Array.isArray(value)) {
      output[field] = value.map((item) => {
        const r = redactSensitive(item);
        r.redacted.forEach((k) => redactedKinds.add(k));
        return r.text;
      });
    } else if (typeof value === "string") {
      const r = redactSensitive(value);
      r.redacted.forEach((k) => redactedKinds.add(k));
      output[field] = r.text;
    } else {
      output[field] = value;
    }
  }
  if (redactedKinds.size) warnings.push(`Sensitive data was hidden in the AI's answer (${[...redactedKinds].join(", ")}).`);

  const allText = Object.values(output).flat().filter((v) => typeof v === "string").join(" ");
  if (!refundExecuted && claimsRefundDone(allText)) {
    warnings.push("The AI's answer sounds as if a refund was made, but no refund was executed. Only the Refund approvals page can execute refunds.");
  }
  return { texts: output, warnings };
};

// 3. The status the AI stated vs the trusted gateway status.
// Returns a warning, or null if they agree (or the AI stated none).
export const checkStatusClaim = (statedStatus, verification) => {
  if (!verification || !statedStatus || statedStatus === "NONE") return null;
  if (sameStatus(statedStatus, verification.gatewayStatus)) return null;
  return `The AI described ${verification.transactionId} as ${statedStatus}, but the trusted gateway report says ${verification.gatewayStatus}. The verified status is shown instead.`;
};

// 4. Removes [n] citations that don't match a source. Returns { text, warning }.
export const checkCitations = (text, sourceCount) => {
  const invalid = new Set();
  const cleaned = text.replace(/\[(\d+)\]/g, (match, n) => {
    const number = Number(n);
    if (number >= 1 && number <= sourceCount) return match;
    invalid.add(match);
    return "";
  });
  return {
    text: cleaned,
    warning: invalid.size ? `The AI cited sources that don't exist (${[...invalid].join(", ")}); they were removed.` : null,
  };
};
