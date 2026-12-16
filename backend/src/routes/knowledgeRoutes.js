import { Router } from "express";
import multer from "multer";
import { uploadHandler, listHandler, deleteHandler, searchHandler, askHandler } from "../controllers/knowledgeController.js";
import { MAX_FILE_BYTES } from "../services/knowledgeDocumentService.js";

const router = Router();

// Keep the uploaded file in memory (no temp files); the pipeline reads the buffer.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: 1 } });

// Runs multer and turns its errors (e.g. file too large) into a JSON 400.
const singleFile = (req, res, next) =>
  upload.single("file")(req, res, (error) => {
    if (!error) return next();
    const message = error.code === "LIMIT_FILE_SIZE" ? "The file is larger than 10 MB" : error.message;
    res.status(400).json({ success: false, message });
  });

router.post("/upload", singleFile, uploadHandler);
router.get("/documents", listHandler);
router.delete("/documents/:id", deleteHandler);
router.post("/search", searchHandler);
router.post("/ask", askHandler);

export default router;
