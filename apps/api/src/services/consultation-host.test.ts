import { describe, expect, it } from "vitest";
import { consultationHostId } from "./consultation-lifecycle.service.js";

type Candidate = Parameters<typeof consultationHostId>[1][number];
const candidate = (id: string, roleNames: string[], collegeId = "college-a"): Candidate => ({
  id, firstName: id, lastName: "Test", collegeId,
  roles: roleNames.map((name) => ({ role: { name } })) as Candidate["roles"],
  collegeMemberships: [{ collegeId, roleNames: roleNames as Candidate["collegeMemberships"][number]["roleNames"] }],
});
const student = candidate("student", ["RESEARCHER"]);
const adviser = candidate("adviser", ["ADVISER"]);
const panelist = candidate("panelist", ["PANELIST"]);
const coordinator = candidate("coordinator", ["RESEARCH_COORDINATOR"]);
const dean = candidate("dean", ["DEAN"]);
const context = {
  createdBy: student.id, approverId: adviser.id,
  research: { collegeId: "college-a", members: [{ userId: adviser.id }, { userId: student.id }] },
};

describe("consultation faculty host hierarchy", () => {
  it("assigns the adviser for a student and adviser consultation", () => {
    expect(consultationHostId(context, [student, adviser])).toBe(adviser.id);
  });

  it.each([
    [[student, adviser, panelist], panelist.id],
    [[student, adviser, panelist, coordinator], coordinator.id],
    [[student, adviser, panelist, coordinator, dean], dean.id],
    [[adviser, dean, coordinator], dean.id],
  ] as const)("chooses the highest invited role regardless of student attendance: %j", (participants, expected) => {
    expect(consultationHostId(context, [...participants])).toBe(expected);
    expect(consultationHostId(context, [...participants].reverse())).toBe(expected);
  });

  it("uses the highest role of faculty with multiple roles", () => {
    expect(consultationHostId(context, [student, coordinator, candidate("multi", ["ADVISER", "DEAN"])])).toBe("multi");
  });

  it("uses the approver to break ties and otherwise selects a stable candidate", () => {
    const other = candidate("aaa-adviser", ["ADVISER"]);
    expect(consultationHostId(context, [other, adviser])).toBe(adviser.id);
    expect(consultationHostId({ ...context, approverId: null }, [adviser, other])).toBe(other.id);
    expect(consultationHostId({ ...context, approverId: null, createdBy: adviser.id }, [other, adviser])).toBe(adviser.id);
  });

  it("ignores faculty roles belonging to a different college", () => {
    expect(consultationHostId(context, [student, adviser, candidate("foreign-dean", ["DEAN"], "college-b")])).toBe(adviser.id);
  });

  it("does not promote students or uninvited faculty to a faculty host", () => {
    expect(consultationHostId(context, [student])).toBeUndefined();
    expect(consultationHostId(context, [])).toBeUndefined();
  });
});
