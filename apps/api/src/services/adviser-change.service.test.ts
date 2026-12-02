import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "../middleware/auth.js";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  cancel: vi.fn(),
  synchronize: vi.fn(),
  count: vi.fn(),
}));
vi.mock("../lib/prisma.js", () => ({
  prisma: { $transaction: mocks.transaction },
}));
vi.mock("./consultation-lifecycle.service.js", () => ({
  cancelWithdrawnAdviserConsultations: mocks.cancel,
}));
vi.mock("./adviser-milestone.service.js", () => ({
  synchronizeAdviserMilestone: mocks.synchronize,
}));
vi.mock("../lib/adviser-capacity.js", () => ({
  countActiveAdviseeGroups: mocks.count,
}));
import {
  coordinatorChangeScope,
  createAdviserChange,
  reviewAdviserChange,
} from "./adviser-change.service.js";

const actor = (
  id: string,
  roles: AuthenticatedUser["roles"],
  collegeId = "college",
): AuthenticatedUser => ({
  id,
  roles,
  collegeId,
  programId: "program",
  email: `${id}@test.invalid`,
  universityId: id,
  permissions: [],
});
const student = actor("leader", ["RESEARCHER"]);
const adviser = actor("adviser", ["ADVISER"]);
const coordinator = actor("professor", ["RESEARCH_COORDINATOR"]);
let tx: any;
let project: any;
const request = {
  id: "change",
  researchId: "project",
  adviserId: "adviser",
  status: "PENDING",
  kind: "STUDENT_CHANGE",
};

beforeEach(() => {
  vi.clearAllMocks();
  project = {
    id: "project",
    collegeId: "college",
    programId: "program",
    status: "APPROVED",
    title: "Research",
    workflowInstance: { workflow: { createdBy: "professor" } },
    members: [
      { id: "leader-membership", userId: "leader", projectRole: "LEADER" },
      { id: "member-membership", userId: "member", projectRole: "MEMBER" },
      { id: "adviser-membership", userId: "adviser", projectRole: "ADVISER" },
    ],
  };
  tx = {
    $executeRaw: vi.fn().mockResolvedValue(1),
    researchProject: {
      findUnique: vi.fn().mockImplementation(async () => project),
    },
    adviserChangeRequest: {
      findFirst: vi.fn().mockResolvedValue(null),
      findUnique: vi.fn().mockResolvedValue(request),
      create: vi.fn().mockResolvedValue(request),
      update: vi.fn().mockResolvedValue(request),
    },
    researchMember: { update: vi.fn(), upsert: vi.fn() },
    adviserRequest: { updateMany: vi.fn() },
    user: {
      findMany: vi.fn().mockResolvedValue([{ id: "professor" }]),
      findUnique: vi
        .fn()
        .mockResolvedValue({
          collegeId: "college",
          programId: "program",
          status: "ACTIVE",
          collegeMemberships: [{ collegeId: "college" }],
          isAcceptingAdvisees: true,
          maxAdviseeGroups: 5,
        }),
    },
    notification: { createMany: vi.fn() },
    auditLog: { create: vi.fn() },
  };
  mocks.transaction.mockImplementation(async (fn) => fn(tx));
  mocks.count.mockResolvedValue(0);
});

