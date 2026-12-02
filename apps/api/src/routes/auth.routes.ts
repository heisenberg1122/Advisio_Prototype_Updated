import {
  forgotPasswordSchema,
  resetPasswordSchema,
} from "@research-management/validations";
import {
  requestPasswordRecovery,
  resetPassword,
} from "../services/password-recovery.service.js";
import {
  loginRateLimit,
  recoveryRateLimit,
} from "../middleware/recovery-rate-limit.js";
import { Router, Request, Response } from "express";
import { recordAudit } from "../services/audit.service.js";
import bcrypt from "bcryptjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import {
  prisma,
  type AppearancePreference,
  type ColorThemePreference,
  type HeadingFontPreference,
} from "../lib/prisma.js";
import { researchInterestsForProgram } from "@research-management/database";
import {
  effectiveColorThemePreference,
  parseColorThemePreference,
  parseHeadingFontPreference,
} from "../lib/appearance-preference.js";
import {
  loginSchema,
  registerSchema,
  researcherOnboardingSchema,
} from "@research-management/validations";
import { validateBody } from "../middleware/validate";
import {
  generateToken,
  requireAuth,
  requireProfileAuth,
  type AuthenticatedProfile,
} from "../middleware/auth";
import { resolveCollegeAuthorization } from "../lib/college-authorization.js";
import { z } from "zod";
import {
  googleOnboardingSessionSchema,
  googleOnboardingIdentitySchema,
  googleFacultyOnboardingSchema,
  issueGoogleOnboardingSession,
  getGoogleOnboardingSession,
  saveGoogleOnboardingIdentity,
  submitGoogleFacultyOnboarding,
} from "../services/google-onboarding.service.js";

const router = Router();
const googleSignInClient = new OAuth2Client();

router.post(
  "/forgot-password",
  recoveryRateLimit,
  validateBody(forgotPasswordSchema),
  async (req, res) => {
    try {
      res.json({ message: await requestPasswordRecovery(req.body.email) });
    } catch (error: any) {
      res.status(error.statusCode || 503).json({
        error: error.statusCode
          ? error.message
          : "Password recovery is temporarily unavailable.",
      });
    }
  },
);

router.post(
  "/reset-password",
  recoveryRateLimit,
  validateBody(resetPasswordSchema),
  async (req, res) => {
    try {
      await resetPassword(req.body.token, req.body.newPassword);
      res.json({
        message:
          "Your password has been reset. Sign in with your new password.",
      });
    } catch (error: any) {
      res.status(error.statusCode || 503).json({
        error: error.statusCode
          ? error.message
          : "Password recovery is temporarily unavailable.",
      });
    }
  },
);

// POST /api/auth/register
router.post(
  "/register",
  validateBody(registerSchema),
  async (req: Request, res: Response) => {
    try {
      const {
        universityId,
        email,
        firstName,
        middleName,
        lastName,
        password,
        collegeId,
        programId,
        role,
      } = req.body;

      const normalizedEmail = email.toLowerCase().trim();
      if (role && role !== "RESEARCHER") return void res.status(403).json({ error: "Faculty access requires an institutional invitation." });
      const isResearcher = true;

      const existingUser = await prisma.user.findFirst({
        where: {
          OR: [{ email: normalizedEmail }, { universityId }],
        },
      });

      if (existingUser) {
        const isEmailMatch =
          existingUser.email.toLowerCase() === normalizedEmail;
        const matchLabel = isEmailMatch
          ? `email address (${normalizedEmail})`
          : `University ID (${universityId})`;
        res.status(409).json({
          error: `An account with this ${matchLabel} already exists. If this is your account, please sign in or contact the system administrator.`,
        });
        return;
      }

      let resolvedCollegeId: string | null = null;
      let resolvedProgramId: string | null = null;

      if (isResearcher) {
        if (!programId) {
          res.status(400).json({ error: "Select an active academic program." });
          return;
        }

        const selectedProgram = await prisma.program.findFirst({
          where: {
            id: programId,
            isActive: true,
            college: { isActive: true },
          },
          select: { id: true, collegeId: true },
        });

        if (
          !selectedProgram ||
          (collegeId && collegeId !== selectedProgram.collegeId)
        ) {
          res.status(400).json({
            error: "The selected program is not available for that college.",
          });
          return;
        }

        resolvedProgramId = selectedProgram.id;
        resolvedCollegeId = selectedProgram.collegeId;
      }

      const passwordHash = await bcrypt.hash(password, 10);

      const initialStatus = "PENDING";
      const onboardingToken = isResearcher
        ? randomBytes(32).toString("hex")
        : null;
      const onboardingTokenHash = onboardingToken
        ? createHash("sha256").update(onboardingToken).digest("hex")
        : null;

      const roleName = "RESEARCHER";
      const targetRole = await prisma.role.findUnique({
        where: { name: roleName },
      });
      if (!targetRole)
        return void res
          .status(503)
          .json({ error: "Registration is temporarily unavailable." });
      const user = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          universityId,
          email: normalizedEmail,
          firstName,
          middleName,
          lastName,
          passwordHash,
          collegeId: resolvedCollegeId,
          programId: resolvedProgramId,
          status: initialStatus,
          onboardingTokenHash,
          onboardingTokenExpiresAt: onboardingToken
            ? new Date(Date.now() + 24 * 60 * 60 * 1000)
            : null,
          roles: { create: { roleId: targetRole.id } },
        },
      });

      await recordAudit(tx, { userId: created.id, action: "CREATE", entityType: "USER_ACCOUNT", entityId: created.id, eventType: "ACCOUNT_REGISTERED", newValues: { status: initialStatus, requestedRole: roleName } });
      return created;
      });

      if (initialStatus === "PENDING") {
        res.status(201).json({
          message:
            "Account created successfully. Your account is pending verification and approval. You will be able to log in once approved.",
          status: "PENDING",
          user: {
            id: user.id,
            universityId: user.universityId,
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
            collegeId: user.collegeId,
            programId: user.programId,
            status: "PENDING",
          },
          onboardingToken,
        });
        return;
      }
    } catch {
      res
        .status(500)
        .json({ error: "Registration is temporarily unavailable." });
    }
  },
);

