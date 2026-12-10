-- Store Google Ads conversion-category splits per campaign month.
-- Nullable & additive: existing campaign rows remain NULL until the next Google spend sync.
ALTER TABLE media_spend
  ADD COLUMN IF NOT EXISTS google_conversion_breakdown JSONB,
  ADD COLUMN IF NOT EXISTS google_form_leads NUMERIC,
  ADD COLUMN IF NOT EXISTS google_call_clicks NUMERIC,
  ADD COLUMN IF NOT EXISTS google_directions NUMERIC,
  ADD COLUMN IF NOT EXISTS google_conversion_breakdown_synced_at TIMESTAMPTZ;
