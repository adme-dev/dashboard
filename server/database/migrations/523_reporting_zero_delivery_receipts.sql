-- Reviewed provider evidence for zero spend, clicks and impressions in an account.
-- A receipt says nothing about attributed conversions or other accounts.
CREATE TABLE IF NOT EXISTS reporting_zero_delivery_receipts (
  client_id uuid NOT NULL REFERENCES agency_clients(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL REFERENCES social_connections(id) ON DELETE CASCADE,
  account_id text NOT NULL,
  first_day date NOT NULL,
  last_day date NOT NULL CHECK (last_day >= first_day),
  evidence_sha256 text NOT NULL CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  verified_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, connection_id, account_id, first_day, last_day)
);
