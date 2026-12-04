ALTER TYPE "ConsultationStatus" ADD VALUE 'AWAITING_CONFIRMATION';
ALTER TYPE "ConsultationStatus" ADD VALUE 'DID_NOT_TAKE_PLACE';
ALTER TYPE "ConsultationConferenceState" ADD VALUE 'NOT_APPLICABLE';
CREATE TYPE "ConsultationMode" AS ENUM ('GOOGLE_MEET', 'FACE_TO_FACE');

ALTER TABLE "consultations"
  ADD COLUMN "mode" "ConsultationMode" NOT NULL DEFAULT 'GOOGLE_MEET',
  ADD COLUMN "location" VARCHAR(250),
  ADD COLUMN "directions" VARCHAR(500),
  ADD COLUMN "verifier_id" UUID,
  ADD COLUMN "confirmed_at" TIMESTAMP(3),
  ADD COLUMN "outcome_reason" VARCHAR(500),
  ADD COLUMN "reminder_sent_at" TIMESTAMP(3);
CREATE INDEX "consultations_mode_status_scheduled_end_idx" ON "consultations"("mode", "status", "scheduled_end");

ALTER TABLE "consultation_participants"
  ADD COLUMN "qr_digest" VARCHAR(64),
  ADD COLUMN "qr_expires_at" TIMESTAMP(3),
  ADD COLUMN "verified_at" TIMESTAMP(3),
  ADD COLUMN "verified_by_id" UUID,
  ADD COLUMN "verification_method" VARCHAR(12),
  ADD COLUMN "verification_reason" VARCHAR(500);
CREATE UNIQUE INDEX "consultation_participants_qr_digest_key" ON "consultation_participants"("qr_digest");

CREATE TABLE "consultation_evidence" (
  "consultation_id" UUID PRIMARY KEY REFERENCES "consultations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "mime_type" VARCHAR(40) NOT NULL,
  "data" BYTEA NOT NULL
);
