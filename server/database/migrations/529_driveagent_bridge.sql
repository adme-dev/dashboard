BEGIN;

-- Preserve every source admitted by migration 412. Validate with a weaker lock
-- after installing the new check atomically.
ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_source_check;
ALTER TABLE leads ADD CONSTRAINT leads_source_check CHECK (
  source IN ('meta','google','manual','webhook','csv','email','qr','page_studio','driveagent')
  OR source ~ '^future_[a-z][a-z0-9_]{0,23}$'
) NOT VALID;

CREATE UNIQUE INDEX IF NOT EXISTS tracking_sites_client_site ON tracking_sites(client_id, id);
CREATE TABLE IF NOT EXISTS driveagent_bridge_links (
  client_id uuid PRIMARY KEY REFERENCES agency_clients(id) ON DELETE CASCADE,
  tracking_site_id uuid NOT NULL UNIQUE,
  driveagent_dealer_id uuid NOT NULL UNIQUE,
  driveagent_dealer_code text NOT NULL UNIQUE CHECK (driveagent_dealer_code = lower(driveagent_dealer_code)),
  domain text NOT NULL UNIQUE CHECK (domain = lower(domain)),
  outbound_owner text NOT NULL DEFAULT 'driveagent' CHECK (outbound_owner IN ('driveagent','xeroflow')),
  created_by uuid NOT NULL REFERENCES team_members(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (client_id,tracking_site_id) REFERENCES tracking_sites(client_id,id) ON DELETE CASCADE
);

-- Compact idempotency tombstones contain no contact, click or browser identifiers.
CREATE TABLE IF NOT EXISTS driveagent_bridge_receipts (
  client_id uuid NOT NULL REFERENCES driveagent_bridge_links(client_id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('event','enquiry')),
  event_digest text NOT NULL,
  enquiry_digest text,
  permitted boolean NOT NULL,
  attributed boolean NOT NULL,
  duplicates integer NOT NULL DEFAULT 0,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id,kind,event_digest),
  UNIQUE (client_id,enquiry_digest)
);
CREATE INDEX IF NOT EXISTS driveagent_receipts_recent ON driveagent_bridge_receipts(client_id,received_at);

COMMIT;

ALTER TABLE leads VALIDATE CONSTRAINT leads_source_check;
