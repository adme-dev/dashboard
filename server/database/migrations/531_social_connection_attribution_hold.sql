-- Migration 531: An explicitly unassigned provider account stays unassigned.
-- Clearing an account link records attribution_hold. Spend sync and name-based
-- auto-map cannot attach a client while the hold is set. An explicit remap
-- clears the hold in the same update that sets social_connections.client_id.
-- This migration does not name a client or a provider account.

ALTER TABLE social_connections
  ADD COLUMN IF NOT EXISTS attribution_hold boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN social_connections.attribution_hold IS
  'True when this provider account was explicitly left unassigned. Spend sync and name matching must not attach a client until an explicit remap clears the hold.';

CREATE OR REPLACE FUNCTION social_connection_attribution_hold_keeps_client_null()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.attribution_hold THEN
    NEW.client_id := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS social_connections_attribution_hold ON social_connections;
CREATE TRIGGER social_connections_attribution_hold
  BEFORE INSERT OR UPDATE ON social_connections
  FOR EACH ROW
  EXECUTE FUNCTION social_connection_attribution_hold_keeps_client_null();

CREATE OR REPLACE FUNCTION media_spend_respects_attribution_hold()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  held boolean;
BEGIN
  IF NEW.connection_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT attribution_hold INTO held
    FROM social_connections
   WHERE id = NEW.connection_id;
  IF COALESCE(held, false) THEN
    NEW.client_id := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS media_spend_attribution_hold ON media_spend;
CREATE TRIGGER media_spend_attribution_hold
  BEFORE INSERT OR UPDATE OF client_id, connection_id ON media_spend
  FOR EACH ROW
  EXECUTE FUNCTION media_spend_respects_attribution_hold();

CREATE OR REPLACE FUNCTION ad_account_map_respects_attribution_hold()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  held boolean;
BEGIN
  SELECT attribution_hold INTO held
    FROM social_connections
   WHERE id = NEW.connection_id;
  IF COALESCE(held, false) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS ad_account_client_map_attribution_hold ON ad_account_client_map;
CREATE TRIGGER ad_account_client_map_attribution_hold
  BEFORE INSERT OR UPDATE ON ad_account_client_map
  FOR EACH ROW
  EXECUTE FUNCTION ad_account_map_respects_attribution_hold();
