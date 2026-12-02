import { describe, expect, it, vi } from "vitest";
import {
  ManuscriptLifecycleStatus,
  TaskSubmissionStatus,
} from "../lib/prisma.js";
import {
  resolveAdviserMilestoneStatus,
  getMilestoneProgress,
  taskStatusForManuscript,
} from "./research-workflow-integration.service.js";

describe("research workflow manuscript synchronization", () => {
  it.each([
    [ManuscriptLifecycleStatus.DRAFT, TaskSubmissionStatus.SUBMITTED],
    [ManuscriptLifecycleStatus.SUBMITTED, TaskSubmissionStatus.SUBMITTED],
    [ManuscriptLifecycleStatus.IN_REVIEW, TaskSubmissionStatus.UNDER_REVIEW],
    [
      ManuscriptLifecycleStatus.REVISION_REQUIRED,
      TaskSubmissionStatus.REVISION_REQUIRED,
    ],
    [ManuscriptLifecycleStatus.APPROVED, TaskSubmissionStatus.APPROVED],
    [ManuscriptLifecycleStatus.FINALIZED, TaskSubmissionStatus.APPROVED],
  ])("maps manuscript %s to task %s", (manuscriptStatus, taskStatus) => {
    expect(taskStatusForManuscript(manuscriptStatus)).toBe(taskStatus);
  });
});

describe("adviser milestone status", () => {
  it("waits for coordinator reassignment only after the current adviser leaves", () => {
    expect(
      resolveAdviserMilestoneStatus({
        hasEligibleAdviser: false,
        requestStatus: "ACCEPTED",
        hasPendingReassignment: true,
      }),
    ).toBe("AWAITING_REASSIGNMENT");
    expect(
      resolveAdviserMilestoneStatus({
        hasEligibleAdviser: true,
        requestStatus: "ACCEPTED",
        hasPendingReassignment: true,
      }),
    ).toBe("APPROVED");
  });
  it.each([
    [false, null, "NOT_STARTED"],
    [false, "PENDING", "PENDING_ADVISER"],
    [false, "REJECTED", "DECLINED"],
    [true, null, "APPROVED"],
    [true, "REJECTED", "APPROVED"],
  ])(
    "maps eligible adviser %s and request %s to %s",
    (hasEligibleAdviser, requestStatus, expected) => {
      expect(
        resolveAdviserMilestoneStatus({
          hasEligibleAdviser,
          requestStatus,
        }),
      ).toBe(expected);
    },
  );
});

