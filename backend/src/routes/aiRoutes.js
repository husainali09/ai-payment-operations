import { Router } from "express";
import { analyzePaymentHandler, askHandler, investigatePaymentHandler } from "../controllers/aiController.js";
import {
  pendingRefundsHandler,
  refundHistoryHandler,
  approveRefundHandler,
  rejectRefundHandler,
  ticketsHandler,
  employeesHandler,
} from "../controllers/refundController.js";
import { mcpToolsHandler, mcpLogsHandler } from "../controllers/mcpController.js";

const router = Router();

router.post("/analyze-payment", analyzePaymentHandler);
router.post("/ask", askHandler);
router.post("/investigate-payment", investigatePaymentHandler);

// Human-in-the-loop refund approval
router.get("/refunds/pending", pendingRefundsHandler);
router.get("/refunds/history", refundHistoryHandler);
router.post("/refunds/approve", approveRefundHandler);
router.post("/refunds/reject", rejectRefundHandler);
router.get("/tickets", ticketsHandler);
router.get("/employees", employeesHandler);

// Model Context Protocol
router.get("/mcp/tools", mcpToolsHandler);
router.get("/mcp/logs", mcpLogsHandler);

export default router;
