ALTER TABLE "workflows" ADD COLUMN "academic_defaults" JSONB;
ALTER TABLE "workflow_access_entries" ADD COLUMN "academic_approval" JSONB;
ALTER TABLE "workflow_enrollments"
  ADD COLUMN "academic_details" JSONB,
  ADD COLUMN "academic_verified_at" TIMESTAMP(3),
  ADD COLUMN "academic_verified_by" UUID,
  ADD COLUMN "is_current_academic" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "correction_request" VARCHAR(1000);
CREATE UNIQUE INDEX "workflow_enrollments_one_current_academic" ON "workflow_enrollments" ("user_id")
  WHERE "is_current_academic" = true AND "status" = 'ACTIVE';
CREATE TABLE "academic_self_reports" (
  "user_id" UUID NOT NULL PRIMARY KEY REFERENCES "users"("id") ON DELETE CASCADE,
  "year_level" VARCHAR(50) NOT NULL DEFAULT '',
  "section" VARCHAR(50) NOT NULL DEFAULT '',
  "interests" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "updated_at" TIMESTAMP(3) NOT NULL
);
