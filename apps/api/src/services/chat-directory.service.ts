import type { Prisma } from "../lib/prisma.js";
import type { AuthenticatedUser } from "../middleware/auth.js";

export const chatFacultyRoles = [
  "ADVISER",
  "RESEARCH_COORDINATOR",
  "PANELIST",
  "DEAN",
] as const;
export const chatPersonSelect = {
  id: true,
  email: true,
  universityId: true,
  firstName: true,
  middleName: true,
  lastName: true,
  college: { select: { id: true, name: true } },
  program: { select: { id: true, name: true, code: true } },
  roles: { select: { role: { select: { name: true } } } },
} as const;

export function chatError(message: string, statusCode = 403): never {
  throw Object.assign(new Error(message), { statusCode });
}

export function studentChatWhere(
  user: AuthenticatedUser,
  requestedProgramId?: string,
): Prisma.UserWhereInput {
  if (
    !user.roles.some((role) =>
      (chatFacultyRoles as readonly string[]).includes(role),
    ) ||
    !user.collegeId
  )
    return { id: { in: [] } };
  const dean = user.roles.includes("DEAN");
  if (
    !dean &&
    (!user.programId ||
      (requestedProgramId && requestedProgramId !== user.programId))
  )
    return { id: { in: [] } };
  return {
    id: { not: user.id },
    status: "ACTIVE",
    collegeId: user.collegeId,
    ...((dean ? requestedProgramId : user.programId)
      ? { programId: dean ? requestedProgramId : user.programId }
      : {}),
    college: { isActive: true },
    program: { isActive: true, collegeId: user.collegeId },
    roles: { some: { role: { name: "RESEARCHER" } } },
  };
}

export function facultyChatWhere(
  user: AuthenticatedUser,
  role?: (typeof chatFacultyRoles)[number],
): Prisma.UserWhereInput {
  if (!user.collegeId) return { id: { in: [] } };
  return {
    id: { not: user.id },
    status: "ACTIVE",
    collegeMemberships: {
      some: {
        collegeId: user.collegeId,
        college: { isActive: true },
        roleNames: { hasSome: role ? [role] : [...chatFacultyRoles] },
      },
    },
  };
}

export async function chatDirectoryContext(
  db: Prisma.TransactionClient,
  user: AuthenticatedUser,
  requestedProgramId?: string,
) {
  if (
    !user.roles.some((role) =>
      (chatFacultyRoles as readonly string[]).includes(role),
    )
  )
    chatError("Faculty messaging access is required.");
  if (!user.collegeId)
    chatError(
      "Ask your administrator to assign your college before starting a chat.",
    );
  if (
    requestedProgramId &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      requestedProgramId,
    )
  )
    chatError("Choose a valid program.", 400);
  const college = await db.college.findFirst({
    where: { id: user.collegeId!, isActive: true },
    select: { id: true, name: true },
  });
  if (!college) chatError("Your selected college is unavailable.");
  const dean = user.roles.includes("DEAN");
  if (!dean && requestedProgramId && requestedProgramId !== user.programId)
    chatError("Choose students within your assigned program.");
  const programId = dean ? requestedProgramId : user.programId;
  const program = programId
    ? await db.program.findFirst({
        where: { id: programId, collegeId: college.id, isActive: true },
        select: { id: true, name: true, code: true },
      })
    : null;
  if (programId && !program)
    chatError("This program is unavailable or outside your selected college.");
  return {
    college,
    program,
    isDean: dean,
    canMessageStudents: dean || Boolean(program),
    notice:
      !dean && !program
        ? "Ask your administrator to assign your program to message its students. Your college colleagues are still available."
        : null,
  };
}

export function chatRecipientWhere(
  user: AuthenticatedUser,
  category: string,
  programId?: string,
): Prisma.UserWhereInput {
  if (category === "students" || category === "assigned_students")
    return studentChatWhere(user, programId);
  const role = (
    {
      advisers: "ADVISER",
      professors: "RESEARCH_COORDINATOR",
      panelists: "PANELIST",
    } as const
  )[category as "advisers" | "professors" | "panelists"];
  if (category !== "eligible") return facultyChatWhere(user, role);
  return { OR: [studentChatWhere(user, programId), facultyChatWhere(user)] };
}

export function chatSearchWhere(search: string): Prisma.UserWhereInput {
  return search
    ? {
        OR: [
          "firstName",
          "middleName",
          "lastName",
          "email",
          "universityId",
        ].map((field) => ({
          [field]: { contains: search, mode: "insensitive" },
        })),
      }
    : {};
}

export function privateChatKey(
  collegeId: string,
  first: string,
  second: string,
) {
  return `${collegeId}:${[first, second].sort().join(":")}`;
}
