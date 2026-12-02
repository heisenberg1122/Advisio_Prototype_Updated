import { changeAccountStatus } from "../services/account-status.service.js";
import { previewUserDeletion } from "../services/user-deletion.service.js";
import { Router, Request, Response, NextFunction } from "express";
import { prisma, InstitutionalRole, AuditAction } from "../lib/prisma.js";
import { Permissions } from "@research-management/auth";
import { requireAuth } from "../middleware/auth";
import { requirePermission } from "../middleware/rbac";
import { ACTIVE_ADVISEE_STATUSES, capacitySummary, countActiveAdviseeGroups } from "../lib/adviser-capacity.js";
import { getCollegeScope } from "../lib/college-scope.js";
import { requestPasswordRecovery } from "../services/password-recovery.service.js";
import { recoveryRateLimit } from "../middleware/recovery-rate-limit.js";
import { collegeUserWhere, isCollegeRole } from "../lib/college-authorization.js";
import { planFacultyCollegeTransfer } from "../lib/academic-assignment.js";

const router = Router();
const CAPACITY_MANAGER_ROLES = new Set(["DEAN", "SYSTEM_ADMIN"]);

function requireCapacityManager(req: Request, res: Response, next: NextFunction) {
  if (!req.user || (!req.user.permissions.includes(Permissions.USER_MANAGE) && !req.user.roles.some((role) => CAPACITY_MANAGER_ROLES.has(role)))) {
    return void res.status(403).json({ error: "Dean or system administrator access is required" });
  }
  next();
}

// GET /api/users
router.get(
  "/",
  requireAuth,
  async (req: Request, res: Response) => {
    try {
      const { role, collegeId, programId, status } = req.query;
      const canManageUsers = req.user?.permissions.includes(Permissions.USER_MANAGE);
      const isSafeAdviserDirectory = String(role || "").toUpperCase() === "ADVISER" && String(status || "").toUpperCase() === "ACTIVE";
      if (!canManageUsers && !isSafeAdviserDirectory) {
        res.status(403).json({ error: "Forbidden: user directory access is restricted" });
        return;
      }

      const scope = req.user ? getCollegeScope(req.user) : { kind: "unassigned" as const, collegeId: null };
      if (scope.kind === "unassigned") {
        res.status(403).json({ error: "Your account has not been assigned to a college or school. Contact the System Administrator." });
        return;
      }

      const users = await prisma.user.findMany({
        where: {
          ...(scope.kind === "college"
            ? collegeUserWhere(scope.collegeId, role ? String(role) : undefined)
            : collegeId
              ? collegeUserWhere(String(collegeId), role ? String(role) : undefined)
              : {}),
          ...(status && { status: String(status) as any }),
          ...(programId && (role && isCollegeRole(String(role)) && (scope.collegeId || collegeId)
            ? { AND: [{ OR: [{ programId: String(programId) }, { collegeId: { not: String(scope.collegeId || collegeId) } }, { programId: null }] }] }
            : { programId: String(programId) })),
          ...(role && {
            roles: {
              some: {
                role: {
                  name: String(role) as InstitutionalRole,
                },
              },
            },
          }),
        },
        select: {
          id: true,
          universityId: true,
          email: true,
          firstName: true,
          middleName: true,
          lastName: true,
          status: true,
          maxAdviseeGroups: true,
          isAcceptingAdvisees: true,
          college: true,
          collegeId: true,
          collegeMemberships: { where: scope.kind === "college" ? { collegeId: scope.collegeId } : {}, include: { college: true, program: true } },
          program: true,
          roles: {
            include: {
              role: true,
            },
          },
          facultyProfile: {
            select: {
              academicTitle: true,
              facultyDesignation: true,
              department: true,
              expertiseKeywords: true,
            },
          },
          createdAt: true,
          lastLoginAt: true,
          _count: {
            select: {
              memberships: {
                where: {
                  projectRole: "ADVISER",
                  leftAt: null,
                  research: { status: { in: ACTIVE_ADVISEE_STATUSES } },
                },
              },
            },
          },
        },
        orderBy: { createdAt: "desc" },
      });

      res.json({
        users: users.map(({ _count, ...user }) => ({
          ...user,
          ...(scope.kind === "college" ? { roles: user.roles.filter(({ role }) => isCollegeRole(role.name) ? user.collegeMemberships.some((membership) => membership.roleNames.includes(role.name)) : role.name === "RESEARCHER" && user.collegeId === scope.collegeId) } : {}),
          ...capacitySummary(user, _count.memberships),
        })),
      });
    } catch (error: any) {
      res.status(500).json({ error: error.message || "Failed to fetch users" });
    }
  }
);