// POST /api/auth/researcher-onboarding
// Completes a pending researcher's academic profile using the short-lived token
// issued during registration. This does not activate the account.
router.post(
  "/researcher-onboarding",
  validateBody(researcherOnboardingSchema),
  async (req: Request, res: Response) => {
    try {
      const {
        onboardingToken,
        collegeId,
        programId,
        academicYearId,
        ...profile
      } = req.body;
      const tokenHash = createHash("sha256")
        .update(onboardingToken)
        .digest("hex");

      const user = await prisma.user.findFirst({
        where: {
          onboardingTokenHash: tokenHash,
          onboardingTokenExpiresAt: { gt: new Date() },
          status: "PENDING",
          roles: { some: { role: { name: "RESEARCHER" } } },
          OR: [
            { googleOnboardingStage: null },
            { googleOnboardingStage: "RESEARCHER" },
          ],
        },
      });

      if (!user) {
        res.status(401).json({
          error:
            "This onboarding link is invalid or has expired. Sign in with Google again to resume Google registration, or contact the administrator.",
        });
        return;
      }

      if (
        (user.programId && user.programId !== programId) ||
        (user.collegeId && user.collegeId !== collegeId)
      ) {
        res.status(400).json({
          error:
            "Your verified registration program cannot be changed during onboarding.",
        });
        return;
      }

      const resolvedProgramId = user.programId || programId;
      const resolvedCollegeId = user.collegeId || collegeId;
      const [program, academicYear] = await Promise.all([
        prisma.program.findFirst({
          where: {
            id: resolvedProgramId,
            collegeId: resolvedCollegeId,
            isActive: true,
            college: { isActive: true },
          },
        }),
        prisma.academicYear.findFirst({
          where: { id: academicYearId, isActive: true },
        }),
      ]);

      if (!program) {
        res.status(400).json({
          error:
            "The selected program does not belong to the selected college.",
        });
        return;
      }
      if (!academicYear) {
        res
          .status(400)
          .json({ error: "The selected academic year is unavailable." });
        return;
      }

      const allowedInterests = new Set(
        researchInterestsForProgram(program.code),
      );
      if (
        profile.interests.some(
          (interest: string) => !allowedInterests.has(interest),
        )
      ) {
        res.status(400).json({
          error:
            "Choose research interests available for your verified program.",
        });
        return;
      }

      await prisma.$transaction(async (tx) => {
        const claimed = await tx.user.updateMany({
          where: {
            id: user.id,
            status: "PENDING",
            onboardingTokenHash: tokenHash,
            onboardingTokenExpiresAt: { gt: new Date() },
          },
          data: {
            collegeId: resolvedCollegeId,
            programId: resolvedProgramId,
            onboardingTokenHash: null,
            onboardingTokenExpiresAt: null,
            ...(user.googleOnboardingStage
              ? { googleOnboardingStage: "COMPLETE" }
              : {}),
          },
        });
        if (!claimed.count)
          throw Object.assign(
            new Error(
              "Your onboarding session changed. Sign in again to continue.",
            ),
            { statusCode: 409 },
          );
        await tx.researcherProfile.upsert({
          where: { userId: user.id },
          create: {
            userId: user.id,
            academicYearId,
            ...profile,
            status: "SUBMITTED",
            submittedAt: new Date(),
          },
          update: {
            academicYearId,
            ...profile,
            status: "SUBMITTED",
            submittedAt: new Date(),
          },
        });
      });

      res.json({
        message: "Researcher profile submitted for verification.",
        status: "SUBMITTED",
      });
    } catch (error: any) {
      res
        .status(error.statusCode || 500)
        .json({
          error: error.statusCode
            ? error.message
            : "Researcher onboarding is temporarily unavailable.",
        });
    }
  },
);

