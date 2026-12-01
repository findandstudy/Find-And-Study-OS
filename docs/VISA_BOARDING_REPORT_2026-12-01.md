# Boarding-pass report and shared topic checklist — staging evidence

The supplied `ucak-visa.pdf` is the visual reference: editorial headline, plane/boarding-pass score card, four topic metrics, grouped two-column document cards, numbered preparation steps and two-column source references. Concentric rings are absent from presentation 10. Country codes are the frozen application/destination countries; no airport itinerary is invented.

Code head: `c06175b183e9c02a1c7ca4706cb1829cec2aaa23`. Staging integration: `bc908af9b3148323a361c6a0130f97882459cfab`, release `staging-20261201T030112Z-bc908af9b314`, image `findandstudy-staging-app:editorial-bc908af9`. Draft PR78 targets the previous topic-report feature branch. Production, Next, migrations and external document model calls are unchanged.

## Behavior

- New reports freeze presentation 10 and route country context. Presentations 2–9 retain their existing renderers and snapshots.
- Identity/Application, Education/Purpose, Finance/Sponsorship and Travel/Accommodation/Insurance use the canonical catalog topic mapping in assessment, source-bound review payload, student/agency checklist filters and admin requirements groups.
- Completeness, currency, consistency and requirements remain under each topic. Each displayed topic is 0–95; overall is exactly the sum of the four displayed scores divided by four. Optional/non-applicable checks do not become missing requirements.
- Upload/reuse, consent, evidence/source gates and archived-report behavior remain in place. A topic filter does not assert that an uploaded file is verified.
- All 23 supported languages have key/placeholder parity. Frozen branding remains validated and renderer network access remains denied.

## Verification

Local API/frontend typechecks, 64 unique backend visa regressions, 23-language portal SSR, i18n parity, tenant writer inventory and legacy role inventory pass. Only the reviewed visa route source hash was refreshed in the role registry; quarantine/enforcement/scanner rules are unchanged. Staging's isolated non-root/no-network build also passed the 64 backend tests, full frontend tests/typecheck/build and bundle gates. Completed and mixed reports were rendered in EN/TR/AR/ZH locally. The three-page Turkish completed layout and English mixed cover were inspected as raster pages; a detached legend-page overflow found during development was corrected before release.

App-only deployment passed exact source/remote, clean worktree, non-root/read-only, health release identity, unchanged database container identity/start time and rollback gates. Existing application env lines except RELEASE_ID, OpenWeather encrypted config hash/settings, student12 profile/documents and visa catalog remained equal. Global background jobs stay off; weather-only opt-in stays on.

Normal student18/student12/application8 UI: all four topic filters, finance document isolation, education selection by Enter, archived report preview and blob Download pass; console errors 0. The downloaded v3 PDF hash remains `6e82b86edbd4c5bc6f403a732b2a73b45b9ab4372fdabecb5b3f0a31ed6e36ce`. Both older reference PDF hashes remain unchanged. Final report counts are still 13 + 3, with all preexisting snapshots, receipts, documents, consent and evaluation unchanged. The normal Chrome admin session expired on reload; a fresh admin UI acceptance is not claimed.

## Remaining acceptance boundary

The route's review date is before the current day. This was already true in the pre-deploy baseline. Student UI displays source-review-required, archived checklist and disabled upload/assessment/report controls. A normal Admin3 completed-report command for application6 was attempted and rejected with HTTP422 `review_due`; no report was appended. The gate was not bypassed and no route/source approval/date was changed to make a test pass.

Consequently the new presentation is deployed for newly created reports, but a new persisted presentation10 report and its UI PDF download have NOT been accepted on this test account. Existing reports deliberately still download their frozen historical design. Review the route through the normal source-review workflow before that final acceptance step. The local layout preview is a synthetic fixture, not a newly issued staging report.

Host evidence: `/tmp/staging-visa-boarding-20261201` contains build/deploy logs, before/deployed/final workflow comparisons and settings/profile/document preservation records. No credentials, raw env values or snapshots were committed.

Exact code CI runs 46524435855, 46524435864 and 46524435959 failed before jobs started. Convergence annotations explicitly say the account is locked due to a billing issue. Remote CI is not green; billing and safety gates were not changed.