// GET /api/users/me/adviser-capacity
router.get("/me/adviser-capacity", requireAuth, async (req: Request, res: Response) => {
  try {
    if (!req.user) return void res.status(401).json({ error: "Unauthorized" });
    if (!req.user.roles.includes("ADVISER")) return void res.status(403).json({ error: "Adviser access is required" });
    const adviser = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: { maxAdviseeGroups: true, isAcceptingAdvisees: true, adviserCapacityNote: true, adviserCapacitySetAt: true },
    });
    if (!adviser) return void res.status(404).json({ error: "Adviser not found" });
    const activeGroups = await countActiveAdviseeGroups(prisma, req.user.id);
    res.json({ capacity: { ...capacitySummary(adviser, activeGroups), note: adviser.adviserCapacityNote, updatedAt: adviser.adviserCapacitySetAt } });
  } catch (error: any) {
    res.status(500).json({ error: error.message || "Failed to load adviser capacity" });
  }
});

// PATCH /api/users/:id/adviser-capacity — dean/system administration only.
router.patch("/:id/adviser-capacity", requireAuth, requireCapacityManager, async (req: Request, res: Response) => {
  try {
    if (!req.user) return void res.status(401).json({ error: "Unauthorized" });
    const maxAdviseeGroups = Number(req.body.maxAdviseeGroups);
    const isAcceptingAdvisees = req.body.isAcceptingAdvisees;
    const note = String(req.body.note || "").trim();
    if (!Number.isInteger(maxAdviseeGroups) || maxAdviseeGroups < 0 || maxAdviseeGroups > 50) {
      return void res.status(400).json({ error: "Maximum advisee groups must be a whole number from 0 to 50" });
    }
    if (typeof isAcceptingAdvisees !== "boolean") {
      return void res.status(400).json({ error: "Accepting requests must be true or false" });
    }
    if (note.length < 10) return void res.status(400).json({ error: "Add a reason of at least 10 characters" });

    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.user.findUnique({
        where: { id: req.params.id as string },
        include: { roles: { include: { role: true } } },
      });
      if (!existing?.roles.some((item) => item.role.name === "ADVISER")) throw new Error("ADVISER_NOT_FOUND");
      if (!req.user!.roles.includes("SYSTEM_ADMIN") && existing.collegeId !== req.user!.collegeId) throw new Error("ADVISER_NOT_FOUND");
      const activeGroups = await countActiveAdviseeGroups(tx, existing.id);
      const adviser = await tx.user.update({
        where: { id: existing.id },
        data: { maxAdviseeGroups, isAcceptingAdvisees, adviserCapacityNote: note, adviserCapacitySetBy: req.user!.id, adviserCapacitySetAt: new Date() },
        select: { id: true, firstName: true, lastName: true, email: true, maxAdviseeGroups: true, isAcceptingAdvisees: true, adviserCapacitySetAt: true },
      });
      await tx.auditLog.create({
        data: {
          userId: req.user!.id,
          action: AuditAction.UPDATE,
          entityType: "ADVISER_CAPACITY",
          entityId: existing.id,
          oldValues: { maxAdviseeGroups: existing.maxAdviseeGroups, isAcceptingAdvisees: existing.isAcceptingAdvisees },
          newValues: { maxAdviseeGroups, isAcceptingAdvisees, note },
          ipAddress: req.ip,
          userAgent: req.get("user-agent") || null,
        },
      });
      await tx.notification.create({
        data: {
          audience: "adviser", recipientId: existing.id,
          type: "WORKFLOW_CHANGED",
          title: "Adviser capacity updated",
          message: `Your advising capacity is now ${activeGroups}/${maxAdviseeGroups} active groups. ${isAcceptingAdvisees ? "New requests are enabled." : "New requests are paused."}`,
          entityType: "ADVISER_CAPACITY",
          entityId: existing.id,
        },
      });
      return { ...adviser, ...capacitySummary(adviser, activeGroups) };
    });
    res.json({ adviser: result });
  } catch (error: any) {
    if (error.message === "ADVISER_NOT_FOUND") return void res.status(404).json({ error: "Adviser not found" });
    res.status(500).json({ error: error.message || "Failed to update adviser capacity" });
  }
});

