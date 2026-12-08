import { randomBytes } from "node:crypto";
import type { Prisma } from "../lib/prisma.js";
import { workflowAcademicDefaultsSchema } from "@research-management/validations";

// Called inside the same transaction as approval. Both new and legacy profiles
// use this path; a user lock prevents two workflows consuming one saved project.
export async function connectOnboardingProject(
  tx: Prisma.TransactionClient,
  userId: string,
  workflowId: string,
) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`onboarding-project:${userId}`}))`;
  const profile = await tx.researcherProfile.findUnique({ where: { userId } });
  if (
    profile?.researchStatus !== "HAS_PROJECT" ||
    !profile.tentativeTitle?.trim() ||
    profile.tentativeTitle.trim().length < 3
  )
    return null;
  // A group invitation is a request for existing membership, never permission
  // to make a second group or to bypass the group's approval rules.
  if (profile.groupSetup === "JOIN_GROUP") return null;
  const [enrollment, workflow, user] = await Promise.all([
    tx.workflowEnrollment.findUnique({
      where: { workflowId_userId: { workflowId, userId } },
    }),
    tx.workflow.findUnique({
      where: { id: workflowId },
      include: {
        stages: {
          where: { category: { not: "Archived" } },
          orderBy: { sequence: "asc" },
        },
      },
    }),
    tx.user.findUnique({
      where: { id: userId },
      include: { roles: { include: { role: true } } },
    }),
  ]);
  if (
    enrollment?.status !== "ACTIVE" ||
    !workflow ||
    workflow.status !== "PUBLISHED" ||
    !workflow.stages.length
  )
    return null;
  const researchType = await tx.researchType.findUnique({
    where: { id: workflow.researchTypeId },
    include: { program: { include: { college: true } } },
  });
  if (!researchType) return null;
  const program = researchType.program;
  if (
    !user ||
    user.status !== "ACTIVE" ||
    !user.roles.some(({ role }) => role.name === "RESEARCHER") ||
    user.programId !== program.id ||
    user.collegeId !== program.collegeId ||
    !researchType.isActive ||
    !program.isActive ||
    !program.college.isActive
  )
    return null;
  if (profile.projectConnectedAt) {
    return tx.researchProject.findFirst({
      where: {
        status: { not: "ARCHIVED" },
        workflowInstance: { is: { workflowId } },
        members: {
          some: {
            userId,
            leftAt: null,
            projectRole: { in: ["LEADER", "MEMBER"] },
          },
        },
      },
    });
  }
  const existing = await tx.researchProject.findFirst({
    where: {
      status: { not: "ARCHIVED" },
      members: {
        some: {
          userId,
          leftAt: null,
          projectRole: { in: ["LEADER", "MEMBER"] },
        },
      },
    },
    include: { workflowInstance: { select: { workflowId: true } } },
  });
  if (existing) {
    if (
      existing.workflowDraft &&
      !existing.title.trim() &&
      existing.createdBy === userId &&
      existing.workflowInstance?.workflowId === workflowId
    ) {
      const leader = await tx.researchMember.findFirst({
        where: {
          researchId: existing.id,
          userId,
          leftAt: null,
          projectRole: "LEADER",
        },
      });
      if (leader) {
        const needsTitleApproval = workflow.stages.some(
          (stage) => stage.milestoneType === "TITLE_PROPOSAL",
        );
        const updated = await tx.researchProject.update({
          where: { id: existing.id },
          data: {
            title: profile.tentativeTitle.trim(),
            workflowDraft: needsTitleApproval,
            registeredAt: needsTitleApproval ? null : new Date(),
          },
        });
        await tx.researcherProfile.update({
          where: { userId },
          data: { projectConnectedAt: new Date() },
        });
        await tx.auditLog.create({
          data: {
            userId,
            action: "UPDATE",
            entityType: "ResearchProject",
            entityId: existing.id,
            oldValues: { title: existing.title },
            newValues: {
              title: profile.tentativeTitle.trim(),
              source: "SAVED_ONBOARDING",
            },
          },
        });
        return updated;
      }
    }
    return existing;
  }
  const workspaces = await tx.researchWorkspace.findMany({
    where: {
      programId: program.id,
      collegeId: program.collegeId,
      members: { some: { userId, leftAt: null } },
    },
    include: { members: { where: { leftAt: null } } },
    take: 2,
  });
  // Do not guess between groups or register on behalf of another group leader.
  if (
    workspaces.length > 1 ||
    (workspaces[0] &&
      !workspaces[0].members.some(
        (m) => m.userId === userId && m.role === "LEADER",
      ))
  )
    return null;
  const settings = workflowAcademicDefaultsSchema.safeParse(
    workflow.academicDefaults,
  );
  const year = await tx.academicYear.findFirst({
    where: {
      isActive: true,
      ...(settings.success
        ? { name: settings.data.academicYear }
        : { id: profile.academicYearId }),
    },
  });
  if (!year) return null;
  let workspace = workspaces[0];
  if (!workspace) {
    workspace = await tx.researchWorkspace.create({
      data: {
        name:
          profile.researchType === "GROUP" ||
          profile.groupSetup === "CREATE_GROUP"
            ? "My research group"
            : "My research workspace",
        participationMode:
          profile.researchType === "GROUP" ||
          profile.groupSetup === "CREATE_GROUP"
            ? "GROUP"
            : "SOLO",
        inviteCode: randomBytes(8).toString("hex").toUpperCase(),
        collegeId: program.collegeId,
        programId: program.id,
        createdBy: userId,
        members: { create: { userId, role: "LEADER" } },
      },
      include: { members: true },
    });
  }
  // The existing Title Proposal approval gate still decides official titles.
  const needsTitleApproval = workflow.stages.some(
    (stage) => stage.milestoneType === "TITLE_PROPOSAL",
  );
  const project = await tx.researchProject.create({
    data: {
      title: profile.tentativeTitle.trim(),
      status: "DRAFT",
      workflowDraft: needsTitleApproval,
      registeredAt: needsTitleApproval ? null : new Date(),
      researchTypeId: workflow.researchTypeId,
      collegeId: program.collegeId,
      programId: program.id,
      academicYearId: year.id,
      createdBy: userId,
      workspaceId: workspace.id,
      participationMode: workspace.participationMode,
      groupName:
        workspace.participationMode === "GROUP" ? workspace.name : null,
      accessMode: "INVITE_ONLY",
      inviteCode:
        workspace.participationMode === "GROUP" ? workspace.inviteCode : null,
      inviteCodeEnabled: workspace.participationMode === "GROUP",
      members: { create: { userId, projectRole: "LEADER" } },
    },
  });
  const instance = await tx.workflowInstance.create({
    data: {
      researchId: project.id,
      workflowId,
      workflowVersion: workflow.version,
      currentStageId: workflow.stages[0].id,
    },
  });
  const connected = await tx.researchProject.update({
    where: { id: project.id },
    data: { workflowInstanceId: instance.id },
  });
  await tx.researcherProfile.update({
    where: { userId },
    data: { projectConnectedAt: new Date() },
  });
  await tx.auditLog.create({
    data: {
      userId,
      action: "CREATE",
      entityType: "ResearchProject",
      entityId: project.id,
      newValues: {
        source: "SAVED_ONBOARDING",
        workflowId,
        workflowDraft: needsTitleApproval,
      },
    },
  });
  return connected;
}
