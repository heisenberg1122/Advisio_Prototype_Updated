import { createHash } from "node:crypto";
import { z } from "zod";
import { prisma, Prisma } from "../lib/prisma.js";
import type { AuthenticatedUser } from "../middleware/auth.js";
import { hasActiveWorkflowEnrollment } from "./workflow-enrollment-access.service.js";
import { canReviewTaskSubmission } from "./task-submission-access.service.js";
import { documentAccessService } from "./document-access.service.js";

type Database = Prisma.TransactionClient;
export class RevisionResponseError extends Error {
  constructor(
    message: string,
    public statusCode = 400,
  ) {
    super(message);
  }
}
export const revisionResponseSchema = z
  .object({
    sourceKey: z.string().min(1).max(160),
    sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    expectedRevision: z.number().int().min(0),
    responseText: z.string().trim().min(1).max(2000),
    pageReference: z.string().trim().min(1).max(120),
    versionId: z.string().uuid(),
  })
  .strict();
export const revisionDecisionSchema = z
  .object({
    sourceKey: z.string().min(1).max(160),
    sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    expectedRevision: z.number().int().min(1),
    status: z.enum(["ACCEPTED", "NEEDS_CHANGES"]),
    reviewerNote: z.string().trim().max(2000),
  })
  .strict()
  .refine(
    (v) => v.status !== "NEEDS_CHANGES" || v.reviewerNote.length > 0,
    "Explain the additional changes required.",
  );

type Source = {
  key: string;
  text: string;
  label: string;
  location: string;
  documentId: string | null;
  sourceVersionId: string | null;
  sourceVersionNumber: number | null;
  releasedAt: Date;
  canReview: boolean;
  taskId?: string;
  fingerprint: string;
};
type SourceInput = Omit<Source, "fingerprint">;
function source(input: SourceInput): Source {
  return {
    ...input,
    fingerprint: createHash("sha256")
      .update(
        JSON.stringify([
          input.key,
          input.text,
          input.location,
          input.sourceVersionId,
          input.releasedAt,
        ]),
      )
      .digest("hex"),
  };
}
const versionSelect = {
  id: true,
  documentId: true,
  versionNumber: true,
  fileName: true,
  mimeType: true,
  submittedAt: true,
  isImmutable: true,
  document: { select: { title: true } },
} as const;

