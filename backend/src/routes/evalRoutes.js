import { Router } from "express";
import { casesHandler, startRunHandler, listRunsHandler, getRunHandler } from "../controllers/evalController.js";

const router = Router();

router.get("/cases", casesHandler);
router.post("/runs", startRunHandler);
router.get("/runs", listRunsHandler);
router.get("/runs/:id", getRunHandler);

export default router;
