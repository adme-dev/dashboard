-- Arm switch for automatic (cron) pixel measurement enrolment. Off by default
-- so the daily reconciliation cannot enrol the fleet ahead of staged,
-- receipted operator batches. The per-run cap bounds every later cron tick.
-- Operator batches (scripts/measurement-auto-enroll.ts) ignore this switch.

BEGIN;

CREATE TABLE IF NOT EXISTS measurement_auto_enrollment_settings (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  auto_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  max_per_run INTEGER NOT NULL DEFAULT 5 CHECK (max_per_run BETWEEN 0 AND 100),
  updated_by TEXT NOT NULL DEFAULT 'migration:526',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO measurement_auto_enrollment_settings (singleton)
VALUES (TRUE)
ON CONFLICT (singleton) DO NOTHING;

COMMIT;
