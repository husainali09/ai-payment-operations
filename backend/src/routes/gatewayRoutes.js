import { Router } from "express";
import {
  getAllGateways,
  getGatewayById,
  getGatewayHealthStatus,
  getGatewayPaymentStatus,
} from "../controllers/gatewayController.js";

const router = Router();

router.get("/", getAllGateways);
// Must come before "/:id" routes so "transactions" isn't treated as a gateway id
router.get("/transactions/:transactionId", getGatewayPaymentStatus);
router.get("/:id/status", getGatewayHealthStatus);
router.get("/:id", getGatewayById);

export default router;
