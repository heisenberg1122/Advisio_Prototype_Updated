import { z } from "zod";

export const workflowAcademicDefaultsSchema = z
  .object({
    researchCourse: z.string().trim().min(1).max(100),
    yearLevel: z.string().trim().max(50).default(""),
    academicTerm: z.enum(["First semester", "Second semester", "Summer"]),
    academicYear: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{4}$/, "Use an academic year such as 2026-2027."),
    section: z.string().trim().max(50).default(""),
    effectiveFrom: z.string().date().nullable().default(null),
  })
  .strict()
  .refine(
    (value) =>
      Number(value.academicYear.slice(5)) ===
      Number(value.academicYear.slice(0, 4)) + 1,
    {
      path: ["academicYear"],
      message: "The academic year must span consecutive years.",
    },
  );
export const academicDetailsSchema = workflowAcademicDefaultsSchema.refine(
  (value) => Boolean(value.yearLevel),
  { path: ["yearLevel"], message: "The student's year level is required." },
);
export type AcademicDetails = z.infer<typeof academicDetailsSchema>;

export const academicApprovalSchema = z
  .object({
    details: academicDetailsSchema,
    makeCurrent: z.boolean().default(false),
  })
  .strict();

export const academicSelfReportSchema = z
  .object({
    yearLevel: z.string().trim().max(50),
    section: z.string().trim().max(50),
    interests: z.array(z.string().trim().min(1).max(100)).max(20),
  })
  .strict();
