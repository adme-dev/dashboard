# Included 360 measurement for installed pixels

Every client whose XeroFlow pixel is installed gets 360 measurement as an
included service. "360 measurement" is the tenant-scoped `persona.identity`
entitlement: the Persona signal ledger, profiles, cohorts and internal
aggregate measurement.

## What enrolment does and does not do

Enrolment inserts one `client_feature_entitlements` row
(`persona.identity`, `active`, source `pixel_measurement_included`, limits
`{"included":true,"scope":"internal_measurement"}`) and an append-only
receipt in `measurement_auto_enrollment_receipts`.

It does **not** change billing plans or subscriptions, `lead_capture_mode`,
`crm.core`/full CRM, consent, retention, measurement profile delivery
(`enabled`/`environment`), conversion destinations, audience authorisation or
exports. Audience export still needs client authorisation, two approvals,
`audience.*` entitlements and marketing consent. Portal Customer 360 views
remain gated on full CRM.

## Installation evidence

A site is installed when it is active, its client is active, and either:

- in the last 14 days it received events whose browser `Origin` is one of the
  site's own `allowed_origins` from at least 3 distinct anonymous visitors, or
- it has a current row in `tracking_site_installation_verifications`
  (published client GTM container, site bundle or HTML containing the site's
  write key, or an operator live check; expires after 90 days). A verified
  site qualifies even with no traffic in the window.

Silence alone never labels a site removed. An issued write key with no traffic
is not an installation. Multi-site groups enrol once per client tenant.

Eligibility is re-evaluated inside every grant transaction, with the client,
its sites and their verifications share-locked through commit. A site
deactivated, re-pointed or de-verified after discovery cannot be granted on
stale evidence; if no site still qualifies, nothing is written.

## Decisions that are preserved

The client is skipped (receipt `skipped_opt_out`) when any of these exist:

- a `persona.identity` row in any status (an existing pilot or agency
  enrolment is kept exactly as it is, including its limits);
- a `client_entitlement_overrides` row for `persona.identity`;
- a measurement profile with `desired_enabled = false` or
  `desired_state_source = 'explicit_opt_out'`;
- a `measurement_auto_enrollment_designations` row (agency-owned properties,
  e.g. DriveAgent and DriveAgent News);
- an earlier `enabled` or `rolled_back` receipt for the client. A grant that
  was later removed or rolled back stays removed.

Each grant and its `enabled` receipt commit together or not at all.

Collection honours billing overrides: a suspension override stops new
signals even if an included row is active. Visitors whose tracking consent is
denied (explicit choice or EU/UK default) get no Persona signal; their consent
snapshot is still recorded as evidence.

## Automatic path

`/api/cron/tracking-retention` (pages-cron, daily 03:45 UTC) runs
`reconcileIncludedMeasurementEnrollment` after retention, **only when
`measurement_auto_enrollment_settings.auto_enabled` is true** (migration 526,
default false) and enrolling at most `max_per_run` (default 5) new clients per
logical tick (batch `auto-YYYY-MM-DD`). The cap is enforced atomically across
retries and overlapping invocations. The cron pre-check reads the switch
through the uncached database path, and every grant re-reads the switch and
cap under lock, so a disarm or cap reduction committed before a claim applies
to that claim. Grants that already committed are not undone. Arm it only after the staged operator batches are complete:

```sql
UPDATE measurement_auto_enrollment_settings
   SET auto_enabled = TRUE, updated_by = '<operator>', updated_at = NOW();
```

Disarm with `auto_enabled = FALSE`. The cron runs, before the 03:55
`persona-tier-recompute`. It only scans undecided clients, takes a per-client
advisory lock, and the unique `enabled` receipt makes retries and concurrent
runs idempotent. Its result is in the cron response under
`measurementEnrollment`. Failures never block retention.

## Migrations

525 (receipts, designations, installation verifications), 526 (arm switch,
default off) and 527 (drops the receipt site foreign key, so deleting a
tracking site keeps its receipts) are all additive and idempotent. Apply all
three before deploying the code.

## Controlled batches

```bash
export DATABASE_URL=...            # production
pnpm exec tsx --tsconfig .nuxt/tsconfig.server.json scripts/measurement-auto-enroll.ts                       # inventory
pnpm exec tsx --tsconfig .nuxt/tsconfig.server.json scripts/measurement-auto-enroll.ts --dry-run --clients <ids>
MEASUREMENT_AUTO_ENROLL_CONFIRM=apply \
  pnpm exec tsx --tsconfig .nuxt/tsconfig.server.json scripts/measurement-auto-enroll.ts --apply --batch <label> --clients <ids>
```

Receipts hold site ids, origins, counts and timestamps only.

## Rollback

```bash
MEASUREMENT_AUTO_ENROLL_CONFIRM=rollback \
  pnpm exec tsx --tsconfig .nuxt/tsconfig.server.json scripts/measurement-auto-enroll.ts --rollback --batch <label>
```

This suspends only entitlements that batch created and that are still
`pixel_measurement_included`/`active`, and appends `rolled_back` receipts. A
suspended row is a preserved decision, so the cron will not re-enable it. To
stop automatic enrolment entirely, revert the reconcile call in
`server/api/cron/tracking-retention.post.ts`. Migration 525 is additive and
safe to leave in place. Signals already written stay under existing retention.

## Capacity

The ledger writes about one `crm_customer_signals` row per permitted event.
At fleet volume (~100k events/day) that is roughly 3M rows, or about 2.5 GB,
per month. No signal retention job exists. Watch database size and the
`persona-tier-recompute` duration after each batch.
