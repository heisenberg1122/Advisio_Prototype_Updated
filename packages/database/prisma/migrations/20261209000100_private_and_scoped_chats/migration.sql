ALTER TABLE "chat_groups"
  ADD COLUMN "kind" VARCHAR(10) NOT NULL DEFAULT 'GROUP',
  ADD COLUMN "direct_key" VARCHAR(120),
  ADD COLUMN "college_id" UUID,
  ADD COLUMN "program_id" UUID;

CREATE UNIQUE INDEX "chat_groups_direct_key_key" ON "chat_groups"("direct_key");
