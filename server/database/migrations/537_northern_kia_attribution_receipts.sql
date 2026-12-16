BEGIN;

CREATE TABLE IF NOT EXISTS northern_kia_attribution_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_key text NOT NULL CHECK (incident_key = 'northern-kia-2026-12-01-07-google-attribution'),
  action text NOT NULL CHECK (action IN ('apply','rollback')),
  parent_id uuid UNIQUE,
  plan_digest text NOT NULL CHECK (plan_digest ~ '^[0-9a-f]{64}$'),
  before_digest text NOT NULL CHECK (before_digest ~ '^[0-9a-f]{64}$'),
  after_digest text NOT NULL CHECK (after_digest ~ '^[0-9a-f]{64}$'),
  approval_digest text NOT NULL CHECK (approval_digest ~ '^[0-9a-f]{64}$'),
  committed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((action = 'apply' AND parent_id IS NULL) OR (action = 'rollback' AND parent_id IS NOT NULL)),
  CHECK (parent_id IS NULL OR parent_id <> id),
  UNIQUE (incident_key, action),
  UNIQUE (id, incident_key),
  FOREIGN KEY (parent_id, incident_key) REFERENCES northern_kia_attribution_receipts(id, incident_key)
);

DROP TRIGGER IF EXISTS northern_kia_attribution_receipts_immutable ON northern_kia_attribution_receipts;
CREATE TRIGGER northern_kia_attribution_receipts_immutable
  BEFORE UPDATE OR DELETE ON northern_kia_attribution_receipts
  FOR EACH ROW EXECUTE FUNCTION prevent_measurement_append_only_mutation();

DROP TRIGGER IF EXISTS northern_kia_attribution_receipts_no_truncate ON northern_kia_attribution_receipts;
CREATE TRIGGER northern_kia_attribution_receipts_no_truncate
  BEFORE TRUNCATE ON northern_kia_attribution_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_measurement_append_only_mutation();

COMMENT ON TABLE northern_kia_attribution_receipts IS
  'Append-only Northern Kia correction ledger. Stores digests and receipt IDs only.';

COMMIT;
