# Finance local preview — 1 December 2026

User requested local review before any staging release. Branch:
`codex/local-finance-assignment-dashboard-20261201`. No push, PR, staging or
production deployment is authorized by this preview task.

## Changes

- Commission list and editor use the same effective staff: explicit commission
  payee, otherwise application assignee, otherwise student assignee. The API
  projects `effectiveStaffUserId` without changing CRM assignments. Choosing a
  student/application fills the matching staff and agent defaults; the staff
  filter follows the same precedence. Existing explicit financial payees win.
- No agent means zero agent and sub-agent commission in both form arithmetic
  and POST/PATCH handling, even with stale submitted rates or amounts. The rate
  input is disabled and shows zero. Ordinary reads/notes do not rewrite legacy
  money. Actual cached or journaled agent payouts prevent payee removal with
  HTTP 409; no historical transaction is deleted or zeroed. PATCH holds the
  existing per-commission advisory lock and row lock while checking/updating.
- Staff selectors include super_admin, admin and existing internal staff roles,
  using the existing branch-scoped directory. Finance access gates are unchanged.
- Collected university income, collected service fees and net cash are visible
  above every tab. Their source is the same seasonal summary as Analytics.
  Net cash deducts paid agent/subagent/staff commissions and paid staff bonuses;
  pending liabilities remain separate. Currencies are displayed separately.
  Loading/errors do not show a false net zero; refresh includes the summary and
  bonus data. Secondary cards use that same seasonal scope, independently of
  table search/filter/pagination. Analytics' unconfirmed expectation now shows
  potential commission rather than confirmed outstanding receivables.

## Local runtime and verification

- Preview: http://127.0.0.1:25198/staff/finance; API binds 127.0.0.1:8081.
- Verified local DB target: 127.0.0.1:5433/fasos_apply_local. External delivery,
  general background jobs, Weather worker and startup seeders remain disabled.
  A missing local `users.activation_pending` boolean compatibility column was
  added without row edits or migration-ledger changes; this is not a deployment
  migration or a schema synchronization procedure.
- Three marked synthetic commissions and one marked synthetic service fee were
  added for review. Existing local financial rows were not overwritten. Local
  test helper/account files remain untracked and must not be published.
- Four policy unit tests and five existing finance reconciliation tests PASS.
- Nine local API checks PASS: inherited staff projection/filter, admin directory,
  stale-rate POST/PATCH normalization, cached-payment and journal-payment guards,
  seasonal cash totals, and preservation of existing commission payment values.
- UI verified inherited staff in editor, zero disabled agent rate, $260 university
  commission minus $0 agent minus $50 staff = $210 net income, admin/super-admin
  options and successful save on a synthetic record. Dashboard and Analytics
  both show $1,520 collected + $105 service fees = $1,625 cash, with $50 unpaid
  staff commission shown separately. Pending commission is $1,584.
- API and frontend TypeScript checks PASS. Final visual review uses the same
  existing components, with three prominent cash cards and a compact secondary
  three-column grid. No browser session or financial data was copied to staging.

Next step: user design acceptance, then a separate staging release/test pass.
Preserve production/staging records; never synchronize this local DB outward.

## Local layout revision requested by the user

The same nine card components now form one fixed three-column grid:
1. Potential university commission | Confirmed university commission | Collected university income.
2. Receivable | Total service fees | Collected service fees.
3. Agent payouts | Staff payouts | Net cash position.

Staff payouts remain visible at zero to preserve this order. An existing optional
staff bonus card remains below the nine-card grid. Small screens keep the same
reading order in one column. UI order and appearance were visually verified;
values, calculations and data were unchanged. Staging was not updated.
