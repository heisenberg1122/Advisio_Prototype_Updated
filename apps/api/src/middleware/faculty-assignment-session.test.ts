import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

const state = vi.hoisted(() => ({ findUnique: vi.fn() }));
vi.mock("../lib/prisma.js", () => ({ prisma: { user: { findUnique: state.findUnique } } }));
vi.mock("../lib/college-resource-boundary.js", () => ({ enforceCollegeResourceBoundary: vi.fn() }));
import { generateToken, requireProfileAuth } from "./auth.js";

const college = (code: string) => ({ id: code.toLowerCase(), code, name: `College ${code}`, isActive: true });
const currentAccount = () => ({
  id: "faculty", universityId: "faculty-1", email: "faculty@example.test", status: "ACTIVE", sessionVersion: 1,
  collegeId: "cit", college: college("CIT"), programId: "bsit", program: { id: "bsit", code: "BSIT" },
  roles: [{ role: { name: "ADVISER", permissions: [] } }, { role: { name: "PANELIST", permissions: [] } }],
  collegeMemberships: [
    { collegeId: "cit", college: college("CIT"), roleNames: ["ADVISER"] },
    { collegeId: "cea", college: college("CEA"), roleNames: ["PANELIST"] },
  ],
});
async function hydrate(token: string) {
  const req = { headers: { authorization: `Bearer ${token}` }, originalUrl: "/api/auth/me", get: () => undefined } as unknown as Request;
  const res = { locals: {}, status: vi.fn().mockReturnThis(), json: vi.fn() } as unknown as Response;
  const next = vi.fn();
  await requireProfileAuth(req, res, next);
  return { req, res, next };
}
beforeEach(() => { vi.clearAllMocks(); state.findUnique.mockResolvedValue(currentAccount()); });

describe("faculty session after an academic transfer", () => {
  it("rejects the old session even if its selected college would otherwise still be authorized", async () => {
    const { res, next } = await hydrate(generateToken("faculty", 0, "cea"));
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it("loads the current CIT college and program for a new login and subsequent profile refreshes", async () => {
    const token = generateToken("faculty", 1);
    for (let refresh = 0; refresh < 2; refresh++) {
      state.findUnique.mockResolvedValue(currentAccount());
      const { req, res, next } = await hydrate(token);
      expect(next).toHaveBeenCalledOnce();
      expect(req.user).toMatchObject({ collegeId: "cit", programId: "bsit", roles: ["ADVISER"] });
      expect(res.locals.authenticatedProfile.college.code).toBe("CIT");
      expect(res.locals.authenticatedProfile.program.code).toBe("BSIT");
    }
  });

  it("preserves an explicitly approved second-college dashboard without leaking adviser permissions", async () => {
    const { req, next } = await hydrate(generateToken("faculty", 1, "cea"));
    expect(next).toHaveBeenCalledOnce();
    expect(req.user).toMatchObject({ collegeId: "cea", programId: null, roles: ["PANELIST"] });
  });
});
