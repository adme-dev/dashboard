# Meta Lead Ads routing for shared Pages

The Meta lead webhook normally resolves a lead to the Facebook Page's active
social account, with an enabled, unique form rule as a fallback when the Page
has no mapping. Ordinary form rules manage post-intake delivery and cannot
override a connected Page owner.

When lead forms belong to a different client from the Page's social inbox, set
`META_LEAD_FORM_ROUTES` in the XeroFlow Pages environment for the next release.
Use the exact Page ID, its existing XeroFlow social client ID, the destination
lead client ID, and the verified form IDs.

```json
[
  {
    "pageId": "12345",
    "pageClientId": "10000000-0000-4000-8000-000000000001",
    "leadClientId": "10000000-0000-4000-8000-000000000002",
    "formIds": ["67890"]
  }
]
```

Use one entry per Page. Use `"formIds": "*"` only if the destination owns all
current and future lead forms on that Page. An explicit form route requires
the expected active Facebook Page connection and an active lead client. A
failed ownership check leaves the lead unmapped. Unlisted forms use the
ordinary Page-first lookup. Social feed and inbox use the social account
directly and remain with its owner.

1. Verify Page and form identity in Meta and confirm both client IDs in
   XeroFlow. Check the destination's lead capture mode and delivery rules.
2. Deploy the route and confirm the production environment is serving the
   intended release and configuration before changing the Page subscription.
3. Read the app's existing Page subscription, add `leadgen` while retaining
   its current fields, and read it back from Meta. Check the scoped ingestion
   errors and confirm the next real submission lands under the lead client.
4. To roll back, remove the newly added `leadgen` subscription while keeping
   the existing fields, then remove the routing entry. Removing the override
   first would send new leads to the Page's social client.

The internal Meta archive replay uses the same routing. It invokes normal
intake side effects and is unsuitable for a silent historical import.
