BEGIN;

-- This grant is managed independently from app runtime privileges. No route creates or updates it.
CREATE TABLE IF NOT EXISTS vehicle_search_hosted_grants (
  id uuid PRIMARY KEY,
  site_id uuid NOT NULL UNIQUE REFERENCES tracking_sites(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES agency_clients(id) ON DELETE CASCADE,
  dealer_id uuid NOT NULL,
  hostname text NOT NULL,
  app_hostname text NOT NULL,
  db_role name NOT NULL,
  read_enabled boolean NOT NULL DEFAULT false,
  events_enabled boolean NOT NULL DEFAULT false,
  withdrawal_enabled boolean NOT NULL DEFAULT false,
  CHECK (NOT events_enabled OR withdrawal_enabled)
);

-- Serialize revocations with readers and writers without granting the app UPDATE on this table.
CREATE OR REPLACE FUNCTION vehicle_search_lock_hosted_grant() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(OLD.id::text, 0));
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.site_id IS DISTINCT FROM OLD.site_id
    OR NEW.client_id IS DISTINCT FROM OLD.client_id OR NEW.dealer_id IS DISTINCT FROM OLD.dealer_id
    OR NEW.hostname IS DISTINCT FROM OLD.hostname OR NEW.app_hostname IS DISTINCT FROM OLD.app_hostname
    OR NEW.db_role IS DISTINCT FROM OLD.db_role THEN
    RAISE EXCEPTION 'Vehicle search grant scope is immutable';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS vehicle_search_lock_hosted_grant ON vehicle_search_hosted_grants;
CREATE TRIGGER vehicle_search_lock_hosted_grant BEFORE UPDATE OR DELETE ON vehicle_search_hosted_grants
FOR EACH ROW EXECUTE FUNCTION vehicle_search_lock_hosted_grant();

-- Audit only bounded outcomes by scope and UTC day, without payloads or user identity.
CREATE TABLE IF NOT EXISTS vehicle_search_hosted_audit (
  grant_id uuid NOT NULL REFERENCES vehicle_search_hosted_grants(id) ON DELETE RESTRICT,
  audit_day date NOT NULL,
  channel text NOT NULL CHECK (channel IN ('intake', 'read')),
  outcome text NOT NULL CHECK (outcome IN ('accepted','duplicate','suppressed','withdrawn','identity_conflict','paused','read')),
  count bigint NOT NULL DEFAULT 1 CHECK (count > 0),
  PRIMARY KEY (grant_id, audit_day, channel, outcome)
);

CREATE TABLE IF NOT EXISTS vehicle_search_sessions (
  site_id uuid NOT NULL REFERENCES tracking_sites(id) ON DELETE CASCADE,
  environment text NOT NULL CHECK (environment IN ('qa', 'internal')),
  scope_id uuid NOT NULL,
  search_id uuid NOT NULL,
  withdrawn boolean NOT NULL DEFAULT false,
  PRIMARY KEY (site_id, environment, scope_id, search_id)
);

-- Claims outlive withdrawal redaction and carry only digests of opaque event identity.
CREATE TABLE IF NOT EXISTS vehicle_search_event_claims (
  site_id uuid NOT NULL REFERENCES tracking_sites(id) ON DELETE CASCADE,
  environment text NOT NULL CHECK (environment IN ('qa', 'internal')),
  scope_id uuid NOT NULL,
  event_digest text NOT NULL CHECK (event_digest ~ '^[a-f0-9]{64}$'),
  payload_digest text NOT NULL CHECK (payload_digest ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY (site_id, environment, scope_id, event_digest)
);

CREATE TABLE IF NOT EXISTS vehicle_search_events (
  site_id uuid NOT NULL,
  environment text NOT NULL CHECK (environment IN ('qa', 'internal')),
  scope_id uuid NOT NULL,
  search_id uuid NOT NULL,
  event_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('search_completed', 'search_failed', 'vehicle_opened', 'comparison_viewed')),
  -- An empty key denotes the single event of its kind for this search.
  listing_key text NOT NULL DEFAULT '',
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  result_count integer CHECK (result_count >= 0),
  duration_ms integer CHECK (duration_ms >= 0),
  PRIMARY KEY (site_id, environment, scope_id, event_id),
  UNIQUE (site_id, environment, scope_id, search_id, event_type, listing_key),
  FOREIGN KEY (site_id, environment, scope_id, search_id) REFERENCES vehicle_search_sessions(site_id, environment, scope_id, search_id) ON DELETE CASCADE,
  CHECK ((event_type = 'vehicle_opened') = (listing_key <> '')),
  CHECK ((event_type = 'search_completed') = (result_count IS NOT NULL AND duration_ms IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS vehicle_search_period
  ON vehicle_search_events(site_id, environment, scope_id, occurred_at);

-- Written by a separately authorized reconciliation process. No HTTP route writes these claims.
CREATE TABLE IF NOT EXISTS vehicle_search_coverage (
  site_id uuid NOT NULL REFERENCES tracking_sites(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES agency_clients(id) ON DELETE CASCADE,
  dealer_id uuid NOT NULL,
  hostname text NOT NULL,
  environment text NOT NULL CHECK (environment IN ('qa', 'internal')),
  source text NOT NULL CHECK (source IN ('search', 'outcomes')),
  authority text NOT NULL,
  from_date date NOT NULL,
  to_date date NOT NULL,
  covered_through timestamptz NOT NULL,
  verified_at timestamptz NOT NULL,
  PRIMARY KEY (site_id, client_id, dealer_id, hostname, environment, source, from_date, to_date),
  CHECK ((source = 'search' AND authority = 'collector_reconciliation')
    OR (source = 'outcomes' AND authority = 'receipt_reconciliation')),
  CHECK (to_date - from_date BETWEEN 1 AND 366),
  CHECK (covered_through >= (to_date::timestamp AT TIME ZONE 'Australia/Melbourne')
    AND verified_at >= covered_through)
);

CREATE TABLE IF NOT EXISTS vehicle_search_openai_ads_exports (
  site_id uuid NOT NULL REFERENCES tracking_sites(id) ON DELETE CASCADE,
  environment text NOT NULL CHECK (environment IN ('qa','internal')),
  from_date date NOT NULL,
  to_date date NOT NULL,
  exported_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  metrics jsonb NOT NULL,
  account_id text NOT NULL,
  campaign_id text NOT NULL,
  currency text NOT NULL,
  PRIMARY KEY (site_id, environment, from_date, to_date, account_id, campaign_id, currency),
  CHECK (from_date < to_date)
);

COMMIT;
