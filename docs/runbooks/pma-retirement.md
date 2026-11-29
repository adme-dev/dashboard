# Retiring Power My Analytics

## Pilot and ownership

Use Knox GWM Haval for the first reconciliation. Staff and clients should be able to reproduce a reviewed reporting period from XeroFlow. Inventory each active Data Studio report with Garrix, including the dealer, report owner, pages, connector on each chart, filters, currency, account timezone, conversion definitions and date comparisons. A report link establishes its layout. The chart's data-source configuration establishes whether it depends on PMA.

## Existing report to reproduce

Use the Kevin Dennis Volkswagen report as the first template for the agency dashboard and client portal. Build from the nine pages inspected on 29 November 2026. Knox GWM remains the pilot for validating figures. Its reference export is needed for that comparison only. Confirm hidden filters, connector settings and image-based panels in the report editor before signing off their equivalents.

| Existing page | What to carry into the XeroFlow client portal | What still needs verification |
| --- | --- | --- |
| Cover | Dealer identity, website and reporting period | Bind the template to the authorised dealer |
| Performance Max | Impressions and clicks with previous-month trends. Cards for impressions, average CPC, clicks, conversions and cost per conversion. Campaign table and conversion-action table broken down by data source | October displayed no data. Verify campaign-type filter, action set and comparison logic |
| Search | Campaign and ad group, all conversions, impressions, clicks, average CPC, CTR and cost per conversion | One chart showed a dataset configuration error. Recover its definition from editor settings |
| Search – Ad Sets | Ad-group summary including phone calls, plus keyword-by-ad-group breakdown with clicks, impressions, CTR, average CPC and conversions | The report calls the page Ad Sets and the rows Ad groups. Verify call definition and keyword grain |
| Auction Insights | Month-labelled October, November and December panels | Establish panel contents, source, whether updated manually and permitted method of reproducing them |
| Google Analytics 4 | Dealer-wide analytics with reporting dates | Metric names and chart definitions were not available in the extracted text |
| Paid Search Google Analytics 4 | Page path and views for paid search, including the ranked list and pagination | Confirm the property, channel filter and any additional charts in editor settings |
| Benchmarks & Glossary | Dated Australian automotive benchmarks by campaign type, cited sources and client-friendly metric definitions | Record benchmark vintage and owner |
| About Google Ads All Conversions | Existing explanatory page, headed Google Ads – Local Conversions | Recover its full content and check the definitions against the dealer's conversion actions |

### Verify the Google Ads pages

Open Google Ads from the client portal analytics page. Use the platform date controls and select Performance Max or Search under **Google Ads campaign report**. Compare the period totals, daily clicks and impressions, and campaign table. One full calendar month compares with the prior calendar month. Other selections compare with the same number of immediately preceding days. The coverage counts describe days with stored rows. Inspect the missing-date ranges for both periods. Daily CSV includes each selected date with its coverage status; absent values remain blank. A zero-delivery receipt applies only to a linked account and its indicated spend, impression and click metrics.

Use **Totals CSV**, **Campaign CSV** or **Daily CSV** to export the required figures at one level of detail. Use **Conversion actions**, **Ad groups** or **Keywords** for live Google detail and its separate CSV. Google detail respects the dealer’s mapped campaigns for each month and can reflect attribution changes since the stored totals were synced. Check both the signed-in display and downloaded files for the pilot periods.

## XeroFlow additions

Add an outcomes section showing accepted non-test CRM enquiries, measured calls and, for dealers with verified first-party coverage, journeys from vehicle or offer pages to enquiry. Label the source and period for each measure. A journey, phone click, Google-reported conversion and CRM lead may describe the same customer. Show a combined unique count only where a verified matching rule supports it. Expose date last updated, missing sources and partial coverage on the client-facing figures. Use the same definitions and filters in the staff view and approved client export.

Garrix's five-source requirements apply across the client portfolio. Add Meta, GBP and TikTok sections for clients whose reporting uses them. For retained Looker reports, use the same dealer-scoped figures as the portal.

## Field and source acceptance

| Source | Evidence required for each dealer |
| --- | --- |
| Meta | Account, campaign, ad set, ad, placement and day. Compare spend, impressions, period-unique reach, frequency, link clicks, CTR, CPC, CPM, landing-page views, three-second views and ThruPlay. Reconcile provider leads by action and attribution window, separately from eligible CRM leads. Establish the historical conversion resync date and coverage. |
| Google Ads | Account, campaign, ad group, keyword, search term, device, network and day. Reconcile spend, impressions, clicks, CTR, CPC, conversions by action, conversion rate, CPA, calls and impression share. Preserve fractional conversions. Check auction insights if the dealer uses that page. |
| GA4 | Verify the production domain and property mapping. Reconcile total and new users, sessions, engaged sessions, engagement rate and the dealer's enquiry, finance, phone and form events. Check source/medium, campaign, landing page, device and day. Obtain period-unique users directly from a compatible aggregate. |
| Google Business Profile | Verify each location. Check Search/Maps impressions by device, website clicks, calls, directions, availability of messages, and monthly search terms against the provider. Record unsupported and suppressed metrics separately. |
| TikTok | Verify advertiser mapping. Check account, campaign, ad group, ad and day for spend, impressions, reach, clicks, CTR, CPC, CPM, 2s/6s/completed views and SubmitForm/Contact actions and CPA. |
| First-party and CRM | Select the dealer's authoritative journey source. Scope any DriveAgent summary to one dealer, record coverage and keep server delivery, browser intent, provider attribution, and accepted non-test CRM enquiries distinct. Record portal visibility rules alongside CRM totals. |