// POST /api/auth/login
router.post(
  "/login",
  loginRateLimit,
  validateBody(loginSchema),
  async (req: Request, res: Response) => {
    try {
      const { email, password } = req.body;
      const normalizedEmail = (email || "").toLowerCase().trim();

      let user = null;
      try {
        user = await prisma.user.findUnique({
          where: { email: normalizedEmail },
          include: {
            college: true,
            collegeMemberships: { include: { college: true } },
            roles: {
              include: {
                role: true,
              },
            },
          },
        });
      } catch {
        res.status(503).json({
          error: "The account service is temporarily unavailable.",
        });
        return;
      }

      if (!user || !user.passwordHash) {
        res.status(401).json({
          error:
            "Invalid email or password. Please verify your credentials or register.",
        });
        return;
      }

      const isValidPassword = await bcrypt.compare(password, user.passwordHash);
      if (!isValidPassword) {
        res.status(401).json({ error: "Invalid email or password" });
        return;
      }

      if (user.status === "PENDING") {
        res.status(403).json({
          error:
            "Your account is pending verification and approval. Please contact the system administrator if you need assistance.",
          status: "PENDING",
        });
        return;
      }

      if (user.status === "SUSPENDED") {
        res.status(403).json({
          error:
            "Your account has been suspended. Please contact the system administrator.",
          status: "SUSPENDED",
        });
        return;
      }

      if (user.status !== "ACTIVE") {
        res.status(403).json({
          error:
            "Your account is not active. Please contact the system administrator.",
          status: user.status,
        });
        return;
      }

      await prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: user.id },
          data: { lastLoginAt: new Date() },
        });
        await recordAudit(tx, { userId: user.id, actorRoles: user.roles.map((r) => r.role.name), action: "LOGIN", entityType: "Authentication", entityId: user.id, eventType: "LOGIN_SUCCEEDED", newValues: { method: "PASSWORD" } });
      });

      const token = generateToken(user.id, user.sessionVersion);

      res.json({
        message: "Login successful",
        token,
        user: {
          id: user.id,
          universityId: user.universityId,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          roles: resolveCollegeAuthorization(user).roles,
        },
      });
    } catch {
      res
        .status(500)
        .json({ error: "The account service is temporarily unavailable." });
    }
  },
);

