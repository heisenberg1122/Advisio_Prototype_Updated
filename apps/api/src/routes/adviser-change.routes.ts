import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { requireAuth } from "../middleware/auth.js";
import {
  adviserEligibilitySelect,
  hasEligibleAdviserAccount,
  adviserIdentitySelect,
} from "../lib/adviser-eligibility.js";
import { countActiveAdviseeGroups } from "../lib/adviser-capacity.js";
import {
  changeInclude,
  coordinatorChangeScope,
  createAdviserChange,
  reviewAdviserChange,
} from "../services/adviser-change.service.js";

const router = Router();
function respondError(res: any, error: any) {
  const conflict = ["P2002", "P2034"].includes(error.code);
  res
    .status(
      error instanceof z.ZodError
        ? 400
        : conflict
          ? 409
          : error.statusCode || 500,
    )
    .json({
      error:
        error instanceof z.ZodError
          ? "Check the request fields and try again."
          : conflict
            ? "The assignment changed. Refresh and try again."
            : error.statusCode
              ? error.message
              : "Unable to process the adviser change.",
    });
}

router.get("/", requireAuth, async (req, res) => {
  try {
    const actor = req.user!;
    const researchId =
      req.query.researchId === undefined
        ? undefined
        : z.string().uuid().parse(req.query.researchId);
    const scope =
      actor.roles.includes("RESEARCH_COORDINATOR") && !actor.researcherPanel
        ? coordinatorChangeScope(actor)
        : {
            collegeId:
              actor.collegeId || "00000000-0000-0000-0000-000000000000",
            members: {
              some: {
                userId: actor.id,
                leftAt: null,
                projectRole: {
                  in: [
                    "LEADER" as const,
                    "MEMBER" as const,
                    "ADVISER" as const,
                  ],
                },
              },
            },
          };
    const requests = await prisma.adviserChangeRequest.findMany({
      where: { ...(researchId ? { researchId } : {}), research: scope },
      include: changeInclude,
      orderBy: { createdAt: "desc" },
    });
    res.json({ requests });
  } catch (error) {
    respondError(res, error);
  }
});

router.post("/", requireAuth, async (req, res) => {
  try {
    const body = z
      .object({
        researchId: z.string().uuid(),
        reason: z.string().trim().min(10).max(2000),
      })
      .parse(req.body);
    const request = await createAdviserChange(
      req.user!,
      body.researchId,
      body.reason,
    );
    res.status(201).json({ request });
  } catch (error) {
    respondError(res, error);
  }
});

router.get("/:id/candidates", requireAuth, async (req, res) => {
  try {
    const id = z.string().uuid().parse(req.params.id);
    const request = await prisma.adviserChangeRequest.findFirst({
      where: {
        id,
        status: "PENDING",
        research: coordinatorChangeScope(req.user!),
      },
      include: {
        research: {
          include: {
            members: {
              where: {
                leftAt: null,
                projectRole: { in: ["LEADER", "MEMBER"] },
              },
            },
          },
        },
      },
    });
    if (!request)
      return void res
        .status(404)
        .json({ error: "Pending request not found in your academic scope." });
    const candidates = await prisma.user.findMany({
      where: {
        id: {
          notIn: [
            request.adviserId,
            ...request.research.members.map((m) => m.userId),
          ],
        },
        status: "ACTIVE",
        isAcceptingAdvisees: true,
        collegeMemberships: {
          some: {
            collegeId: request.research.collegeId,
            roleNames: { has: "ADVISER" },
          },
        },
      },
      select: {
        ...adviserIdentitySelect,
        ...adviserEligibilitySelect,
        maxAdviseeGroups: true,
      },
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
    });
    const available = await Promise.all(
      candidates.map(async (candidate) =>
        hasEligibleAdviserAccount(candidate, request.research) &&
        (await countActiveAdviseeGroups(prisma, candidate.id)) <
          candidate.maxAdviseeGroups
          ? candidate
          : null,
      ),
    );
    res.json({
      candidates: available
        .filter((candidate) => candidate !== null)
        .map((candidate) => ({
          id: candidate.id,
          firstName: candidate.firstName,
          lastName: candidate.lastName,
          email: candidate.email,
        })),
    });
  } catch (error) {
    respondError(res, error);
  }
});

router.patch("/:id/review", requireAuth, async (req, res) => {
  try {
    const id = z.string().uuid().parse(req.params.id);
    const body = z
      .object({
        decision: z.enum(["approve", "reject"]),
        replacementId: z.string().uuid().optional(),
        note: z.string().trim().min(10).max(2000),
      })
      .parse(req.body);
    const request = await reviewAdviserChange(
      req.user!,
      id,
      body.decision,
      body.replacementId,
      body.note,
    );
    res.json({ request });
  } catch (error) {
    respondError(res, error);
  }
});

export default router;
