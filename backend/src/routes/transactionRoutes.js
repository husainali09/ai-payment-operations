import { Router } from "express";
import {
  getAllTransactions,
  getTransactionById,
  getTransactionHistory,
  getTransactionCustomer,
} from "../controllers/transactionController.js";

const router = Router();

router.get("/", getAllTransactions);
router.get("/:id/history", getTransactionHistory);
router.get("/:id/customer", getTransactionCustomer);
router.get("/:id", getTransactionById);

export default router;