// POST /api/auth/google
// Verifies a Google Identity Services ID token and issues an Advisio session.
router.post("/google", loginRateLimit, async (req: Request, res: Response) => {
  try {
    const clientId = process.env.GOOGLE_SIGN_IN_CLIENT_ID?.trim();
    const idToken =
      typeof req.body?.credential === "string" ? req.body.credential : "";
    if (!clientId) {
      return void res
        .status(503)
        .json({ error: "Google sign-in is not configured." });
    }
    if (!idToken) {
      return void res
        .status(400)
        .json({ error: "A Google sign-in credential is required." });
    }

    const ticket = await googleSignInClient
      .verifyIdToken({ idToken, audience: clientId })
      .catch(() => null);
    if (!ticket) {
      return void res.status(401).json({
        error: "Google sign-in could not be verified. Please try again.",
      });
    }
    const identity = ticket.getPayload();
    if (!identity?.sub || !identity.email || identity.email_verified !== true) {
      return void res
        .status(401)
        .json({ error: "Google did not provide a verified email address." });
    }

    const email = identity.email.trim().toLowerCase();
    const includeRoles = { college: true, collegeMemberships: { include: { college: true } }, roles: { include: { role: true } } } as const;
    let user = await prisma.user.findUnique({
      where: { googleSubject: identity.sub },
      include: includeRoles,
    });

    if (!user) {
      user = await prisma.user.findUnique({
        where: { email },
        include: includeRoles,
      });
      if (user) {
        if (user.googleSubject && user.googleSubject !== identity.sub) {
          return void res.status(409).json({
            error:
              "This Advisio account is already linked to a different Google account.",
          });
        }
        user = await prisma.user.update({
          where: { id: user.id },
          data: { googleSubject: identity.sub },
          include: includeRoles,
        });
      }
    }

    if (!user) {
      user = await prisma.user.create({
        data: {
          universityId: `GOOGLE-${randomUUID().replace(/-/g, "")}`,
          email,
          googleSubject: identity.sub,
          firstName: (
            identity.given_name?.trim() ||
            identity.name?.trim().split(/\s+/)[0] ||
            "Google"
          ).slice(0, 100),
          lastName: (
            identity.family_name?.trim() ||
            identity.name?.trim().split(/\s+/).slice(1).join(" ") ||
            "User"
          ).slice(0, 100),
          status: "PENDING",
          googleOnboardingStage: "IDENTITY",
        },
        include: includeRoles,
      });
    }

    // Move older, unfinished Google test accounts into the registration flow.
    if (
      user.status === "ACTIVE" &&
      !user.googleOnboardingStage &&
      user.universityId.startsWith("TEST-") &&
      user.roles.length === 1 &&
      user.roles[0].role.name === "RESEARCHER"
    ) {
      const moved = await prisma.user.updateMany({
        where: {
          id: user.id,
          status: "ACTIVE",
          googleOnboardingStage: null,
          universityId: user.universityId,
        },
        data: {
          status: "PENDING",
          googleOnboardingStage: "IDENTITY",
          sessionVersion: { increment: 1 },
        },
      });
      if (!moved.count)
        return void res
          .status(409)
          .json({
            error: "Your account status changed. Please sign in again.",
          });
      user = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        include: includeRoles,
      });
    }
    const unfinishedGoogleRegistration = [
      "IDENTITY",
      "RESEARCHER",
      "FACULTY",
    ].includes(user.googleOnboardingStage || "");
    const unfinishedRegisteredResearcher =
      !user.googleOnboardingStage &&
      !!user.onboardingTokenHash &&
      user.roles.some(({ role }) => role.name === "RESEARCHER");
    if (
      user.status === "PENDING" &&
      (unfinishedGoogleRegistration || unfinishedRegisteredResearcher)
    ) {
      return void res.json({
        message: "Continue your Advisio registration.",
        ...(await issueGoogleOnboardingSession(
          user.id,
          user.googleOnboardingStage || "RESEARCHER",
          user.googleOnboardingStage,
        )),
      });
    }
    if (user.status !== "ACTIVE") {
      const message =
        user.status === "PENDING"
          ? "Your Advisio account is pending approval. Please contact an administrator."
          : user.status === "SUSPENDED"
            ? "Your Advisio account is suspended. Please contact an administrator."
            : "Your Advisio account is not active. Please contact an administrator.";
      return void res.status(403).json({ error: message, status: user.status });
    }
    await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });
    await recordAudit(tx, { userId: user.id, actorRoles: user.roles.map((r) => r.role.name), action: "LOGIN", entityType: "Authentication", entityId: user.id, eventType: "LOGIN_SUCCEEDED", newValues: { method: "GOOGLE" } });
    });

    const token = generateToken(user.id, user.sessionVersion);
    return void res.json({
      message: "Google sign-in successful",
      token,
      needsAcademicSetup: false,
      user: {
        id: user.id,
        universityId: user.universityId,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        roles: resolveCollegeAuthorization(user).roles,
      },
    });
  } catch (error: any) {
    if (error.statusCode)
      return void res.status(error.statusCode).json({ error: error.message });
    if (error?.code === "P2002") {
      return void res.status(409).json({
        error: "An account already exists for this Google identity or email.",
      });
    }
    console.error("Google sign-in failed.");
    return void res.status(500).json({
      error: "Google sign-in is temporarily unavailable. Please try again.",
    });
  }
});