// GET /api/users/meta/roles
router.get("/meta/roles", requireAuth, requirePermission(Permissions.ROLE_MANAGE), async (_req: Request, res: Response) => {
  try {
    const roles = await prisma.role.findMany({
      select: { id: true, name: true, description: true, isSystem: true },
      orderBy: { name: "asc" },
    });
    res.json({ roles });
  } catch (error: any) {
    res.status(500).json({ error: error.message || "Failed to fetch roles" });
  }
});

// Registration details, password recovery, and archiving require system administrators.
const requireSystemAdmin = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  if (!req.user?.roles.includes("SYSTEM_ADMIN")) {
    res.status(403).json({ error: "System administrator access is required" });
    return;
  }
  next();
};

router.get("/:id/details", requireAuth, requireSystemAdmin, async (req, res) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: String(req.params.id) },
      select: {
        id: true, universityId: true, email: true, firstName: true, middleName: true,
        lastName: true, status: true, college: true, program: true,
        roles: { include: { role: true } },
        researcherProfile: { include: { academicYear: true } }, facultyProfile: true,
        googleSubject: true, googleOnboardingStage: true, passwordHash: true,
        createdAt: true, updatedAt: true, lastLoginAt: true,
        maxAdviseeGroups: true, isAcceptingAdvisees: true,
      },
    });
    if (!user) return void res.status(404).json({ error: "User not found" });
    const { passwordHash, googleSubject, ...details } = user;
    res.setHeader("Cache-Control", "no-store");
    res.json({ user: { ...details, authentication: {
      googleConnected: Boolean(googleSubject), hasPassword: Boolean(passwordHash),
      passwordStorage: passwordHash ? "Hashed (bcrypt)" : "Managed by Google",
    } } });
  } catch {
    res.status(500).json({ error: "Failed to load user details" });
  }
});

router.post("/:id/reset-password", requireAuth, requireSystemAdmin, recoveryRateLimit, async (req, res) => {
  try {
    if (req.body.confirmed !== true) return void res.status(400).json({ error: "Confirm the password reset before continuing." });
    const user = await prisma.user.findUnique({ where: { id: String(req.params.id) }, select: { email: true } });
    if (!user) return void res.status(404).json({ error: "User not found" });
    res.json({ message: await requestPasswordRecovery(user.email, req.user!.id) });
  } catch (error: any) {
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : "Could not request password reset." });
  }
});

// GET /api/users/:id
router.get("/:id", requireAuth, requirePermission(Permissions.USER_MANAGE), async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;

    const user = await prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        universityId: true,
        email: true,
        firstName: true,
        middleName: true,
        lastName: true,
        status: true,
        college: true,
        program: true,
        roles: {
          include: {
            role: true,
          },
        },
      },
    });

    if (!user) {
      res.status(404).json({ error: "User not found" });
      return;
    }

    res.json({ user });
  } catch (error: any) {
    res.status(500).json({ error: error.message || "Failed to fetch user" });
  }
});

