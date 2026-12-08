import { describe, expect, it, vi } from "vitest";
import {
  academicDetailsAreEffective,
  readAcademicDetails,
  resolveEnrollmentAcademics,
  verifyEnrollmentAcademics,
} from "./academic-details.service.js";

const details = {
  researchCourse: "Research 2",
  yearLevel: "4th year",
  academicTerm: "Second semester" as const,
  academicYear: "2026-2027",
  section: "IT4A",
  effectiveFrom: null,
};
function transaction(current: { id: string } | null = null) {
  return {
    $executeRaw: vi.fn(),
    workflowEnrollment: {
      findFirst: vi.fn().mockResolvedValue(current),
      updateMany: vi.fn(),
      update: vi.fn().mockImplementation((args) => args.data),
    },
    auditLog: { create: vi.fn() },
  };
}
describe("verified academic enrollment selection", () => {
  it("combines shared course settings with saved student details without replacing their year or section", async () => {
    const tx = {
      academicSelfReport: {
        findUnique: vi
          .fn()
          .mockResolvedValue({ yearLevel: "3rd year", section: "IT3B" }),
      },
      researcherProfile: {
        findUnique: vi.fn().mockResolvedValue({ yearLevel: "4th year" }),
      },
    };
    expect(
      await resolveEnrollmentAcademics(tx as any, "student", details),
    ).toMatchObject({
      researchCourse: "Research 2",
      yearLevel: "3rd year",
      section: "IT3B",
    });
  });
  it("supports shared settings without a class year, and an intentionally blank optional section", async () => {
    const tx = {
      academicSelfReport: {
        findUnique: vi
          .fn()
          .mockResolvedValue({ yearLevel: "5th year", section: "" }),
      },
      researcherProfile: { findUnique: vi.fn().mockResolvedValue(null) },
    };
    expect(
      await resolveEnrollmentAcademics(tx as any, "student", {
        ...details,
        yearLevel: "",
      }),
    ).toMatchObject({ yearLevel: "5th year", section: "" });
  });
  it("selects the first approved effective enrollment", async () => {
    const tx = transaction();
    const saved = await verifyEnrollmentAcademics(
      tx as any,
      { id: "one", userId: "student" },
      details,
      "faculty",
      false,
    );
    expect(saved).toMatchObject({
      academicDetails: details,
      academicVerifiedBy: "faculty",
      isCurrentAcademic: true,
    });
    expect(tx.$executeRaw).toHaveBeenCalledOnce();
  });
  it("does not replace an existing current enrollment just because Research 2 was approved", async () => {
    const tx = transaction({ id: "research-one" });
    const saved = await verifyEnrollmentAcademics(
      tx as any,
      { id: "research-two", userId: "student" },
      details,
      "faculty",
      false,
    );
    expect(saved.isCurrentAcademic).toBe(false);
    expect(tx.workflowEnrollment.updateMany).not.toHaveBeenCalled();
  });
  it("allows faculty to explicitly choose Research 2 and audits the previous snapshot", async () => {
    const tx = transaction({ id: "research-one" });
    const old = { ...details, yearLevel: "3rd year" };
    await verifyEnrollmentAcademics(
      tx as any,
      { id: "research-two", userId: "student", academicDetails: old },
      details,
      "faculty",
      true,
    );
    expect(tx.workflowEnrollment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: "student",
          isCurrentAcademic: true,
          id: { not: "research-two" },
        },
        data: { isCurrentAcademic: false },
      }),
    );
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ oldValues: { academicDetails: old } }),
      }),
    );
  });
  it("uses Philippine calendar dates and keeps future enrollments out of the current profile", async () => {
    expect(
      academicDetailsAreEffective(
        { ...details, effectiveFrom: "2026-12-04" },
        new Date("2026-12-03T16:00:00Z"),
      ),
    ).toBe(true);
    const tx = transaction();
    const future = { ...details, effectiveFrom: "2999-01-01" };
    expect(
      (
        await verifyEnrollmentAcademics(
          tx as any,
          { id: "future", userId: "student" },
          future,
          "faculty",
          false,
        )
      ).isCurrentAcademic,
    ).toBe(false);
    await expect(
      verifyEnrollmentAcademics(
        tx as any,
        { id: "future", userId: "student" },
        future,
        "faculty",
        true,
      ),
    ).rejects.toThrow("has not started");
  });
  it("does not treat legacy or partial metadata as verified defaults", () => {
    expect(readAcademicDetails(null)).toBeNull();
    expect(readAcademicDetails({ researchCourse: "Research 2" })).toBeNull();
  });
});
