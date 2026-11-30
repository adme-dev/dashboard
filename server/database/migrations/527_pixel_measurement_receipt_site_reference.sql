-- Receipts are append-only audit records. The ON DELETE SET NULL foreign key
-- on site_id issued an UPDATE that the append-only trigger rejects, which
-- blocked deleting any tracking site that had a receipt. Keep the site id as
-- a plain historical reference instead (the client FK still cascades).

BEGIN;

ALTER TABLE measurement_auto_enrollment_receipts
  DROP CONSTRAINT IF EXISTS measurement_auto_enrollment_receipts_site_id_fkey;

COMMENT ON COLUMN measurement_auto_enrollment_receipts.site_id IS
  'Historical tracking site reference at decision time; intentionally not a foreign key so receipts stay immutable when a site is deleted.';

COMMIT;
