# Meta Lead Ads routing for shared Pages

The Meta lead webhook normally resolves a lead to the Facebook Page's active
social account, with an enabled, unique form rule as a fallback when the Page
has no mapping. Ordinary form rules manage post-intake delivery and cannot
override a connected Page owner.

When lead forms belong to a different client from the Page's social inbox, add
a route in Postgres using `meta_lead_form_routes` from migration 536. Postgres
routing requires zero Cloudflare Pages text bindings. The `agency-dashboard`
project has a ceiling of 150 text bindings.

Use the exact Page ID, its existing XeroFlow social client ID, the destination
lead client ID and the verified form IDs. The IDs below are synthetic.

```sql
INSERT INTO meta_lead_form_routes (page_id, page_client_id, lead_client_id, form_ids)
VALUES (
  '12345',
  '10000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000002',
  ARRAY['67890']
);
```

Use one row per Page. Set `route_all_forms = TRUE` and `form_ids = NULL` only
if the destination owns all current and future lead forms on that Page.
An all-forms route leaves events without a form ID unmapped. A matched route
requires the expected active Facebook Page connection and an active lead
client. A failed check leaves the lead unmapped. Unlisted forms use the
ordinary Page-first lookup. The social feed and inbox use the social account
directly.

An existing `META_LEAD_FORM_ROUTES` environment entry takes precedence for
its Page, including ordinary fallback for forms outside that entry's scope.
When moving an existing route to Postgres, verify that the new row has the
same scope and client IDs, then remove the legacy entry before verifying the
Postgres route. If the legacy binding contains invalid configuration, lead
intake still rejects it with a 503.

1. Verify Page and form identity in Meta and confirm both client IDs in
   XeroFlow. Check the destination's lead capture mode and delivery rules.
2. Apply migration 536 before releasing the resolver. Insert the verified
   route and confirm the intended release and route before changing the Page
   subscription.
3. Read the app's existing Page subscription, add `leadgen` while retaining
   its current fields, and read it back from Meta. Check the scoped ingestion
   errors and confirm the next real submission lands under the lead client.
4. To roll back, remove the newly added `leadgen` subscription while keeping
   the existing fields, then disable the routing row. Disabling it first
   would return new leads to ordinary Page-first resolution.

```sql
UPDATE meta_lead_form_routes
   SET enabled = FALSE, updated_at = NOW()
 WHERE page_id = '12345';
```

The internal Meta archive replay uses the same routing. It invokes normal
intake side effects and is unsuitable for a silent historical import.