// Query only released records. Private panelist checklists, draft reviews and
// unreleased defense deliberations are deliberately absent from this projection.
async function context(
  db: Database,
  researchId: string,
  user: AuthenticatedUser,
) {
  const project = await db.researchProject.findUnique({
    where: { id: researchId },
    include: {
      members: { where: { leftAt: null } },
      workflowInstance: { include: { workflow: true } },
    },
  });
  if (!project || project.collegeId !== user.collegeId)
    throw new RevisionResponseError(
      "Research project not found in your active college.",
      404,
    );
  const student = project.members.some(
    (m) => m.userId === user.id && ["LEADER", "MEMBER"].includes(m.projectRole),
  );
  const owner =
    !user.researcherPanel &&
    !student &&
    user.roles.includes("RESEARCH_COORDINATOR") &&
    project.workflowInstance?.workflow.createdBy === user.id;
  if (
    student &&
    project.workflowInstance &&
    !(await hasActiveWorkflowEnrollment(
      user.id,
      project.workflowInstance.workflowId,
      db,
    ))
  )
    throw new RevisionResponseError(
      "Your workflow enrollment is no longer active.",
      403,
    );
  const faculty = !student && !user.researcherPanel;
  const reviews = await db.review.findMany({
    where: {
      document: { researchId },
      status: "SUBMITTED",
      submittedAt: { not: null },
      recommendation: { in: ["MINOR_REVISION", "MAJOR_REVISION", "REJECT"] },
    },
    include: {
      comments: { orderBy: { createdAt: "asc" } },
      assignment: true,
      documentVersion: { select: versionSelect },
    },
    orderBy: { submittedAt: "asc" },
  });
  const attempts = await db.taskSubmissionAttempt.findMany({
    where: {
      researchId,
      reviewedAt: { not: null },
      reviewNote: { not: null },
      status: { in: ["REVISION_REQUIRED", "REJECTED"] },
    },
    include: {
      task: { include: { stage: { include: { responsible: true } } } },
      documentVersion: { select: versionSelect },
    },
    orderBy: { submittedAt: "asc" },
  });
  const sessions = await db.defenseSession.findMany({
    where: {
      researchId,
      releasedAt: { not: null },
      releasedFeedback: { not: null },
      decision: {
        in: ["APPROVED_WITH_MINOR_REVISIONS", "MAJOR_REVISIONS_REQUIRED"],
      },
    },
    include: {
      packet: { include: { manuscriptVersion: { select: versionSelect } } },
    },
    orderBy: { releasedAt: "asc" },
  });
  const items: Source[] = [];
  for (const review of reviews) {
    const assigned = review.assignment;
    const reviewRole = {
      ADVISER: "ADVISER",
      COORDINATOR: "RESEARCH_COORDINATOR",
      PANEL: "PANELIST",
      DEAN: "DEAN",
      REB: "REB",
    }[review.reviewType];
    const projectRole = {
      ADVISER: "ADVISER",
      COORDINATOR: "COORDINATOR",
      PANEL: "PANELIST",
      DEAN: "DEAN",
      REB: "REB",
    }[review.reviewType];
    let relationship = project.members.some(
      (m) => m.userId === user.id && m.projectRole === projectRole,
    );
    if (review.reviewType === "COORDINATOR") relationship = owner;
    if (review.reviewType === "DEAN" || review.reviewType === "REB")
      relationship = true; // role + college + explicit assignment are checked below
    if (
      faculty &&
      review.reviewerId === user.id &&
      review.reviewType === "PANEL" &&
      !relationship
    ) {
      relationship = Boolean(
        await db.defenseInvitation.findFirst({
          where: {
            defenseSession: { researchId },
            inviteeId: user.id,
            status: "ACCEPTED",
            role: { in: ["PANELIST", "PANEL_CHAIR"] },
          },
          select: { id: true },
        }),
      );
    }
    const canReview =
      faculty &&
      review.reviewerId === user.id &&
      Boolean(reviewRole && user.roles.includes(reviewRole as any)) &&
      relationship &&
      Boolean(assigned && !["REVOKED", "REASSIGNED"].includes(assigned.status));
    if (!student && !canReview && !owner) continue;
    const base = {
      label: "Released manuscript review",
      documentId: review.documentId,
      sourceVersionId: review.documentVersionId,
      sourceVersionNumber: review.documentVersion.versionNumber,
      releasedAt: review.submittedAt!,
      canReview,
    };
    if (review.overallComment?.trim())
      items.push(
        source({
          ...base,
          key: `review:${review.id}`,
          text: review.overallComment.trim(),
          location: "Overall feedback",
        }),
      );
    for (const comment of review.comments) {
      const loc = comment.locationData as {
        section?: string;
        page?: number;
      } | null;
      if (comment.comment.trim())
        items.push(
          source({
            ...base,
            key: `comment:${comment.id}`,
            text: comment.comment.trim(),
            location: [loc?.section, loc?.page ? `Page ${loc.page}` : ""]
              .filter(Boolean)
              .join(" · "),
          }),
        );
    }
  }
  for (const attempt of attempts) {
    if (!attempt.reviewNote?.trim()) continue;
    const canReview =
      faculty &&
      canReviewTaskSubmission(user, {
        submittedBy: attempt.submittedBy,
        researchCollegeId: project.collegeId,
        workflowOwnerId: project.workflowInstance?.workflow.createdBy || "",
        responsibleRole: attempt.task.stage.responsible.name,
      });
    if (!student && !canReview) continue;
    // Assignment decisions mirror their feedback into the attempt. Keep one
    // checklist item rather than counting the same faculty request twice.
    if (
      reviews.some(
        (r) =>
          r.documentVersionId === attempt.documentVersionId &&
          r.overallComment?.trim() === attempt.reviewNote!.trim(),
      )
    )
      continue;
    items.push(
      source({
        key: `attempt:${attempt.id}`,
        text: attempt.reviewNote.trim(),
        label: attempt.task.title,
        location: `Attempt ${attempt.attemptNumber}`,
        documentId: attempt.documentId,
        taskId: attempt.taskId,
        sourceVersionId: attempt.documentVersionId,
        sourceVersionNumber: attempt.documentVersion.versionNumber,
        releasedAt: attempt.reviewedAt!,
        canReview,
      }),
    );
  }
  for (const session of sessions) {
    if (!session.releasedFeedback?.trim() || (!student && !owner)) continue;
    const version = session.packet?.manuscriptVersion;
    items.push(
      source({
        key: `defense:${session.id}`,
        text: session.releasedFeedback.trim(),
        label: "Official defense revision instructions",
        location: "Released defense result",
        documentId: version?.documentId || null,
        sourceVersionId: version?.id || null,
        sourceVersionNumber: version?.versionNumber || null,
        releasedAt: session.releasedAt!,
        canReview: Boolean(owner),
      }),
    );
  }
  if (!student && !owner && !items.length)
    throw new RevisionResponseError(
      "You are not responsible for this project's released revision feedback.",
      403,
    );
  const versions = await db.documentVersion.findMany({
    where: {
      document: { researchId },
      isImmutable: true,
      submittedAt: { not: null },
    },
    select: versionSelect,
    orderBy: { submittedAt: "desc" },
  });
  return { student, items, versions, attempts };
}

