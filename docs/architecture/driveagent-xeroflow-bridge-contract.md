# DriveAgent → XeroFlow dealer measurement bridge v1

This contract covers the XeroFlow receiver and both MCP surfaces. The DriveAgent sender is a separate release. Dashboard discovery used main at `1faaedba6` (PRs 1058, 1061 and 1062). Sender field mappings use driveagent-dealer-platform main at `2573791e5aa416dcd20005f339ffb0acddf7c688`. Its local checkout was on `32922abd5`. The local graph reported a different source revision and tracked edits. Neither repository's GitHub wiki was accessible through its wiki remote. Current source governs the protocol.

## Transport

Send one UTF-8 JSON object (no BOM, maximum 16,384 bytes) via HTTPS POST to `/api/internal/driveagent/bridge`. Use `Content-Type: application/json`. Set `X-DriveAgent-Timestamp` to Unix seconds as ten ASCII decimal digits. Set `X-DriveAgent-Signature` to `v1=` followed by the lowercase hex HMAC-SHA256 of this byte sequence:

```text
UTF8("driveagent-bridge.v1." + timestamp + ".") || raw_json_bytes
```

Use the literal UTF-8 value of `DRIVEAGENT_BRIDGE_HMAC_SECRET` as the HMAC key. Provision a dedicated high-entropy secret of at least 32 bytes into each platform's server environment. The receiver accepts up to 300 seconds of clock skew. Serialize once, sign and send those same bytes. Re-sign retries with the current timestamp and the original message identity. Authentication uses a constant-time comparison. A bearer token alone grants no access. Never log bodies, HMACs, identity hashes, signatures or customer attribution.

## Body

The runtime contract is `server/utils/driveagent/contract.ts`. Both variants reject unknown properties at every level. Optional fields are omitted. Only `country` and `consent` accept null.

| Field | Required value |
|---|---|
| version, kind | Literal integer 1 and either event or enquiry |
| dealer_id, dealer_code, domain | Server-resolved dealer UUID, lowercase code (1–80 alphanumeric, underscore or hyphen, first alphanumeric), lowercase public DNS hostname, maximum 253 characters |
| outbound_owner | driveagent or xeroflow, independently read from trusted sender configuration |
| event_id | Shared stable ID, 1–128 ASCII letters, digits, underscore, dot, colon or hyphen |
| occurred_at | ISO 8601 datetime with UTC designator or numeric offset, taken from the durable source |
| country | Trusted visitor region as two uppercase letters, or null when unavailable |
| consent | Explicit visitor decision object with boolean tracking, analytics and marketing, and ISO datetime updatedAt. Send null for regional default. Never drop an explicit denial while translating a snapshot. |
| session_id | Optional opaque identifier, same syntax as event_id |
| attribution | Optional closed object. Optional keys are gclid, gbraid, wbraid, fbclid, fbc, fbp, ttclid, utm_source, utm_medium, utm_campaign, utm_content, utm_term and ga_client_id. ga_client_id follows the identifier syntax. Other values use 1–256 ASCII letters, digits, underscores, spaces or characters in `.+~:/%-`. Omit unavailable or unsafe values at source. |
| event variant | Required anonymous_id (opaque identifier) and event, one of page_view, vehicle_view, vehicle_list_view, search, filter_change, phone_click, chat_start, vehicle_comparison, form_start |
| enquiry variant | Required enquiry_id (accepted enquiry UUID). Optional anonymous_id, email_hmac and phone_hmac. Each fingerprint is exactly 64 lowercase hex digits. |

In the sender use XeroFlow's `normalizeEmailForDest(value,'meta')` and `normalizePhoneE164(value)` from `server/utils/tracking/normalize.ts`. The fingerprint service derives a lowercase hex signing key as HMAC-SHA256(master, UTF8("zeroflow:lead-submission-identity:v1")). Use the UTF-8 hex string as the next HMAC key, signing UTF8("email:" + normalizedEmail) or UTF8("phone:" + normalizedPhone). For least privilege, provision only the derived v1 key on DriveAgent, from XeroFlow's existing `LEAD_IDENTITY_HMAC_KEY`. Advertising-provider SHA hashes and bridge authentication keys are incompatible with identity matching. Omit unavailable fingerprints.

## Response and recovery

| HTTP | Response and sender action |
|---|---|
| 200 | JSON object with only status, one of accepted, duplicate or suppressed. Acknowledge the outbox row for each of these results. |
| 400 / 413 / 422 | Invalid encoding/body, oversized body or invalid schema. Quarantine for contract correction. |
| 401 / 403 | Bad or stale signature, or inactive/mismatched link. Check clocks, server secrets, tenant tuple, desired profile and delivery ownership. |
| 409 | Conflicting event/enquiry identity or identity keys. Hold for reconciliation. |
| 503 | Receiver unavailable or transaction failed. Retry with bounded backoff and alert on exhaustion. |

Errors use the framework's HTTP error envelope and fixed status messages. Timeouts are ambiguous. Retry the original identity. Database uniqueness scopes receipts to client, message kind and event ID. A second constraint binds an enquiry UUID to one receipt. Events and enquiries may share an event ID. The receiver commits the receipt, lead, identity links, signals and any eligible outbox entry atomically. Digests in receipt tombstones survive normal raw-event retention. Retries of an already accepted ID never replace its original data.