router.post("/logout", requireAuth, async (req, res) => {
  try {
    await recordAudit(prisma, { userId: req.user!.id, actorRoles: req.user!.roles, action: "LOGOUT", entityType: "Session", entityId: req.user!.id, eventType: "LOGOUT_REQUESTED", newValues: { reason: "USER_LOGOUT", revokesOtherSessions: false } });
    res.clearCookie("token").status(204).send();
  } catch { res.status(503).json({ error: "Sign-out could not be recorded. Try again." }); }
});

// Onboarding tokens can only access these registration endpoints, never dashboards.
router.post(
  "/google/onboarding-session",
  loginRateLimit,
  validateBody(googleOnboardingSessionSchema),
  async (req, res) => {
    try {
      res.json(await getGoogleOnboardingSession(req.body.onboardingToken));
    } catch (error: any) {
      res
        .status(error.statusCode || 500)
        .json({
          error: error.statusCode
            ? error.message
            : "Could not restore Google onboarding. Please try again.",
        });
    }
  },
);
router.post(
  "/google/onboarding-identity",
  loginRateLimit,
  validateBody(googleOnboardingIdentitySchema),
  async (req, res) => {
    try {
      res.json(await saveGoogleOnboardingIdentity(req.body));
    } catch (error: any) {
      res
        .status(
          error.statusCode ||
            (error.code === "P2002" || error.code === "P2034" ? 409 : 500),
        )
        .json({
          error: error.statusCode
            ? error.message
            : error.code === "P2002"
              ? "That institutional ID is already registered. Contact the administrator."
              : error.code === "P2034"
                ? "Your registration changed. Please try again."
                : "Could not save your registration details.",
        });
    }
  },
);
router.post(
  "/google/faculty-onboarding",
  loginRateLimit,
  validateBody(googleFacultyOnboardingSchema),
  async (req, res) => {
    try {
      res.status(403).json({ error: "Faculty registration is invitation-only. Contact your college Dean or System Administrator." });
    } catch (error: any) {
      res
        .status(error.statusCode || (error.code === "P2034" ? 409 : 500))
        .json({
          error: error.statusCode
            ? error.message
            : "Could not submit your faculty profile. Please try again.",
        });
    }
  },
);

// PATCH /api/auth/google/academic-profile
// Lets newly created Google researchers choose their academic affiliation before entering the dashboard.
router.patch(
  "/google/academic-profile",
  requireAuth,
  async (req: Request, res: Response) => {
    try {
      if (!req.user)
        return void res.status(401).json({ error: "Authentication required" });
      const collegeId =
        typeof req.body?.collegeId === "string" ? req.body.collegeId : "";
      const programId =
        typeof req.body?.programId === "string" ? req.body.programId : "";
      if (!collegeId || !programId) {
        return void res
          .status(400)
          .json({ error: "Choose a department and course." });
      }

      const account = await prisma.user.findUnique({
        where: { id: req.user.id },
        include: { roles: { include: { role: true } } },
      });
      if (
        !account ||
        !account.googleSubject ||
        !account.roles.some((item) => item.role.name === "RESEARCHER")
      ) {
        return void res.status(403).json({
          error:
            "This setup is available to new Google researcher accounts only.",
        });
      }
      if (account.collegeId && account.collegeId !== collegeId) {
        return void res.status(403).json({
          error: "Your account already has a different department assigned.",
        });
      }
      if (account.programId && account.programId !== programId) {
        return void res.status(403).json({
          error: "Your account already has a different course assigned.",
        });
      }

      const program = await prisma.program.findFirst({
        where: {
          id: programId,
          collegeId,
          isActive: true,
          college: { isActive: true },
        },
        select: { id: true },
      });
      if (!program)
        return void res.status(400).json({
          error: "Choose an active course within the selected department.",
        });

      await prisma.user.update({
        where: { id: account.id },
        data: { collegeId, programId },
      });
      return void res.json({ message: "Academic profile saved." });
    } catch {
      console.error("Google researcher academic setup failed.");
      return void res.status(500).json({
        error: "Could not save your academic profile. Please try again.",
      });
    }
  },
);