function eligibleVersion(
  item: Source,
  version: Awaited<ReturnType<typeof context>>["versions"][number],
) {
  return (
    version.isImmutable &&
    Boolean(version.submittedAt && version.submittedAt > item.releasedAt) &&
    (!item.documentId ||
      (version.documentId === item.documentId &&
        version.versionNumber > (item.sourceVersionNumber || 0)))
  );
}

export async function listRevisions(
  researchId: string,
  user: AuthenticatedUser,
  filter: { documentId?: string; taskId?: string } = {},
) {
  const ctx = await context(prisma, researchId, user);
  const responses = await prisma.revisionResponse.findMany({
    where: { researchId },
    include: {
      version: { select: versionSelect },
      events: { orderBy: { createdAt: "asc" } },
    },
  });
  const versionAccess = new Map<string, boolean>();
  for (const item of ctx.items) {
    const response = responses.find((r) => r.sourceKey === item.key);
    if (item.canReview && response && !versionAccess.has(response.versionId))
      versionAccess.set(
        response.versionId,
        await documentAccessService.canViewVersion(user, response.versionId),
      );
  }
  const taskDocumentIds = filter.taskId
    ? new Set(
        ctx.attempts
          .filter((a) => a.taskId === filter.taskId)
          .map((a) => a.documentId),
      )
    : null;
  // The task may have a new approved/current attempt; include its document too.
  if (filter.taskId) {
    const submission = await prisma.taskSubmission.findUnique({
      where: { researchId_taskId: { researchId, taskId: filter.taskId } },
      select: { documentId: true },
    });
    if (submission) taskDocumentIds!.add(submission.documentId);
  }
  const items = ctx.items
    .filter(
      (item) =>
        (!filter.documentId ||
          !item.documentId ||
          item.documentId === filter.documentId) &&
        (!filter.taskId ||
          !item.documentId ||
          item.taskId === filter.taskId ||
          taskDocumentIds!.has(item.documentId)),
    )
    .map((item) => {
      const response = responses.find((r) => r.sourceKey === item.key);
      const outdated = Boolean(
        response && response.sourceFingerprint !== item.fingerprint,
      );
      return {
        ...item,
        canReview:
          item.canReview &&
          (!response || versionAccess.get(response.versionId) === true),
        reviewAccessMessage:
          item.canReview && response && !versionAccess.get(response.versionId)
            ? "The responsible reviewer must be assigned access to the revised submitted version before confirming this change."
            : null,
        canRespond: ctx.student,
        eligibleVersions: ctx.versions.filter((v) => eligibleVersion(item, v)),
        response: response || null,
        status: outdated
          ? "NEEDS_CHANGES"
          : response?.status || "NEEDS_CHANGES",
        outdated,
      };
    });
  return {
    items,
    canRespond: ctx.student,
    summary: {
      total: items.length,
      addressed: items.filter(
        (i) =>
          !i.outdated &&
          i.response &&
          ["READY_FOR_REVIEW", "ACCEPTED"].includes(i.status),
      ).length,
      accepted: items.filter((i) => !i.outdated && i.status === "ACCEPTED")
        .length,
    },
  };
}

