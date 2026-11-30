import { Router, type Response } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth.js";
import {
  listRevisions,
  respondToRevision,
  decideRevision,
  RevisionResponseError,
} from "../services/revision-response.service.js";
const router = Router();
const params = z.object({ researchId: z.string().uuid() });
const query = z.object({
  documentId: z.string().uuid().optional(),
  taskId: z.string().uuid().optional(),
});
function failure(error: unknown, res: Response) {
  if (error instanceof z.ZodError)
    return void res
      .status(400)
      .json({
        error: error.issues[0]?.message || "Invalid revision response.",
      });
  if (error instanceof RevisionResponseError)
    return void res.status(error.statusCode).json({ error: error.message });
  if (["P2034", "P2002"].includes((error as any)?.code))
    return void res
      .status(409)
      .json({
        error: "This revision response changed. Reload before trying again.",
      });
  console.error("Revision response failed", error);
  res.status(500).json({ error: "Unable to load or save revision responses." });
}
router.get("/research/:researchId/revisions", requireAuth, async (req, res) => {
  try {
    const { researchId } = params.parse(req.params);
    res.json(
      await listRevisions(researchId, req.user!, query.parse(req.query)),
    );
  } catch (error) {
    failure(error, res);
  }
});
router.post(
  "/research/:researchId/revisions/responses",
  requireAuth,
  async (req, res) => {
    try {
      const { researchId } = params.parse(req.params);
      res
        .status(201)
        .json({
          response: await respondToRevision(researchId, req.user!, req.body),
        });
    } catch (error) {
      failure(error, res);
    }
  },
);
router.post(
  "/research/:researchId/revisions/decisions",
  requireAuth,
  async (req, res) => {
    try {
      const { researchId } = params.parse(req.params);
      res.json({
        response: await decideRevision(researchId, req.user!, req.body),
      });
    } catch (error) {
      failure(error, res);
    }
  },
);
export default router;
