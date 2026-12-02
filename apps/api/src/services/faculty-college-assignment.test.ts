import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "../lib/prisma.js";
import { resolveCollegeAuthorization } from "../lib/college-authorization.js";
import { syncFacultyCollegeAssignment } from "./faculty-college-assignment.js";

const college = (id: string) => ({ id, code: id.toUpperCase(), name: id, isActive: true });
function fixture() {
  const target = {
    id: "faculty", collegeId: "coa" as string | null, programId: "bsa" as string | null,
    roles: ["ADVISER", "PANELIST"].map((name) => ({ role: { name } })),
    collegeMemberships: [
      { collegeId: "coa", roleNames: ["ADVISER"] },
      { collegeId: "cea", roleNames: ["PANELIST"] },
    ],
  };
  const database = {
    auditLog: { findFirst: vi.fn().mockResolvedValue(null) },
    collegeMembership: {
      upsert: vi.fn(async ({ create, update }: any) => {
        const existing = target.collegeMemberships.find((entry) => entry.collegeId === create.collegeId);
        if (existing) existing.roleNames = update.roleNames;
        else target.collegeMemberships.push({ collegeId: create.collegeId, roleNames: create.roleNames });
      }),
      deleteMany: vi.fn(async ({ where }: any) => {
        target.collegeMemberships = target.collegeMemberships.filter((entry) => entry.collegeId !== where.collegeId);
      }),
    },
  };
  const tx = database as unknown as Prisma.TransactionClient;
  const authorize = (active?: string) => resolveCollegeAuthorization({
    ...target, college: target.collegeId ? college(target.collegeId) : null,
    collegeMemberships: target.collegeMemberships.map((entry) => ({ ...entry, college: college(entry.collegeId) })),
  }, active);
  return { target, database, tx, authorize };
}

describe("faculty college transfer data flow", () => {
  it("moves COA to CIT and back, keeps unrelated college access, and survives fresh session hydration", async () => {
    const { target, tx, authorize } = fixture();
    expect(authorize().collegeId).toBe("coa");
    for (const [id, programId, removed] of [["cit", "bsit", "coa"], ["coa", "bsa", "cit"]]) {
      expect(await syncFacultyCollegeAssignment(tx, target, id, "admin")).toBe(true);
      target.collegeId = id;
      target.programId = programId;
      expect(authorize()).toMatchObject({ collegeId: id, programId, roles: ["ADVISER"] });
      expect(authorize("cea")).toMatchObject({ collegeId: "cea", programId: null, roles: ["PANELIST"] });
      expect(() => authorize(removed)).toThrow("approved access");
      // A fresh account object, as read after a refresh/login/server restart.
      const reloaded = JSON.parse(JSON.stringify({ ...target, college: college(id), collegeMemberships: target.collegeMemberships.map((entry) => ({ ...entry, college: college(entry.collegeId) })) }));
      expect(resolveCollegeAuthorization(reloaded)).toMatchObject({ collegeId: id, programId, roles: ["ADVISER"] });
    }
  });

  it("merges existing destination roles without changing other grants", async () => {
    const { target, tx, database } = fixture();
    target.collegeMemberships.push({ collegeId: "cit", roleNames: ["PANELIST"] });
    await syncFacultyCollegeAssignment(tx, target, "cit", "admin");
    expect(target.collegeMemberships).toEqual([
      { collegeId: "cea", roleNames: ["PANELIST"] },
      { collegeId: "cit", roleNames: ["PANELIST", "ADVISER"] },
    ]);
    expect(database.auditLog.findFirst).not.toHaveBeenCalled();
  });

  it("leaves a correctly assigned COA faculty member unchanged", async () => {
    const { target, tx, database, authorize } = fixture();
    expect(await syncFacultyCollegeAssignment(tx, target, "coa", "admin")).toBe(false);
    expect(database.collegeMembership.upsert).not.toHaveBeenCalled();
    expect(database.collegeMembership.deleteMany).not.toHaveBeenCalled();
    expect(authorize().collegeId).toBe("coa");
  });

  it("repairs old transfers using their audit record without copying unrelated roles", async () => {
    const { target, tx, database, authorize } = fixture();
    target.collegeId = "cit";
    target.programId = "bsit";
    expect(authorize().collegeId).toBe("coa"); // Reproduces the reported mismatch.
    database.auditLog.findFirst.mockResolvedValue({ oldValues: { collegeId: "coa" } });
    await syncFacultyCollegeAssignment(tx, target, "cit", "admin");
    expect(authorize()).toMatchObject({ collegeId: "cit", roles: ["ADVISER"] });
    expect(authorize("cea").roles).toEqual(["PANELIST"]);
  });

  it("does not guess which college roles to transfer when history is missing", async () => {
    const { target, tx, database } = fixture();
    target.collegeId = "cit";
    await expect(syncFacultyCollegeAssignment(tx, target, "cit", "admin")).rejects.toMatchObject({ statusCode: 409 });
    expect(database.collegeMembership.upsert).not.toHaveBeenCalled();
    expect(database.collegeMembership.deleteMany).not.toHaveBeenCalled();
  });

  it("supports legacy faculty with approved account roles but no college memberships", async () => {
    const { target, tx } = fixture();
    target.collegeMemberships = [];
    await syncFacultyCollegeAssignment(tx, target, "cit", "admin");
    expect(target.collegeMemberships).toEqual([{ collegeId: "cit", roleNames: ["ADVISER", "PANELIST"] }]);
  });
});