## Reproduce a period

Use the same account set, AUD amounts and time zone as the reference. The command below reads the configured database inside a repeatable-read, read-only transaction and rolls back. Its JSON contains client aggregates. Keep real references and results in the agency's private evidence location.

```sh
node --env-file=.env --import tsx scripts/reporting/check-pma-period.ts CLIENT_UUID YYYY-MM-DD YYYY-MM-DD
```

Optionally append a reference JSON filename. Transcribe spend, clicks and impressions from the matching PMA-backed report or its export, and obtain the eligible lead count independently from the CRM for the same visibility rules. Preserve the source export, its retrieval date and filters. The following illustrates the format using fictional data.

```json
{
  "clientId": "00000000-0000-4000-8000-000000000001",
  "startDate": "2026-10-01",
  "endDate": "2026-10-31",
  "currency": "AUD",
  "timezone": "Australia/Melbourne",
  "eligibleCrmLeads": 10,
  "platforms": {
    "google_ads": { "spend": 100, "clicks": 50, "impressions": 1000 },
    "meta": { "spend": 200, "clicks": 80, "impressions": 2000 }
  }
}
```

The comparison checks each platform at a 2% tolerance against the reference and expects the exact eligible CRM count. A missing reference is reported explicitly. Missing dates require investigation. When the provider confirms zero delivery for a missing date, include the dates and a private evidence reference under that platform, for example `"confirmedZeroDelivery": {"dates": ["2026-10-01"], "evidence": "provider receipt identifier"}`. The checker rejects overlapping and out-of-period dates. Verify the exact account set and distinguish Meta all clicks from link clicks before comparing. A date containing one row proves only that some data arrived. Verify account and campaign completeness separately. Historical daily revenue defaults to zero, so the portal treats an all-zero revenue aggregate as unavailable until measurement coverage is established.

## Migration and sign-off

1. Capture a closed month and a partial week. Verify totals across the signed-in staff view, client portal, CSV and print report. Verify source access for a second client using that client's own session.
2. For every used metric, record its system of record, denominator, attribution window and whether it can be summed across days. Require dealer, group, account, platform, date, data-as-of and availability in shared reporting views. Use a dealer-scoped read-only connection for retained Data Studio reports. Confirm query isolation independently of report filters. Prefer the existing PostgreSQL data for the pilot. Evaluate a warehouse only if measured performance or deployment requirements justify it.
3. Measure previous-day completeness by 06:00 AEST. Prove the trailing seven-day daily and 28-day weekly restatement runs, 13 months of attainable history, retention of inactive and deleted campaigns, and a 12-month signed-in report load under 10 seconds. Document provider history limits and uncovered periods per source.
4. Have Clara and Gareth review one immutable monthly report version, its provenance, visible gaps, figures and commentary. Retain approval history and publish the same approved figures to the portal and PDF. Current print-on-demand output alone does not establish this workflow.
5. Switch each template or client portal individually once required sources pass. Keep the old report available during a full parallel month. Check GBP and TikTok for every dependent report. Kellie confirms renewal and notice dates. Cancel only after the parallel month, client acceptance and a complete dependency inventory.

### Morning sync evidence

The primary spend sync is scheduled for 05:30 AEST (19:30 UTC the previous day). The backup runs at 21:45 UTC. A schedule change takes effect when the pages-cron Worker is deployed. Use completed morning dates and a read-only reporting connection to run:

```sh
psql -X -v ON_ERROR_STOP=1 -v start_date=2026-11-22 -v end_date=2026-11-28 -f scripts/reporting/check-spend-freshness.sql
```

The audit shows the first clean, non-empty, unattended Google and Meta job for the previous day's calendar month. It uses Brisbane time to keep the deadline fixed at 06:00 AEST through daylight saving. Check each dealer's mapped accounts, daily figures and confirmed zero-delivery dates separately before signing off freshness. For a month boundary, also reconcile the previous month's final days against the providers. The current monthly sync stops revisiting them once it switches reporting periods.

### Garrix, Clara and Gareth walkthrough