// PATCH /api/users/:id/status
router.patch("/:id/status", requireAuth, requirePermission(Permissions.USER_MANAGE), async (req, res) => {
  try {
    const status = String(req.body.status || "").toUpperCase();
    if (!["ACTIVE", "INACTIVE", "SUSPENDED", "PENDING"].includes(status)) return void res.status(400).json({ error: "Invalid status value" });
    const user = await changeAccountStatus({ actor: req.user!, userId: String(req.params.id), status: status as any,
      verificationConfirmed: req.body.verificationConfirmed, verificationNote: req.body.verificationNote,
      ipAddress: req.ip, userAgent: req.get("user-agent") });
    res.json({ message: `User status updated to ${user.status}`, user });
  } catch (error: any) { res.status(error.statusCode || (error.code === "P2034" ? 409 : 500)).json({ error: error.message || "Failed to update user status" }); }
});

router.post("/:id/approve", requireAuth, requirePermission(Permissions.USER_MANAGE), async (req, res) => {
  try {
    const user = await changeAccountStatus({ actor: req.user!, userId: String(req.params.id), status: "ACTIVE",
      verificationConfirmed: req.body.verificationConfirmed, verificationNote: req.body.verificationNote,
      ipAddress: req.ip, userAgent: req.get("user-agent") });
    res.json({ message: "User account verified and approved successfully", user });
  } catch (error: any) { res.status(error.statusCode || (error.code === "P2034" ? 409 : 500)).json({ error: error.message || "Failed to approve user account" }); }
});

