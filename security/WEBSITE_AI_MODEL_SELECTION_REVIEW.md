# Website AI model selection review

This review covers the isolated local candidate based on `b6e7c43c01843761aaca8305d1dd4855f969610c`. The two registry digests use UTF-8 source normalized to LF by the existing audit scripts.

| File | Baseline digest | Reviewed digest |
| --- | --- | --- |
| `artifacts/api-server/src/routes/website.ts` | `9d445e88a2a534b5743950dde2c1699adc66aa46bd2eee26afb329860dd6a18e` | `91e873a5d91ce8898590bbff154629f517c893691845274cd28c0e70ee604a21` |
| `artifacts/api-server/src/lib/websiteTranslationQueue.ts` | `844f00096ab4b102afe6c3ddc7e5a2f8f29ddc105e3f3980936ff444fe2e733c` | `c6927439b9f887cc1ada2de6459817ce7a3473c8f598ddb600af6538453b7dcf` |

The AST comparison matched all 53 route registrations and four router middleware calls. The five changed route handlers differ only in model selection and dispatch. The direct human Super Admin check, impersonation and token denial, transaction-time actor lock, settings write and audit, batch bounds and quota reservation retain the baseline behavior. The model selector uses the existing configured provider and leaves public route and publishing controls intact.

The queue comparison matched the baseline enqueue, claim, lease verification, write, budget and publication functions. The changed provider resolver checks enabled credentials and respects the existing provider pin. The only change to the queue processing function passes the resolved provider and model to fallback. The fallback declines a disabled policy, a changed explicit provider, an absent fallback or a fallback matching the initial model. Budget reservation, lease validation, review-required state and the separate publish path remain intact.

Fresh local evidence includes [source and digest comparison](../../model-review-records-20261222/source-review.log), [15 API tests](../../model-review-records-20261222/model-api.log), [seven model and queue tests](../../model-review-records-20261222/model-authority.log), and [four staging route policy tests run against local source](../../model-review-records-20261222/route-policy.log). The [strict writer audit](../../model-review-records-20261222/strict-writers.log) checked 286 files and 3,410 surfaces. The [strict role audit](../../model-review-records-20261222/strict-roles.log) checked 99 files and 1,150 route registrations. Both exited with code 0.

The review preserves the existing ownership, risk, enforcement and external pilot classification. The evidence is limited to source and offline tests. Runtime PostgreSQL, provider operations, live rollout and independent production approval remain separate.
