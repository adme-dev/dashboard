BEGIN;

-- Reporting-only permission over an identified parent campaign and local dates.
-- Never use this table to resolve account ownership, billing, or write access.
CREATE TABLE IF NOT EXISTS paid_campaign_report_grants (
  client_id uuid NOT NULL REFERENCES agency_clients(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES agency_clients(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL REFERENCES social_connections(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('google_ads', 'meta')),
  account_id text NOT NULL CHECK (account_id ~ '^[0-9]{1,32}$'),
  campaign_id text NOT NULL CHECK (campaign_id ~ '^[0-9]{1,32}$'),
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  PRIMARY KEY (client_id, connection_id, campaign_id, starts_on),
  CHECK (client_id <> owner_id),
  CHECK (ends_on >= starts_on AND date_trunc('month', starts_on::timestamp) = date_trunc('month', ends_on::timestamp))
);

COMMIT;
