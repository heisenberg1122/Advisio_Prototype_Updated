import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  canViewVersion: vi.fn(),
  project: vi.fn(),
  reviews: vi.fn(),
  attempts: vi.fn(),
  sessions: vi.fn(),
  versions: vi.fn(),
  responses: vi.fn(),
  response: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  event: vi.fn(),
  enrollment: vi.fn(),
  submission: vi.fn(),
  transaction: vi.fn(),
}));
vi.mock("./document-access.service.js", () => ({
  documentAccessService: { canViewVersion: mocks.canViewVersion },
}));
vi.mock("../lib/prisma.js", async (original) => ({
  ...(await original<any>()),
  prisma: {
    researchProject: { findUnique: mocks.project },
    review: { findMany: mocks.reviews },
    taskSubmissionAttempt: { findMany: mocks.attempts },
    defenseSession: { findMany: mocks.sessions },
    documentVersion: { findMany: mocks.versions },
    workflowEnrollment: { findFirst: mocks.enrollment },
    taskSubmission: { findUnique: mocks.submission },
    revisionResponse: {
      findMany: mocks.responses,
      findUnique: mocks.response,
      create: mocks.create,
      update: mocks.update,
    },
    revisionResponseEvent: { create: mocks.event },
    $transaction: mocks.transaction,
  },
}));
import { prisma } from "../lib/prisma.js";
import {
  listRevisions,
  respondToRevision,
  decideRevision,
} from "./revision-response.service.js";
import type { AuthenticatedUser } from "../middleware/auth.js";
const student: AuthenticatedUser = {
  id: "student",
  universityId: "s1",
  email: "s@example.test",
  roles: ["RESEARCHER"],
  permissions: [],
  collegeId: "college",
  researcherPanel: true,
};
const reviewer: AuthenticatedUser = {
  ...student,
  id: "adviser",
  roles: ["ADVISER"],
  researcherPanel: false,
};
const professor: AuthenticatedUser = {
  ...student,
  id: "professor",
  roles: ["RESEARCH_COORDINATOR"],
  researcherPanel: false,
};
const versionId = "00000000-0000-4000-8000-000000000002";
const reviewedAt = new Date("2026-11-01T08:00:00Z");
let review: any;
let revised: any;
beforeEach(() => {
  vi.resetAllMocks();
  mocks.canViewVersion.mockResolvedValue(true);
  mocks.project.mockResolvedValue({
    collegeId: "college",
    members: [
      { userId: "student", projectRole: "LEADER" },
      { userId: "adviser", projectRole: "ADVISER" },
    ],
    workflowInstance: {
      workflowId: "workflow",
      workflow: { createdBy: "professor" },
    },
  });
  review = {
    id: "review",
    documentId: "doc",
    documentVersionId: "v1",
    reviewerId: "adviser",
    reviewType: "ADVISER",
    status: "SUBMITTED",
    recommendation: "MINOR_REVISION",
    submittedAt: reviewedAt,
    overallComment: "Clarify sampling.",
    comments: [
      {
        id: "comment",
        comment: "Explain inclusion criteria.",
        locationData: { page: 12 },
      },
    ],
    assignment: { status: "COMPLETED" },
    documentVersion: { versionNumber: 1 },
  };
  revised = {
    id: versionId,
    documentId: "doc",
    versionNumber: 2,
    isImmutable: true,
    submittedAt: new Date("2026-11-02T08:00:00Z"),
    fileName: "revised.pdf",
    mimeType: "application/pdf",
    document: { title: "Study" },
  };
  mocks.reviews.mockResolvedValue([review]);
  mocks.attempts.mockResolvedValue([]);
  mocks.sessions.mockResolvedValue([]);
  mocks.versions.mockResolvedValue([revised]);
  mocks.responses.mockResolvedValue([]);
  mocks.response.mockResolvedValue(null);
  mocks.enrollment.mockResolvedValue({ id: "enrollment" });
  mocks.submission.mockResolvedValue({ documentId: "doc" });
  mocks.transaction.mockImplementation((cb) => cb(prisma));
  mocks.create.mockImplementation(({ data }) => ({
    id: "response",
    revision: 1,
    ...data,
  }));
  mocks.update.mockImplementation(({ data }) => ({
    id: "response",
    ...data,
    revision: 2,
  }));
});
async function responseInput() {
  const item = (await listRevisions("project", student)).items[0];
  return {
    sourceKey: item.key,
    sourceFingerprint: item.fingerprint,
    expectedRevision: 0,
    responseText: "Added the sampling procedure.",
    pageReference: "Pages 12–13",
    versionId,
  };
}
describe("released revision checklist", () => {
  it("projects submitted feedback and requests no private defense or review data", async () => {
    const result = await listRevisions("project", student);
    expect(result.items).toHaveLength(2);
    expect(result.summary).toEqual({ total: 2, addressed: 0, accepted: 0 });
    expect(result.items[0]).toMatchObject({
      canRespond: true,
      canReview: false,
      status: "NEEDS_CHANGES",
    });
    expect(mocks.reviews.mock.calls[0][0].where).toMatchObject({
      status: "SUBMITTED",
      submittedAt: { not: null },
    });
    expect(mocks.sessions.mock.calls[0][0].where.releasedAt).toEqual({
      not: null,
    });
    expect(prisma).not.toHaveProperty("panelistManuscriptReview");
  });
  it("rejects removed enrollment, outsiders, and cross-college access", async () => {
    mocks.enrollment.mockResolvedValueOnce(null);
    await expect(listRevisions("project", student)).rejects.toMatchObject({
      statusCode: 403,
    });
    await expect(
      listRevisions("project", { ...student, id: "outsider" }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      listRevisions("project", { ...student, collegeId: "other" }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });
  it("deduplicates mirrored review notes and preserves separate task feedback", async () => {
    const attempt = {
      id: "a",
      taskId: "task",
      documentId: "doc",
      documentVersionId: "v1",
      submittedBy: "student",
      attemptNumber: 1,
      reviewedAt,
      reviewNote: review.overallComment,
      documentVersion: { versionNumber: 1 },
      task: {
        title: "Chapter 1",
        stage: { responsible: { name: "RESEARCH_COORDINATOR" } },
      },
    };
    mocks.attempts.mockResolvedValue([attempt]);
    expect((await listRevisions("project", student)).items).toHaveLength(2);
    attempt.reviewNote = "Add the required appendix.";
    expect(
      (await listRevisions("project", student)).items.at(-1),
    ).toMatchObject({ key: "attempt:a", text: "Add the required appendix." });
  });
  it("marks a response stale when released feedback changes", async () => {
    mocks.responses.mockResolvedValue([
      {
        sourceKey: "review:review",
        sourceFingerprint: "old",
        status: "ACCEPTED",
      },
    ]);
    const result = await listRevisions("project", student);
    expect(result.items[0]).toMatchObject({
      outdated: true,
      status: "NEEDS_CHANGES",
    });
    expect(result.summary.accepted).toBe(0);
  });
  it("limits a reviewer's checklist to their feedback and prevents revoked reviewers from deciding", async () => {
    expect((await listRevisions("project", reviewer)).items[0].canReview).toBe(
      true,
    );
    review.assignment.status = "REVOKED";
    await expect(listRevisions("project", reviewer)).rejects.toMatchObject({
      statusCode: 403,
    });
  });
  it("includes only official released defense instructions for students and the workflow owner", async () => {
    mocks.sessions.mockResolvedValue([
      {
        id: "defense",
        releasedAt: reviewedAt,
        releasedFeedback: "Revise the conclusions.",
        packet: {
          manuscriptVersion: { id: "v1", documentId: "doc", versionNumber: 1 },
        },
      },
    ]);
    expect(
      (await listRevisions("project", student)).items.at(-1),
    ).toMatchObject({ key: "defense:defense", canReview: false });
    expect(
      (await listRevisions("project", professor)).items.at(-1),
    ).toMatchObject({ key: "defense:defense", canReview: true });
    expect(
      (await listRevisions("project", reviewer)).items.some((i) =>
        i.key.startsWith("defense:"),
      ),
    ).toBe(false);
  });
});
describe("revision responses and faculty decisions", () => {
  it("links a response to a newer submitted version and records history without changing academic state", async () => {
    const data = await responseInput();
    const result = await respondToRevision("project", student, data);
    expect(result).toMatchObject({
      status: "READY_FOR_REVIEW",
      versionId,
      sourceText: "Clarify sampling.",
      submittedById: "student",
    });
    expect(mocks.event).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "RESPONDED",
          actorId: "student",
          snapshot: expect.objectContaining({
            responseText: data.responseText,
            versionId,
          }),
        }),
      }),
    );
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "Serializable",
    });
    expect(Object.keys(prisma)).not.toContain("workflowInstance");
  });
  it.each([
    "same version",
    "other document",
    "working file",
    "submitted before feedback",
  ])("rejects %s as revision evidence", async (kind) => {
    const data = await responseInput();
    if (kind === "same version") revised.versionNumber = 1;
    if (kind === "other document") revised.documentId = "other";
    if (kind === "working file") revised.isImmutable = false;
    if (kind === "submitted before feedback")
      revised.submittedAt = new Date("2026-10-01");
    await expect(
      respondToRevision("project", student, data),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("rejects stale feedback and concurrent group edits", async () => {
    const data = await responseInput();
    await expect(
      respondToRevision("project", student, {
        ...data,
        sourceFingerprint: "f".repeat(64),
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
    mocks.response.mockResolvedValue({ revision: 1 });
    await expect(
      respondToRevision("project", student, data),
    ).rejects.toMatchObject({ statusCode: 409 });
  });
  it("prevents faculty submitting researcher responses and students confirming their own changes", async () => {
    const data = await responseInput();
    await expect(
      respondToRevision("project", reviewer, data),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      decideRevision("project", student, {
        ...data,
        responseText: undefined,
        pageReference: undefined,
        versionId: undefined,
        expectedRevision: 1,
        status: "ACCEPTED",
        reviewerNote: "",
      }),
    ).rejects.toBeDefined();
    const decision = {
      sourceKey: data.sourceKey,
      sourceFingerprint: data.sourceFingerprint,
      expectedRevision: 1,
      status: "ACCEPTED",
      reviewerNote: "",
    };
    await expect(
      decideRevision("project", student, decision),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      decideRevision("project", professor, decision),
    ).rejects.toMatchObject({ statusCode: 403 });
  });
  it("requires reasons for more changes and rejects stale or already accepted responses", async () => {
    const data = await responseInput();
    const decision = {
      sourceKey: data.sourceKey,
      sourceFingerprint: data.sourceFingerprint,
      expectedRevision: 1,
      status: "NEEDS_CHANGES",
      reviewerNote: "",
    };
    await expect(
      decideRevision("project", reviewer, decision),
    ).rejects.toBeDefined();
    mocks.response.mockResolvedValue({
      id: "response",
      revision: 2,
      status: "READY_FOR_REVIEW",
      sourceFingerprint: data.sourceFingerprint,
    });
    await expect(
      decideRevision("project", reviewer, {
        ...decision,
        reviewerNote: "Explain the new sample size.",
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
    mocks.response.mockResolvedValue({
      id: "response",
      revision: 1,
      status: "ACCEPTED",
      sourceFingerprint: data.sourceFingerprint,
    });
    await expect(
      decideRevision("project", reviewer, {
        ...decision,
        reviewerNote: "Explain the new sample size.",
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });
  it("allows the responsible reviewer to accept and records an immutable history entry", async () => {
    const data = await responseInput();
    mocks.response.mockResolvedValue({
      id: "response",
      revision: 1,
      versionId,
      submittedById: "student",
      status: "READY_FOR_REVIEW",
      sourceFingerprint: data.sourceFingerprint,
    });
    const result = await decideRevision("project", reviewer, {
      sourceKey: data.sourceKey,
      sourceFingerprint: data.sourceFingerprint,
      expectedRevision: 1,
      status: "ACCEPTED",
      reviewerNote: "Verified the changes.",
    });
    expect(result).toMatchObject({
      status: "ACCEPTED",
      reviewedById: "adviser",
      revision: 2,
    });
    expect(mocks.event.mock.calls[0][0].data).toMatchObject({
      action: "ACCEPTED",
      snapshot: { responseRevision: 1, versionId },
    });
  });
  it("does not let an old assignment grant access or acceptance rights to a new submitted version", async () => {
    const data = await responseInput();
    const response = {
      id: "response",
      sourceKey: data.sourceKey,
      revision: 1,
      versionId,
      submittedById: "student",
      status: "READY_FOR_REVIEW",
      sourceFingerprint: data.sourceFingerprint,
    };
    mocks.response.mockResolvedValue(response);
    mocks.responses.mockResolvedValue([response]);
    mocks.canViewVersion.mockResolvedValue(false);
    const checklist = await listRevisions("project", reviewer);
    expect(checklist.items[0]).toMatchObject({
      canReview: false,
      reviewAccessMessage: expect.stringContaining("assigned access"),
    });
    await expect(
      decideRevision("project", reviewer, {
        sourceKey: data.sourceKey,
        sourceFingerprint: data.sourceFingerprint,
        expectedRevision: 1,
        status: "ACCEPTED",
        reviewerNote: "",
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
