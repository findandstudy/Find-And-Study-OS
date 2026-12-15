# Staging CRM authorization review, 15 December 2026

Scope is the CRM rollout on staging. Baseline commit `003013ba450e`. This evidence does not authorize production wiring, an external pilot, another tenant, package issuance or any real message. Neither audit script is modified. The risk levels and external pilot decisions stay in place.

## What the registry entries mean

For this installation, a CRM request must be bound to the current server-side identity and a signed, versioned package from the pinned tenant and organization. The live principal, branch/agency/self association, assignment, effective dates and applicable grant receipt are read from PostgreSQL. The effective permissions are the intersection with the live grants and member switches. The object carrying that intersection cannot be reconstructed from JSON. A role comparison only narrows this decision. The transaction guards on sensitive commands still lock and revalidate current authority.

The signed package is installation-specific. It cannot be used as proof of a future multi-tenant rollout. An institution session uses the separate admissions authority. A pending verified student has a narrow owner-only projection, and registration continuation cannot authorize other CRM operations. A CRM profile grant cannot enable the separate Student Journey capability. No private signing key is used in the readback.

## Independent checks

* Run both original inventory commands with and without `--strict` in the isolated staging checkout. The checks retain their full source and digest denominators.
* Run `node --test scripts/test-staging-route-policy.mjs` separately. It parses the actual route registrations and the capability catalogue. It checks direct middleware, known actions, method/path exceptions and separately mounted ingress. A negative fixture checks removal, unknown keys, nested calls, comments and optional write access. Identity issuance/recovery, public token and webhook routes, the separate admissions environment and mock-only routes are not general CRM grants.
* `artifacts/api-server/scripts/staging-crm-actions-readback.ts` validates the deployed staging environment and reads active authorization records. It has no enrollment, DML, external delivery or credential output. It validates positive decisions, a fabricated grant, a copied identity and a changed branch/role. Only aggregate counts are returned.
* On disposable PostgreSQL in staging run the agency-boundary, MFA, registration, signed contract, receipt, document, reporting and mutation suites. Include separate portal manual/auto trigger, worker, pipeline notice, visa, application eligibility, notification, upload, Academy, AI delivery and attachment tests. Provider tests use test doubles or disabled transports and isolated networks. The route check is not a substitute for these tests.

## Review boundaries

Each changed registry entry includes the enforcement basis. The inbox persistence module no longer writes. It is a read-only eligibility predicate and the writer inventory rejects its stale entry. The staff save command retains the document as pending until review. Conversion requires explicit, locked owner identifiers and cannot use a shared phone or email. Agency ownership and the active branch must agree. Work board access is scoped before pagination and member selection. An unknown owner branch does not open the board to a branch user. Portal submissions require a unique canonical mapping, current approval and approved required evidence.

Scheduled and integration writers are reviewed at their own execution boundaries, including current target, recipient, claim, row revision, tenant, disclosure and delivery policy as applicable. A process-local signal is not a grant. Concurrency-sensitive changes compare the original state before updating it. The source hashes bind the review to this implementation. Any changed writer or route must be reviewed again. Independent production review and external pilot approval remain separate work.

The staging route policy suite also requires a reviewed hash and enforcement boundary for every medium writer. Runtime table cleanup was retired and is independently checked for database imports and commands. The remaining medium entries are still counted. Run the popup storage flow on isolated PostgreSQL with a disposable local storage root. Keep active branch links in positive fixtures and include denied cross-branch delivery, direct image reads, dismissals and revoked links. The person-feed and dashboard fixtures likewise check the positive case and excluded records.
