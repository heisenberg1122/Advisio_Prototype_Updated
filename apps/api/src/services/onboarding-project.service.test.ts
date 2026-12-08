import { beforeEach, describe, expect, it, vi } from "vitest";
import { connectOnboardingProject } from "./onboarding-project.service.js";

const profile = {
  researchStatus: "HAS_PROJECT",
  tentativeTitle: "Student Attendance System",
  groupSetup: "INDIVIDUAL",
  researchType: "INDIVIDUAL",
  academicYearId: "year",
};
function transaction() {
  return {
    $executeRaw: vi.fn(),
    researcherProfile: {
      findUnique: vi.fn().mockResolvedValue(profile),
      update: vi.fn(),
    },
    workflowEnrollment: {
      findUnique: vi.fn().mockResolvedValue({ status: "ACTIVE" }),
    },
    workflow: {
      findUnique: vi.fn().mockResolvedValue({
        id: "workflow",
        researchTypeId: "type",
        status: "PUBLISHED",
        version: 1,
        stages: [{ id: "first", milestoneType: "STANDARD" }],
        academicDefaults: null,
      }),
    },
    researchType: {
      findUnique: vi.fn().mockResolvedValue({
        isActive: true,
        program: {
          id: "program",
          collegeId: "college",
          isActive: true,
          college: { isActive: true },
        },
      }),
    },
    user: {
      findUnique: vi.fn().mockResolvedValue({
        id: "student",
        status: "ACTIVE",
        collegeId: "college",
        programId: "program",
        roles: [{ role: { name: "RESEARCHER" } }],
      }),
    },
    researchProject: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "project" }),
      update: vi.fn().mockResolvedValue({ id: "project" }),
    },
    researchWorkspace: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({
        id: "workspace",
        participationMode: "SOLO",
        members: [],
      }),
    },
    researchMember: { findFirst: vi.fn() },
    academicYear: { findFirst: vi.fn().mockResolvedValue({ id: "year" }) },
    workflowInstance: { create: vi.fn().mockResolvedValue({ id: "instance" }) },
    auditLog: { create: vi.fn() },
  };
}
let tx: ReturnType<typeof transaction>;
beforeEach(() => {
  tx = transaction();
});
const connect = () =>
  connectOnboardingProject(tx as any, "student", "workflow");
describe("connecting the project saved during registration", () => {
  it("creates one project with its saved title, owner, workspace, and approved workflow", async () => {
    await connect();
    expect(tx.researchProject.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        title: profile.tentativeTitle,
        workflowDraft: false,
        members: { create: { userId: "student", projectRole: "LEADER" } },
      }),
    });
    expect(tx.workflowInstance.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workflowId: "workflow",
        researchId: "project",
      }),
    });
    expect(tx.researcherProfile.update).toHaveBeenCalledWith({
      where: { userId: "student" },
      data: { projectConnectedAt: expect.any(Date) },
    });
  });
  it("keeps a working title subject to the professor's Title Proposal approval", async () => {
    const workflow = await tx.workflow.findUnique();
    tx.workflow.findUnique.mockResolvedValue({
      ...workflow,
      stages: [{ id: "proposal", milestoneType: "TITLE_PROPOSAL" }],
    });
    await connect();
    expect(tx.researchProject.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        title: profile.tentativeTitle,
        workflowDraft: true,
        registeredAt: null,
      }),
    });
  });
  it.each(["PENDING", "REVOKED"])(
    "does not create a project for a %s enrollment",
    async (status) => {
      tx.workflowEnrollment.findUnique.mockResolvedValue({ status });
      expect(await connect()).toBeNull();
      expect(tx.researchProject.create).not.toHaveBeenCalled();
    },
  );
  it("never creates a second project on retry", async () => {
    tx.researchProject.findFirst.mockResolvedValue({
      id: "existing",
      title: "Already saved",
      workflowDraft: false,
    } as any);
    expect(await connect()).toMatchObject({ id: "existing" });
    expect(tx.researchProject.create).not.toHaveBeenCalled();
  });
  it("returns the connected project on retry and never replays archived setup", async () => {
    tx.researcherProfile.findUnique.mockResolvedValue({
      ...profile,
      projectConnectedAt: new Date(),
    } as any);
    tx.researchProject.findFirst.mockResolvedValue({ id: "existing" } as any);
    expect(await connect()).toMatchObject({ id: "existing" });
    tx.researchProject.findFirst.mockResolvedValue(null);
    expect(await connect()).toBeNull();
    expect(tx.researchProject.create).not.toHaveBeenCalled();
  });
  it("resumes an untitled participation without replacing files or progress", async () => {
    tx.researchProject.findFirst.mockResolvedValue({
      id: "existing",
      title: "",
      workflowDraft: true,
      createdBy: "student",
      workflowInstance: { workflowId: "workflow" },
    } as any);
    tx.researchMember.findFirst.mockResolvedValue({ id: "leader" });
    await connect();
    expect(tx.researchProject.create).not.toHaveBeenCalled();
    expect(tx.workflowInstance.create).not.toHaveBeenCalled();
    expect(tx.researchProject.update).toHaveBeenCalledWith({
      where: { id: "existing" },
      data: expect.objectContaining({ title: profile.tentativeTitle }),
    });
  });
  it("keeps existing group invitations on their own authorized join flow", async () => {
    tx.researcherProfile.findUnique.mockResolvedValue({
      ...profile,
      groupSetup: "JOIN_GROUP",
    });
    expect(await connect()).toBeNull();
    expect(tx.researchWorkspace.create).not.toHaveBeenCalled();
  });
  it("does not assume a student belongs to another program or is the group leader", async () => {
    tx.researchWorkspace.findMany.mockResolvedValue([
      { id: "team", members: [{ userId: "student", role: "MEMBER" }] },
    ] as any);
    expect(await connect()).toBeNull();
    expect(tx.researchProject.create).not.toHaveBeenCalled();
    tx.user.findUnique.mockResolvedValue({
      ...(await tx.user.findUnique()),
      programId: "other",
    });
    expect(await connect()).toBeNull();
  });
  it("does not start projects for students who chose to set them up later", async () => {
    tx.researcherProfile.findUnique.mockResolvedValue({
      ...profile,
      researchStatus: "NOT_STARTED",
    });
    expect(await connect()).toBeNull();
    expect(tx.researchProject.create).not.toHaveBeenCalled();
  });
});
