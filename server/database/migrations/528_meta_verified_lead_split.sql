-- Only complete, mutually reconciled provider action families have counts.
-- Existing campaign months remain unknown until their next supported Meta sync.
ALTER TABLE media_spend
  ADD COLUMN IF NOT EXISTS meta_onsite_leads numeric,
  ADD COLUMN IF NOT EXISTS meta_website_leads numeric;
