BEGIN;
ALTER TABLE report_schedules ADD COLUMN IF NOT EXISTS dealer_delivery boolean NOT NULL DEFAULT false;
ALTER TABLE report_schedules ADD COLUMN IF NOT EXISTS delivery_timezone text;
ALTER TABLE report_schedules ADD COLUMN IF NOT EXISTS delivery_period_start date;
ALTER TABLE report_schedules ADD COLUMN IF NOT EXISTS approved_recipient_id uuid;

CREATE TABLE IF NOT EXISTS dealer_report_deliveries (
  schedule_id uuid NOT NULL REFERENCES report_schedules(id) ON DELETE RESTRICT,
  period_start date NOT NULL,
  client_id uuid NOT NULL REFERENCES agency_clients(id),
  recipient_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('pending','sending','failed','uncertain','sent')),
  lease uuid,
  lease_until timestamptz,
  first_attempt timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  packet_hash text,
  provider_id text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (schedule_id, period_start)
);
COMMIT;