// PUT /api/users/:id/roles — verified, multi-role assignment
router.put(
  "/:id/roles",
  requireAuth,
  requireSystemAdmin,
  requirePermission(Permissions.ROLE_MANAGE),
  async (req: Request, res: Response) => {
    try {
      const id = req.params.id as string;
      const roleNames: InstitutionalRole[] = Array.from(
        new Set<InstitutionalRole>(
          Array.isArray(req.body.roleNames)
            ? req.body.roleNames.map((role: unknown) => String(role).toUpperCase() as InstitutionalRole)
            : []
        )
      );
      const verificationNote = String(req.body.verificationNote || "").trim();
      const validRoles = Object.values(InstitutionalRole);

      if (req.body.verificationConfirmed !== true || verificationNote.length < 10) {
        res.status(400).json({ error: "Role eligibility must be verified, with a verification note of at least 10 characters" });
        return;
      }
      if (roleNames.some((role) => !validRoles.includes(role as InstitutionalRole))) {
        res.status(400).json({ error: "At least one valid institutional role is required" });
        return;
      }
      if (!Array.isArray(req.body.roleNames)) return void res.status(400).json({ error: "Provide the roles to assign in this college." });
      const result = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(72401801)`;
        const identity = await tx.user.findUnique({ where: { id }, select: { email: true } });
        if (!identity) throw new Error("User not found");
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${identity.email.toLowerCase()}))`;
        const target = await tx.user.findUniqueOrThrow({ where: { id }, include: { roles: { include: { role: true } } } });
        const oldRoleNames = target.roles.map((item) => item.role.name);
        const collegeId = req.body.collegeId || target.collegeId;
        if (collegeId && !/^[0-9a-f-]{36}$/i.test(collegeId)) throw new Error("A valid college is required");
        const membership = collegeId ? await tx.collegeMembership.findUnique({ where: { userId_collegeId: { userId: id, collegeId } } }) : null;
        const facultyRoles = roleNames.filter(isCollegeRole);
        if (facultyRoles.length && !collegeId) throw new Error("Select an active college for faculty roles.");
        if (facultyRoles.length && !await tx.college.findFirst({ where: { id: collegeId!, isActive: true }, select: { id: true } })) {
          throw new Error("Select an active college for faculty roles.");
        }
        const programProvided = req.body.programId !== undefined;
        const programId = programProvided ? req.body.programId : membership?.programId || (collegeId === target.collegeId ? target.programId : null);
        if (programId !== null && programId !== undefined && (typeof programId !== "string" || !programId || !collegeId)) {
          throw Object.assign(new Error("Select an active program in this college."), { statusCode: 400 });
        }
        if (programId && !await tx.program.findFirst({ where: { id: programId, collegeId: collegeId!, isActive: true }, select: { id: true } })) {
          throw Object.assign(new Error("Select an active program in this college."), { statusCode: 400 });
        }
        if (collegeId) {
          if (facultyRoles.length) await tx.collegeMembership.upsert({
            where: { userId_collegeId: { userId: id, collegeId } },
            create: { userId: id, collegeId, roleNames: facultyRoles, programId: programId || null, grantedById: req.user!.id },
            update: { roleNames: facultyRoles, programId: programId || null, grantedById: req.user!.id },
          });
          else await tx.collegeMembership.deleteMany({ where: { userId: id, collegeId } });
        }
        const memberships = await tx.collegeMembership.findMany({ where: { userId: id } });
        const globalRoles = collegeId === target.collegeId ? roleNames.filter((role) => !isCollegeRole(role)) : oldRoleNames.filter((role) => !isCollegeRole(role));
        const finalRoles = [...new Set([...globalRoles, ...memberships.flatMap((item) => item.roleNames)])];
        if (!finalRoles.length) throw new Error("Keep at least one role, or archive the account to remove all access.");

        if (oldRoleNames.includes(InstitutionalRole.SYSTEM_ADMIN) && !finalRoles.includes(InstitutionalRole.SYSTEM_ADMIN)) {
          const systemAdminCount = await tx.user.count({
            where: { status: "ACTIVE", roles: { some: { role: { name: InstitutionalRole.SYSTEM_ADMIN } } } },
          });
          if (systemAdminCount <= 1) throw new Error("The last active System Administrator cannot lose that role");
        }

        const roles = await tx.role.findMany({ where: { name: { in: finalRoles as InstitutionalRole[] } } });
        await tx.userRole.deleteMany({ where: { userId: id } });
        await tx.userRole.createMany({
          data: roles.map((role) => ({ userId: id, roleId: role.id, grantedBy: req.user!.id })),
        });
        await tx.user.update({ where: { id }, data: {
          sessionVersion: { increment: 1 },
          ...(programProvided && collegeId === target.collegeId ? { programId: programId || null } : {}),
        } });
        await tx.auditLog.create({
          data: {
            userId: req.user!.id,
            action: AuditAction.ROLE_CHANGE,
            entityType: "USER",
            entityId: id,
            oldValues: { roles: oldRoleNames, collegeMembership: membership ? { collegeId: membership.collegeId, programId: membership.programId, roleNames: membership.roleNames } : null },
            newValues: { roles: finalRoles, collegeId, programId: programId || null, collegeRoles: facultyRoles, verificationNote },
            ipAddress: req.ip,
            userAgent: req.get("user-agent") || null,
          },
        });
        return tx.user.findUnique({
          where: { id },
          select: { id: true, universityId: true, roles: { include: { role: true } }, collegeMemberships: { include: { college: true, program: true } } },
        });
      });

      res.json({ message: "Verified roles updated successfully", user: result });
    } catch (error: any) {
      const message = error.message || "Failed to update roles";
      res.status(error.statusCode || (message.includes("last active") ? 409 : message === "User not found" ? 404 : message.includes("college") || message.includes("at least one") ? 400 : 500)).json({ error: message });
    }
  }
);

