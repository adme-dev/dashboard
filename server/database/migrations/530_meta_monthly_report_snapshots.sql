-- Migration 530: Persist verified monthly Meta campaign & dealer-scoped account
-- engagement snapshots so Cloudflare Pages production reports can serve complete,
-- reconciled reach, link clicks, landing-page views and actions when datacenter
-- egress receives empty HTTP 200 responses from Meta under development_access.
--
-- Additive only. Existing campaign rows remain unsynced (meta_detail_synced_at IS NULL)
-- until populated by a Meta spend sync, so endpoints fail closed on unverified rows.

ALTER TABLE media_spend
  ADD COLUMN IF NOT EXISTS meta_detail_synced_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS meta_actions JSONB,
  ADD COLUMN IF NOT EXISTS meta_action_values JSONB,
  ADD COLUMN IF NOT EXISTS meta_thruplay_actions JSONB,
  ADD COLUMN IF NOT EXISTS meta_account_currency VARCHAR(3);

CREATE TABLE IF NOT EXISTS meta_monthly_account_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id UUID NOT NULL REFERENCES social_connections(id) ON DELETE CASCADE,
  period VARCHAR(7) NOT NULL,
  campaign_ids_key TEXT NOT NULL,
  campaign_ids TEXT[] NOT NULL,
  account_name TEXT,
  account_currency VARCHAR(3),
  spend NUMERIC(12,2) NOT NULL DEFAULT 0,
  impressions INTEGER NOT NULL DEFAULT 0,
  reach INTEGER,
  frequency NUMERIC(12,6),
  clicks INTEGER NOT NULL DEFAULT 0,
  link_clicks INTEGER NOT NULL DEFAULT 0,
  landing_page_views INTEGER NOT NULL DEFAULT 0,
  video_views INTEGER NOT NULL DEFAULT 0,
  video_thruplay INTEGER NOT NULL DEFAULT 0,
  actions JSONB,
  action_values JSONB,
  thruplay_actions JSONB,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (connection_id, period, campaign_ids_key)
);

CREATE INDEX IF NOT EXISTS idx_meta_monthly_account_snapshots_lookup
  ON meta_monthly_account_snapshots (connection_id, period);