describe("adviser change requests", () => {
  it("keeps the adviser and consultations assigned during a student request", async () => {
    await createAdviserChange(
      student,
      "project",
      "Need expertise in a different field.",
    );
    expect(tx.adviserChangeRequest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: "STUDENT_CHANGE",
          adviserId: "adviser",
          requestedById: "leader",
        }),
      }),
    );
    expect(tx.researchMember.update).not.toHaveBeenCalled();
    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(tx.notification.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({
          recipientId: "professor",
          audience: "coordinator",
          actionUrl: "/professor/dashboard?tab=monitoring",
        }),
        expect.objectContaining({
          recipientId: "member",
          audience: "researcher",
        }),
        expect.objectContaining({
          recipientId: "adviser",
          audience: "adviser",
        }),
      ]),
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ userId: "leader" }),
      }),
    );
  });

  it.each([
    actor("member", ["RESEARCHER"]),
    actor("outsider", ["RESEARCHER"]),
    actor("leader", ["ADVISER"]),
  ])(
    "denies requests from anyone except the active research leader: $id $roles",
    async (user) => {
      await expect(
        createAdviserChange(user, "project", "Please arrange a new adviser."),
      ).rejects.toMatchObject({ statusCode: 403 });
      expect(tx.adviserChangeRequest.create).not.toHaveBeenCalled();
    },
  );

  it("rejects cross-college membership and locked projects", async () => {
    await expect(
      createAdviserChange(
        { ...student, collegeId: "other" },
        "project",
        "Please arrange a new adviser.",
      ),
    ).rejects.toMatchObject({ statusCode: 404 });
    project.status = "COMPLETED";
    await expect(
      createAdviserChange(student, "project", "Please arrange a new adviser."),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it("rejects malformed and duplicate reasons before creating another request", async () => {
    await expect(
      createAdviserChange(student, "project", "short"),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      createAdviserChange(student, "project", "a".repeat(2001)),
    ).rejects.toMatchObject({ statusCode: 400 });
    tx.adviserChangeRequest.findFirst.mockResolvedValue(request);
    await expect(
      createAdviserChange(student, "project", "Please arrange a new adviser."),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(tx.adviserChangeRequest.create).not.toHaveBeenCalled();
  });

  it("ends only the acting adviser's membership and supersedes a student request without deleting it", async () => {
    tx.adviserChangeRequest.findFirst.mockResolvedValue(request);
    await createAdviserChange(
      adviser,
      "project",
      "Workload means I can no longer advise.",
      true,
    );
    expect(tx.adviserChangeRequest.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "change" },
        data: expect.objectContaining({ status: "CANCELLED" }),
      }),
    );
    expect(tx.researchMember.update).toHaveBeenCalledWith({
      where: { id: "adviser-membership" },
      data: { leftAt: expect.any(Date) },
    });
    expect(mocks.cancel).toHaveBeenCalledWith(tx, "project", "adviser");
    expect(tx.adviserChangeRequest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ kind: "ADVISER_WITHDRAWAL" }),
      }),
    );
    await expect(
      createAdviserChange(
        actor("other", ["ADVISER"]),
        "project",
        "Workload means I can no longer advise.",
        true,
      ),
    ).rejects.toMatchObject({ statusCode: 403 });
  });
});

