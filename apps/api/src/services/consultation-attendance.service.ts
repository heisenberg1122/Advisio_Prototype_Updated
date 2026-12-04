import { createHash, randomBytes } from "node:crypto";
import QRCode from "qrcode";
import { z } from "zod";
import { prisma, type InstitutionalRole, type Prisma } from "../lib/prisma.js";
import type { AuthenticatedUser } from "../middleware/auth.js";
import { assertParticipant, consultationError, notifyConsultation, withConsultationLock } from "./consultation-lifecycle.service.js";
import { consultationInclude } from "./consultation.service.js";

type Consultation = Prisma.ConsultationGetPayload<{ include: typeof consultationInclude }>;
const verifierRoles: InstitutionalRole[] = ["ADVISER", "RESEARCH_COORDINATOR", "DEAN"];
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
const nameOf = (user: { firstName: string; lastName: string }) => `${user.firstName} ${user.lastName}`.trim();
const qrLifetime = 120_000;
const day = 86_400_000;

function findAttendanceVerifier(db: Prisma.TransactionClient, id: string, collegeId: string) {
  return db.user.findFirst({
    where: { id, status: "ACTIVE", collegeMemberships: { some: {
      collegeId, college: { isActive: true }, roleNames: { hasSome: verifierRoles },
    } } },
    select: { id: true },
  });
}

export async function assertAttendanceVerifier(db: Prisma.TransactionClient, id: string, collegeId: string) {
  const verifier = await findAttendanceVerifier(db, id, collegeId);
  if (!verifier) throw consultationError(403, "Choose an active adviser, research professor, or dean from this college.");
}

async function attendanceRoster(db: Prisma.TransactionClient, row: Consultation) {
  const students = await db.user.findMany({
    where: {
      id: { in: row.participants.map(({ userId }) => userId) },
      collegeId: row.research.collegeId,
      roles: { some: { role: { name: "RESEARCHER" } } },
    },
    select: { id: true, status: true },
  });
  const studentIds = new Set(students.map(({ id }) => id));
  const activeIds = new Set(students.filter(({ status }) => status === "ACTIVE").map(({ id }) => id));
  return row.participants.filter(({ userId, verificationMethod, attendanceStatus }) => userId !== row.verifierId &&
    (row.status === "COMPLETED" ? Boolean(verificationMethod || attendanceStatus === "NO_SHOW") : studentIds.has(userId)))
    .map((person) => ({
      ...person,
      active: activeIds.has(person.userId),
    }));
}

function assertInPerson(row: Consultation, user: AuthenticatedUser) {
  assertParticipant(row, user);
  if (row.mode !== "FACE_TO_FACE") throw consultationError(404, "Face-to-face attendance is unavailable.");
}

function effectiveStatus(row: Consultation, now: Date) {
  return row.status === "SCHEDULED" && row.scheduledEnd <= now ? "AWAITING_CONFIRMATION" : row.status;
}

export async function getAttendance(id: string, user: AuthenticatedUser) {
  const row = await prisma.consultation.findUnique({ where: { id }, include: consultationInclude });
  if (!row) throw consultationError(404, "Consultation not found.");
  assertInPerson(row, user);
  const now = new Date();
  const status = effectiveStatus(row, now);
  const isVerifier = !user.researcherPanel && row.verifierId === user.id &&
    Boolean(await findAttendanceVerifier(prisma, user.id, row.research.collegeId));
  const roster = await attendanceRoster(prisma, row);
  const own = roster.find(({ userId }) => userId === user.id);
  const verifier = row.participants.find(({ userId }) => userId === row.verifierId);
  const hasPhoto = row.confirmedAt && await prisma.consultationEvidence.findUnique({
    where: { consultationId: id }, select: { consultationId: true },
  });
  return {
    title: row.title, location: row.location, directions: row.directions,
    scheduledStart: row.scheduledStart, scheduledEnd: row.scheduledEnd, status,
    canOpen: isVerifier && status === "SCHEDULED" && row.scheduledStart <= now,
    canVerify: isVerifier && status === "AWAITING_CONFIRMATION",
    canShowQr: Boolean(own?.active && !own.verifiedAt && status === "AWAITING_CONFIRMATION"),
    ownAttendance: own?.verifiedAt ? "Present" : own?.attendanceStatus === "NO_SHOW" ? "Absent" : null,
    verifier: verifier ? nameOf(verifier.user) : null,
    confirmedAt: row.confirmedAt, outcomeReason: row.outcomeReason, hasPhoto: Boolean(hasPhoto),
    attended: roster.filter(({ verifiedAt }) => verifiedAt).length,
    invited: roster.length,
    roster: isVerifier ? roster.map((person) => ({
      userId: person.userId, name: nameOf(person.user), method: person.verificationMethod,
      present: Boolean(person.verifiedAt), absent: person.attendanceStatus === "NO_SHOW",
    })) : [],
  };
}

