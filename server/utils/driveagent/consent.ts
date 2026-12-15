import { createHash } from 'node:crypto'
import type { LeadTransactionClient } from '../leads/db'
import { hashPersonaSubject } from '../persona/signalLedger'
import { bridgeConsent, type BridgeMessage } from './contract'

type Consent = ReturnType<typeof bridgeConsent>
type Restrictions = Record<'tracking' | 'analytics' | 'marketing', boolean>
type ConsentLookup = Restrictions & {
  profile_id: string | null
  stale: boolean
  decided_after_event: boolean
  tracking_suppressed: boolean
  analytics_suppressed: boolean
  marketing_suppressed: boolean
}
type Withdrawal = Record<keyof Restrictions, 'denied' | 'unknown'>

function explicitWithdrawal(consent: BridgeMessage['consent']): Withdrawal | null {
  if (!consent || (consent.tracking && consent.analytics && consent.marketing)) return null
  return {
    tracking: consent.tracking ? 'unknown' : 'denied',
    analytics: consent.analytics ? 'unknown' : 'denied',
    marketing: consent.marketing ? 'unknown' : 'denied'
  }
}

export async function resolveBridgeConsent(
  db: LeadTransactionClient,
  clientId: string,
  message: BridgeMessage,
  requiresExplicitConsent: boolean
) {
  const snapshot = bridgeConsent(message)
  const subjects = await Promise.all([
    ...(message.anonymous_id ? [hashPersonaSubject(clientId, 'anon', message.anonymous_id)] : []),
    ...(message.session_id ? [hashPersonaSubject(clientId, 'session', message.session_id)] : [])
  ])
  const denied = { ...snapshot, tracking: 'denied', analytics: 'denied', marketing: 'denied' } as const
  // An enquiry can still be captured without a stable subject for consent matching.
  if (!subjects.length) return { effective: denied, evidence: null, withdrawal: null, subjects, profileId: null }

  // Take the locks in deterministic order for messages sharing a subject or profile.
  // Read in a separate statement so a waiter sees the preceding transaction's consent.
  await db.query(
    `SELECT pg_advisory_xact_lock(hashtextextended(lock_key, 0))
       FROM (
         SELECT 'driveagent-consent:subject:' || subject AS lock_key FROM unnest($2::text[]) AS subject
         UNION
         SELECT 'driveagent-consent:profile:' || client_id::text || ':' || profile_id::text
           FROM crm_identity_keys
          WHERE client_id = $1 AND identity_type = 'browser' AND identity_hash = ANY($2::text[])
         ORDER BY 1
       ) AS locks`,
    [clientId, subjects]
  )

  const result = await db.query(
    `WITH profiles AS (
       SELECT DISTINCT profile_id FROM crm_identity_keys
       WHERE client_id = $1 AND identity_type = 'browser' AND identity_hash = ANY($2::text[])
     ), known_subjects AS (
       SELECT subject FROM unnest($2::text[]) AS subject
       UNION
       SELECT identity_hash FROM crm_identity_keys
       WHERE client_id = $1 AND identity_type = 'browser' AND profile_id IN (SELECT profile_id FROM profiles)
     ), history AS (
       SELECT h.tracking, h.analytics, h.marketing,
              CASE WHEN h.decision_method IN ('driveagent_bridge', 'driveagent_withdrawal') THEN h.occurred_at
                   WHEN pg_input_is_valid(h.evidence->>'cookieUpdatedAt', 'timestamptz')
                   THEN LEAST(h.occurred_at, (h.evidence->>'cookieUpdatedAt')::timestamptz)
              END AS decided_at
       FROM crm_consent_history h
       WHERE h.client_id = $1 AND h.consent_source = 'explicit_cookie'
         AND (h.subject_hash IN (SELECT subject FROM known_subjects) OR h.profile_id IN (SELECT profile_id FROM profiles))
     ), applicable AS (
       SELECT DISTINCT ON (purpose) purpose, decision
       FROM history h
       CROSS JOIN LATERAL (VALUES ('tracking',h.tracking), ('analytics',h.analytics), ('marketing',h.marketing))
         AS category(purpose, decision)
       WHERE decided_at IS NOT NULL AND decision IN ('granted','denied')
         AND ($3::timestamptz IS NULL OR (
           decision = 'denied' AND decided_at >= LEAST($3::timestamptz, $4::timestamptz)
         ))
       ORDER BY purpose, decided_at DESC, (decision = 'denied') DESC
     ), suppressed AS (
       SELECT purpose, channel, destination FROM crm_persona_current_suppressions
       WHERE client_id = $1
         AND (subject_hash IN (SELECT subject FROM known_subjects) OR profile_id IN (SELECT profile_id FROM profiles))
     )
     SELECT (SELECT profile_id FROM profiles WHERE (SELECT count(*) FROM profiles) = 1) AS profile_id,
            COALESCE($3::timestamptz > $4::timestamptz, false) AS decided_after_event,
            EXISTS (SELECT 1 FROM history WHERE $3::timestamptz IS NOT NULL
                      AND decided_at > LEAST($3::timestamptz, $4::timestamptz)) AS stale,
            EXISTS (SELECT 1 FROM applicable WHERE purpose = 'tracking' AND decision = 'denied')
              OR EXISTS (SELECT 1 FROM history WHERE $3::timestamptz IS NULL
                           AND tracking = 'denied' AND decided_at >= $4::timestamptz) AS tracking,
            EXISTS (SELECT 1 FROM applicable WHERE purpose = 'analytics' AND decision = 'denied') AS analytics,
            EXISTS (SELECT 1 FROM applicable WHERE purpose = 'marketing' AND decision = 'denied') AS marketing,
            EXISTS (SELECT 1 FROM suppressed WHERE purpose IN ('tracking','all')
                      AND channel = 'all' AND destination = 'all') AS tracking_suppressed,
            EXISTS (SELECT 1 FROM suppressed WHERE purpose IN ('analytics','all')
                      AND channel = 'all' AND destination = 'all') AS analytics_suppressed,
            EXISTS (SELECT 1 FROM suppressed WHERE purpose IN ('marketing','all')
                      AND channel IN ('ads','all')) AS marketing_suppressed`,
    [clientId, subjects, message.consent?.updatedAt ?? null, message.occurred_at]
  )
  const restrictions = result.rows?.[0] as ConsentLookup | undefined
  if (!restrictions) throw new Error('Bridge consent lookup unavailable')

  const withdrawal = explicitWithdrawal(message.consent)
  const newestApplicable: Consent = restrictions.tracking || snapshot.tracking === 'denied'
    ? denied
    : {
        ...snapshot,
        analytics: restrictions.analytics ? 'denied' : snapshot.analytics,
        marketing: restrictions.marketing ? 'denied' : snapshot.marketing
      }
  // A post-event snapshot supplies withdrawal evidence only. Its true flags
  // cannot establish that the original event carried any authorised purposes.
  const effective: Consent = restrictions.tracking_suppressed || restrictions.decided_after_event
    || (requiresExplicitConsent && !message.consent)
    ? denied
    : {
        ...newestApplicable,
        analytics: restrictions.analytics_suppressed ? 'denied' : newestApplicable.analytics,
        marketing: restrictions.marketing_suppressed ? 'denied' : newestApplicable.marketing
      }
  // Keep the evidence ordered for other ledger consumers, including when timestamps tie.
  const evidence = message.consent && !restrictions.stale && !restrictions.decided_after_event ? newestApplicable : null
  return { effective, evidence, withdrawal, subjects, profileId: restrictions.profile_id }
}

