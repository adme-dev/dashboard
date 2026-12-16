# Northern Kia campaign attribution correction

Orca items 516 and 517 cover 1–7 December 2026 inclusive in Australia/Melbourne. The XeroFlow client is Northern KIA (`0289db07-c268-44eb-9cf2-2aec55682c95`). The native DriveAgent site is `northernkia.com.au`, dealer `northern-kia` (`efb663e4-b0fd-4f5f-9488-72d207d55713`). Accepted-enquiry routing remains with DriveAgent. The read-only XeroFlow check found an active, unheld dealer-owned Google Ads account `8978410270`.

| Observation | Read-only baseline | Expected after release and approved correction |
| --- | ---: | ---: |
| XeroFlow accepted, portal-visible enquiries | 6 | 6 |
| Google-paid enquiries, based on captured channel evidence | 2 | 2 |
| Stored assignments to Google PMax `23363941649` | 2 | 0 |
| Stored assignments to Google campaign `23358844470` | 0 | 0 |
| Stored assignments to Meta `120253983840800134` | 1 | 1, awaiting campaign evidence |
| No stored campaign | 3 | 5 |
| XeroFlow PMax click and conversion facts | 304 clicks, 0 conversions | Same facts for the observed snapshot |

The two Google-linked enquiries were Contact Us submissions on 6 and 7 December. Item 516 records distinct GCLIDs and original submitted URLs carrying `gad_campaignid=23358844470`, which conflicts with the stored PMax ID. The submitted URL is evidence of a tag on the form page. Confirming an Ads campaign requires a provider-side match in the exact account. XeroFlow received channel evidence without an explicit campaign tag for these two enquiries.

The remaining stored Meta assignment has FBC and no explicit campaign tag in XeroFlow. This fits PR 1121's inference rule. The old row has no resolution provenance and the delivery snapshot cannot confirm the campaign. The campaign report evaluates it as unconfirmed. The correction tool changes only the two proven Google conflicts. Retain the Meta row for read-only evidence reconciliation. The other three leads have no campaign assignment. Two are recorded as organic Google and one as direct.

The XeroFlow client is configured for Australia/Brisbane. The read-only reconciliation found the same six enquiries and two Google-paid enquiries in Melbourne, Brisbane and UTC for this window. Use Melbourne for the correction tool. Any proposed timezone setting change has its own scope.

## DAN release sequence

1. Fetch current Dashboard `origin/main`. Review the integrated diff and exact commit checks. If PR 1143 is merged first, resolve the bridge overlap so its effective-consent filter still precedes attribution normalization and campaign resolution. Rerun signed retry and consent-withdrawal tests and this PR's PostgreSQL suite together. PR 1139 currently credits verified native Google CRM evidence for its weekly metric and includes bridged enquiries in its CRM denominator. Verify the integrated reporting contracts if that PR also merges first.
2. Run the guarded XeroFlow release against the current, approved source and the `agency-dashboard` Pages project. Record the source commit, latest main commit and deployment ID. Follow the repository's `pnpm deploy:check` and approved Pages release process. Verify the deployed host and QR Codes navigation alongside the campaign reporting surface. Keep the December 8 one-off campaign backfill retired. The spend resync job only rehydrates media facts, and a signed bridge retry leaves an accepted enquiry unchanged.
3. In the authorised environment, prepare the connection variables below. Verify the intended Neon branch, database, role, and endpoint through existing deployment records. The tool compares both connection hostnames against the independently attested host values. Use a read-only role for DriveAgent in every mode. Use a read-only XeroFlow role for preview and an authorised XeroFlow writer only for an approved apply or rollback. Supply credentials through the approved environment and keep the command output internal.

   | Variable | Connection |
   | --- | --- |
   | `NORTHERN_KIA_XEROFLOW_DB` | Intended XeroFlow database URL |
   | `NORTHERN_KIA_XEROFLOW_HOST` | Attested XeroFlow endpoint hostname |
   | `NORTHERN_KIA_DRIVEAGENT_READONLY_DB` | Intended DriveAgent URL with a read-only role |
   | `NORTHERN_KIA_DRIVEAGENT_HOST` | Attested DriveAgent endpoint hostname |

4. Run `node --import tsx scripts/reporting/repair-northern-kia-attribution.ts preview`. An XeroFlow-only preview is aggregate-only and issues no token. A write-ready preview must show `sourceVerified: true`, exactly two candidates, `currentState: original` and the before/after counts above. The tool matches the original enquiry UUIDs inside the process, checks the original page tags and verifies dates and current values. If the pair or scope differs, stop and reconcile. This dispatch verified the XeroFlow-only preview. The available source database access did not establish a fresh DriveAgent identity join.
5. After separate data-change approval, run `node --import tsx scripts/reporting/repair-northern-kia-attribution.ts apply <applyToken>` with the same attested endpoints. Preserve the restricted receipt and its rollback token. The transaction locks the dealer mapping and cohort, verifies the original two campaign fields and clears only those fields on the pair. It compares the post-update cohort before commit. A repeat apply is a zero-row operation when the same cohort is already corrected. If a committed correction must be reversed, run `node --import tsx scripts/reporting/repair-northern-kia-attribution.ts rollback <rollbackToken>` from the recorded apply receipt after approval. Rollback restores the original two values, so the old labels can again appear in raw XeroFlow lead views. The new report code still excludes unsupported credit. Repeat the read-only preview after either operation.
6. On the authenticated XeroFlow host, select Northern KIA and 1–7 December. Compare the enquiry total and Google channel in Analytics Overview/Trends, the campaign table and campaign CSV, and the six-row lead view or permitted export. Verify zero verified PMax CRM enquiries, no movement to `23358844470`, and no change to provider conversion metrics. Confirm that campaign totals and conversions answer separate questions. The campaign table's platform-lead link opens native lead rows. Verified bridged leads can contribute to aggregate counts according to the portal's analytics visibility. The client report's Enquiries section counts accepted CRM records independently of campaign credit.
7. Using existing authorised Google Ads access, check both campaign IDs and the account's date basis, campaign and action segmentation, `Conversions` and `All conversions` for the target window. If available, use `click_view` on the observed click dates, one day per query within the provider's 90-day limit, and retain only aggregate match results and the verified campaign IDs. Access denied or zero rows leaves the campaign disputed. Check the additional-source Contact Us action trial at the 18 December checkpoint. Check GA4 session stitching on observed genuine events after DriveAgent PR 2589. No new submission or conversion replay is required. [Google Ads click_view reference](https://developers.google.com/google-ads/api/fields/v25/click_view)

The Dashboard source trace began at `a5ea0c9f0`. The available DriveAgent graph was generated from `0b1306c7f26254463e3c2248c3a9a4bc9ccf5733` and predates the signed bridge and December routing checks. Its diagrams remain historical context. Both GitHub wiki remotes were unavailable. The current receiver behaviour belongs to the maintained [bridge contract](../architecture/driveagent-xeroflow-bridge-contract.md).
