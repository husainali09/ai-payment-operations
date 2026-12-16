// An employee's approve / reject decision on a refund request, in order:
//   0. check the employee's role may take this decision (employeeService.js)
//   1. record the decision in PostgreSQL (only succeeds if still PENDING_APPROVAL)
//   2. resume the paused LangGraph workflow, which executes the mock refund
//      (approved) or cancels it (rejected), then writes the final report
// Used by the Refund approvals API and by the AI evaluation suite.

import { approveRefundRequest, rejectRefundRequest, executeRefund, getRefund } from "./refundService.js";
import { authorizeRefundDecision, displayName } from "./employeeService.js";
import { httpError } from "./aiService.js";
import { resumeInvestigation } from "../ai/workflows/paymentInvestigationWorkflow.js";

// decision: "approve" | "reject". Returns { refund, investigation, warning }.
export const decideRefund = async ({ refundId, employeeId, decision, note = null }) => {
  // 0. Throws 403 if this employee may not take this decision.
  const pending = await getRefund(refundId);
  if (!pending) throw httpError(`Refund request '${refundId}' not found`, 404);
  const employee = authorizeRefundDecision(employeeId, decision, pending);

  // 1. Record the human decision. Throws 404 / 409 if it can't be decided.
  const recordDecision = decision === "approve" ? approveRefundRequest : rejectRefundRequest;
  const refund = await recordDecision(pending.id, displayName(employee), note);

  // 2. Resume the paused investigation.
  let investigation = null;
  let warning = null;
  try {
    investigation = await resumeInvestigation({ threadId: refund.threadId, refundRequestId: refund.id });
  } catch (error) {
    warning = `Decision saved, but the investigation could not finish: ${error.message}`;
  }

  // An approved refund is always executed, even if the workflow couldn't run.
  let latest = await getRefund(refund.id);
  if (latest.status === "APPROVED") latest = await executeRefund(latest.id);
  return { refund: latest, investigation, warning };
};
