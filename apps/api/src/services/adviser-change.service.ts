import { prisma, type Prisma } from "../lib/prisma.js";
import type { AuthenticatedUser } from "../middleware/auth.js";
import {
  adviserEligibilitySelect,
  hasEligibleAdviserAccount,
} from "../lib/adviser-eligibility.js";
import { countActiveAdviseeGroups } from "../lib/adviser-capacity.js";
import { cancelWithdrawnAdviserConsultations } from "./consultation-lifecycle.service.js";
import { synchronizeAdviserMilestone } from "./adviser-milestone.service.js";

const identity = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
} as const;
export const changeInclude = {
  research: {
    select: {
      id: true,
      title: true,
      groupName: true,
      participationMode: true,
      members: {
        where: { leftAt: null, projectRole: { in: ["LEADER", "MEMBER"] } },
        select: { user: { select: identity } },
      },
    },
  },
  adviser: { select: identity },
  requestedBy: { select: identity },
  replacement: { select: identity },
  reviewedBy: { select: identity },
} satisfies Prisma.AdviserChangeRequestInclude;

export function changeError(message: string, statusCode = 409): never {
  throw Object.assign(new Error(message), { statusCode });
}

// The workflow's professor manages reassignment. Unenrolled projects fall back to
// a coordinator in the same college and program.
export function coordinatorChangeScope(
  actor: AuthenticatedUser,
): Prisma.ResearchProjectWhereInput {
  if (!actor.roles.includes("RESEARCH_COORDINATOR") || !actor.collegeId)
    changeError("Coordinator access is required.", 403);
  return {
    collegeId: actor.collegeId,
    OR: [
      { workflowInstance: { workflow: { createdBy: actor.id } } },
      ...(actor.programId
        ? [{ workflowInstanceId: null, programId: actor.programId }]
        : []),
    ],
  };
}