export async function issueAttendanceQr(id: string, user: AuthenticatedUser) {
  const token = randomBytes(24).toString("base64url");
  const issued = await withConsultationLock(id, async (tx, row) => {
    assertInPerson(row, user);
    const now = new Date();
    if (effectiveStatus(row, now) !== "AWAITING_CONFIRMATION") {
      throw consultationError(409, "QR codes are available when the meeting ends.");
    }
    const student = (await attendanceRoster(tx, row)).find(({ userId, active }) => userId === user.id && active);
    if (!student) throw consultationError(403, "Only an invited student can show an attendance QR.");
    if (student.verifiedAt) throw consultationError(409, "Your attendance is already verified.");
    const expiresAt = new Date(+now + qrLifetime);
    await tx.consultationParticipant.update({ where: { id: student.id }, data: { qrDigest: digest(token), qrExpiresAt: expiresAt } });
    return expiresAt;
  });
  return { image: await QRCode.toDataURL(`advisio-attendance:${token}`, { width: 280, margin: 3 }), expiresAt: issued };
}

const attendanceAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("open") }),
  z.object({ action: z.literal("scan"), code: z.string().regex(/^advisio-attendance:[A-Za-z0-9_-]{32}$/) }),
  z.object({ action: z.literal("preview_scan"), code: z.string().regex(/^advisio-attendance:[A-Za-z0-9_-]{32}$/) }),
  z.object({ action: z.literal("manual"), studentId: z.string().uuid(), reason: z.string().trim().min(1).max(500) }),
  z.object({ action: z.literal("complete") }),
  z.object({ action: z.literal("did_not_take_place"), reason: z.string().trim().min(1).max(500) }),
]);

function photoMime(data: Buffer) {
  if (data.length >= 12 && data.subarray(0, 3).equals(Buffer.from([255, 216, 255])) &&
      data.subarray(-2).equals(Buffer.from([255, 217]))) return "image/jpeg";
  if (data.length >= 33 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
      data.subarray(12, 16).toString() === "IHDR") return "image/png";
  throw consultationError(400, "Choose a JPEG or PNG photo.");
}

