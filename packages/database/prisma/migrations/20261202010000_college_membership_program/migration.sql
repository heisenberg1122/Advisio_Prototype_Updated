-- A faculty program is scoped to its approved college workspace.
ALTER TABLE "college_memberships" ADD COLUMN "program_id" UUID;
CREATE UNIQUE INDEX "programs_id_college_id_key" ON "programs"("id", "college_id");
CREATE INDEX "college_memberships_program_id_college_id_idx" ON "college_memberships"("program_id", "college_id");
ALTER TABLE "college_memberships" ADD CONSTRAINT "college_memberships_program_id_college_id_fkey"
  FOREIGN KEY ("program_id", "college_id") REFERENCES "programs"("id", "college_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Preserve existing home-college program assignments, without inventing a program
-- for other approved colleges.
UPDATE "college_memberships" AS membership
SET "program_id" = account."program_id"
FROM "users" AS account, "programs" AS program
WHERE membership."user_id" = account."id"
  AND membership."college_id" = account."college_id"
  AND program."id" = account."program_id"
  AND program."college_id" = membership."college_id";
