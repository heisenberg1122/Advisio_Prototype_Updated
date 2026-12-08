import { z } from "zod";
import { workflowAcademicDefaultsSchema } from "./academic-details.js";

export const targetCompletionDateSchema = z
  .string()
  .date("Choose a valid target completion date (YYYY-MM-DD).")
  .nullable()
  .optional();

export const workflowStageSchema = z.object({
  name: z.string().min(2).max(100),
  description: z.string().optional(),
  sequence: z.number().int().positive(),
  responsibleRoleId: z.string().uuid("Invalid role ID"),
  requiresApproval: z.boolean().default(false),
  requiresDocument: z.boolean().default(true),
  deadlineDays: z.number().int().positive().optional(),
  targetCompletionDate: targetCompletionDateSchema,
  isFinal: z.boolean().default(false),
  submissionMode: z.enum(["INDIVIDUAL", "GROUP", "EITHER"]).default("EITHER"),
  titleProposalCount: z.number().int().min(1).max(10).default(3),
  milestoneType: z
    .enum([
      "STANDARD",
      "ADVISER_SELECTION",
      "DEFENSE_ELIGIBILITY",
      "TITLE_PROPOSAL",
    ])
    .default("STANDARD"),
});

export const createWorkflowSchema = z
  .object({
    academicDefaults: workflowAcademicDefaultsSchema.optional(),
    researchTypeId: z.string().uuid("Invalid research type ID"),
    name: z.string().trim().min(3).max(150),
    description: z.string().optional(),
    stages: z.array(workflowStageSchema).default([]),
  })
  .superRefine((value, context) => {
    if (
      value.stages.filter((stage) => stage.milestoneType === "TITLE_PROPOSAL")
        .length > 1
    )
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["stages"],
        message: "A workflow can contain only one Title Proposal milestone.",
      });
    if (
      value.stages.filter(
        (stage) => stage.milestoneType === "ADVISER_SELECTION",
      ).length > 1
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["stages"],
        message: "A workflow can contain only one Adviser Milestone.",
      });
    }
  });

export const createWorkflowTopicSchema = z.object({
  title: z.string().trim().min(2).max(150),
  description: z.string().trim().max(2000).optional().nullable(),
});

export const updateWorkflowTopicSchema = createWorkflowTopicSchema
  .partial()
  .refine(
    (value) => value.title !== undefined || value.description !== undefined,
    "Provide a topic title or description to update.",
  );

export const reorderWorkflowTopicsSchema = z.object({
  topicIds: z.array(z.string().uuid("Invalid topic ID")).min(1),
  expectedTopicIds: z.array(z.string().uuid()).optional(),
});

const orderedMilestoneSchema = z.object({
  id: z.string().uuid("Invalid milestone ID"),
  topicId: z.string().uuid("Invalid topic ID").nullable(),
});

export const reorderWorkflowMilestonesSchema = z.object({
  stages: z.array(orderedMilestoneSchema).min(1),
  expectedStages: z.array(orderedMilestoneSchema).min(1),
});

export const workflowTransitionSchema = z.object({
  workflowInstanceId: z.string().uuid("Invalid workflow instance ID"),
  toStageId: z.string().uuid("Invalid stage ID"),
  remarks: z.string().optional(),
});

export type WorkflowStageInput = z.infer<typeof workflowStageSchema>;
export type CreateWorkflowInput = z.infer<typeof createWorkflowSchema>;
export type CreateWorkflowTopicInput = z.infer<
  typeof createWorkflowTopicSchema
>;
export type UpdateWorkflowTopicInput = z.infer<
  typeof updateWorkflowTopicSchema
>;
export type WorkflowTransitionInput = z.infer<typeof workflowTransitionSchema>;