describe("current adviser and assignment history in milestone progress", () => {
  const oldAdviser = {
    id: "old",
    firstName: "Previous",
    lastName: "Adviser",
    email: "old@test.invalid",
  };
  const replacement = {
    id: "new",
    firstName: "Replacement",
    lastName: "Adviser",
    email: "new@test.invalid",
  };
  const requestedAt = new Date("2026-12-01T01:00:00Z");
  const acceptedAt = new Date("2026-12-01T02:00:00Z");
  const endedAt = new Date("2026-12-02T01:00:00Z");
  function fixture() {
    const accepted = {
      id: "old-request",
      workflowStageId: "stage",
      status: "ACCEPTED",
      createdAt: requestedAt,
      respondedAt: acceptedAt,
      responseNote: null,
      requestedBy: { id: "leader" },
      adviser: oldAdviser,
    };
    const withdrawal = {
      id: "withdrawal",
      kind: "ADVISER_WITHDRAWAL",
      status: "PENDING",
      reason: "No longer available this term.",
      createdAt: endedAt,
      reviewedAt: null,
      responseNote: null,
      adviser: oldAdviser,
      replacement: null,
    };
    const project: any = {
      collegeId: "college",
      programId: "program",
      members: [],
      titleProposals: [],
      defenseEligibilities: [],
      adviserRequests: [accepted],
      adviserChangeRequests: [withdrawal],
      workflowInstance: {
        currentStageId: "stage",
        completedAt: null,
        workflow: {
          stages: [
            {
              id: "stage",
              name: "Select adviser",
              sequence: 1,
              milestoneType: "ADVISER_SELECTION",
              requiredMilestoneId: null,
              requiresDocument: false,
              requiresApproval: true,
              tasks: [],
              submittedVersions: [],
            },
          ],
        },
      },
    };
    const db = {
      researchProject: { findUnique: vi.fn().mockResolvedValue(project) },
    };
    const assign = (user: typeof oldAdviser, joinedAt = acceptedAt) =>
      (project.members = [
        {
          joinedAt,
          user: {
            ...user,
            status: "ACTIVE",
            collegeId: "college",
            programId: "program",
            collegeMemberships: [{ collegeId: "college" }],
          },
        },
      ]);
    return { db, project, accepted, withdrawal, assign };
  }

  it("clears the former adviser and acceptance dates while showing the withdrawal and preserved history", async () => {
    const { db } = fixture();
    const [stage] = await getMilestoneProgress(db as any, "project");
    expect(stage).toMatchObject({
      status: "AWAITING_REASSIGNMENT",
      completed: false,
      completedRequirements: 0,
    });
    expect(stage.adviserMilestone).toMatchObject({
      status: "AWAITING_REASSIGNMENT",
      adviser: null,
      requestId: null,
      requestStatus: null,
      requestedAt: null,
      acceptedAt: null,
      assignmentChange: {
        kind: "ADVISER_WITHDRAWAL",
        reason: "No longer available this term.",
        createdAt: endedAt,
      },
      requestHistory: [
        {
          status: "ACCEPTED",
          adviser: oldAdviser,
          assignmentEndedAt: endedAt,
          assignmentEndReason: "No longer available this term.",
        },
      ],
    });
  });

  it("never presents a historical acceptance as the current adviser without active membership", async () => {
    const { db, project } = fixture();
    project.adviserChangeRequests = [];
    const [stage] = await getMilestoneProgress(db as any, "project");
    expect(stage.adviserMilestone).toMatchObject({
      status: "NOT_STARTED",
      adviser: null,
      acceptedAt: null,
    });
    expect(stage.adviserMilestone?.requestHistory[0].status).toBe("ACCEPTED");
  });

  it("retains the current adviser while a student change request is being reviewed", async () => {
    const { db, project, assign } = fixture();
    assign(oldAdviser);
    project.adviserChangeRequests[0].kind = "STUDENT_CHANGE";
    const [stage] = await getMilestoneProgress(db as any, "project");
    expect(stage.adviserMilestone).toMatchObject({
      status: "APPROVED",
      adviser: oldAdviser,
      acceptedAt,
      requestHistory: [{ assignmentEndedAt: null }],
    });
  });

  it("shows the replacement's own assignment date without borrowing the old adviser's acceptance", async () => {
    const { db, project, assign } = fixture();
    const assignedAt = new Date("2026-12-02T03:00:00Z");
    assign(replacement, assignedAt);
    project.adviserChangeRequests[0] = {
      ...project.adviserChangeRequests[0],
      status: "APPROVED",
      replacement,
      reviewedAt: assignedAt,
    };
    const [stage] = await getMilestoneProgress(db as any, "project");
    expect(stage.adviserMilestone).toMatchObject({
      status: "APPROVED",
      adviser: replacement,
      requestId: null,
      requestedAt: null,
      acceptedAt: assignedAt,
    });
  });

  it("prioritizes a new pending request over an old acceptance when there is no pending reassignment", async () => {
    const { db, project } = fixture();
    project.adviserChangeRequests = [];
    project.adviserRequests.push({
      ...project.adviserRequests[0],
      id: "new-request",
      status: "PENDING",
      adviser: replacement,
      respondedAt: null,
    });
    const [stage] = await getMilestoneProgress(db as any, "project");
    expect(stage.adviserMilestone).toMatchObject({
      status: "PENDING_ADVISER",
      adviser: replacement,
      requestId: "new-request",
      acceptedAt: null,
    });
  });
});
