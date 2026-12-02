import { describe, expect, it } from "vitest";
import { resolveCollegeAuthorization } from "./college-authorization.js";

const college = (id: string, isActive = true) => ({
  id,
  name: id,
  code: id,
  isActive,
});
const account = {
  collegeId: "a",
  programId: "program-a",
  college: college("a"),
  roles: ["RESEARCHER", "ADVISER", "PANELIST"].map((name) => ({
    role: { name },
  })),
  collegeMemberships: [
    { collegeId: "a", college: college("a"), roleNames: ["ADVISER"] },
    { collegeId: "b", college: college("b"), roleNames: ["PANELIST"] },
  ],
};
describe("college authorization", () => {
  it("uses each college's assigned program and roles without leaking the home program", () => {
    const scoped = { ...account, collegeMemberships: [
      { ...account.collegeMemberships[0], programId: "program-a", program: { id: "program-a", name: "BS Accountancy", code: "BSA" } },
      { ...account.collegeMemberships[1], programId: "program-b", program: { id: "program-b", name: "BS Information Technology", code: "BSIT" } },
    ] };
    const result = resolveCollegeAuthorization(scoped, "b");
    expect(result).toMatchObject({ collegeId: "b", programId: "program-b", roles: ["PANELIST"] });
    expect(result.availableColleges.find((item) => item.college.id === "b")?.program?.code).toBe("BSIT");
    expect(resolveCollegeAuthorization({ ...scoped, collegeMemberships: [scoped.collegeMemberships[0], { ...scoped.collegeMemberships[1], program: { ...scoped.collegeMemberships[1].program, isActive: false } }] }, "b").programId).toBeNull();
  });
  it("uses only the roles approved for the selected college", () => {
    expect(resolveCollegeAuthorization(account).roles).toEqual([
      "RESEARCHER",
      "ADVISER",
    ]);
    expect(resolveCollegeAuthorization(account, "b")).toMatchObject({
      collegeId: "b",
      programId: null,
      roles: ["PANELIST"],
    });
  });
  it("does not turn a global faculty role into an unapproved college grant", () => {
    expect(
      resolveCollegeAuthorization({ ...account, collegeMemberships: [] }).roles,
    ).toEqual(["RESEARCHER"]);
  });
  it("rejects unknown, removed, and inactive college access", () => {
    expect(() => resolveCollegeAuthorization(account, "c")).toThrow(
      "approved access",
    );
    expect(() =>
      resolveCollegeAuthorization(
        {
          ...account,
          collegeMemberships: [
            { ...account.collegeMemberships[1], college: college("b", false) },
          ],
        },
        "b",
      ),
    ).toThrow("approved access");
  });
  it("preserves institution-wide System Admin authority", () => {
    expect(
      resolveCollegeAuthorization({
        ...account,
        roles: [{ role: { name: "SYSTEM_ADMIN" } }],
      }).roles,
    ).toContain("SYSTEM_ADMIN");
  });
  it("keeps an administrator's academic roles scoped to their approved college", () => {
    const administrator = { ...account, roles: [...account.roles, { role: { name: "SYSTEM_ADMIN" } }] };
    expect(resolveCollegeAuthorization(administrator, "b").roles).toEqual(["SYSTEM_ADMIN", "PANELIST"]);
  });
});
