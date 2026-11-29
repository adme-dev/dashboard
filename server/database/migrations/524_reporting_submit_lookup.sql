-- A report starts with form submissions and uses the existing session index
-- to find earlier vehicle views. Build without blocking tracking inserts.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tracking_events_reporting_submits
  ON tracking_events(client_id, received_at)
  WHERE event_name = 'form_submit' AND session_id IS NOT NULL AND occurred_at IS NOT NULL;
