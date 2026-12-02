import { describe, expect, it } from "vitest";
import { planFacultyCollegeTransfer as plan } from "./academic-assignment.js";

const membership = (collegeId: string, roleNames = ["ADVISER", "PANELIST"]) => ({ collegeId, roleNames });
describe("faculty college transfers", () => {
  it("moves only the home faculty grant and leaves separate college grants alone", () => {
    const result = plan({ currentCollegeId: "coa", nextCollegeId: "cit", memberships: [membership("coa"), membership("soe", ["DEAN"])] });
    expect(result).toEqual({ fromCollegeId: "coa", toCollegeId: "cit", transferredRoles: ["ADVISER", "PANELIST"], destinationRoles: ["ADVISER", "PANELIST"] });
  });
  it("repairs an earlier home-only change with a single faculty source", () => {
    expect(plan({ currentCollegeId: "cit", nextCollegeId: "cit", memberships: [membership("coa")] })?.fromCollegeId).toBe("coa");
  });
  it("preserves both approved colleges when changing the default", () => {
    expect(plan({ currentCollegeId: "coa", nextCollegeId: "cit", memberships: [membership("coa"), membership("cit", ["DEAN"])] })).toBeNull();
  });
  it("merges only existing approved faculty roles for an explicit transfer", () => {
    expect(plan({ currentCollegeId: "coa", nextCollegeId: "cit", transferExistingFacultyAccess: true, memberships: [membership("coa", ["ADVISER", "SYSTEM_ADMIN"]), membership("cit", ["DEAN"])] })?.destinationRoles).toEqual(["ADVISER", "DEAN"]);
  });
  it("does not guess a source when the home college has multiple unmatched grants", () => {
    expect(() => plan({ currentCollegeId: "cit", nextCollegeId: "cit", memberships: [membership("coa"), membership("soe")] })).toThrow("ambiguous");
  });
  it("uses recorded transfer history to repair the home grant among several colleges", () => {
    const result = plan({ currentCollegeId: "cit", nextCollegeId: "cit", previousCollegeId: "coa", memberships: [membership("coa"), membership("soe", ["DEAN"])] });
    expect(result?.fromCollegeId).toBe("coa");
    expect(result?.destinationRoles).toEqual(["ADVISER", "PANELIST"]);
  });
  it("does not invent a faculty grant for an account without college memberships", () => {
    expect(plan({ currentCollegeId: "coa", nextCollegeId: "cit", memberships: [] })).toBeNull();
  });
});
