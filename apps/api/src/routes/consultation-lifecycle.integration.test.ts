import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { PDFDocument } from "pdf-lib";
import jsQR from "jsqr";
import { createRequire } from "node:module";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../app.js";
import { prisma, type InstitutionalRole } from "../lib/prisma.js";
import { generateToken } from "../middleware/auth.js";
import { ConsultationCalendarError, googleCalendarService } from "../services/google-calendar.service.js";
import { syncConsultationCancellation, syncConsultationUpdate } from "../services/consultation-lifecycle.service.js";
import { processAttendanceDeadlines } from "../services/consultation-attendance.service.js";
import {
  assertIsolatedIntegrationDatabase, cleanupIntegrationFixture, createIntegrationFixtureScope,
} from "../test/database-integration.js";

const databaseDescribe = process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" ? describe : describe.skip;
const marker = `consultations-${randomUUID().slice(0, 8)}`;
const fixture = createIntegrationFixtureScope(marker);
const dates = { scheduledStart: "2098-07-12T02:00:00.000Z", scheduledEnd: "2098-07-12T03:00:00.000Z" };
const links = ["abc-defg-hij", "bcd-efgh-ijk", "cde-fghi-jkl", "def-ghij-klm", "efg-hijk-lmn"];
type Account = { id: string; token: string; email: string };
let student: Account, peer: Account, adviser: Account, panelist: Account, dean: Account, coordinator: Account, oversight: Account, outsider: Account;
let projectId: string;
const otherGroups: { researchId: string; researcher: Account }[] = [];
let server: Server;
let origin: string;