## Consent, entitlements and ownership

The explicit tracking decision controls first-party measurement. AU implicitly permits first-party tracking with analytics and marketing denied. Other regions and unknown geography default to denied. A site's explicit-consent requirement further restricts implicit tracking. A disallowed behavioural message stores only a compact receipt. A disallowed accepted enquiry enters the canonical capture inbox with empty field data, null attribution and no identity enrichment. The receiver rechecks the current persona entitlement, active client/site, profile opt-out and paused state at intake. Linking creates the included persona.identity row only when no prior entitlement, billing override, designation or explicit opt-out blocks it. CRM licensing, global privacy settings and OAuth credentials are outside the tool surface.

The default DriveAgent owner uses a backend_only XeroFlow profile. Bridge ingestion skips provider promotion and browser confirmation. XeroFlow ownership is eligible only when the signed sender agrees and has suppressed its own advertising routes. The receiver uses existing canonical mapping and destination gates, conservatively requiring both analytics and marketing before producing a conversion candidate. The current event allowlist promotes phone_click and the accepted enquiry lane can promote lead_created. A configured destination is distinct from a provider receipt.

## Campaign attribution

The signed enquiry's explicit `utm_campaign` can resolve by exact campaign ID or case-insensitive campaign name on an active, unheld provider connection owned by the linked XeroFlow client. Recognised Google, Meta and TikTok sources and signed click identifiers constrain the platform. Conflicting platform signals or an explicit unsupported source leave the campaign unresolved. A single identity across provider, account and campaign is required. The campaign fields stay empty when the tag is absent, ambiguous or conflicting. Keep the original UTM in the attribution payload. A paid click identifier can support channel classification. Campaign identification requires explicit campaign evidence. This version of the bridge does not carry the submitted URL or `gad_campaignid`.

Campaign reporting and campaign CSVs use the same evidence requirement for bridged enquiries and keep accepted CRM counts, channel and provider conversions distinct. Spend sync updates media facts and cannot fill a lead's campaign fields. Duplicate bridge messages do not revise the stored lead. The [Northern Kia runbook](../runbooks/northern-kia-campaign-attribution.md) covers the separately approved historical correction.

## Sender integration and rollout

1. Apply migration 529 to the intended environment before deploying the receiver and public write-key lookup. Supply the receiver HMAC binding and the sender's independent signing and identity-fingerprint bindings. Maintain clock synchronization.
2. Select an existing active client and tracking site with the dealer's exact HTTPS origin in its allowlist. The client measurement profile must be unbound or already bound to that site. Use the MCP configure preview, confirm the dealer identity and apply. One dealer ID, code, domain, client and site can participate in one link. Owner and tenant changes require coordinated maintenance of both platforms. Disable any old XeroFlow browser installation and allow the five-minute write-key cache to expire before enabling the sender.
3. At DriveAgent's trusted identity event persistence boundary, resolve dealer ID, code and host from the dealer context. The public identity handler may return eventId=null while background work persists. Choose body.event_id or the persisted event UUID exactly once and persist it with the outbox. Map event, identifiers.deviceId, identifiers.sessionId, context.utmSource/Medium/Campaign/Content/Term, context.gclid/fbclid/ttclid. Use only authoritative pseudonymous browser/session values. Never forward data, identifiers.email/phone, raw URLs, headers, user agent or IP.
4. On the accepted enquiry transaction, use enquiries.id and its actual creation time. Preserve the shared event_id used by routeLeadConversion. When it is absent, allocate and persist a stable source ID with the accepted row. Use accepted attribution.utm_*, gclid, gbraid, wbraid, fbclid and ttclid. Query the verified site/session evidence for any additional values. The form's session_id sent as clientId to routeLeadConversion is not sufficient evidence of a GA client ID. Only include fbc/fbp and ga_client_id when actually captured. Fingerprint contact values before leaving the sender. Reconcile replay paths by the same accepted enquiry identity.
5. The tracking-consumer queue uses eventId, dealerId, dealerCode, eventName, session.clientId, session.sessionId, consent, attribution and timestamps. For projected queue events map view_item / view_item_list to vehicle_view / vehicle_list_view. Use one authoritative producer per shared event. Do not forward hashedUserData, auditUserData or copy the queue message wholesale. Persist delivery in a retryable outbox separate from provider dispatch. No second browser tag or GTM container is required.
6. Marketing tools are marketing_diagnose_driveagent_bridge, marketing_configure_driveagent_bridge, marketing_verify_driveagent_bridge. Owner tools use the same suffixes with the owner_ prefix. Reads accept clientId. Configure adds trackingSiteId, dealerId, dealerCode, domain, optional outboundOwner (default driveagent) and optional apply (default false). The MCP Worker forwards discovery and execution to the authenticated Pages registry. Refresh the connector catalog after release.
7. Verify real seven-day receipts using the scoped verify tool. attributed_enquiries counts captured attribution. attributionMatchRate divides enquiries matching a bridged event's click ID or campaign by all accepted enquiries. The event must have the same event ID or matching anonymous ID and session within the preceding seven days. An empty window returns null for the rate. Check provider delivery separately at the configured owner. Sender rollout and live acceptance remain pending.