// GET /api/auth/me
router.post("/active-college", requireAuth, validateBody(z.object({ collegeId: z.string().uuid() })), async (req, res) => {
  try {
    const account = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id }, include: { college: true, roles: { include: { role: true } }, collegeMemberships: { include: { college: true } } } });
    resolveCollegeAuthorization(account, req.body.collegeId);
    res.setHeader("Cache-Control", "no-store");
    res.json({ token: generateToken(account.id, account.sessionVersion, req.body.collegeId) });
  } catch (error: any) { res.status(error.statusCode || 503).json({ error: error.statusCode ? error.message : "Unable to switch colleges. Please try again." }); }
});
router.get("/me", requireProfileAuth, (req: Request, res: Response) => {
  try {
    if (!req.user) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const user: AuthenticatedProfile = res.locals.authenticatedProfile;
    const membership = user.collegeMemberships.find((item) => item.collegeId === req.user!.collegeId);
    const program = membership?.program || (req.user.collegeId === user.collegeId ? user.program : null);

    res.setHeader("Cache-Control", "no-store");
    res.json({
      user: {
        id: user.id,
        universityId: user.universityId,
        email: user.email,
        firstName: user.firstName,
        middleName: user.middleName,
        lastName: user.lastName,
        college: req.user.collegeId === user.collegeId ? user.college : user.collegeMemberships.find((membership) => membership.collegeId === req.user!.collegeId)?.college || null,
        program: program?.isActive === false ? null : program,
        primaryCollegeId: user.collegeId,
        collegeMemberships: res.locals.availableColleges,
        appearancePreference: user.appearancePreference,
        colorThemePreference: effectiveColorThemePreference(
          user.colorThemePreference,
          req.user.roles,
        ),
        headingFontPreference: user.headingFontPreference,
        roles: req.user.roles,
        permissions: req.user.permissions,
      },
    });
  } catch {
    res
      .status(500)
      .json({ error: "The user profile is temporarily unavailable." });
  }
});

// PATCH /api/auth/me/appearance
router.patch(
  "/me/appearance",
  requireAuth,
  async (req: Request, res: Response) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      const hasAppearancePreference = Object.prototype.hasOwnProperty.call(
        req.body,
        "appearancePreference",
      );
      const hasColorThemePreference = Object.prototype.hasOwnProperty.call(
        req.body,
        "colorThemePreference",
      );

      const hasHeadingFontPreference = Object.prototype.hasOwnProperty.call(
        req.body,
        "headingFontPreference",
      );

      if (!hasAppearancePreference && !hasColorThemePreference && !hasHeadingFontPreference) {
        res.status(400).json({
          error: "Provide an appearance, color theme, or heading font preference.",
        });
        return;
      }

      let appearancePreference: AppearancePreference | undefined;
      if (hasAppearancePreference) {
        const requestedAppearance = String(
          req.body.appearancePreference || "",
        ).toUpperCase();
        if (
          !(["LIGHT", "DARK", "SYSTEM"] as const).includes(
            requestedAppearance as AppearancePreference,
          )
        ) {
          res.status(400).json({
            error: "Appearance must be LIGHT, DARK, or SYSTEM.",
          });
          return;
        }
        appearancePreference = requestedAppearance as AppearancePreference;
      }

      let requestedColorTheme: ColorThemePreference | undefined;
      if (hasColorThemePreference) {
        requestedColorTheme =
          parseColorThemePreference(req.body.colorThemePreference) || undefined;
        if (!requestedColorTheme) {
          res.status(400).json({
            error: "Color theme must be DEFAULT_ADVISIO, COLLEGE_PROGRAM, or COLLEGE_SOFT.",
          });
          return;
        }
      }

      let headingFontPreference: HeadingFontPreference | undefined;
      if (hasHeadingFontPreference) {
        headingFontPreference =
          parseHeadingFontPreference(req.body.headingFontPreference) || undefined;
        if (!headingFontPreference) {
          res.status(400).json({
            error: "Heading font must be STANDARD or SERIF.",
          });
          return;
        }
      }

      const colorThemePreference = effectiveColorThemePreference(
        requestedColorTheme || "COLLEGE_PROGRAM",
        req.user.roles,
      );

      const user = await prisma.user.update({
        where: { id: req.user.id },
        data: {
          ...(appearancePreference ? { appearancePreference } : {}),
          ...(hasColorThemePreference || req.user.roles.includes("SYSTEM_ADMIN")
            ? { colorThemePreference }
            : {}),
          ...(headingFontPreference ? { headingFontPreference } : {}),
        },
        select: { appearancePreference: true, colorThemePreference: true, headingFontPreference: true },
      });

      res.json({
        appearancePreference: user.appearancePreference,
        colorThemePreference: effectiveColorThemePreference(
          user.colorThemePreference,
          req.user.roles,
        ),
        headingFontPreference: user.headingFontPreference,
      });
    } catch {
      res
        .status(500)
        .json({ error: "Could not save the appearance preference." });
    }
  },
);

export default router;
