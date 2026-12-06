CREATE TABLE IF NOT EXISTS meta_campaign_evidence_snapshots (
  media_spend_id uuid NOT NULL REFERENCES media_spend(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES agency_clients(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL REFERENCES social_connections(id) ON DELETE CASCADE,
  account_id text NOT NULL,
  campaign_id text NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now(),
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence)='object'),
  PRIMARY KEY (media_spend_id, client_id, start_date, end_date),
  CHECK (end_date >= start_date AND end_date-start_date <= 31)
);
