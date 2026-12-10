# Campaign Watch franchise lookup

The exact-client XeroFlow MCP directory read accepts `campaignWatchBrands: true` alongside `clientId`. Once the existing staff assignment or Client Portal membership authorizes that ID, the directory reads `driveagent_bridge_links` and returns only a franchise status and OEM codes for the mapped DriveAgent dealer. The name fallback is safe only for an explicit `unmapped` result. A missing binding, mismatched or inactive dealer, or database failure is `unavailable`.

At rollout, replace the placeholder `DRIVEAGENT_REPORTS_READ_HYPERDRIVE` IDs in `wrangler.toml` with the matching production and staging (preview) configurations. Use an uncached Hyperdrive configuration and a dedicated role with SELECT restricted to `dealers` (id, code, active, oem_code) and `dealer_oem_brands` (dealer_id, oem_code, sort_order). XeroFlow reads its own bridge table using its existing fresh connection. The feature performs no bridge or dealer writes.

After authorized deployment, check a mapped multi-brand dealership, an unlinked dealership and a Client Portal grant targeting a second dealership. Confirm that the first returns all assigned codes, the second returns `unmapped` and the third exposes no franchise details.
