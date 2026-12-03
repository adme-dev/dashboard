CREATE TABLE IF NOT EXISTS banner_shape_presets (
  id UUID PRIMARY KEY,
  client_id UUID REFERENCES agency_clients(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  style JSONB NOT NULL,
  created_by UUID REFERENCES team_members(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS banner_shape_presets_by_client ON banner_shape_presets(client_id, created_at DESC);
