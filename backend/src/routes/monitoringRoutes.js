import { Router } from "express";
import { overviewHandler, agentRunsHandler, errorsHandler, jobsHandler } from "../controllers/monitoringController.js";

const router = Router();

router.get("/overview", overviewHandler);
router.get("/agent-runs", agentRunsHandler);
router.get("/errors", errorsHandler);
router.get("/jobs", jobsHandler);

export default router;