export async function recordBridgeConsent(
  db: LeadTransactionClient,
  clientId: string,
  message: BridgeMessage,
  evidenceId: string,
  { effective, evidence, withdrawal, subjects, profileId }: Awaited<ReturnType<typeof resolveBridgeConsent>>,
  { withdrawalOnly = false } = {}
) {
  const fullEvidence = withdrawalOnly ? null : evidence
  const choice = fullEvidence ?? withdrawal
  if (!message.consent || !choice) return
  const { updatedAt } = message.consent
  const { tracking, analytics, marketing } = choice
  const snapshotHash = createHash('sha256').update(JSON.stringify([tracking, analytics, marketing, updatedAt])).digest('hex')

  // A withdrawal carried by a retry can only add denials. Its signed decision time
  // can be later than the original event. Receipt time never enters consent ordering.
  await db.query(
    `INSERT INTO crm_consent_history (
       client_id, profile_id, subject_hash, snapshot_hash, tracking, analytics, marketing,
       consent_source, region, source_event_id, occurred_at, decision_method
     )
     SELECT $1, $10, subject, $3, $4, $5, $6, 'explicit_cookie', $7, $8, $9::timestamptz, $11
       FROM unnest($2::text[]) AS subject
      WHERE NOT EXISTS (
        SELECT 1 FROM crm_consent_history h
        WHERE h.client_id = $1 AND h.subject_hash = subject AND h.profile_id IS NOT DISTINCT FROM $10
          AND h.decision_method IN ('driveagent_bridge', 'driveagent_withdrawal')
          AND h.occurred_at = $9::timestamptz
          AND ($4 = 'unknown' OR h.tracking = $4)
          AND ($5 = 'unknown' OR h.analytics = $5)
          AND ($6 = 'unknown' OR h.marketing = $6)
      )
     ON CONFLICT (client_id, subject_hash, snapshot_hash, source_event_id) DO NOTHING`,
    [clientId, subjects, snapshotHash, tracking, analytics, marketing, effective.region,
      evidenceId, updatedAt, profileId, fullEvidence ? 'driveagent_bridge' : 'driveagent_withdrawal']
  )
}

export function bridgeAttributionForConsent(
  attribution: BridgeMessage['attribution'],
  consent: Consent
): BridgeMessage['attribution'] {
  const allowed = { ...attribution }
  if (consent.marketing !== 'granted') {
    delete allowed.gclid
    delete allowed.gbraid
    delete allowed.wbraid
    delete allowed.fbclid
    delete allowed.fbc
    delete allowed.fbp
    delete allowed.ttclid
  }
  if (consent.analytics !== 'granted') delete allowed.ga_client_id
  return allowed
}