// PATCH /api/users/:id/college — transfer academic assignment and its existing faculty access.
router.patch(
  "/:id/college",
  requireAuth,
  requirePermission(Permissions.ROLE_MANAGE),
  async (req: Request, res: Response) => {
    try {
      if (!req.user || getCollegeScope(req.user).kind !== "institution") {
        res.status(403).json({ error: "Institution-wide administrator access is required to change academic assignments." });
        return;
      }

      const id = req.params.id as string;
      const collegeId = req.body.collegeId ? String(req.body.collegeId) : null;
      const { programId } = req.body;
      const reason = String(req.body.reason || "").trim();
      if (reason.length < 10) {
        res.status(400).json({ error: "Provide a transfer reason of at least 10 characters." });
        return;
      }
      if (collegeId) {
        const college = await prisma.college.findFirst({ where: { id: collegeId, isActive: true }, select: { id: true } });
        if (!college) {
          res.status(400).json({ error: "Select a valid active college or school." });
          return;
        }
      }
      if (programId !== undefined && programId !== null && (typeof programId !== "string" || !programId || !collegeId)) {
        return void res.status(400).json({ error: "Select an active program in the assigned college or school." });
      }
      if (programId && collegeId) {
        const program = await prisma.program.findFirst({
          where: { id: programId, collegeId, isActive: true },
          select: { id: true },
        });
        if (!program) {
          return void res.status(400).json({ error: "Select an active program in the assigned college or school." });
        }
      }

      const result = await prisma.$transaction(async (tx) => {
        // Serialize with role edits and invitation acceptance for this account.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(72401801)`;
        const identity = await tx.user.findUnique({ where: { id }, select: { email: true } });
        if (!identity) throw Object.assign(new Error("User not found."), { statusCode: 404 });
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${identity.email.toLowerCase()}))`;
        const target = await tx.user.findUnique({
          where: { id },
          select: {
            id: true,
            universityId: true,
            collegeId: true,
            programId: true,
            roles: { select: { role: { select: { name: true } } } },
            memberships: { where: { leftAt: null }, select: { research: { select: { collegeId: true, title: true } } } },
            collegeMemberships: { select: { collegeId: true, programId: true, roleNames: true } },
          },
        });
        if (!target) {
          throw Object.assign(new Error("User not found."), { statusCode: 404 });
        }
        let previousCollegeId: string | null = null;
        if (target.collegeId && !target.collegeMemberships.some((membership) => membership.collegeId === target.collegeId)) {
          const previous = await tx.auditLog.findFirst({
            where: {
              entityType: "USER_COLLEGE_ASSIGNMENT", entityId: id,
              newValues: { path: ["collegeId"], equals: target.collegeId },
              oldValues: { path: ["collegeId"], not: target.collegeId },
            },
            orderBy: { createdAt: "desc" }, select: { oldValues: true },
          });
          const old = previous?.oldValues;
          if (old && typeof old === "object" && !Array.isArray(old) && typeof old.collegeId === "string") previousCollegeId = old.collegeId;
        }
        const transfer = planFacultyCollegeTransfer({
          currentCollegeId: target.collegeId,
          nextCollegeId: collegeId,
          memberships: target.collegeMemberships,
          previousCollegeId,
          transferExistingFacultyAccess: req.body.transferFacultyAccess === true,
        });
        const conflictingProjects = target.collegeId === collegeId && !transfer
          ? []
          : target.memberships.filter((membership) => membership.research.collegeId !== collegeId);
        if (conflictingProjects.length) {
          throw Object.assign(new Error("This user still has active research assignments in another college. Resolve those assignments before transferring the account."), {
            statusCode: 409, conflicts: conflictingProjects.map((membership) => membership.research.title),
          });
        }
        const destination = target.collegeMemberships.find((membership) => membership.collegeId === collegeId);
        const nextProgramId = programId === undefined
          ? target.collegeId === collegeId ? target.programId : destination?.programId || null
          : programId;
        const hasFacultyAccess = target.collegeMemberships.some((membership) => membership.roleNames.some(isCollegeRole)) || target.roles?.some(({ role }) => isCollegeRole(role.name));
        const reauthenticationRequired = Boolean(transfer) || Boolean(hasFacultyAccess && (target.collegeId !== collegeId || target.programId !== nextProgramId));
        if (transfer) {
          await tx.collegeMembership.upsert({
            where: { userId_collegeId: { userId: id, collegeId: transfer.toCollegeId } },
            create: { userId: id, collegeId: transfer.toCollegeId, roleNames: transfer.destinationRoles, programId: nextProgramId, grantedById: req.user!.id },
            update: { roleNames: transfer.destinationRoles, programId: nextProgramId, grantedById: req.user!.id },
          });
          await tx.collegeMembership.deleteMany({ where: { userId: id, collegeId: transfer.fromCollegeId } });
        } else if (collegeId) {
          await tx.collegeMembership.updateMany({ where: { userId: id, collegeId }, data: { programId: nextProgramId } });
        }
        const user = await tx.user.update({
          where: { id },
          data: { collegeId, programId: nextProgramId, ...(reauthenticationRequired ? { sessionVersion: { increment: 1 } } : {}) },
          select: {
            id: true,
            universityId: true,
            college: { select: { id: true, code: true, name: true } },
            program: { select: { id: true, code: true, name: true } },
          },
        });
        await tx.auditLog.create({
          data: {
            userId: req.user!.id,
            action: AuditAction.UPDATE,
            entityType: "USER_COLLEGE_ASSIGNMENT",
            entityId: id,
            oldValues: { collegeId: target.collegeId, programId: target.programId, ...(transfer ? { facultyCollegeMemberships: target.collegeMemberships } : {}) },
            newValues: { collegeId, programId: nextProgramId, reason, ...(transfer ? { facultyTransfer: transfer } : {}) },
            ipAddress: req.ip,
            userAgent: req.get("user-agent") || null,
          },
        });
        return { user, requiresSignIn: reauthenticationRequired, reauthenticationRequired, facultyAccessTransferred: Boolean(transfer) };
      });

      res.json({ message: "Academic assignment saved.", ...result });
    } catch (error: any) {
      res.status(error.statusCode || 500).json({ error: error.message || "Failed to update academic assignment", ...(error.conflicts ? { conflicts: error.conflicts } : {}) });
    }
  },
);

router.get(
  "/:id/deletion-preview",
  requireAuth,
  requirePermission(Permissions.USER_MANAGE),
  requirePermission(Permissions.ROLE_MANAGE),
  async (req: Request, res: Response) => {
    try {
      res.json({
        preview: await previewUserDeletion(req.user!, String(req.params.id)),
      });
    } catch (error: any) {
      res
        .status(error.statusCode || 500)
        .json({
          error: error.statusCode
            ? error.message
            : "Failed to prepare the account deletion preview.",
        });
    }
  },
);

// Older clients must not be able to permanently delete account data.
router.delete(
  "/:id",
  requireAuth,
  requirePermission(Permissions.USER_MANAGE),
  requirePermission(Permissions.ROLE_MANAGE),
  requireSystemAdmin,
  (_req, res) => {
    res
      .status(410)
      .json({
        error:
          "Permanent user deletion is no longer available. Archive the account to preserve its records and files.",
      });
  },
);

router.post(
  "/:id/archive",
  requireAuth,
  requirePermission(Permissions.USER_MANAGE),
  requirePermission(Permissions.ROLE_MANAGE),
  requireSystemAdmin,
  async (req, res) => {
    try {
      const user = await changeAccountStatus({
        actor: req.user!,
        userId: String(req.params.id),
        status: "INACTIVE",
        ...(req.body.pendingOnly === true ? { expectedStatus: "PENDING" } : {}),
        verificationNote: req.body.reason,
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });
      res.json({
        message: "User archived. All records and files are preserved.",
        user,
      });
    } catch (error: any) {
      res
        .status(error.statusCode || (error.code === "P2034" ? 409 : 500))
        .json({
          error: error.statusCode ? error.message : "Could not archive user.",
        });
    }
  },
);

export default router;
