# Staging: Apply bulk-lead and PDF-photo parity — 2 December 2026

Scope: staging only, based on 8420f04e. No Apply deployment, schema migration, configuration reset, storage replacement, or existing-row backfill.

- Bulk import uses the shared CSRF-aware client, sequential batches of at most 200, acknowledged-row removal and cumulative results across retries. Transport failures stop subsequent batches; no automatic replay.
- Duplicate detection matches normalized email/E164 within the resolved agency, or direct-lead branch scope. No cross-agency identifiers are returned. Existing records are not updated. The original role/permission/branch guards and 200-row API cap remain. A missing agent mapping fails closed.
- PDF photo rendering first tries pdf-parse in a bounded worker, then retains Poppler/Ghostscript fallback. The portable path does not require system PDF executables or writable temp. Only page one is rendered; both canvas dimensions are at most 512, result at most 1 MiB, input at most 25 MiB. Worker timeout 20s, JS old/young heap caps 256/32 MiB; existing two-active/eight-queued/50 MiB source reservations, pixel/read limits, access guards, cache policy and safe placeholders remain. Worker termination is awaited before admission release. Native allocations remain subject to container limits.
- No automatic email, messaging or portal action is added. Existing assignment behavior remains.

Validation: 35 targeted tests passed, including 401 rows, failure/retry, duplicate identities, CSRF denial, PDF first-page rendering without PATH/temp, malformed and oversize PDFs, thumbnail admission/byte/cache/authorization regressions. API and frontend typechecks and API build passed; 23-language key/placeholder parity passed. Linux production-container build and deployment verification are recorded separately.

Security inventory: only the reviewed leads.ts hash is refreshed; guard counts and enforcement classifications are unchanged. The pre-existing catalog.ts, destinations.ts and finance.ts role-inventory hash drift remains visible, rather than being automatically accepted. Tenant-writer inventory passes. GitHub Actions was previously blocked by account billing; remote results must be checked separately and are not implied by local passes.

Limit: preloading duplicate identities is not a database uniqueness constraint; independent concurrent import requests can still race, as in Apply. No claim of cross-request exactly-once delivery.
