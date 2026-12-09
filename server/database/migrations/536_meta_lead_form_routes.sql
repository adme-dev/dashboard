CREATE TABLE IF NOT EXISTS meta_lead_form_routes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id TEXT NOT NULL UNIQUE CHECK (page_id ~ '^\d+$'),
  page_client_id UUID NOT NULL REFERENCES agency_clients(id) ON DELETE CASCADE,
  lead_client_id UUID NOT NULL REFERENCES agency_clients(id) ON DELETE CASCADE,
  route_all_forms BOOLEAN NOT NULL DEFAULT FALSE,
  form_ids TEXT[],
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_meta_lead_form_routes_scope CHECK (
    (route_all_forms = TRUE AND form_ids IS NULL)
    OR (route_all_forms = FALSE AND form_ids IS NOT NULL AND cardinality(form_ids) >= 1)
  )
);

CREATE INDEX IF NOT EXISTS idx_meta_lead_form_routes_enabled_page
  ON meta_lead_form_routes (page_id)
  WHERE enabled = TRUE;