export async function recordAttendance(id: string, user: AuthenticatedUser, body: unknown, photo?: Buffer) {
  const parsed = attendanceAction.safeParse(body);
  if (!parsed.success || (photo && parsed.data.action !== "complete")) throw consultationError(400, "Choose a valid attendance action and fill in the required details.");
  const input = parsed.data;
  const mimeType = photo ? photoMime(photo) : null;
  return withConsultationLock(id, async (tx, row) => {
    assertInPerson(row, user);
    if (user.researcherPanel || row.verifierId !== user.id) throw consultationError(403, "Only the designated faculty verifier can record attendance.");
    await assertAttendanceVerifier(tx, user.id, row.research.collegeId);
    const now = new Date();
    const status = effectiveStatus(row, now);
    if ((input.action === "complete" && status === "COMPLETED") ||
        (input.action === "did_not_take_place" && status === "DID_NOT_TAKE_PLACE")) return { message: "Outcome already recorded." };
    if (input.action === "open") {
      if (row.status === "AWAITING_CONFIRMATION") return { message: "Attendance verification is open." };
      if (row.status !== "SCHEDULED" || row.scheduledStart > now) throw consultationError(409, "Attendance cannot open before the consultation starts.");
      const updated = await tx.consultation.update({
        where: { id }, data: { status: "AWAITING_CONFIRMATION", revision: { increment: 1 } }, include: consultationInclude,
      });
      await notifyConsultation(tx, updated, row.participants.map(({ userId }) => userId).filter((id) => id !== user.id), "Show your consultation attendance QR", undefined, true);
      return { message: "Attendance verification is open." };
    }
    if (status !== "AWAITING_CONFIRMATION") throw consultationError(409, "Attendance verification is closed.");
    const roster = await attendanceRoster(tx, row);
    if (input.action === "scan" || input.action === "preview_scan" || input.action === "manual") {
      const student = input.action === "manual"
        ? roster.find(({ userId }) => userId === input.studentId)
        : roster.find(({ qrDigest }) => qrDigest === digest(input.code.slice("advisio-attendance:".length)));
      if (!student?.active) throw consultationError(400, "This QR or student is unavailable for this consultation.");
      const name = nameOf(student.user);
      if (student.verifiedAt) return { message: `${name} is already verified.` };
      if (input.action !== "manual" && (!student.qrExpiresAt || student.qrExpiresAt <= now)) {
        throw consultationError(409, "This QR expired. Ask the student to show a new code.");
      }
      if (input.action === "preview_scan") return { scannedName: name };
      await tx.consultationParticipant.update({
        where: { id: student.id }, data: {
          attendanceStatus: "JOINED", verifiedAt: now, verifiedById: user.id,
          verificationMethod: input.action === "scan" ? "QR" : "MANUAL",
          verificationReason: input.action === "manual" ? input.reason : null,
        },
      });
      return { message: `${name} was marked present.` };
    }
    const completed = input.action === "complete";
    const present = roster.filter(({ verifiedAt }) => verifiedAt);
    if (completed && !present.length) throw consultationError(409, "Verify at least one student before completing the consultation.");
    if (!completed && present.length) throw consultationError(409, "Attendance has already been verified. Review the attendance before recording an outcome.");
    if (completed) await tx.consultationParticipant.updateMany({
      where: { id: { in: roster.filter(({ verifiedAt }) => !verifiedAt).map(({ id }) => id) } },
      data: { attendanceStatus: "NO_SHOW" },
    });
    await tx.consultationParticipant.updateMany({ where: { consultationId: id }, data: { qrDigest: null, qrExpiresAt: null } });
    if (photo && mimeType) await tx.consultationEvidence.create({ data: { consultationId: id, mimeType, data: Uint8Array.from(photo) } });
    const changed = await tx.consultation.update({
      where: { id }, include: consultationInclude, data: {
        status: completed ? "COMPLETED" : "DID_NOT_TAKE_PLACE", confirmedAt: now,
        outcomeReason: input.action === "did_not_take_place" ? input.reason : null, revision: { increment: 1 },
      },
    });
    await notifyConsultation(tx, changed, row.participants.map(({ userId }) => userId),
      completed ? "Face-to-face consultation completed" : "Face-to-face consultation did not take place", undefined, true);
    return { message: completed ? "Consultation completed and signed off." : "Consultation outcome saved." };
  });
}

export async function getAttendancePhoto(id: string, user: AuthenticatedUser) {
  const row = await prisma.consultation.findUnique({ where: { id }, include: consultationInclude });
  if (!row) throw consultationError(404, "Consultation not found.");
  assertInPerson(row, user);
  const photo = row.status === "COMPLETED" && await prisma.consultationEvidence.findUnique({ where: { consultationId: id } });
  if (!photo) throw consultationError(404, "Consultation photo not found.");
  return photo;
}

export async function processAttendanceDeadlines(now = new Date()) {
  const lastDay = new Date(+now - day);
  const rows = await prisma.consultation.findMany({
    where: { mode: "FACE_TO_FACE", OR: [
      { status: "SCHEDULED", scheduledEnd: { lte: now } },
      { status: "AWAITING_CONFIRMATION", scheduledEnd: { lte: lastDay }, reminderSentAt: null },
    ] },
    orderBy: { scheduledEnd: "asc" }, take: 50, select: { id: true },
  });
  for (const { id } of rows) await withConsultationLock(id, async (tx, row) => {
    if (row.mode !== "FACE_TO_FACE" || !row.verifierId || row.scheduledEnd > now) return;
    const opens = row.status === "SCHEDULED";
    const reminds = row.status === "AWAITING_CONFIRMATION" && row.scheduledEnd <= lastDay && !row.reminderSentAt;
    if (!opens && !reminds) return;
    const changed = await tx.consultation.update({
      where: { id }, include: consultationInclude,
      data: opens ? { status: "AWAITING_CONFIRMATION", revision: { increment: 1 } } : { reminderSentAt: now },
    });
    await notifyConsultation(tx, changed, [row.verifierId],
      opens ? "Face-to-face consultation needs confirmation" : "Reminder: confirm face-to-face consultation", undefined, true);
  });
}
