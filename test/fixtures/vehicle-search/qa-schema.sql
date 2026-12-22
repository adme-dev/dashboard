-- Minimal disposable fixtures for the existing tracking and canonical lead tables.
CREATE TABLE agency_clients (id uuid PRIMARY KEY, is_active boolean NOT NULL);
CREATE TABLE tracking_sites (
  id uuid PRIMARY KEY, client_id uuid NOT NULL REFERENCES agency_clients,
  is_active boolean NOT NULL, allowed_origins text[] NOT NULL
);
CREATE TABLE driveagent_bridge_links (
  client_id uuid NOT NULL, tracking_site_id uuid NOT NULL, domain text NOT NULL,
  driveagent_dealer_id uuid NOT NULL, driveagent_dealer_code text NOT NULL,
  outbound_owner text NOT NULL, created_at timestamptz NOT NULL
);
CREATE TABLE driveagent_bridge_receipts (
  client_id uuid NOT NULL, kind text NOT NULL, enquiry_digest text NOT NULL,
  received_at timestamptz NOT NULL, duplicates integer NOT NULL,
  PRIMARY KEY(client_id,kind,enquiry_digest)
);
CREATE TABLE leads (
  id uuid PRIMARY KEY, client_id uuid NOT NULL, source text NOT NULL, source_lead_id text NOT NULL,
  submitted_at timestamptz NOT NULL, deleted_at timestamptz, is_test boolean NOT NULL
);
