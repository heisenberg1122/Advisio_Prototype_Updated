import type { Prisma } from "../lib/prisma.js";
import { isCollegeRole } from "../lib/college-authorization.js";

type FacultyRole = "ADVISER" | "PANELIST" | "RESEARCH_COORDINATOR" | "DEAN";
type Assignment = {
  id: string;
  collegeId: string | null;
  roles: { role: { name: string } }[];
  collegeMemberships: { collegeId: string; roleNames: string[] }[];
};

/** Move only the home college's approved faculty roles. Other college grants stay intact. */
export async function syncFacultyCollegeAssignment(
  tx: Prisma.TransactionClient,
  target: Assignment,
  collegeId: string | null,
  administratorId: string,
): Promise<boolean> {
  const facultyRoles = target.roles.map(({ role }) => role.name).filter(isCollegeRole);
  if (!facultyRoles.length) return false;

  let source = target.collegeMemberships.find((membership) => membership.collegeId === target.collegeId);
  if (!source && target.collegeId) {
    // Earlier transfers changed users.college_id without moving its membership.
    // Use the recorded transfer, rather than guessing from unrelated college grants.
    const previous = await tx.auditLog.findFirst({
      where: {
        entityType: "USER_COLLEGE_ASSIGNMENT",
        entityId: target.id,
        newValues: { path: ["collegeId"], equals: target.collegeId },
        oldValues: { path: ["collegeId"], not: target.collegeId },
      },
      orderBy: { createdAt: "desc" },
      select: { oldValues: true },
    });
    const old = previous?.oldValues;
    const previousCollegeId = old && typeof old === "object" && !Array.isArray(old) ? old.collegeId : null;
    source = target.collegeMemberships.find((membership) => membership.collegeId === previousCollegeId);
  }

  const destination = target.collegeMemberships.find((membership) => membership.collegeId === collegeId);
  // Legacy faculty without membership records may retain approved account roles.
  // Never copy a role that is granted exclusively in another college.
  const rolesToMove = source ? source.roleNames.filter(isCollegeRole) : facultyRoles.filter(
    (role) => !target.collegeMemberships.some((membership) => membership.roleNames.includes(role)),
  );
  if (collegeId && !destination && !rolesToMove.length) {
    throw Object.assign(new Error("The faculty home college has no verified role assignment. Review the account's college access before transferring it."), { statusCode: 409 });
  }

  let changed = false;
  if (collegeId && rolesToMove.length) {
    const roleNames = [...new Set([...(destination?.roleNames || []).filter(isCollegeRole), ...rolesToMove])] as FacultyRole[];
    if (!destination || roleNames.some((role) => !destination.roleNames.includes(role))) {
      await tx.collegeMembership.upsert({
        where: { userId_collegeId: { userId: target.id, collegeId } },
        create: { userId: target.id, collegeId, roleNames, grantedById: administratorId },
        update: { roleNames },
      });
      changed = true;
    }
  }
  if (source && source.collegeId !== collegeId) {
    await tx.collegeMembership.deleteMany({ where: { userId: target.id, collegeId: source.collegeId } });
    changed = true;
  }
  return changed;
}
