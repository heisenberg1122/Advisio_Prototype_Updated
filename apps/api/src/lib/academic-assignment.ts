import { FACULTY_COLLEGE_ROLES, isCollegeRole } from "./college-authorization.js";

type FacultyRole = (typeof FACULTY_COLLEGE_ROLES)[number];
type CollegeAccess = { collegeId: string; roleNames: readonly string[] };

/** Move an existing, college-approved grant; never infer grants from global roles. */
export function planFacultyCollegeTransfer(input: {
  currentCollegeId: string | null;
  nextCollegeId: string | null;
  memberships: readonly CollegeAccess[];
  previousCollegeId?: string | null;
  transferExistingFacultyAccess?: boolean;
}) {
  const memberships = input.memberships.filter((membership) =>
    membership.roleNames.some(isCollegeRole),
  );
  if (!memberships.length) return null;
  const current = memberships.find((membership) => membership.collegeId === input.currentCollegeId);
  const destination = memberships.find((membership) => membership.collegeId === input.nextCollegeId);
  // Changing the default to another approved workspace preserves both grants.
  if (!input.nextCollegeId || (destination && !input.transferExistingFacultyAccess)) return null;
  // Repair older home-only changes when the faculty grant has one unambiguous source.
  const recordedSource = memberships.find((membership) => membership.collegeId === input.previousCollegeId);
  const source = current || recordedSource || (memberships.length === 1 ? memberships[0] : null);
  if (source?.collegeId === input.nextCollegeId) return null;
  if (!source && !destination) {
    throw Object.assign(new Error(
      "The faculty college assignment is ambiguous. Keep an assigned college and resolve the existing college access before transferring this account.",
    ), { statusCode: 409 });
  }
  if (!source) return null;
  return {
    fromCollegeId: source.collegeId,
    toCollegeId: input.nextCollegeId,
    transferredRoles: source.roleNames.filter((role): role is FacultyRole => isCollegeRole(role)),
    destinationRoles: [...new Set([...source.roleNames, ...(destination?.roleNames || [])])]
      .filter((role): role is FacultyRole => isCollegeRole(role)),
  };
}