async function startApi() {
  server = await new Promise<Server>((resolve, reject) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    listener.on("error", reject);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No API test port.");
  origin = `http://127.0.0.1:${address.port}/api`;
}

const stopApi = () => new Promise<void>((resolve, reject) =>
  server.close((error) => error ? reject(error) : resolve()),
);

async function request(user: Account, path = "/consultations", method = "GET", body?: object) {
  const result = await fetch(origin + path, {
    method,
    headers: { Authorization: `Bearer ${user.token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: result.status, data: await result.json() };
}

const schedule = (title: string, participantIds: string[], extra = {}) => ({
  title, researchId: projectId, participantIds, ...dates, requestKey: randomUUID(), ...extra,
});
const slot = (hour: number) => ({
  scheduledStart: new Date(Date.UTC(2098, 6, 12, hour)).toISOString(),
  scheduledEnd: new Date(Date.UTC(2098, 6, 12, hour + 1)).toISOString(),
});
const add = (user: Account, payload: object) => request(user, "/consultations", "POST", payload);
const change = (user: Account, id: string, body: object) => request(user, `/consultations/${id}`, "PATCH", body);
const approve = (user: Account, id: string, body = {}) => request(user, `/consultations/${id}/approve`, "PATCH", body);
const join = (user: Account, id: string) => request(user, `/consultations/${id}/join`, "POST", {});
const calendar = (user: Account) => request(user, "/calendar?start=2098-07-10T00:00:00.000Z&end=2098-07-14T00:00:00.000Z");
const { PNG } = createRequire(import.meta.url)("pngjs");

databaseDescribe("consultation HTTP lifecycle with PostgreSQL", () => {
  beforeAll(async () => {
    await assertIsolatedIntegrationDatabase(prisma);
    fixture.databaseVerified = true;
    await prisma.$transaction(async (tx) => {
      const own = await tx.college.create({ data: { code: `CM${marker.slice(-8)}`, name: `Consultation ${marker}` } });
      const other = await tx.college.create({ data: { code: `CF${marker.slice(-8)}`, name: `Foreign ${marker}` } });
      fixture.collegeIds.push(own.id, other.id);
      const program = await tx.program.create({ data: { collegeId: own.id, code: "CONS", name: `Consultation ${marker}` } });
      fixture.programIds.push(program.id);
      const researchType = await tx.researchType.create({ data: { programId: program.id, code: "CONS", name: "Consultation test" } });
      fixture.researchTypeIds.push(researchType.id);
      const year = await tx.academicYear.create({ data: {
        name: `CM-${marker.slice(-8)}`, startDate: new Date("2098-01-01"), endDate: new Date("2099-01-01"),
      } });
      fixture.academicYearIds.push(year.id);
      async function createUser(name: string, role: InstitutionalRole, collegeId = own.id): Promise<Account> {
        const { id: roleId } = await tx.role.upsert({ where: { name: role }, create: { name: role }, update: {} });
        const email = `${name}-${marker}@integration.test`;
        const user = await tx.user.create({ data: {
          email, firstName: name, lastName: "Test", universityId: `${name}-${marker}`,
          collegeId, status: "ACTIVE", roles: { create: { roleId } },
          ...(role === "RESEARCHER" ? {} : { collegeMemberships: { create: { collegeId, roleNames: [role] } } }),
        } });
        fixture.userIds.push(user.id);
        return { id: user.id, email, token: generateToken(user.id) };
      }
      student = await createUser("Student", "RESEARCHER");
      peer = await createUser("Peer", "RESEARCHER");
      adviser = await createUser("Adviser", "ADVISER");
      panelist = await createUser("Panelist", "PANELIST");
      dean = await createUser("Dean", "DEAN");
      coordinator = await createUser("Coordinator", "RESEARCH_COORDINATOR");
      oversight = await createUser("Oversight", "DEAN");
      outsider = await createUser("Outsider", "PANELIST", other.id);
      const project = await tx.researchProject.create({ data: {
        title: marker, status: "APPROVED", collegeId: own.id, programId: program.id,
        researchTypeId: researchType.id, academicYearId: year.id, createdBy: student.id,
      } });
      projectId = project.id;
      fixture.projectIds.push(project.id);
      await tx.researchMember.createMany({ data: [
        { researchId: projectId, userId: student.id, projectRole: "LEADER" },
        { researchId: projectId, userId: peer.id, projectRole: "MEMBER" },
        { researchId: projectId, userId: adviser.id, projectRole: "ADVISER" },
      ] });
      for (const group of ["Second", "Third"]) {
        const researcher = await createUser(group, "RESEARCHER");
        const { id: researchId } = await tx.researchProject.create({ data: {
          title: `${marker} ${group}`, status: "APPROVED", collegeId: own.id, programId: program.id,
          researchTypeId: researchType.id, academicYearId: year.id, createdBy: researcher.id,
        } });
        fixture.projectIds.push(researchId);
        otherGroups.push({ researchId, researcher });
        await tx.researchMember.createMany({ data: [
          { researchId, userId: researcher.id, projectRole: "LEADER" },
          { researchId, userId: adviser.id, projectRole: "ADVISER" },
          { researchId, userId: coordinator.id, projectRole: "COORDINATOR" },
        ] });
      }
    });
    await startApi();
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    let index = 0;
    vi.spyOn(googleCalendarService, "createMeetConsultation").mockImplementation(async (eventId, options) => ({
      eventId,
      meetingUrl: options.manualMeetingUrl || `https://meet.google.com/${links[index++]}`,
    }));
    vi.spyOn(googleCalendarService, "updateConsultation").mockResolvedValue(null);
    vi.spyOn(googleCalendarService, "cancelConsultation").mockResolvedValue(undefined);
    vi.spyOn(googleCalendarService, "consultationActualTimes").mockResolvedValue(null);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    if (server?.listening) await stopApi();
    await cleanupIntegrationFixture(prisma, fixture);
    await prisma.$disconnect();
  });

  it("schedules face-to-face without Google and signs off QR attendance with a private photo", async () => {
    const created = await add(adviser, schedule("On-campus research review", [student.id, peer.id, dean.id], {
      ...slot(7), mode: "FACE_TO_FACE", location: "Research Building, Room 204", directions: "Second floor",
      verifierId: dean.id,
    }));
    expect(created.status).toBe(201);
    expect(created.data.consultation).toMatchObject({ status: "scheduled", meetingUrl: "", consultationMode: "FACE_TO_FACE" });
    expect(googleCalendarService.createMeetConsultation).not.toHaveBeenCalled();
    const id = created.data.consultation.id;
    const path = `/consultations/${id}/attendance`;
    const action = (user: Account, body: object) => request(user, path, "POST", body);
    expect((await request(student, path + "/qr", "POST", {})).status).toBe(409);
    await prisma.consultation.update({ where: { id }, data: {
      scheduledStart: new Date(Date.now() - 3_600_000), scheduledEnd: new Date(Date.now() + 3_600_000),
    } });
    expect((await action(adviser, { action: "open" })).status).toBe(403);
    expect((await request(outsider, path)).status).toBe(404);
    expect((await action(dean, { action: "open" })).status).toBe(200);
    expect((await change(adviser, id, { action: "complete" })).status).toBe(409);

    const getQr = async () => {
      const qr = await request(student, path + "/qr", "POST", {});
      expect(qr.status).toBe(200);
      const bytes = Buffer.from(qr.data.image.split(",")[1], "base64");
      const pixels = PNG.sync.read(bytes);
      const code = jsQR(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height)?.data;
      expect(code).toMatch(/^advisio-attendance:/);
      return code;
    };
    const expired = await getQr();
    await prisma.consultationParticipant.update({
      where: { consultationId_userId: { consultationId: id, userId: student.id } },
      data: { qrExpiresAt: new Date(0) },
    });
    expect((await action(dean, { action: "scan", code: expired })).status).toBe(409);
    const code = await getQr();
    expect((await action(dean, { action: "preview_scan", code })).data).toEqual({ scannedName: "Student Test" });
    expect((await request(student, path)).data.ownAttendance).toBeNull();
    const scans = await Promise.all([action(dean, { action: "scan", code }), action(dean, { action: "scan", code })]);
    expect(scans.map(({ data }) => data.message).sort()).toEqual([
      "Student Test is already verified.", "Student Test was marked present.",
    ]);
    expect(JSON.stringify((await request(student)).data)).not.toContain("qrDigest");
    const form = new FormData();
    form.set("action", "complete");
    const image = PNG.sync.write(new PNG({ width: 2, height: 2 }));
    form.set("photo", new Blob([Uint8Array.from(image)], { type: "image/png" }), "evidence.png");
    const completion = await fetch(origin + path, {
      method: "POST", headers: { Authorization: `Bearer ${dean.token}` }, body: form,
    });
    expect(completion.status).toBe(200);
    expect((await request(student, path)).data).toMatchObject({
      status: "COMPLETED", attended: 1, invited: 2, ownAttendance: "Present", hasPhoto: true, verifier: "Dean Test",
    });
    expect((await request(peer, path)).data.ownAttendance).toBe("Absent");
    expect((await fetch(origin + path + "/photo", { headers: { Authorization: `Bearer ${outsider.token}` } })).status).toBe(404);
    expect((await fetch(origin + path + "/photo", { headers: { Authorization: `Bearer ${student.token}` } })).headers.get("content-type")).toBe("image/png");
  });

  it("approves a student face-to-face request and keeps unattended outcomes pending until sign-off", async () => {
    const created = await add(student, schedule("Research progress discussion", [], {
      ...slot(6), mode: "FACE_TO_FACE", adviserId: adviser.id, location: "Library meeting room",
    }));
    expect(created.status).toBe(201);
    const id = created.data.consultation.id;
    expect((await approve(adviser, id)).status).toBe(200);
    expect(googleCalendarService.createMeetConsultation).not.toHaveBeenCalled();
    await prisma.consultation.update({ where: { id }, data: {
      scheduledStart: new Date(Date.now() - 99_000_000), scheduledEnd: new Date(Date.now() - 98_000_000),
    } });
    await processAttendanceDeadlines();
    await processAttendanceDeadlines();
    await processAttendanceDeadlines();
    expect(await prisma.notification.count({ where: { entityId: id, title: "Reminder: confirm face-to-face consultation" } })).toBe(1);
    const path = `/consultations/${id}/attendance`;
    expect((await request(student, path)).data.status).toBe("AWAITING_CONFIRMATION");
    expect((await request(adviser, path, "POST", { action: "did_not_take_place", reason: "Student did not arrive." })).status).toBe(200);
    expect((await request(student, path)).data).toMatchObject({
      status: "DID_NOT_TAKE_PLACE", outcomeReason: "Student did not arrive.", ownAttendance: null,
    });
  });

  it("reschedules an in-person appointment and supports manual attendance without a photo", async () => {
    const created = await add(adviser, schedule("Research poster review", [student.id, peer.id], {
      ...slot(5), mode: "FACE_TO_FACE", location: "Research office",
    }));
    expect(created.status).toBe(201);
    const id = created.data.consultation.id;
    const edit = {
      action: "reschedule", revision: created.data.consultation.revision,
      ...slot(7), location: "Library, Room 205", directions: "Enter from the main lobby",
    };
    const edited = await change(adviser, id, edit);
    expect(edited.status).toBe(200);
    expect(edited.data.consultation).toMatchObject({
      location: "Library, Room 205", directions: "Enter from the main lobby", meetingUrl: "",
    });
    expect((await change(adviser, id, edit)).data.consultation.revision).toBe(edited.data.consultation.revision);
    expect(googleCalendarService.updateConsultation).not.toHaveBeenCalled();
    await prisma.consultation.update({ where: { id }, data: {
      scheduledStart: new Date(Date.now() - 7_200_000), scheduledEnd: new Date(Date.now() - 3_600_000),
    } });
    const path = `/consultations/${id}/attendance`;
    expect((await request(adviser, path, "POST", { action: "manual", studentId: student.id, reason: "" })).status).toBe(400);
    expect((await request(adviser, path, "POST", { action: "manual", studentId: student.id, reason: "No student phone available." })).status).toBe(200);
    expect((await request(adviser, path, "POST", { action: "complete" })).status).toBe(200);
    expect((await request(adviser, path)).data).toMatchObject({
      status: "COMPLETED", hasPhoto: false, roster: expect.arrayContaining([
        expect.objectContaining({ userId: student.id, method: "MANUAL", present: true }),
        expect.objectContaining({ userId: peer.id, absent: true }),
      ]),
    });
  });

  it("shares a pending student request with the exact adviser, then issues one invitation on concurrent approval", async () => {
    const payload = schedule("Chapter review", [], { adviserId: adviser.id, description: "Review the methodology" });
    const result = await add(student, payload);
    expect(result.status).toBe(201);
    const id = result.data.consultation.id;
    expect(result.data.consultation).toMatchObject({ status: "requested", meetingUrl: "" });
    expect((await add(student, payload)).data.consultation.id).toBe(id);
    expect(googleCalendarService.createMeetConsultation).not.toHaveBeenCalled();
    expect((await request(adviser)).data.consultations).toContainEqual(expect.objectContaining({ id, status: "requested", canManage: true }));
    expect((await approve(peer, id)).status).toBe(403);
    expect((await approve(coordinator, id)).status).toBe(403);
    expect(await prisma.notification.count({ where: { entityId: id, recipientId: adviser.id, title: "New consultation request" } })).toBe(1);
    const [first, second] = await Promise.all([approve(adviser, id), approve(adviser, id)]);
    expect(first.status).toBe(200);
    expect(second.data.consultation.meetingUrl).toBe(first.data.consultation.meetingUrl);
    expect(googleCalendarService.createMeetConsultation).toHaveBeenCalledTimes(1);
    const availability = `/consultations/availability?researchId=${projectId}&adviserId=${adviser.id}&date=2098-07-12&duration=60`;
    const openings = await request(student, availability);
    expect(openings.status).toBe(200);
    expect(openings.data.slots).toContain("2098-07-12T01:00:00.000Z");
    expect(openings.data.slots).not.toContain(dates.scheduledStart);
    expect(openings.data.slots).not.toContain("2098-07-12T02:30:00.000Z");
    expect(openings.data.slots.every((time: string) => +new Date(time) + 3_600_000 <= +new Date("2098-07-12T16:00:00+08:00"))).toBe(true);
    expect((await request(outsider, availability)).status).toBe(403);
    expect((await request(student, availability.replace(adviser.id, panelist.id))).status).toBe(404);
    expect(googleCalendarService.createMeetConsultation).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      attendees: expect.arrayContaining([{ email: student.email, displayName: "Student Test" }, { email: adviser.email, displayName: "Adviser Test" }]),
      coHost: { email: adviser.email, displayName: "Adviser Test" },
    }));
    expect((await join(student, id)).data.meetingUrl).toBe(first.data.consultation.meetingUrl);
    expect((await request(student)).data.consultations).toContainEqual(expect.objectContaining({ id, meetingUrl: first.data.consultation.meetingUrl }));
    expect((await join(peer, id)).status).toBe(404);
    expect((await request(peer, `/consultations/${id}/notes`)).status).toBe(404);
  });

  it("sends the same URL to multiple faculty and students, scopes calendar and dean views, and survives reopening the API", async () => {
    const guests = [student, peer, panelist, dean, coordinator];
    const recipientPath = `/consultations/recipients?researchId=${projectId}`;
    expect((await request(adviser, `${recipientPath}&q=Panelist%20Test`)).data.recipients).toEqual([
      { id: panelist.id, name: "Panelist Test", roles: ["Panelist"] },
    ]);
    expect((await request(student, `${recipientPath}&adviser=true`)).data.recipients.map(({ id }: { id: string }) => id)).toEqual([adviser.id]);
    expect((await request(outsider, recipientPath)).status).toBe(403);
    expect((await request(adviser, "/calendar", "POST", { type: "CONSULTATION" })).status).toBe(400);
    expect((await add(adviser, schedule("Cross-college", [outsider.id]))).status).toBe(403);
    const payload = schedule("Research proposal consultation", guests.map(({ id }) => id), slot(3));
    const created = await Promise.all([add(adviser, payload), add(adviser, payload)]);
    expect(created.map(({ status }) => status)).toEqual([201, 201]);
    const { id, meetingUrl } = created[0].data.consultation;
    expect(created[1].data.consultation.id).toBe(id);
    expect(googleCalendarService.createMeetConsultation).toHaveBeenCalledTimes(1);
    const attendees = vi.mocked(googleCalendarService.createMeetConsultation).mock.calls[0][1].attendees;
    expect(attendees?.map(({ email }) => email).sort()).toEqual([adviser, ...guests].map(({ email }) => email).sort());
    expect(await prisma.notification.count({ where: { entityId: id } })).toBe(6);
    for (const [person, workspace] of [[panelist, "panelist"], [dean, "dean"], [coordinator, "coordinator"]] as const) {
      expect((await request(person, `/consultations/workspace/${workspace}`)).data.consultations)
        .toContainEqual(expect.objectContaining({ id, meetingUrl }));
    }
    expect((await request(oversight, "/consultations/workspace/dean")).data.consultations.find((row: { id: string }) => row.id === id)).not.toHaveProperty("meetingUrl");
    expect((await calendar(oversight)).data.events).not.toContainEqual(expect.objectContaining({ id: `consultation:${id}` }));
    expect((await calendar(dean)).data.events).toContainEqual(expect.objectContaining({ id: `consultation:${id}`, meetingUrl }));
    expect((await join(outsider, id)).status).toBe(404);
    await stopApi();
    await prisma.$disconnect();
    await startApi();
    expect((await request(student)).data.consultations).toContainEqual(expect.objectContaining({ id, meetingUrl }));
    expect((await join(dean, id)).data.meetingUrl).toBe(meetingUrl);
  });

  it("chooses the highest-ranked invited faculty member for faculty-only meetings", async () => {
    const created = await add(adviser, schedule("Faculty planning", [panelist.id, dean.id, coordinator.id], { instant: true }));
    expect(created.status).toBe(201);
    expect(googleCalendarService.createMeetConsultation).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      coHost: { email: dean.email, displayName: "Dean Test" },
    }));
    const { id } = created.data.consultation;
    expect((await request(dean, "/consultations/workspace/dean")).data.consultations)
      .toContainEqual(expect.objectContaining({ id, canComplete: true }));
    expect((await change(adviser, id, { action: "complete" })).status).toBe(403);
    expect((await change(dean, id, { action: "complete" })).data.consultation.status).toBe("completed");
  });

  it("retains an actionable failed or pending state, then reuses the same event identity for retry", async () => {
    vi.mocked(googleCalendarService.createMeetConsultation)
      .mockRejectedValueOnce(new ConsultationCalendarError("Google Calendar is not configured."))
      .mockRejectedValueOnce(new ConsultationCalendarError("Still preparing.", true));
    const payload = schedule("Retryable consultation", [student.id], slot(4));
    const failed = await add(adviser, payload);
    expect(failed.status).toBe(502);
    expect(failed.data.consultation).toMatchObject({ status: "provisioning", conferenceState: "failed", meetingUrl: "" });
    const id = failed.data.consultation.id;
    expect((await join(student, id)).status).toBe(409);
    expect((await add(adviser, schedule("Conflicts while preparing", [student.id], slot(4)))).status).toBe(409);
    expect(googleCalendarService.createMeetConsultation).toHaveBeenCalledTimes(1);
    const pending = await add(adviser, payload);
    expect(pending.status).toBe(202);
    expect(pending.data.consultation).toMatchObject({ id, status: "provisioning", conferenceState: "pending", meetingUrl: "" });
    const ready = await approve(adviser, id);
    expect(ready.status).toBe(200);
    expect(ready.data.consultation).toMatchObject({ id, status: "scheduled", conferenceState: "google_verified" });
    expect(new Set(vi.mocked(googleCalendarService.createMeetConsultation).mock.calls.map(([eventId]) => eventId)).size).toBe(1);
  });

  it("updates the existing event and participant access, then queues a failed cancellation for retry", async () => {
    const original = slot(5);
    const result = await add(adviser, schedule("Reschedule and cancel", [student.id, panelist.id], original));
    const { id, revision, meetingUrl } = result.data.consultation;
    const before = await prisma.consultation.findUniqueOrThrow({ where: { id } });
    const edited = {
      action: "reschedule", revision, participantIds: [student.id, dean.id],
      scheduledStart: "2098-07-13T02:00:00.000Z", scheduledEnd: "2098-07-13T03:00:00.000Z",
    };
    vi.mocked(googleCalendarService.updateConsultation).mockRejectedValueOnce(new ConsultationCalendarError("Temporary failure"));
    const queued = await change(adviser, id, edited);
    expect(queued.status).toBe(202);
    expect(queued.data.consultation).toMatchObject({ id, meetingUrl, scheduledStart: original.scheduledStart, calendarUpdatePending: true });
    expect((await add(adviser, schedule("Current slot still reserved", [student.id], original))).status).toBe(409);
    expect((await add(adviser, schedule("New slot already reserved", [student.id], {
      scheduledStart: edited.scheduledStart, scheduledEnd: edited.scheduledEnd,
    }))).status).toBe(409);
    const changed = await syncConsultationUpdate(id);
    expect(changed).toMatchObject({ id, meetingUrl, scheduledStart: new Date(edited.scheduledStart), pendingCalendarUpdate: null });
    expect((await change(adviser, id, edited)).status).toBe(200);
    expect(googleCalendarService.updateConsultation).toHaveBeenCalledTimes(2);
    expect((await add(adviser, schedule("Previous slot released", [student.id], original))).status).toBe(201);
    expect(googleCalendarService.updateConsultation).toHaveBeenCalledWith(before.googleEventId, expect.objectContaining({
      scheduledStart: new Date(edited.scheduledStart), attendees: expect.arrayContaining([expect.objectContaining({ email: dean.email })]),
    }), meetingUrl);
    expect((await join(panelist, id)).status).toBe(404);
    expect((await join(dean, id)).data.meetingUrl).toBe(meetingUrl);
    expect((await calendar(student)).data.events).toContainEqual(expect.objectContaining({ id: `consultation:${id}`, startsAt: edited.scheduledStart }));
    vi.mocked(googleCalendarService.cancelConsultation).mockRejectedValueOnce(new ConsultationCalendarError("Temporary failure"));
    expect((await change(adviser, id, { action: "cancel" })).status).toBe(202);
    expect((await request(student)).data.consultations).toContainEqual(expect.objectContaining({ id, status: "cancelled", meetingUrl: "" }));
    expect((await calendar(student)).data.events).not.toContainEqual(expect.objectContaining({ id: `consultation:${id}` }));
    expect((await prisma.consultation.findUniqueOrThrow({ where: { id } })).calendarCancellationPending).toBe(true);
    await syncConsultationCancellation(id);
    expect(googleCalendarService.cancelConsultation).toHaveBeenLastCalledWith(before.googleEventId);
    expect((await prisma.consultation.findUniqueOrThrow({ where: { id } })).calendarCancellationPending).toBe(false);
    expect(await prisma.notification.count({ where: { entityId: id, recipientId: student.id, title: "Consultation cancelled" } })).toBe(1);
  });

  it("isolates concurrent instant sessions from each other and a scheduled meeting", async () => {
    const scheduled = (await add(adviser, schedule("Scheduled", [student.id], slot(6)))).data.consultation;
    const one = schedule("Student instant", [adviser.id], { instant: true });
    const two = schedule("Adviser instant", [student.id], { instant: true });
    const [studentMeeting, adviserMeeting] = await Promise.all([add(student, one), add(adviser, two)]);
    expect(studentMeeting.status).toBe(201);
    expect(adviserMeeting.status).toBe(201);
    const first = studentMeeting.data.consultation, second = adviserMeeting.data.consultation;
    expect(new Set([first.meetingUrl, second.meetingUrl, scheduled.meetingUrl]).size).toBe(3);
    expect((await add(student, one)).data.consultation.id).toBe(first.id);
    expect((await join(adviser, first.id)).data.meetingUrl).toBe(first.meetingUrl);
    expect((await join(student, second.id)).data.meetingUrl).toBe(second.meetingUrl);
    expect((await join(student, scheduled.id)).data.meetingUrl).toBe(scheduled.meetingUrl);
    expect((await request(student)).data.consultations).toContainEqual(expect.objectContaining({ id: first.id, canComplete: false, canManage: false }));
    expect((await request(adviser)).data.consultations).toContainEqual(expect.objectContaining({ id: first.id, canComplete: true }));
    expect((await change(student, first.id, { action: "complete" })).status).toBe(403);
    expect((await change(student, first.id, { action: "cancel" })).status).toBe(403);
    expect((await change(adviser, first.id, { action: "complete" })).data.consultation.status).toBe("completed");
    expect((await join(adviser, first.id)).status).toBe(409);
    expect(googleCalendarService.cancelConsultation).not.toHaveBeenCalled();
  });

  it("supports decline and rescheduled approval and labels manually supplied rooms separately", async () => {
    const rejected = await add(student, schedule("Decline", [], { adviserId: adviser.id }));
    expect((await change(adviser, rejected.data.consultation.id, { action: "decline" })).data.consultation.status).toBe("declined");
    const proposed = await add(student, schedule("Change approval time", [], { adviserId: adviser.id }));
    const range = { scheduledStart: "2098-07-13T04:00:00.000Z", scheduledEnd: "2098-07-13T05:00:00.000Z" };
    expect((await approve(adviser, proposed.data.consultation.id, range)).data.consultation.scheduledStart).toBe(range.scheduledStart);
    const manual = "https://meet.google.com/xyz-abcd-efg";
    const existing = await add(adviser, schedule("Existing room", [student.id], { ...slot(7), meetingUrl: manual }));
    expect(existing.data.consultation).toMatchObject({ meetingUrl: manual, conferenceState: "manual" });
    expect((await add(adviser, schedule("Invalid room", [student.id], { meetingUrl: "https://meet.google.com/new" }))).status).toBe(400);
  });

  it("keeps simultaneous requests from three groups separate and books one adviser slot", async () => {
    const requestSlot = (hour: number) => ({ scheduledStart: new Date(Date.UTC(2098, 6, 13, hour - 8)).toISOString(), scheduledEnd: new Date(Date.UTC(2098, 6, 13, hour - 7)).toISOString() });
    const groups = [{ researchId: projectId, researcher: student }, ...otherGroups];
    const submitted = await Promise.all(groups.map(({ researchId, researcher }) =>
      add(researcher, schedule("Same adviser time", [], { ...requestSlot(10), researchId, adviserId: adviser.id })),
    ));
    expect(submitted.map(({ status }) => status)).toEqual([201, 201, 201]);
    expect(submitted.every(({ data }) => data.consultation.status === "requested")).toBe(true);
    expect(googleCalendarService.createMeetConsultation).not.toHaveBeenCalled();

    const ids = submitted.map(({ data }) => data.consultation.id);
    const approved = await Promise.all(ids.map((id) => approve(adviser, id)));
    expect(approved.map(({ status }) => status).sort()).toEqual([200, 409, 409]);
    expect(googleCalendarService.createMeetConsultation).toHaveBeenCalledTimes(1);
    const denied = ids.filter((_, index) => approved[index].status === 409);
    expect(await prisma.consultation.count({ where: { id: { in: denied }, status: "REQUESTED" } })).toBe(2);

    const next = await approve(adviser, denied[0], requestSlot(11));
    expect(next.status).toBe(200);
    expect(next.data.consultation.scheduledStart).toBe(requestSlot(10).scheduledEnd);
    const overlap = await change(adviser, next.data.consultation.id, {
      action: "reschedule", scheduledStart: "2098-07-13T02:30:00.000Z", scheduledEnd: requestSlot(11).scheduledEnd,
    });
    expect(overlap.status).toBe(409);
    expect(googleCalendarService.updateConsultation).not.toHaveBeenCalled();

    const { researchId, researcher } = otherGroups[0];
    const direct = { ...requestSlot(10), researchId };
    expect((await add(coordinator, schedule("Already booked adviser", [researcher.id, adviser.id], direct))).status).toBe(409);
    expect((await add(coordinator, schedule("Separate appointment", [researcher.id], direct))).status).toBe(201);
  });

  it("rejects researcher requests outside the complete 8 AM to 4 PM window", async () => {
    for (const [start, end] of [["07:30", "08:30"], ["15:30", "16:30"], ["16:00", "17:00"]]) {
      const result = await add(student, schedule("Outside consultation hours", [], { adviserId: adviser.id, scheduledStart: `2098-07-14T${start}:00+08:00`, scheduledEnd: `2098-07-14T${end}:00+08:00` }));
      expect(result.status).toBe(400);
      expect(result.data.error).toContain("finish by 4:00 PM");
    }
  });

  it("queues Calendar cancellation when the assigned adviser withdraws", async () => {
    const result = await add(adviser, schedule("Adviser withdrawal", [student.id, dean.id], slot(8)));
    expect(result.status).toBe(201);
    const id = result.data.consultation.id;
    const withdrawal = await request(adviser, `/research/${projectId}/adviser-withdrawal`, "POST", {
      reason: "WORKLOAD_AVAILABILITY", note: "No longer available this term.",
    });
    expect(withdrawal.status).toBe(200);
    const saved = await prisma.consultation.findUniqueOrThrow({ where: { id } });
    expect(saved).toMatchObject({ status: "CANCELLED", calendarCancellationPending: true });
    expect((await join(student, id)).status).toBe(409);
    expect(await prisma.notification.count({
      where: { entityId: id, recipientId: dean.id, title: "Consultation cancelled after adviser withdrawal" },
    })).toBe(1);
    await syncConsultationCancellation(id);
    expect(googleCalendarService.cancelConsultation).toHaveBeenCalledWith(saved.googleEventId);
  });

  async function recordFixture(creator: Account, organizer: Account, invitees: Account[], status: "SCHEDULED" | "COMPLETED") {
    const start = new Date(Date.now() - 120 * 60_000);
    const end = new Date(+start + 28 * 60_000);
    const { id } = await prisma.consultation.create({ data: {
      researchId: otherGroups[0].researchId, createdBy: creator.id, approverId: organizer.id,
      title: "Consultation for participant confirmation",
      status, scheduledStart: start, scheduledEnd: new Date(+start + 60 * 60_000),
      participants: { create: [...new Set([creator.id, organizer.id, ...invitees.map(({ id }) => id)])].map((userId) => ({ userId })) },
    } });
    return {
      id, path: `/consultations/${id}/record`,
      draft: { action: "submit", revision: 0, actualStart: start.toISOString(), actualEnd: end.toISOString(),
        summary: "Private discussion summary", nextSteps: "Private agreed action" },
    };
  }

  async function recordPdf(user: Account, path: string, format: "proof" | "full") {
    return fetch(`${origin}${path}/pdf?format=${format}`, {
      headers: { Authorization: `Bearer ${user.token}` },
    });
  }

  it("files a record without typed times using actual Google Meet timestamps", async () => {
    const { researcher } = otherGroups[0];
    const { id, path, draft } = await recordFixture(researcher, adviser, [], "SCHEDULED");
    const { actualStart, actualEnd, ...form } = draft;
    const meetingUrl = "https://meet.google.com/abc-defg-hij";
    await prisma.consultation.update({ where: { id }, data: { meetingUrl } });
    expect((await request(adviser, path, "PATCH", { ...form, reviewerId: researcher.id })).status).toBe(409);
    vi.mocked(googleCalendarService.consultationActualTimes).mockResolvedValue({
      actualStart: new Date(actualStart), actualEnd: new Date(actualEnd),
    });
    expect((await request(adviser, path)).data.actualTimes).toEqual({ actualStart, actualEnd, source: "GOOGLE_MEET" });
    const filed = await request(adviser, path, "PATCH", { ...form, reviewerId: researcher.id });
    expect(filed.status).toBe(200);
    expect(filed.data.details).toMatchObject({ actualStart, actualEnd, actualTimeSource: "GOOGLE_MEET" });
  });

  it("confirms a corrected researcher record and limits oversight to proof", async () => {
    const { researcher } = otherGroups[0];
    const { id, path, draft } = await recordFixture(researcher, adviser, [], "SCHEDULED");
    const submit = { ...draft, reviewerId: researcher.id, targetDate: "2098-07-20" };
    expect((await request(peer, path)).status).toBe(404);
    expect((await request(outsider, path)).status).toBe(404);
    expect((await request(adviser, path, "PATCH", { ...submit, reviewerId: adviser.id })).status).toBe(400);
    expect((await request(adviser, path, "PATCH", { ...submit, actualEnd: submit.actualStart })).status).toBe(400);

    const filed = await request(adviser, path, "PATCH", submit);
    expect(filed.status).toBe(200);
    expect(filed.data.proof).toEqual({ status: "awaiting_confirmation" });
    expect(filed.data.details.revision).toBe(1);
    expect(filed.data.details).toMatchObject({ actualTimeSource: "FACULTY_ENTERED", targetDate: "2098-07-20" });
    expect(await prisma.notification.count({ where: {
      entityId: id, recipientId: researcher.id, title: "Consultation record needs confirmation",
    } })).toBe(1);
    expect(await prisma.consultation.findUnique({ where: { id }, select: { status: true } }))
      .toEqual({ status: "COMPLETED" });
    expect((await request(oversight, path)).data.details).toBeNull();
    expect((await recordPdf(researcher, path, "proof")).status).toBe(409);
    expect((await request(adviser, path, "PATCH", { action: "confirm", revision: 1 })).status).toBe(403);

    const correction = await request(researcher, path, "PATCH", {
      action: "request_correction", revision: 1, correction: "Please update the summary.",
    });
    expect(correction.data.proof).toEqual({ status: "correction_requested" });
    expect(await prisma.notification.count({ where: {
      entityId: id, recipientId: adviser.id, title: "Consultation record needs a correction",
    } })).toBe(1);
    expect((await request(adviser, path)).data.details.correction).toBe("Please update the summary.");
    expect((await request(oversight, path)).data.details).toBeNull();
    const revised = await request(adviser, path, "PATCH", { ...submit, revision: 1, summary: "Revised private summary" });
    expect(revised.data.details).toMatchObject({ revision: 2, correction: null });
    expect((await request(researcher, path, "PATCH", { action: "confirm", revision: 1 })).status).toBe(409);

    const confirmed = await request(researcher, path, "PATCH", { action: "confirm", revision: 2 });
    expect(confirmed.data.proof).toMatchObject({
      status: "confirmed", durationMinutes: 28, submittedBy: "Adviser Test",
      confirmedBy: "Second Test", reference: `CR-${id.toUpperCase()}`, actualTimeSource: "FACULTY_ENTERED",
    });
    expect((await request(researcher, path)).data.details.summary).toBe("Revised private summary");
    expect((await request(adviser, path, "PATCH", { ...submit, revision: 2 })).status).toBe(409);
    for (const viewer of [oversight, coordinator]) {
      const summary = await request(viewer, path);
      expect(summary.data.proof).toEqual(confirmed.data.proof);
      expect(summary.data.details).toBeNull();
      expect((await recordPdf(viewer, path, "full")).status).toBe(404);
      const pdf = await recordPdf(viewer, path, "proof");
      expect(pdf.status).toBe(200);
      expect(pdf.headers.get("cache-control")).toBe("private, no-store");
      expect((await PDFDocument.load(await pdf.arrayBuffer())).getTitle()).toBe("Proof of Consultation");
    }
    for (const [viewer, workspace] of [[oversight, "dean"], [coordinator, "coordinator"]] as const) {
      const result = await request(viewer, `/consultations/workspace/${workspace}?view=history&consultationId=${id}`);
      expect(result.data.consultations).toEqual([expect.objectContaining({ id, proof: confirmed.data.proof })]);
      expect(result.data.consultations[0]).not.toHaveProperty("details");
    }
    expect((await recordPdf(outsider, path, "proof")).status).toBe(404);
    const full = await recordPdf(researcher, path, "full");
    expect(full.status).toBe(200);
    expect((await PDFDocument.load(await full.arrayBuffer())).getTitle()).toBe("Consultation Record");
  });

  it("allows only the designated participant to confirm a faculty-only record", async () => {
    const { path, draft } = await recordFixture(coordinator, coordinator, [panelist, dean], "COMPLETED");
    expect((await request(dean, path)).data.reviewers).toEqual(expect.arrayContaining([
      { id: panelist.id, name: "Panelist Test" }, { id: coordinator.id, name: "Coordinator Test" },
    ]));
    expect((await request(coordinator, path, "PATCH", { ...draft, reviewerId: panelist.id })).status).toBe(403);
    expect((await request(dean, path, "PATCH", { ...draft, reviewerId: coordinator.id })).status).toBe(200);
    expect((await request(panelist, path)).data.details).toBeNull();
    expect((await request(panelist, path, "PATCH", { action: "confirm", revision: 0 })).status).toBe(403);
    expect((await request(coordinator, path, "PATCH", {
      action: "request_correction", revision: 1, correction: "Check the summary.",
    })).status).toBe(200);
    expect((await request(dean, path)).data.reviewers).toEqual([{ id: coordinator.id, name: "Coordinator Test" }]);
    expect((await request(dean, path, "PATCH", { ...draft, revision: 1, reviewerId: panelist.id })).status).toBe(400);
    expect((await request(dean, path, "PATCH", { ...draft, revision: 1, reviewerId: coordinator.id })).status).toBe(200);
    const approvals = await Promise.all([
      request(coordinator, path, "PATCH", { action: "confirm", revision: 2 }),
      request(coordinator, path, "PATCH", { action: "confirm", revision: 2 }),
    ]);
    expect(approvals.map(({ status }) => status)).toEqual([200, 200]);
    expect(approvals[0].data.proof).toEqual(approvals[1].data.proof);
    expect((await request(panelist, path)).data.details.summary).toBe(draft.summary);
    expect((await recordPdf(dean, path, "full")).status).toBe(200);
    expect((await recordPdf(oversight, path, "full")).status).toBe(404);
  });

  it("lets the assigned adviser file a record for a completed legacy consultation", async () => {
    const { researcher } = otherGroups[0];
    const { id, path, draft } = await recordFixture(researcher, adviser, [], "COMPLETED");
    await prisma.consultation.update({
      where: { id },
      data: { approverId: null, conferenceState: "LEGACY", participants: { deleteMany: { userId: adviser.id } } },
    });
    const history = await request(adviser);
    expect(history.data.consultations).toContainEqual(expect.objectContaining({ id, status: "completed" }));
    expect((await request(adviser, path)).data.reviewers).toEqual([{ id: researcher.id, name: "Second Test" }]);
    expect((await request(adviser, path, "PATCH", { ...draft, reviewerId: researcher.id })).status).toBe(200);
    expect((await request(researcher, path, "PATCH", { action: "confirm", revision: 1 })).data.proof.status).toBe("confirmed");
  });

  it("keeps a group join request visible only to its requester and links the leader to the pending request", async () => {
    const { programId, collegeId } = await prisma.researchProject.findUniqueOrThrow({ where: { id: projectId } });
    const role = await prisma.role.findUniqueOrThrow({ where: { name: "RESEARCHER" } });
    const email = `join-${marker}@integration.test`;
    const user = await prisma.user.create({ data: {
      email, firstName: "Join", lastName: "Test", universityId: `join-${marker}`,
      programId, collegeId, status: "ACTIVE", roles: { create: { roleId: role.id } },
    } });
    fixture.userIds.push(user.id);
    const requester = { id: user.id, email, token: generateToken(user.id) };
    const code = randomUUID().replace(/-/g, "").toUpperCase();
    await prisma.researchProject.update({ where: { id: projectId }, data: {
      inviteCode: code, inviteCodeEnabled: true, accessMode: "PUBLIC_APPROVAL",
    } });
    const joinPath = `/research/join/${code}`;
    const [submitted, retried] = await Promise.all([
      request(requester, joinPath, "POST"),
      request(requester, joinPath, "POST"),
    ]);
    expect([submitted.status, retried.status]).toEqual([202, 202]);
    expect(retried.data.request.id).toBe(submitted.data.request.id);
    expect((await request(requester, `${joinPath}/preview`)).data.project.requestStatus).toBe("PENDING");
    expect((await request(peer, `${joinPath}/preview`)).data.project).toMatchObject({ requestStatus: null, alreadyJoined: true });
    const alerts = await prisma.notification.findMany({ where: {
      recipientId: student.id, entityId: projectId, title: "New research group join request",
    } });
    expect(alerts.map(({ actionUrl }) => actionUrl)).toEqual([
      `/student/dashboard?tab=group&section=my-group&projectId=${projectId}#join-request-${submitted.data.request.id}`,
    ]);
  });
});
