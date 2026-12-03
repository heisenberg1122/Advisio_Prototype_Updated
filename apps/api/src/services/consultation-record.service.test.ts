import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "../middleware/auth.js";

const fixture = vi.hoisted(() => ({ row: null as any, record: null as any }));
const db = vi.hoisted(() => ({
  consultation: { findUnique: vi.fn(), update: vi.fn() },
  consultationRecord: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
  user: { findMany: vi.fn() }, researchMember: { findFirst: vi.fn() },
  researchProject: { findFirst: vi.fn() },
}));
const google = vi.hoisted(() => ({ consultationActualTimes: vi.fn() }));
vi.mock("../lib/prisma.js", async () => ({ prisma: db, Prisma: (await import("@prisma/client")).Prisma }));
vi.mock("./google-calendar.service.js", () => ({ googleCalendarService: google }));
vi.mock("./consultation-lifecycle.service.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("./consultation-lifecycle.service.js")>(),
  withConsultationLock: (_id: string, work: (tx: unknown, row: unknown) => unknown) => work(db, fixture.row),
  notifyConsultation: vi.fn(),
}));
import { getConsultationRecord, updateConsultationRecord } from "./consultation-record.service.js";

const adviserId = "00000000-0000-4000-8000-000000000001";
const studentId = "00000000-0000-4000-8000-000000000002";
const leaderId = "00000000-0000-4000-8000-000000000003";
const adviser: AuthenticatedUser = { id: adviserId, collegeId: "college", email: "faculty@example.test", universityId: "A", roles: ["ADVISER"], permissions: [] };
const student = { ...adviser, id: studentId, roles: ["RESEARCHER"] as AuthenticatedUser["roles"], researcherPanel: true };
const person = (id: string, role: string) => ({ id, firstName: role === "ADVISER" ? "Faculty" : role === "DEAN" ? "Dean" : "Student", lastName: "Test", collegeId: "college",
  roles: [{ role: { name: role } }], collegeMemberships: [{ collegeId: "college", roleNames: [role] }] });
const draft = () => ({ action: "submit", revision: 0, reviewerId: studentId,
  actualStart: new Date(Date.now() - 60 * 60_000).toISOString(),
  actualEnd: new Date(Date.now() - 30 * 60_000).toISOString(),
  summary: "Reviewed methods", nextSteps: "Revise sample selection", targetDate: "2027-01-15" });

beforeEach(() => {
  vi.clearAllMocks();
  fixture.record = null;
  fixture.row = { id: "consultation", createdBy: studentId, approverId: adviserId, researchId: "project",
    status: "COMPLETED", conferenceState: "GOOGLE_VERIFIED", meetingUrl: "https://meet.google.com/abc-defg-hij",
    scheduledStart: new Date(Date.now() - 60 * 60_000), scheduledEnd: new Date(Date.now() - 30 * 60_000),
    title: "Methods review", research: { collegeId: "college", title: "Research project", members: [] },
    participants: [person(adviserId, "ADVISER"), person(studentId, "RESEARCHER"), person(leaderId, "RESEARCHER")]
      .map((user) => ({ userId: user.id, user })),
  };
  db.consultation.findUnique.mockImplementation(async () => fixture.row);
  db.consultationRecord.findUnique.mockImplementation(async () => fixture.record);
  db.consultationRecord.create.mockImplementation(async ({ data }) => (fixture.record = data));
  db.consultationRecord.update.mockImplementation(async ({ data }) => (fixture.record = { ...fixture.record, ...data }));
  db.user.findMany.mockResolvedValue(fixture.row.participants.map(({ user }: any) => user));
  db.researchMember.findFirst.mockResolvedValue({ userId: leaderId });
  google.consultationActualTimes.mockResolvedValue(null);
});

