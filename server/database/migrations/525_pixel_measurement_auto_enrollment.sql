-- Included 360 measurement for every client with an installed XeroFlow pixel.
--
-- Enrolment grants the tenant-scoped `persona.identity` entitlement with the
-- source `pixel_measurement_included`. It does not change billing plans or
-- subscriptions, lead-capture mode, CRM access, consent, retention, audience
-- authorisation or any external delivery gate.
--
-- Every decision is written to an append-only receipt so batches can be
-- reconciled and rolled back. One `enabled` receipt is allowed per client,
-- which keeps retries and concurrent reconciliation idempotent.

BEGIN;

CREATE TABLE IF NOT EXISTS measurement_auto_enrollment_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL REFERENCES agency_clients(id) ON DELETE CASCADE,
  site_id UUID REFERENCES tracking_sites(id) ON DELETE SET NULL,
  batch_id TEXT NOT NULL CHECK (char_length(batch_id) BETWEEN 1 AND 120),
  outcome TEXT NOT NULL CHECK (outcome IN (
    'enabled', 'already_enabled', 'skipped_opt_out', 'rolled_back'
  )),
  entitlement_before JSONB,
  entitlement_after JSONB,
  evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
  actor TEXT NOT NULL CHECK (char_length(actor) BETWEEN 1 AND 200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_measurement_auto_enrollment_one_enable
  ON measurement_auto_enrollment_receipts (client_id)
  WHERE outcome = 'enabled';

CREATE INDEX IF NOT EXISTS idx_measurement_auto_enrollment_client
  ON measurement_auto_enrollment_receipts (client_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_measurement_auto_enrollment_batch
  ON measurement_auto_enrollment_receipts (batch_id, created_at);

CREATE OR REPLACE FUNCTION measurement_auto_enrollment_receipts_append_only()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'measurement_auto_enrollment_receipts is append-only';
END;
$$;

DROP TRIGGER IF EXISTS trg_measurement_auto_enrollment_receipts_append_only
  ON measurement_auto_enrollment_receipts;
CREATE TRIGGER trg_measurement_auto_enrollment_receipts_append_only
BEFORE UPDATE ON measurement_auto_enrollment_receipts
FOR EACH ROW EXECUTE FUNCTION measurement_auto_enrollment_receipts_append_only();

COMMENT ON TABLE measurement_auto_enrollment_receipts IS
  'Append-only receipts for included pixel 360 measurement enrolment. Evidence holds installation readback only (site, origin, counts, timestamps), never visitor identifiers.';

-- Tenants that are not dealer clients (the agency's own properties) are kept
-- out of the client rollout by an explicit designation, never by silence.
CREATE TABLE IF NOT EXISTS measurement_auto_enrollment_designations (
  client_id UUID PRIMARY KEY REFERENCES agency_clients(id) ON DELETE CASCADE,
  designation TEXT NOT NULL CHECK (designation IN ('internal_property')),
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 1000),
  decided_by TEXT NOT NULL CHECK (char_length(decided_by) BETWEEN 1 AND 200),
  decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Independent installation evidence for low-volume sites (published client
-- GTM container or site bundle containing the site's own write key, or an
-- operator live check). With a current verification, one origin-matched
-- visitor is enough for automatic enrolment.
CREATE TABLE IF NOT EXISTS tracking_site_installation_verifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id UUID NOT NULL REFERENCES tracking_sites(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES agency_clients(id) ON DELETE CASCADE,
  method TEXT NOT NULL CHECK (method IN (
    'published_gtm_container', 'site_bundle', 'site_html', 'operator_live_check'
  )),
  evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
  verified_by TEXT NOT NULL CHECK (char_length(verified_by) BETWEEN 1 AND 200),
  verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '90 days')
);

CREATE INDEX IF NOT EXISTS idx_tracking_site_installation_verifications_site
  ON tracking_site_installation_verifications (site_id, expires_at DESC);

-- DriveAgent and DriveAgent News are the agency's own properties (coordinator
-- decision 2026-11-30): listed separately, excluded from the client rollout.
INSERT INTO measurement_auto_enrollment_designations (client_id, designation, reason, decided_by)
SELECT client.id, 'internal_property',
       'Agency-owned property; excluded from the client pixel measurement rollout',
       'migration:525'
  FROM agency_clients client
 WHERE client.id IN (
   'f7c142a6-a63f-4f75-90aa-700db68c1c76',
   'bc8a15a8-f523-4a75-a8f4-a501649bb71d'
 )
ON CONFLICT (client_id) DO NOTHING;

COMMIT;
