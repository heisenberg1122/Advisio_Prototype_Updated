ALTER TABLE "consultation_records"
  ADD COLUMN "target_date" DATE,
  ADD COLUMN "actual_time_source" VARCHAR(24) NOT NULL DEFAULT 'UNSPECIFIED';

ALTER TABLE "consultation_records" ADD CONSTRAINT "consultation_records_time_source_check"
  CHECK ("actual_time_source" IN ('UNSPECIFIED', 'GOOGLE_MEET', 'FACULTY_ENTERED'));
