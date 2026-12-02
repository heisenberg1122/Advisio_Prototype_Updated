CREATE TABLE "adviser_change_requests" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "research_id" UUID NOT NULL REFERENCES "research_projects"("id") ON DELETE CASCADE,
  "adviser_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "requested_by_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "replacement_id" UUID REFERENCES "users"("id") ON DELETE RESTRICT,
  "reviewed_by_id" UUID REFERENCES "users"("id") ON DELETE RESTRICT,
  "kind" VARCHAR(32) NOT NULL CHECK ("kind" IN ('STUDENT_CHANGE', 'ADVISER_WITHDRAWAL')),
  "status" VARCHAR(16) NOT NULL DEFAULT 'PENDING' CHECK ("status" IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  "reason" TEXT NOT NULL,
  "response_note" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reviewed_at" TIMESTAMP(3),
  CONSTRAINT "adviser_change_requests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "adviser_change_requests_research_id_status_idx" ON "adviser_change_requests"("research_id", "status");
CREATE UNIQUE INDEX "adviser_change_requests_one_pending" ON "adviser_change_requests"("research_id") WHERE "status" = 'PENDING';