export async function respondToRevision(
  researchId: string,
  user: AuthenticatedUser,
  input: unknown,
) {
  const data = revisionResponseSchema.parse(input);
  return prisma.$transaction(
    async (tx) => {
      const ctx = await context(tx, researchId, user);
      if (!ctx.student)
        throw new RevisionResponseError(
          "Only active research group members can submit revision responses.",
          403,
        );
      const item = ctx.items.find((i) => i.key === data.sourceKey);
      if (!item)
        throw new RevisionResponseError("Released feedback not found.", 404);
      if (item.fingerprint !== data.sourceFingerprint)
        throw new RevisionResponseError(
          "Feedback changed. Reload and review your response before submitting.",
          409,
        );
      if (
        !ctx.versions.some(
          (v) => v.id === data.versionId && eligibleVersion(item, v),
        )
      )
        throw new RevisionResponseError(
          "Select a revised version of this manuscript submitted after the feedback was released.",
          400,
        );
      const previous = await tx.revisionResponse.findUnique({
        where: {
          researchId_sourceKey: { researchId, sourceKey: data.sourceKey },
        },
      });
      if ((previous?.revision || 0) !== data.expectedRevision)
        throw new RevisionResponseError(
          "Another group member or reviewer updated this response. Reload before submitting.",
          409,
        );
      if (
        previous?.status === "ACCEPTED" &&
        previous.sourceFingerprint === item.fingerprint
      )
        throw new RevisionResponseError(
          "This response has already been accepted.",
          409,
        );
      const fields = {
        sourceFingerprint: item.fingerprint,
        sourceText: item.text,
        responseText: data.responseText,
        pageReference: data.pageReference,
        versionId: data.versionId,
        status: "READY_FOR_REVIEW",
        submittedById: user.id,
        reviewedById: null,
        reviewerNote: null,
      };
      const response = previous
        ? await tx.revisionResponse.update({
            where: { id: previous.id },
            data: { ...fields, revision: { increment: 1 } },
          })
        : await tx.revisionResponse.create({
            data: { ...fields, researchId, sourceKey: data.sourceKey },
          });
      await tx.revisionResponseEvent.create({
        data: {
          responseId: response.id,
          actorId: user.id,
          action: "RESPONDED",
          snapshot: {
            revision: response.revision,
            sourceText: item.text,
            sourceFingerprint: item.fingerprint,
            responseText: data.responseText,
            pageReference: data.pageReference,
            versionId: data.versionId,
          },
        },
      });
      return response;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

export async function decideRevision(
  researchId: string,
  user: AuthenticatedUser,
  input: unknown,
) {
  const data = revisionDecisionSchema.parse(input);
  return prisma.$transaction(
    async (tx) => {
      const ctx = await context(tx, researchId, user);
      const item = ctx.items.find((i) => i.key === data.sourceKey);
      if (!item || ctx.student || !item.canReview)
        throw new RevisionResponseError(
          "Only the responsible faculty reviewer can confirm this revision.",
          403,
        );
      if (item.fingerprint !== data.sourceFingerprint)
        throw new RevisionResponseError(
          "Feedback changed. Reload before reviewing.",
          409,
        );
      const response = await tx.revisionResponse.findUnique({
        where: {
          researchId_sourceKey: { researchId, sourceKey: data.sourceKey },
        },
      });
      if (
        !response ||
        response.revision !== data.expectedRevision ||
        response.status !== "READY_FOR_REVIEW" ||
        response.sourceFingerprint !== item.fingerprint
      )
        throw new RevisionResponseError(
          "This response changed or is no longer awaiting review. Reload before reviewing.",
          409,
        );
      if (response.submittedById === user.id)
        throw new RevisionResponseError(
          "You cannot accept your own revision response.",
          403,
        );
      if (
        !(await documentAccessService.canViewVersion(user, response.versionId))
      )
        throw new RevisionResponseError(
          "You need authorized access to the revised submitted version before confirming this change.",
          403,
        );
      const updated = await tx.revisionResponse.update({
        where: { id: response.id },
        data: {
          status: data.status,
          reviewerNote: data.reviewerNote || null,
          reviewedById: user.id,
          revision: { increment: 1 },
        },
      });
      await tx.revisionResponseEvent.create({
        data: {
          responseId: response.id,
          actorId: user.id,
          action: data.status,
          snapshot: {
            revision: updated.revision,
            responseRevision: response.revision,
            reviewerNote: data.reviewerNote,
            versionId: response.versionId,
          },
        },
      });
      return updated;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}
