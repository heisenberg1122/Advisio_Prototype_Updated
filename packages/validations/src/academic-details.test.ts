import { describe, expect, it } from "vitest";
import {
  academicDetailsSchema,
  academicSelfReportSchema,
  workflowAcademicDefaultsSchema,
} from "./academic-details.js";

const first = {
  researchCourse: "Research 1",
  yearLevel: "4th year",
  academicTerm: "First semester",
  academicYear: "2026-2027",
};
describe("workflow academic details", () => {
  it("does not require student year or section in shared workflow settings", () => {
    const shared = { researchCourse: "Research 2", academicTerm: "Second semester", academicYear: "2026-2027" };
    expect(workflowAcademicDefaultsSchema.parse(shared)).toMatchObject({ yearLevel: "", section: "" });
    expect(academicDetailsSchema.safeParse(shared).success).toBe(false);
  });
  it("supports Research 1 and Research 2 in the same year in different semesters", () => {
    expect(academicDetailsSchema.parse(first).yearLevel).toBe("4th year");
    expect(
      academicDetailsSchema.parse({
        ...first,
        researchCourse: "Research 2",
        academicTerm: "Second semester",
      }).yearLevel,
    ).toBe("4th year");
  });
  it("supports year-level exceptions without deriving them from the course", () => {
    expect(
      academicDetailsSchema.parse({
        ...first,
        researchCourse: "Research 2",
        yearLevel: "5th year",
      }).yearLevel,
    ).toBe("5th year");
  });
  it("rejects invalid academic years, terms, dates and untrusted verification fields", () => {
    for (const extra of [
      { academicYear: "2026-2026" },
      { academicYear: "2026-2028" },
      { academicTerm: "Next" },
      { effectiveFrom: "2026-02-30" },
      { verifiedBy: "student" },
    ]) {
      expect(
        academicDetailsSchema.safeParse({ ...first, ...extra }).success,
      ).toBe(false);
    }
    expect(
      academicSelfReportSchema.safeParse({
        yearLevel: "4th year",
        section: "A",
        interests: [],
        researchCourse: "Research 2",
      }).success,
    ).toBe(false);
  });
});