describe("consultation record submission and confirmation", () => {
  it("defaults to the invited group leader while keeping eligible students available", async () => {
    const view = await getConsultationRecord("consultation", adviser);
    expect(view.defaultReviewerId).toBe(leaderId);
    expect(view.reviewers.map(({ id }) => id)).toEqual([studentId, leaderId]);
    expect(view.recordStatus).toBe("awaiting_record");
    expect(db.researchMember.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ leftAt: null, projectRole: "LEADER", userId: { in: [studentId, leaderId] } }),
    }));
  });

  it("assigns a new record to the highest invited faculty member", async () => {
    const deanId = "00000000-0000-4000-8000-000000000004";
    const dean = person(deanId, "DEAN");
    fixture.row.participants.push({ userId: deanId, user: dean });
    db.user.findMany.mockResolvedValue(fixture.row.participants.map(({ user }: any) => user));
    expect((await getConsultationRecord("consultation", adviser)).reviewers).toEqual([]);
    await expect(updateConsultationRecord("consultation", adviser, draft())).rejects.toMatchObject({ statusCode: 403 });
    const view = await updateConsultationRecord("consultation", { ...adviser, id: deanId, roles: ["DEAN"] }, draft());
    expect(view.details?.submittedBy).toBe("Dean Test");
  });

  it("saves faculty-entered times and target date, then supports correction and confirmation", async () => {
    const input = draft();
    const filed = await updateConsultationRecord("consultation", adviser, input);
    expect(filed.details).toMatchObject({ actualTimeSource: "FACULTY_ENTERED", targetDate: "2027-01-15" });
    expect(filed.recordStatus).toBe("awaiting_confirmation");
    const correction = await updateConsultationRecord("consultation", student, { action: "request_correction", revision: 1, correction: "Add the agreed sample size" });
    expect(correction.recordStatus).toBe("correction_requested");
    const revised = await updateConsultationRecord("consultation", adviser, { ...input, revision: 1, summary: "Agreed on 40 participants" });
    expect(revised.details).toMatchObject({ revision: 2, actualTimeSource: "FACULTY_ENTERED", correction: null });
    await expect(updateConsultationRecord("consultation", student, { action: "confirm", revision: 1 })).rejects.toMatchObject({ statusCode: 409 });
    const confirmed = await updateConsultationRecord("consultation", student, { action: "confirm", revision: 2 });
    expect(confirmed.proof).toMatchObject({ status: "confirmed", actualTimeSource: "FACULTY_ENTERED", durationMinutes: 30 });
  });

  it("uses Google times ahead of supplied values and preserves their source", async () => {
    const input = draft();
    google.consultationActualTimes.mockResolvedValue({ actualStart: new Date(input.actualStart), actualEnd: new Date(input.actualEnd) });
    const view = await updateConsultationRecord("consultation", adviser, { ...input, actualStart: "2098-01-01T00:00:00Z" });
    expect(view.details).toMatchObject({ actualStart: new Date(input.actualStart), actualTimeSource: "GOOGLE_MEET" });
  });

  it("keeps the chosen group confirmer on revisions and can retrieve Google times later", async () => {
    const input = { ...draft(), reviewerId: leaderId };
    await updateConsultationRecord("consultation", adviser, input);
    await updateConsultationRecord("consultation", { ...student, id: leaderId }, { action: "request_correction", revision: 1, correction: "Check the time" });
    await expect(updateConsultationRecord("consultation", adviser, { ...input, revision: 1, reviewerId: studentId })).rejects.toMatchObject({ statusCode: 400 });
    google.consultationActualTimes.mockResolvedValue({ actualStart: new Date(input.actualStart), actualEnd: new Date(input.actualEnd) });
    const view = await getConsultationRecord("consultation", adviser);
    expect(view.actualTimes?.source).toBe("GOOGLE_MEET");
    expect(view.reviewers.map(({ id }) => id)).toEqual([leaderId]);
    expect(view.details?.actualTimeSource).toBe("FACULTY_ENTERED");
  });

  it.each(["missing", "reversed", "future", "invalid_date"])("rejects %s manual record details", async (problem) => {
    const input: any = draft();
    if (problem === "missing") delete input.actualEnd;
    if (problem === "reversed") input.actualEnd = input.actualStart;
    if (problem === "future") input.actualEnd = "2098-01-01T00:00:00Z";
    if (problem === "invalid_date") input.targetDate = "2027-02-30";
    await expect(updateConsultationRecord("consultation", adviser, input)).rejects.toMatchObject({ statusCode: problem === "missing" ? 409 : 400 });
    expect(db.consultationRecord.create).not.toHaveBeenCalled();
  });

  it("prevents students submitting or faculty confirming their own record", async () => {
    await expect(updateConsultationRecord("consultation", student, draft())).rejects.toMatchObject({ statusCode: 403 });
    await updateConsultationRecord("consultation", adviser, draft());
    await expect(updateConsultationRecord("consultation", adviser, { action: "confirm", revision: 1 })).rejects.toMatchObject({ statusCode: 403 });
    const observer = await getConsultationRecord("consultation", { ...student, id: leaderId });
    expect(observer.details).toBeNull();
    expect(observer.canReview).toBe(false);
  });
});