1. From the agency client-portal menu, select the dealer and **Google Ads client report**. This opens the existing logged agency preview using the dealer’s portal permissions. Check the same dates with an actual authorised client session before rollout.
2. Start with October 2026 for Knox, then repeat for 10–16 November. Read the period dates, relative changes and shared chart scales. Review missing dates, any dated account-level Google evidence, the latest campaign record sync and the provisional-day message. The sync timestamp describes the stored campaign records. Previous-day completeness has a separate morning audit.
3. Match each outcomes figure to its source. Google conversions apply to the chosen channel. CRM counts include portal-visible non-test enquiries across channels. Calls count recorded Google call rows, converting each advertiser-local timestamp into the dealer’s reporting window. A measured zero requires successful coverage of the requested window. First-party journeys count observed sessions in which a vehicle view preceded a form submission in the reporting period, on the same site and browser identity. These counts overlap. Missing call evidence displays as unavailable.
4. Compare totals, campaign and daily CSVs separately. Totals include both comparison periods. Campaign and daily downloads contain the selected period. For a detail CSV, open the relevant Google table. Use the report’s **Print / Save PDF** control to print the selected channel, dates, outcomes, charts and active table.
5. Before sharing a screenshot, link or print sample, verify the complete dealer report in the signed-in portal using the checks below. Then give Garrix the private Knox comparison and the verified print sample. Confirm filtered clicks, source, attribution window, conversion definition and any outstanding exceptions against his PMA export. Clara and Gareth review the same period and client copy. Record the report version, reviewer and acceptance separately from production release and PMA cancellation.

Apply migration 523 and build the migration 524 form-submission index before deploying this report. Run migration 524 outside a transaction so PostgreSQL can build it concurrently. First-party session counts use the dealer’s local reporting dates for event receipt and use event occurrence timestamps for ordering. Store verified zero-delivery receipts only after checking the exact Google customer, client connection, dates and source export. Retain the private export corresponding to its SHA-256 digest. A receipt covers spend, impressions and clicks for its account. Later positive delivery suppresses conflicting evidence.

### Full client interface acceptance

Use the existing nine-page report inventory above and Garrix’s field list. Record the deployed revision, host, dealer, account, reporting time zone, selected dates and test identity for each walkthrough. Use the assigned staff account for agency preview and a real authorised client account for client acceptance. Keep client evidence in the private pilot folder.

| Check | Evidence to retain |
| --- | --- |
| Navigation and dates | Open the dealer from the agency dashboard and from client sign-in. Follow the dealer’s report sections, switch between the closed month and partial week, reload, and confirm the same dealer, period and comparison throughout. |
| Historical campaigns | Search by an earlier and a later campaign name. Compare the campaign table, pagination count and CSV with the same campaign across the full selected period. Check running status using the latest record in that period. |
| Google Ads detail | Open campaign, conversion action, ad group, keyword, search term, device, network and impression-share tables for an applicable channel and a period with actual delivery. Compare downloaded rows and displayed counts, rates and unavailable values. |
| Other connected sources | Exercise each required Meta, GA4, GBP and TikTok breakdown for a dealer with verified mapping and data. Record suppressed, unavailable and genuine zero values separately. Check paid-search GA4 paths against the mapped property. |
| Remaining template pages | Verify cover identity and dates, Auction Insights source and period, published benchmark vintage and definitions, and the dealer’s conversion-action explanation against the existing report. |
| Sharing | Inspect the final print output and CSVs for dealer identity, dates, totals, active filters, coverage and pagination. Capture the same operational screens for the walkthrough. Record exceptions before sharing. |

Knox’s stored Google and Meta spend, clicks and impressions were rechecked against saved provider references for October 2026 and 10–16 November. Both periods passed the comparison tolerance. PMA export reconciliation, the signed-in client walkthrough and stakeholder sign-off are separate acceptance items.

### Knox February 2026 Search reconciliation

The February repair was limited to Knox GWM Haval’s Google Search campaign. The provider reported A$2,537.34, 4,592 impressions, 631 clicks and 7 conversions. The 23 stored daily spend figures total A$2,537.35 after daily rounding. Three delivery dates (26–28 February) were recovered and four existing dates (8, 14, 24 and 25 February) were restated. Repeating the repair produced zero changes.

Account-wide Google Ads evidence confirms zero delivery for 1–5 February. The receipt covers these five dates without inserting daily spend rows. Together with the 23 delivery dates this accounts for all 28 days. The private export has SHA-256 `bbfe04d2540ae491fc4de0b3d783c7d5e959d0fe4cde5b35cc46cb16cd295937`.

A separate February reconciliation checked Knox’s Performance Max campaign. Google restated four delivery dates. The monthly spend remained A$380.84, with 4,929 impressions, 225 clicks and 10 conversions after the repair. A second dry run found zero differences. Google returned no Performance Max delivery for 17–28 February. Search delivered in that interval, so the account-wide zero-delivery receipt still covers only 1–5 February. The PDF identifies dates outside its stored coverage for each channel.
