# Campaign Watch franchise lookup

The exact-client XeroFlow MCP directory read accepts `campaignWatchBrands: true` alongside `clientId`. Once staff assignment or Client Portal membership authorizes that ID, the directory reads `driveagent_bridge_links`. For a mapped dealer it asks DriveAgent for the primary and additional OEM codes over a signed, read-only HTTPS endpoint. XeroFlow uses its own database connection for the bridge and has no DriveAgent database login.

Dashboard publishes `DRIVEAGENT_FRANCHISE_API_ORIGIN` from `wrangler.toml` on Direct Upload.

- Production uses `https://admin.engagr.com.au`.
- Staging (preview) uses `https://dealer-network-staging.pages.dev`.

Set only `DRIVEAGENT_FRANCHISE_READ_SECRET` out of band during rollout. Store it as a Cloudflare secret for the matching environment. Use the same value as the DriveAgent endpoint in that environment and at least 32 UTF-8 bytes. Keep the production and staging values independent.

The lookup signs the Unix timestamp and the bridge dealer ID and code with HMAC-SHA256. It sends the signature and timestamp in headers on `GET /api/internal/xeroflow/dealer-franchise`. Requests have a four-second timeout, an 8 KB response limit and redirects disabled. Keep credentials and signatures out of logs.

Only a confirmed missing bridge row returns `unmapped` and permits Riley's name fallback. A mapped client requires a successful `matched` response with valid OEM codes. Configuration errors, upstream failures, empty or malformed responses and bridge database errors return `unavailable`.

After an approved deployment, check a mapped multi-brand dealer, an unlinked client and a Client Portal grant requesting a second client. Confirm that the first returns the expected codes, the second returns `unmapped` without fetching DriveAgent and the third is refused before the franchise lookup. Check that an authorized client with failed DriveAgent verification shows the unavailable state.
