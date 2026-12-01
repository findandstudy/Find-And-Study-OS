# Staging finalization and remaining human gates — 1 December 2026

## Applied and verified

- Student agency resilience: draft PR #80, `50a64c4b0414c16c5ceb63c601ceca89da27c905`.
  Student self access survives unlink/transfer; former agencies lose current visa
  and notification authority. Authorized explicit unlink atomically detaches
  known open applications, preserving closed/deleted/unknown-stage records,
  acquisition provenance, finances and archived reports. Concurrent relation
  drift is rejected; audit failure rolls the transaction back.
- Report readability: draft PR #81, `eb6ca6e11e8fec98af478910ba6b19144c4bda44`.
  Presentation v11 uses readable document/advice text, an unambiguous local
  day.month.year date and repeated context on long checklist pages. Four topics
  and their exact mean remain unchanged. Existing presentation versions and
  frozen PDFs are retained. The real archived TEST snapshot rendered as four
  pages; each page was visually inspected. This preview is not a reassessment.
- Verified staging release: `staging-20261201T085148Z-eb6ca6e11e8f`.
  API health is OK with `dbConnected=true`; database container, delivery/job
  gates, Weather Data settings/key, profile, 7 documents and 16 reports were
  compared before/after deployment and preserved. No migration/dependency change.
- Focused evidence: 31 report/evaluation/PDF tests; previous ownership release
  26 unit/PDF + 12 lifecycle PostgreSQL + 12 notification PostgreSQL + 3 unlink
  PostgreSQL tests. API typecheck and writer/role inventories pass. The Linux
  staging build also runs the existing application/portal/i18n build checks.

## Source renewal: ready for an independent administrator

The current route is `TEST-TR-PK-PK-KHI`. Its four source versions were checked
and valid through 30 November; the same-day source observation gate correctly
blocks a new assessment on 1 December. Do not remove or extend this gate.

Reviewed official pages on 1 December:

- https://karachi-cg.mfa.gov.tr/Mission/ShowInfoNote/415169 — current published
  checklist dated 20 October 2025, student/language-course section and conditional
  requirements; tourism/work/transit sections remain excluded from this route.
- https://karachi-cg.mfa.gov.tr/Mission/Contact — jurisdiction matches the route.
- https://www.mfa.gov.tr/general-information-about-turkish-visas.en.mfa
- https://en.goc.gov.tr/residence-permit-types

The relevant pages were verified through the browser or bounded HTTPS reads.
Browser evidence and original snapshots are held in the root-only staging task
directories; no student document or credential was sent to an external model.

Four source drafts now change only `checkedOn` and `validThrough` to
`2026-12-01`; the route draft retains its requirements and prepares repinning.
Editor is administrator 3. Active versions and all reports remain unchanged.
An independent administrator must review/publish these sources, then the route:

1. `TEST-TR-PK-PK-KHI-GOC`
2. `TEST-TR-PK-PK-KHI-MFA`
3. `TEST-TR-PK-PK-KHI-AREA`
4. `TEST-TR-PK-PK-KHI-LIST`
5. Route `TEST-TR-PK-PK-KHI`

After publication, obtain the TEST student's fresh confirmation/submission and
create a new preliminary report with v11. Do not rewrite archived assessments,
copy old consent into a new route version, simulate verified evidence or mark a
source current merely to unblock a report. Other destination drafts from the
earlier catalog review remain independently unapproved.

## GitHub CI: account owner action

Run https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46601422216
shows the explicit annotation that the account is locked because of billing.
No job steps ran. The owner must resolve the billing lock; do not disable
checks, change billing/payment settings or substitute a fake green status.
Rerun exact-head jobs after the owner confirms the lock is resolved. PR #80/#81
remain draft and unmerged; local test success is not CI success.

## Certificate automation: shared-infrastructure preflight, not applied

Current staging certificate is valid until **1 March 2027 04:14:21 UTC**.
Shared proxy `root-traefik-1`:

- container `8eabe1fa56596d16fbcb34a750b5eae22e8cd587f180db39dbf72067eee978b3`
- image `sha256:2d2e67e5b5723c3b8daa0afa09efc55a840eeeba98fef4a0d73d9a37c93d08f1`
- network `migration_preview_ingress`, ID
  `0f645b88f5f58bd45812daabee04e9da54ff1a65eb771cb69c88bd31f1858f8c`
- proxy source `192.168.80.2`, bridge `br-0f645b88f5f5`, host egress `eth0`
- bridge masquerading is explicitly disabled. Host ACME directory GET succeeds;
  the same strict HTTPS request in the proxy times out.

Proposed bounded change package:

1. `deploy/staging/staging-acme-egress.py` defaults to a read-only plan. `check`
   additionally validates the generated nftables batch without applying it.
2. Only the exact reviewed proxy/image/network/source may receive NAT to the
   current public IPv4 addresses of `acme-v02.api.letsencrypt.org`, TCP 443.
   No generic NAT, FORWARD allow, network recreation, container restart or
   application worker activation is part of this package.
3. One separately owned nftables table; destination elements expire after 15
   minutes. The optional 5-minute timer refreshes only while identity and DNS
   checks hold. Refresh failure empties the owned destination set or lets it
   expire; an unrecognized table is never overwritten.
4. The existing shared resolver can then perform its configured renewals. This
   affects the shared proxy's CA connectivity, including its other 15 existing
   ACME certificates; it is not a per-domain TLS issuer. Obtain explicit approval
   for this scope. No ACME account/key is replaced or exposed.
5. Separately, remove only the redundant staging static certificate entry
   `/migration/tls/9.crt` + `/migration/tls/9.key` from the file-provider JSON
   **after** checking its sole SAN is `staging.findandstudy.com` and its public
   certificate matches the valid ACME certificate. Preserve both files and a
   fresh root-only backup of proxy config/ACME store. Keep every unrelated JSON
   entry unchanged. The file is individually bind-mounted: preserve its inode
   when writing and verify file-provider reload rather than assuming an atomic
   rename reaches the container. Restore the exact backup if strict staging
   HTTPS/health fails or a non-staging health baseline changes.

Read-only server validation on 1 December: all three boundary tests passed and

`nft --check` accepted the exact generated batch (exit 0) for the pinned proxy
and network. No table was applied; no timer was installed or enabled.

The network rule package does **not** remove that certificate entry or enable
the timer automatically. Neither operation has been applied. Before approval,
record fresh config/ACME hashes, container IDs/start times and production health
baselines. After approval: syntax-check, apply the one table, verify strict ACME
connectivity, install the pinned script/timer, then retire the redundant static
entry with health/rollback checks. Do not force all certificates to renew for a
test. Traefik's normal renewal window remains in charge.

Rollback: disable only `staging-acme-egress.timer`, invoke the script's explicit
owned-table rollback, restore the proxy JSON backup if changed, and verify
staging plus production health/certificate baselines. No database restore.

References: https://doc.traefik.io/traefik/https/acme/ and
https://wiki.nftables.org/wiki-nftables/index.php/Element_timeouts

## Production application release remains NO-GO

The repository AGENTS.md requires a complete production preflight followed by
explicit approval. CI is billing-locked and independent review/source approval
is pending. No application production release, merge, migration, Next sync,
certificate network mutation, shared proxy restart or new external delivery was
performed in this finalization task. Present a separate exact release/backup/
worker/rollback preflight once those gates are satisfied.
