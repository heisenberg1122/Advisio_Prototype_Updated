import {
  academicDetailsSchema,
  workflowAcademicDefaultsSchema,
  type AcademicDetails,
} from "@research-management/validations";
import type { Prisma } from "../lib/prisma.js";

export function readAcademicDetails(value: unknown): AcademicDetails | null {
  const parsed = academicDetailsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

// Workflow settings own the course and term. The student's saved profile owns
// their year and section; a class default must never replace those values.
export async function resolveEnrollmentAcademics(
  tx: Prisma.TransactionClient,
  userId: string,
  value: unknown,
): Promise<AcademicDetails | null> {
  const shared = workflowAcademicDefaultsSchema.safeParse(value);
  if (!shared.success) return null;
  const [selfReport, profile] = await Promise.all([
    tx.academicSelfReport.findUnique({ where: { userId } }),
    tx.researcherProfile.findUnique({ where: { userId } }),
  ]);
  return readAcademicDetails({
    ...shared.data,
    yearLevel:
      selfReport?.yearLevel ||
      profile?.yearLevel ||
      profile?.academicStage ||
      shared.data.yearLevel,
    section: selfReport ? selfReport.section : shared.data.section,
  });
}

export function academicDetailsAreEffective(
  details: AcademicDetails,
  now = new Date(),
): boolean {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  return !details.effectiveFrom || details.effectiveFrom <= today;
}

// User-level serialization is required: different workflows can approve the same
// researcher concurrently, while only one approved enrollment can be current.
export async function lockAcademicProfile(
  tx: Prisma.TransactionClient,
  userId: string,
) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`academic-profile:${userId}`}))`;
}

export async function verifyEnrollmentAcademics(
  tx: Prisma.TransactionClient,
  enrollment: { id: string; userId: string; academicDetails?: unknown },
  details: AcademicDetails,
  verifiedBy: string,
  makeCurrent: boolean,
) {
  await lockAcademicProfile(tx, enrollment.userId);
  const priorCurrent = await tx.workflowEnrollment.findFirst({
    where: {
      userId: enrollment.userId,
      status: "ACTIVE",
      isCurrentAcademic: true,
    },
  });
  const effective = academicDetailsAreEffective(details);
  if (makeCurrent && !effective)
    throw Object.assign(
      new Error(
        "This semester has not started. Save it without making it current.",
      ),
      { statusCode: 400 },
    );
  const current =
    effective &&
    (makeCurrent || !priorCurrent || priorCurrent.id === enrollment.id);
  if (current)
    await tx.workflowEnrollment.updateMany({
      where: {
        userId: enrollment.userId,
        isCurrentAcademic: true,
        id: { not: enrollment.id },
      },
      data: { isCurrentAcademic: false },
    });
  const updated = await tx.workflowEnrollment.update({
    where: { id: enrollment.id },
    data: {
      academicDetails: details,
      academicVerifiedAt: new Date(),
      academicVerifiedBy: verifiedBy,
      isCurrentAcademic: current,
      correctionRequest: null,
    },
  });
  await tx.auditLog.create({
    data: {
      userId: verifiedBy,
      action: "UPDATE",
      entityType: "WorkflowEnrollment",
      entityId: enrollment.id,
      oldValues: { academicDetails: enrollment.academicDetails ?? null },
      newValues: {
        academicDetails: details,
        isCurrentAcademic: current,
        action: "VERIFY_ACADEMICS",
      },
    },
  });
  return updated;
}