async function projectForChange(
  tx: Prisma.TransactionClient,
  researchId: string,
  actor: AuthenticatedUser,
) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${researchId}))`;
  const project = await tx.researchProject.findUnique({
    where: { id: researchId },
    include: {
      members: { where: { leftAt: null } },
      workflowInstance: {
        select: { workflow: { select: { createdBy: true } } },
      },
    },
  });
  if (!project || !actor.collegeId || project.collegeId !== actor.collegeId)
    changeError("Research project not found in your college.", 404);
  if (["ARCHIVED", "COMPLETED"].includes(project.status))
    changeError("Assignments are locked for this project.");
  return project;
}

type Project = Awaited<ReturnType<typeof projectForChange>>;
async function notifyChange(
  tx: Prisma.TransactionClient,
  project: Project,
  actorId: string,
  id: string,
  title: string,
  message: string,
  extraIds: string[] = [],
) {
  const coordinators = await tx.user.findMany({
    where: {
      status: "ACTIVE",
      ...(project.workflowInstance
        ? { id: project.workflowInstance.workflow.createdBy }
        : {}),
      collegeMemberships: {
        some: {
          collegeId: project.collegeId,
          roleNames: { has: "RESEARCH_COORDINATOR" },
          ...(!project.workflowInstance
            ? { programId: project.programId }
            : {}),
        },
      },
    },
    select: { id: true },
  });
  const recipients = new Map<
    string,
    { recipientId: string; audience: string }
  >();
  for (const member of project.members.filter((m) =>
    ["LEADER", "MEMBER", "ADVISER"].includes(m.projectRole),
  )) {
    const audience =
      member.projectRole === "ADVISER" ? "adviser" : "researcher";
    recipients.set(`${member.userId}:${audience}`, {
      recipientId: member.userId,
      audience,
    });
  }
  for (const coordinator of coordinators)
    recipients.set(`${coordinator.id}:coordinator`, {
      recipientId: coordinator.id,
      audience: "coordinator",
    });
  for (const recipientId of extraIds)
    recipients.set(`${recipientId}:adviser`, {
      recipientId,
      audience: "adviser",
    });
  if (recipients.size)
    await tx.notification.createMany({
      data: [...recipients.values()].map((recipient) => ({
        ...recipient,
        type: "WORKFLOW_CHANGED",
        title,
        message,
        entityType: "ResearchProject",
        entityId: project.id,
        actionUrl:
          recipient.audience === "coordinator"
            ? "/professor/dashboard?tab=monitoring"
            : recipient.audience === "researcher"
              ? `/student/dashboard?tab=group&projectId=${project.id}`
              : "/adviser/dashboard?tab=advisees",
      })),
    });
  await tx.auditLog.create({
    data: {
      userId: actorId,
      action: "UPDATE",
      entityType: "AdviserChangeRequest",
      entityId: id,
      newValues: { researchId: project.id, title },
    },
  });
}

export async function createAdviserChange(
  actor: AuthenticatedUser,
  researchId: string,
  reason: string,
  withdrawal = false,
) {
  if (
    typeof reason !== "string" ||
    reason.trim().length < 10 ||
    reason.trim().length > 2000
  )
    changeError("Provide a reason between 10 and 2000 characters.", 400);
  return prisma.$transaction(
    async (tx) => {
      const project = await projectForChange(tx, researchId, actor);
      const adviser = project.members.find((m) => m.projectRole === "ADVISER");
      const allowed = withdrawal
        ? actor.roles.includes("ADVISER") && adviser?.userId === actor.id
        : actor.roles.includes("RESEARCHER") &&
          project.members.some(
            (m) => m.userId === actor.id && m.projectRole === "LEADER",
          );
      if (!allowed)
        changeError(
          withdrawal
            ? "Only the assigned adviser can end this assignment."
            : "Only the active research leader can request an adviser change.",
          403,
        );
      if (!adviser) changeError("This project has no active adviser.");
      const pending = await tx.adviserChangeRequest.findFirst({
        where: { researchId, status: "PENDING" },
      });
      if (pending && !withdrawal)
        changeError(
          "An adviser change is already awaiting coordinator review.",
        );
      // A withdrawal supersedes a student request, retaining both records.
      if (pending)
        await tx.adviserChangeRequest.update({
          where: { id: pending.id },
          data: {
            status: "CANCELLED",
            reviewedAt: new Date(),
            responseNote: "Superseded by adviser ending the assignment.",
          },
        });
      const request = await tx.adviserChangeRequest.create({
        data: {
          researchId,
          adviserId: adviser.userId,
          requestedById: actor.id,
          reason: reason.trim(),
          kind: withdrawal ? "ADVISER_WITHDRAWAL" : "STUDENT_CHANGE",
        },
        include: changeInclude,
      });
      if (withdrawal) {
        await tx.researchMember.update({
          where: { id: adviser.id },
          data: { leftAt: new Date() },
        });
        await cancelWithdrawnAdviserConsultations(
          tx,
          researchId,
          adviser.userId,
        );
      }
      await notifyChange(
        tx,
        project,
        actor.id,
        request.id,
        withdrawal ? "Advising assignment ended" : "Adviser change requested",
        `${project.groupName || project.title}: ${reason.trim()} ${withdrawal ? "The coordinator will arrange reassignment." : "The current adviser remains assigned until a replacement is approved."}`,
      );
      return request;
    },
    { isolationLevel: "Serializable" },
  );
}

export async function reviewAdviserChange(
  actor: AuthenticatedUser,
  id: string,
  decision: string,
  replacementId?: string,
  note?: string,
) {
  const scope = coordinatorChangeScope(actor);
  if (!["approve", "reject"].includes(decision))
    changeError("Choose approve or reject.", 400);
  if (
    typeof note !== "string" ||
    note.trim().length < 10 ||
    note.trim().length > 2000
  )
    changeError("Provide a review note between 10 and 2000 characters.", 400);
  return prisma.$transaction(
    async (tx) => {
      const request = await tx.adviserChangeRequest.findFirst({
        where: { id, research: scope },
      });
      if (!request)
        changeError(
          "Adviser change request not found in your academic scope.",
          404,
        );
      const project = await projectForChange(tx, request.researchId, actor);
      // Re-read after the project lock to prevent duplicate decisions.
      const current = await tx.adviserChangeRequest.findUnique({
        where: { id },
      });
      if (current?.status !== "PENDING")
        changeError("This request has already been decided.");
      if (decision === "reject" && request.kind === "ADVISER_WITHDRAWAL")
        changeError("An ended assignment requires a replacement adviser.");
      if (decision === "approve") {
        if (!replacementId || replacementId === request.adviserId)
          changeError("Select a different replacement adviser.", 400);
        const target = await tx.user.findUnique({
          where: { id: replacementId },
          select: {
            ...adviserEligibilitySelect,
            isAcceptingAdvisees: true,
            maxAdviseeGroups: true,
          },
        });
        if (!target || !hasEligibleAdviserAccount(target, project))
          changeError(
            "The replacement adviser is not eligible for this project.",
          );
        if (
          project.members.some(
            (m) =>
              m.userId === replacementId &&
              ["LEADER", "MEMBER"].includes(m.projectRole),
          )
        )
          changeError("A researcher cannot advise their own project.");
        const active = project.members.find((m) => m.projectRole === "ADVISER");
        if (active && active.userId !== request.adviserId)
          changeError(
            "The adviser assignment has changed. Refresh before reviewing.",
          );
        if (
          !target.isAcceptingAdvisees ||
          (await countActiveAdviseeGroups(tx, replacementId)) >=
            target.maxAdviseeGroups
        )
          changeError(
            "The replacement adviser is not accepting additional groups.",
          );
        if (active) {
          await tx.researchMember.update({
            where: { id: active.id },
            data: { leftAt: new Date() },
          });
          await cancelWithdrawnAdviserConsultations(
            tx,
            project.id,
            active.userId,
          );
        }
        await tx.researchMember.upsert({
          where: {
            researchId_userId_projectRole: {
              researchId: project.id,
              userId: replacementId,
              projectRole: "ADVISER",
            },
          },
          update: { leftAt: null, joinedAt: new Date() },
          create: {
            researchId: project.id,
            userId: replacementId,
            projectRole: "ADVISER",
          },
        });
        await tx.adviserRequest.updateMany({
          where: { researchId: project.id, status: "PENDING" },
          data: {
            status: "CANCELLED",
            respondedAt: new Date(),
            responseNote: "Coordinator assigned a replacement adviser.",
          },
        });
        await synchronizeAdviserMilestone(tx, {
          researchId: project.id,
          actorId: actor.id,
        });
      }
      const updated = await tx.adviserChangeRequest.update({
        where: { id },
        data: {
          status: decision === "approve" ? "APPROVED" : "REJECTED",
          replacementId: decision === "approve" ? replacementId : null,
          reviewedById: actor.id,
          reviewedAt: new Date(),
          responseNote: note.trim(),
        },
        include: changeInclude,
      });
      await notifyChange(
        tx,
        project,
        actor.id,
        id,
        decision === "approve"
          ? "Replacement adviser assigned"
          : "Adviser change declined",
        `${project.groupName || project.title}: ${note.trim()}`,
        decision === "approve" ? [replacementId!, request.adviserId] : [],
      );
      return updated;
    },
    { isolationLevel: "Serializable" },
  );
}
