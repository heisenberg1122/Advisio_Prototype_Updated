-- CreateTable
CREATE TABLE "revision_responses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "research_id" UUID NOT NULL,
    "source_key" VARCHAR(160) NOT NULL,
    "source_fingerprint" VARCHAR(64) NOT NULL,
    "source_text" TEXT NOT NULL,
    "response_text" VARCHAR(2000) NOT NULL,
    "page_reference" VARCHAR(120) NOT NULL,
    "version_id" UUID NOT NULL,
    "status" VARCHAR(30) NOT NULL DEFAULT 'READY_FOR_REVIEW',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "submitted_by_id" UUID NOT NULL,
    "reviewed_by_id" UUID,
    "reviewer_note" VARCHAR(2000),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "revision_responses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "revision_response_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "response_id" UUID NOT NULL,
    "actor_id" UUID NOT NULL,
    "action" VARCHAR(30) NOT NULL,
    "snapshot" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "revision_response_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "revision_responses_version_id_idx" ON "revision_responses"("version_id");

-- CreateIndex
CREATE UNIQUE INDEX "revision_responses_research_id_source_key_key" ON "revision_responses"("research_id", "source_key");

-- CreateIndex
CREATE INDEX "revision_response_events_response_id_created_at_idx" ON "revision_response_events"("response_id", "created_at");

-- AddForeignKey
ALTER TABLE "revision_responses" ADD CONSTRAINT "revision_responses_research_id_fkey" FOREIGN KEY ("research_id") REFERENCES "research_projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "revision_responses" ADD CONSTRAINT "revision_responses_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "document_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "revision_responses" ADD CONSTRAINT "revision_responses_submitted_by_id_fkey" FOREIGN KEY ("submitted_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "revision_responses" ADD CONSTRAINT "revision_responses_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "revision_response_events" ADD CONSTRAINT "revision_response_events_response_id_fkey" FOREIGN KEY ("response_id") REFERENCES "revision_responses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "revision_response_events" ADD CONSTRAINT "revision_response_events_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