describe("coordinator reassignment review", () => {
  beforeEach(() => {
    tx.adviserChangeRequest.findFirst.mockResolvedValue(request);
  });

  it("limits reviews to the active college and professor's workflow", () => {
    expect(coordinatorChangeScope(coordinator)).toMatchObject({
      collegeId: "college",
      OR: [
        { workflowInstance: { workflow: { createdBy: "professor" } } },
        { workflowInstanceId: null, programId: "program" },
      ],
    });
    expect(() => coordinatorChangeScope(student)).toThrow("Coordinator access");
    expect(() =>
      coordinatorChangeScope({ ...coordinator, collegeId: null }),
    ).toThrow("Coordinator access");
  });

  it("approves an eligible replacement atomically and retains the former membership", async () => {
    await reviewAdviserChange(
      coordinator,
      "change",
      "approve",
      "replacement",
      "Approved with a suitable new adviser.",
    );
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "Serializable",
    });
    expect(tx.researchMember.update).toHaveBeenCalledWith({
      where: { id: "adviser-membership" },
      data: { leftAt: expect.any(Date) },
    });
    expect(tx.researchMember.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: {
          researchId: "project",
          userId: "replacement",
          projectRole: "ADVISER",
        },
      }),
    );
    expect(tx.adviserChangeRequest.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "APPROVED",
          replacementId: "replacement",
          reviewedById: "professor",
        }),
      }),
    );
    expect(mocks.synchronize).toHaveBeenCalledWith(tx, {
      researchId: "project",
      actorId: "professor",
    });
    expect(tx.notification.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({
          recipientId: "replacement",
          audience: "adviser",
        }),
      ]),
    });
  });

  it("retains the current adviser and consultations when a student request is declined", async () => {
    await reviewAdviserChange(
      coordinator,
      "change",
      "reject",
      undefined,
      "Continue with the existing adviser.",
    );
    expect(tx.researchMember.update).not.toHaveBeenCalled();
    expect(tx.researchMember.upsert).not.toHaveBeenCalled();
    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(tx.adviserChangeRequest.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "REJECTED",
          replacementId: null,
        }),
      }),
    );
  });

  it("assigns a replacement after withdrawal without restoring or modifying the old membership", async () => {
    tx.adviserChangeRequest.findFirst.mockResolvedValue({
      ...request,
      kind: "ADVISER_WITHDRAWAL",
    });
    project.members = project.members.filter(
      (m: any) => m.projectRole !== "ADVISER",
    );
    await reviewAdviserChange(
      coordinator,
      "change",
      "approve",
      "replacement",
      "Assigned after adviser withdrawal.",
    );
    expect(tx.researchMember.update).not.toHaveBeenCalled();
    expect(tx.researchMember.upsert).toHaveBeenCalled();
  });

  it("rejects a full or ineligible replacement before changing the current assignment", async () => {
    mocks.count.mockResolvedValue(5);
    await expect(
      reviewAdviserChange(
        coordinator,
        "change",
        "approve",
        "replacement",
        "Please appoint this replacement.",
      ),
    ).rejects.toThrow("not accepting additional");
    tx.user.findUnique.mockResolvedValue({
      status: "ACTIVE",
      collegeId: "college",
      programId: "other",
      collegeMemberships: [{ collegeId: "college" }],
    });
    await expect(
      reviewAdviserChange(
        coordinator,
        "change",
        "approve",
        "replacement",
        "Please appoint this replacement.",
      ),
    ).rejects.toThrow("not eligible");
    expect(tx.researchMember.update).not.toHaveBeenCalled();
  });

  it("rejects self-advising, reuse of the former adviser, and stale decisions", async () => {
    await expect(
      reviewAdviserChange(
        coordinator,
        "change",
        "approve",
        "leader",
        "Please appoint this replacement.",
      ),
    ).rejects.toThrow("cannot advise their own");
    await expect(
      reviewAdviserChange(
        coordinator,
        "change",
        "approve",
        "adviser",
        "Please appoint this replacement.",
      ),
    ).rejects.toThrow("different replacement");
    tx.adviserChangeRequest.findUnique.mockResolvedValue({
      ...request,
      status: "APPROVED",
    });
    await expect(
      reviewAdviserChange(
        coordinator,
        "change",
        "approve",
        "replacement",
        "Please appoint this replacement.",
      ),
    ).rejects.toThrow("already been decided");
    expect(tx.researchMember.update).not.toHaveBeenCalled();
  });

  it("does not allow a coordinator to reject an already ended assignment or review another professor's request", async () => {
    tx.adviserChangeRequest.findFirst.mockResolvedValue({
      ...request,
      kind: "ADVISER_WITHDRAWAL",
    });
    await expect(
      reviewAdviserChange(
        coordinator,
        "change",
        "reject",
        undefined,
        "Keep the current assignment.",
      ),
    ).rejects.toThrow("requires a replacement");
    tx.adviserChangeRequest.findFirst.mockResolvedValue(null);
    await expect(
      reviewAdviserChange(
        coordinator,
        "change",
        "approve",
        "replacement",
        "Please appoint this replacement.",
      ),
    ).rejects.toMatchObject({ statusCode: 404 });
  });
});
