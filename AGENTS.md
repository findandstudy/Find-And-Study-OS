# Find And Study OS — Production Safety Instructions

These instructions apply to every task performed in this repository.

## Primary safety objective

Production remains active while development continues. Students, applications,
documents, messages, payments, notifications, and uploaded files may be created
or changed at any time. Preserve all production data added after the local
snapshot was taken.

The local database and local storage are disposable development copies. They
must never be treated as the current source of truth for production data.

## Hard rules

- Never restore the local database or a local dump into production.
- Never synchronize local database rows back to production.
- Never replace production storage with the local storage directory.
- Never copy a local `.env` file to production.
- Never commit or push dumps, `.env` files, credentials, tokens, logs containing
  secrets, or copied production storage.
- Never run a production migration, destructive SQL statement, deployment,
  service restart, container restart, or worker restart without explicit user
  approval for that specific production action.
- Never assume GitHub matches the code currently running on the VPS. Verify the
  production commit and production worktree before planning a deployment.
- Treat all production access as read-only unless the user has explicitly
  approved a defined deployment step.

## Allowed data direction

Production data may be copied to an isolated local environment for development:

```text
Production database/storage -> Local development copy
```

Do not reverse that direction. Production receives application code and vetted
schema migrations, not local database contents or local storage snapshots.

## Database migration requirements

Before proposing a production migration:

1. Inspect the current production schema read-only.
2. Test the migration against a recent production-derived local copy.
3. Estimate locks, runtime, disk growth, and impact on active requests/workers.
4. Prefer additive and backward-compatible changes:
   - add tables;
   - add nullable columns;
   - add indexes using a production-safe method;
   - deploy code that tolerates both old and new schema states;
   - backfill separately in bounded batches when required.
5. Do not drop, truncate, rename, rewrite, or change the type of populated
   production columns without a dedicated plan and explicit approval.
6. Do not use ORM schema push/sync commands against production.
7. Review the generated SQL rather than trusting migration generation alone.

Destructive or irreversible SQL requires a fresh backup, a rollback/data
recovery plan, and explicit user confirmation immediately before execution.

## Required production deployment gate

Do not deploy until all of the following have been reported to the user:

- exact source commit and files included in the release;
- production commit and dirty-worktree status;
- migration SQL and whether it changes or locks existing data;
- current database and storage backup plan;
- expected downtime or confirmation of a backward-compatible rollout;
- worker, queue, cron, email, messaging, and portal-automation impact;
- health checks and smoke tests to run after deployment;
- code rollback plan and database recovery limitations.

Wait for explicit approval after presenting this preflight report.

## Backup policy

Immediately before an approved production release that can affect data:

- create a fresh PostgreSQL custom-format dump with `--no-owner --no-acl`;
- verify the dump exit code, SHA-256 checksum, and `pg_restore --list` output;
- capture or verify a recoverable production storage backup/snapshot;
- record the production Git commit and deployment timestamp;
- keep backups outside Git and do not expose credentials in output.

A database restore is a last resort because restoring an older snapshot can
delete valid activity that occurred after the snapshot. Prefer rolling back code
while keeping a backward-compatible database schema whenever possible.

## Workers and external integrations

Production background jobs can change data or contact real users. Deployment
planning must explicitly cover email queues, notifications, messaging,
WhatsApp/Meta integrations, portal automation, scheduled jobs, and cron tasks.

- Avoid running two incompatible worker versions concurrently.
- Require idempotency or a single-consumer transition plan.
- Do not test live integrations using production recipients.
- Keep live integrations disabled in local development.

## Local development safeguards

- Use only the local PostgreSQL endpoint on `127.0.0.1:5433` and database
  `fasos_apply_local` unless the user explicitly changes the local setup.
- Keep `ALLOW_LIVE_INTEGRATIONS=false` locally.
- Treat local startup migrations, seeders, and background workers as capable of
  modifying the local copy.
- Confirm the resolved database host before running scripts that mutate data.
- Do not use the quarantined `fasos_apply-production.unverified.dump`.

## Stop conditions

Stop and ask the user before proceeding when:

- the target database or server cannot be proven to be local;
- a command could overwrite or delete production data or storage;
- a migration is not backward compatible;
- the production worktree contains unexplained changes;
- the backup cannot be verified;
- rollback would require restoring an old database snapshot;
- a deploy could cause external messages, payments, or portal submissions;
- required secrets, ownership, target paths, or release scope are ambiguous.

When uncertain, preserve production state and present the uncertainty rather
than making an assumption.

## 2 Eylül 2026 — Institution Admissions v1 yerel eki

`codex/institution-admissions-v1-20260902` branch'inde ayrı `/institution`
portal shell'i, altı kurum rol paketi, review/evidence/information-request,
versioned decision + maker-checker, offer/enrolment, requirements, SLA,
PII-minimized analytics, team ve secret-reference-only integrations yüzeyi
uygulandı. Additive `0083_institution_admissions_foundation.sql` ile 13
tenant/relationship-owned ve FORCE-RLS tablo eklendi; kanonik ledger `84/84`.
Program/intake değişikliği legacy kataloğa doğrudan yazılmaz; internal ChangeSet
bekleyen append-only talep üretir.

Feature default-off'tur. Production'da ayrı non-super/non-BYPASSRLS
`fas_institution_executor` bağlantısı zorunludur. Yüksek etkili komutların local
assurance bayrağı production'da etkisizdir. Production, staging, `Next`, dış
iletişim ve portal automation wiring'i bu çalışma sırasında değiştirilmedi.
Fresh PostgreSQL migration, pure contract `7/7`, PostgreSQL security `6/6`, DB/
API/Edcons typecheck ve iki production build PASS'tir. Canlı adoption,
Control Plane provisioning, active-context/step-up, Privacy/Legal, consentli
cohort ve bağımsız review ayrı NO-GO kapılarıdır. Ayrıntı:
`INSTITUTION_ADMISSIONS_V1_IMPLEMENTATION_2026-09-02.md`.

### 2 Eylül 2026 — Institution authority hardening eki

Yukarıdaki `84/84`, `7/7` ve `6/6` yerel kanıtını supersede eder. Additive
`0084_institution_admissions_authority_hardening.sql` ile kanonik ledger
`85/85` oldu. Relationship purpose/data-scope, program/intake/assigned-reviewer
kapsamı, current membership actor bağı, kurum rol ayrımı, evidence lineage ve
decision/offer/enrolment receipt-evidence corridor'u PostgreSQL RLS/trigger
sınırında fail-closed hale getirildi. Institution Admin application reviewer
değildir; Auditor masked/read-only kalır; decision maker ile checker aynı olamaz.
Bilgi isteği update corridor'u bu dilimde DB seviyesinde kapalıdır.

Yeni ayrı `/institution/audit` yüzeyi PII-free masked append-only projection'dır.
Dedicated Institution CI workflow'u Linux/Windows/PostgreSQL 16 kapılarını,
genel convergence workflow'u da pure ve PostgreSQL institution regresyonlarını
çalıştırır. Fresh `85/85`, clean replay, pure `9/9`, exact least-privilege
executor PostgreSQL `10/10`, migration authority `29 PASS + 1` Bash-unavailable
SKIP, tenant-writer ve legacy-route inventory, full workspace typecheck, 10 dil
i18n, API/Edcons production build, data-boundary `4/4`, integration DB safety
`11/11` ve live security regression `31/31` PASS'tir. Production, staging,
`Next`, gerçek PII, external send/portal automation, merge ve deploy
değiştirilmemiştir; bunlar ayrı onay ve NO-GO kapılarında kalır.

Institution v1 code-bearing head'i
`0461c88f9d7fdf02ace2063b1b3d6c1fa0a68c30`, tree'si
`f26b88e59715d6f70bb5101fd120d0c28ea55166` ve base
`822112fb471ad53365034b9b928b5510b4c06d81` → code binary-patch SHA-256 değeri
`f5ac4f4b85fbdad148b5f813081b2259734ebbc6339e206ec0aada510e97f182` olarak
`INSTITUTION_ADMISSIONS_V1_REVIEW_PACKET_2026-09-02.md` içinde donduruldu.
Review packet commit'i code-bearing değildir; bağımsız reviewer exact final
branch HEAD'ini ayrıca kabul etmelidir.

### 2 Eylül 2026 — Institution active-context/step-up eki

Yukarıdaki Institution code/review kimliği ve `85/85`, PostgreSQL `10/10`
kanıtını supersede eder. Local-assurance escape hatch'i kaldırıldı. Karar
approve/return/reject, offer issue, enrolment transition ve requirement publish
komutları artık yalnız Ed25519 v2 signed active-context, exact current
selection/session generation, server-derived session fingerprint, HUMAN
principal, external `admissions.review` relationship, current policy/data-scope,
tek kullanımlık exact step-up ve mevcut domain maker-checker/evidence sınırları
birlikte geçerse çalışır; API token ve impersonation daima reddedilir.

Additive `0085_institution_active_context_step_up.sql` ile dört tablo eklenmiş,
Institution FORCE-RLS toplamı `17`, kanonik ledger `86/86` olmuştur. PII-free
authorization receipt insert'i current selection, relationship, membership,
tenant, principal, role package, capability ve policy satırlarını transaction
sonuna kadar `FOR SHARE` ile kilitler. Lock-only FORCE-RLS policy'leri
`WITH CHECK(false)` kullanır; exact `fas_institution_executor` selection,
relationship veya membership UPDATE privilege'ına sahip değildir. Direct team
grant kapatılmış, yalnız `PENDING_CONTROL_PLANE` membership request; direct SLA
activation/retire kapatılmış, yalnız authorization-bound `DRAFT` üretilmiştir.

Institution code-bearing head `b117e71a013e57efe5e9ce67f777c6b2fe39472f`,
tree `782daa3c4166e7db074bbb2f983562863e2edd8f`, base
`822112fb471ad53365034b9b928b5510b4c06d81` → code binary-patch SHA-256
`4400a1164d4647f9b244ab3ae9cb15145697c9c3ffce2abf3d396b432dbfe329`
ve byte uzunluğu `438510` olarak review packet'te dondurulmuştur. Base→code
farkı `4 commit / 46 dosya / 7.507 ekleme / 31 silme`dir. Fresh PostgreSQL
16.15 `86/86` + clean replay, pure contract `9/9`, pure authorization `9/9`,
exact least-privilege PostgreSQL `12/12`, migration authority `29 PASS + 1`
Bash-unavailable SKIP, tenant writer `166/166` ve `2.222` surface, legacy route
`72/794`, full workspace typecheck, 10 dil i18n, API/Edcons builds,
data-boundary `4/4`, integration DB safety `11/11` ve security regression
`31/31` PASS'tir.

Active-context selection issuer, MFA step-up issuer, Ed25519 key-ring, Control
Plane request apply, staging migration/UAT ve bağımsız review henüz yapılmadı.
Production, staging, `Next`, gerçek PII, dış mesaj/SIS/portal execution,
push/merge/deploy değiştirilmemiştir ve ayrı açık onay gerektirir.

### 2 Eylül 2026 — Institution case-intake eki

Yukarıdaki `86/86` kanıtını supersede eder. Additive
`0086_institution_case_intake_receipts.sql` ile kanonik ledger `87/87`,
Institution FORCE-RLS toplamı `18` olmuştur. Varsayılan kapalı intake adapter'ı
yalnız başarılı gerçek portal submission'ı; current tenant→legacy branch,
application/student, external `admissions.review` relationship/institution,
program ve portal-university mapping bağları aynı transaction'da geçerse kurum
review queue'sunda case'e dönüştürür. Case `shared_profile={}` ve deterministik
maskeli öğrenci referansı taşır; ham external reference, result JSON,
screenshot, iletişim/kimlik veya belge içeriği projection'a girmez.

Source snapshot, external reference, command ve receipt SHA-256 ile dondurulur;
`institution_case_intake_receipts` append-only, case source bağı immutable ve
aynı submission idempotent/concurrency-safe'tir. Exact
`fas_institution_intake_executor` hiçbir Institution tablosunda SELECT/INSERT
yetkisine sahip değildir; yalnız ayrı NOLOGIN/non-super/non-BYPASSRLS owner'lı,
`row_security=on` SECURITY DEFINER fonksiyonunu çalıştırır. Feature modu
`off|allowlist|all` olup varsayılan `off`tur; route/worker wiring, backfill,
staging/production activation, dış portal çağrısı ve gerçek PII yoktur.

Fresh PostgreSQL 16.15 `87/87` + clean replay, pure Institution contract
`10/10`, authorization `9/9`, intake `4/4`, Institution PostgreSQL `12/12`,
intake PostgreSQL `5/5`, migration authority `30 PASS + 1` Bash-unavailable
SKIP, tenant writer `167/167` ve `2.226` surface, legacy route `72/794`, full
workspace typecheck, 10 dil i18n, API/Edcons production builds, data-boundary
`4/4`, integration DB safety `11/11` ve security regression `31/31` PASS'tir.
Production-prefix `66→87` harness'i CI'da bağlanmıştır; bu dilimde mevcut yerel
`fasos_apply_local` DB'si korunmuş ve yeniden oluşturulmamıştır. Bağımsız review,
staging adoption/rollback, dedicated owner/executor provisioning, consentli
allowlist job wiring ve Privacy/Legal hâlâ NO-GO kapılarıdır.

Institution case-intake dahil güncel code-bearing head
`6cb9dd3e2d7f33644c4b98d948d6a91fc02791e4`, tree
`82e52312f660c56fc5ad11871e0e4086388b4bc4`, base
`822112fb471ad53365034b9b928b5510b4c06d81` → code farkı
`6 commit / 51 dosya / 8.922 ekleme / 31 silme`, binary-patch SHA-256
`7812ea20a9c670ac6b3b0c86c19061c8710c04f5c7a9d1020d7cac8e1d1fe2f3`
ve byte uzunluğu `512541` olarak review packet'te dondurulmuştur. Review packet
commit'i code-bearing değildir; bağımsız reviewer exact final branch HEAD'ini
ayrıca kabul etmelidir.

### 2 Eylül 2026 — Institution consent-bound evidence eki

Yukarıdaki Institution case-intake code/review kimliği ve `87/87` kanıtını
supersede eder. Additive `0087_institution_evidence_share_receipts.sql` ile
kanonik ledger `88/88`, Institution FORCE-RLS toplamı `19` olmuştur. Kurum
reviewer'ı artık serbest evidence hash giremez; yalnız exact institution case'e,
Journey verified evidence/requirement sonucuna ve en son aktif
`institution.admissions.evidence_share` in-app consent receipt'ine bağlı,
PII-minimized manifesti seçebilir. Ham document byte veya private object ref
kurum projection'ına girmez.

Share receipt append-only'dir. Idempotent replay current relationship,
verified-evidence ve consent durumunu yeniden doğrular; consent withdrawal eski
receipt replay'ini ve yeni assessment'i reddeder. Assessment DB timestamp'i,
current reviewer membership'i ve program/intake/case scope'u PostgreSQL
trigger/RLS sınırında tekrar doğrulanır. Exact
`fas_institution_evidence_share_executor` tablo yetkisiz/EXECUTE-only; fonksiyon
owner'ı NOLOGIN/non-super/non-BYPASSRLS'tir. Feature `off|allowlist|all`,
varsayılan `off`; adapter default-unwired'dır ve consent, dış gönderim veya
belge aktarımı üretmez.

Güncel code-bearing head `efb8d10e948db878857421be3b9f1b45a77bc8f8`,
tree `e2d0af4a2ee65167937b1e5146311151272c50e0`, base
`822112fb471ad53365034b9b928b5510b4c06d81` → code farkı
`8 commit / 56 dosya / 10.595 ekleme / 31 silme`, binary-patch SHA-256
`a8a2b16a923247bffb0b250287fb3ccc4f904202d4086f163bd4645921be2d5e`
ve byte uzunluğu `589418` olarak review packet'te dondurulmuştur.

Fresh PostgreSQL 16.15 `88/88` + clean replay, pure Institution contract
`11/11`, authorization `9/9`, intake `4/4`, evidence-share `4/4`, Institution
PostgreSQL `12/12`, intake PostgreSQL `5/5`, evidence-share PostgreSQL `7/7`,
migration authority `31 PASS + 1` Bash-unavailable SKIP, tenant writer `168/168`
ve `2.231` surface, legacy route `72/794`, full workspace typecheck, 10 dil
i18n, API/Edcons production builds, data-boundary `4/4`, integration DB safety
`11/11` ve security regression `31/31` PASS'tir.

Production, staging, `Next`, GitHub remote, gerçek PII, consent creation,
worker/route wiring, dış mesaj/SIS/portal execution, merge ve deploy
değiştirilmemiştir. Bağımsız review, staging `0083–0087` adoption/rollback,
dedicated owner/executor provisioning, active-context/MFA issuer'ları,
Privacy/Legal ve consentli staging allowlist UAT ayrı NO-GO kapılarıdır.

### 2 Eylül 2026 — Institution reviewed-evidence enrolment eki

Yukarıdaki Institution consent-bound evidence code/review kimliği ve `88/88`
kanıtını supersede eder. Additive
`0088_institution_enrolment_evidence_binding.sql` ile kanonik ledger `89/89`
olmuştur. Yeni bir enrolment confirmation artık istemcinin verdiği SHA-256 ile
ilerleyemez; exact evidence-share receipt, ona bağlı en son `VERIFIED`
assessment, application program/intake'ine ait güncel `PUBLISHED` requirement
set içindeki `ENROLMENT_CONFIRMATION` evidence type ve hâlâ aktif en son consent
aynı transaction'da yeniden doğrulanır. Tarihsel confirmed satırlar migration
sırasında korunur; migration sonrasındaki her yeni confirmation source türünden
bağımsız receipt-bound'dır.

`institution_enrolments` share-receipt ve assessment kimliklerini composite FK
ile taşır. SECURITY DEFINER resolver current `DECISION_APPROVER` principal,
membership, `admissions.review` relationship, `application.enrolment` data
scope, case state, RLS ve DB saatini fail-closed doğrular. Portal eski hash
prompt'unu kaldırır; reviewer değerlendirmesi exact güncel yayımlanmış kurum
requirement kimliğine bağlanmadan confirmation düğmesi açılmaz. Consent
withdrawal hem resolver'ı hem receipt replay'ini reddeder.

Güncel code-bearing head `7df0c426eb259193191f916324550da3e8edbf05`,
tree `31cef9d0bb5cda77e88cfdf1e557cbc28a6691be`, güncel staging target-base
`453d47cbe1b97c0d09b022181de658f6efd0326d` → code farkı
`17 commit / 57 dosya / 11.333 ekleme / 31 silme`, binary-patch SHA-256
`3fd11784255bb99cff744bd5686b4eefbed5177fdcf65186c5b8fac116e9f779`
ve byte uzunluğu `630792` olarak review packet'te dondurulmuştur.

Fresh PostgreSQL 16.15 `89/89` + clean replay ve production-prefix `66→89`
replay PASS; pure Institution contract `12/12`, authorization `9/9`, intake
`4/4`, evidence-share `4/4`, Institution PostgreSQL `12/12`, intake PostgreSQL
`5/5`, evidence/enrolment PostgreSQL `8/8`, migration authority `31 PASS + 1`
Bash-unavailable SKIP, tenant writer `168/168` ve `2.231` surface, legacy route
`72/794`, full workspace typecheck, 10 dil i18n, API/Edcons production builds,
data-boundary `4/4`, integration DB safety `11/11` ve security regression
`31/31` PASS'tir. Control Plane foundation, Student Journey G45, ChangeSet
adapter, durable audit/reconciliation ve active-context session/lifecycle/repair
PostgreSQL kapıları da `89/89` üzerinde PASS'tir.

Taslak PR #31'in ilk Institution ve convergence workflow run'ları
`33721164042`/`33721163999`, same-source intake yarışında advisory lock bekleyen
ikinci `SERIALIZABLE` transaction'ın stale snapshot ile legacy unique
constraint'e düştüğünü yakaladı. `0fcb46fb`, transaction advisory lock'u
koruyarak caller isolation'ı `READ COMMITTED` yaptı; local disposable PostgreSQL
intake paketi yeniden `5/5` PASS'tir.

Bu ilk düzeltmeden sonraki exact-head run'lar `33722590201`/`33722590203`, aynı
stale-snapshot yarışını evidence-share caller'ında yakaladı. `05c93cbc`, advisory
lock'u koruyup evidence-share transaction'ını `READ COMMITTED` yaptı; pure suite
`4/4`, PostgreSQL suite concurrency vakasıyla art arda beş kez `8/8` PASS'tir.
Code/review head `9d2cf546bbdd8a53a69474cc9fe7a1abc99b2d81` için Institution
Admissions Gate run `33723307855` ve Live-first Convergence Gate run
`33723307835` SUCCESS'tir.

Final docs-only head `1f9101d06cbed197685057d53cc4224b54792464` için Institution
Admissions Gate `33723726118` ve convergence gate `33723726120` SUCCESS'tir.
Bu kanıttan sonra staging target branch'ine çıkan catalog bulk-import hardening
commit'i `453d47cb`, Institution branch'ine çatışmasız merge edilmiştir. Local
catalog `5/5`, Institution pure `12+9+4+4`, intake PostgreSQL `5/5` ve
evidence/enrolment PostgreSQL suite'i art arda üç kez `8/8` PASS'tir; merge
sonrası exact-head remote CI henüz beklenmektedir.

Production, staging, `Next`, gerçek PII, live feature state,
dış mesaj/SIS/portal execution, merge ve deploy değiştirilmemiştir. Bağımsız
review, staging `0083–0088` adoption/rollback, dedicated role provisioning,
active-context/MFA issuer'ları, Privacy/Legal ve consentli staging UAT ayrı
NO-GO kapılarıdır.

## 4 Eylül 2026 — Portal Automation kapalı-döngü v1 yerel eki

`codex/reporting-intelligence-center-20260903` branch'inde Portal Automation
üretim dilimi üç yerel commit halinde ilerlemiştir. Application trigger seçimi
artık canlı pipeline stage kataloğundan gelir; yeni veya drift etmiş stage
otomatik seçilmez ve terminal/won/lost stage dış submit başlatamaz. No-code
adapter JSON yükleme yüzeyi boyut/schema/unknown-property kontrolü, kanonik
SHA-256, immutable version, dry-run/fixture kanıtı ve privileged/jsHook için
ayrı version-bound onaylarla fail-closed çalışır.
Version 2 adapter paketi artık bounded read-only `statusCheck` de tanımlayabilir;
navigate/wait/capture/assert/setVar ve non-mutating HTTP GET dışındaki adımlar
reddedilir. Status, structured missing-document ve official application number
mapping'i uygulama koduna dokunmadan yapılır; identity proof ve official number
yalnız yakalanan application identity istenen external reference ile exact
eşleşirse üretilir. Status kontrolü privileged version approval kapsamındadır.

Additive `0090_portal_lifecycle_observations.sql` ve
`0091_portal_application_artifact_intake.sql` ile kanonik ledger `92/92`
olmuştur. Portal status gözlemleri submission+application composite FK,
redaction, bounded missing-document list, semantic identity proof ve hash ile
append-only/deduplicated tutulur. University application number yalnız exact
labeled/structured/matched-row kanıtı varsa Application tabına yazılır; mevcut
farklı değer overwrite edilmez, approval queue'ya conflict düşer. Offer,
payment, final acceptance ve student card stage değişiklikleri exact artifact
olmadan önerilemez; hiçbir lifecycle proposal portal mutation, dış mesaj,
ödeme veya otomatik CRM stage değişikliği yetkisi taşımaz.

No-code v2 status mapping offer/deposit/acceptance/final/student-card artifact
kontrolünü de tanımlayabilir. Artifact ikinci fazda, yalnız ilgili status bunu
gerektirip application'da dosya yoksa indirilir. Exact allowlisted origin,
redirect-deny + final-origin recheck, zorunlu content-length, hard `15 MiB`,
MIME allowlist ve PDF/JPEG/PNG magic-byte eşliği fail-closed'dur.
Application-scoped content-addressed object key retry'da aynı dosyayı kullanır;
DB kaydı observation+submission+application composite FK ve içerik hashiyle
idempotent bağlıdır. İnsan kullanıcı taklit edilmez, kaynak `portal_automation`
olarak görünür ve stage-document delete API'si bu kanıtı silmez. Dosya mevcut
Application belge alanında Portal Automation badge'iyle görünür.

Status sync PostgreSQL `SKIP LOCKED` row lease ve adapter+university advisory
lane lease kullanır. Böylece aynı portal hesabında tek browser session, farklı
kurumlarda paralellik vardır. Her lane ayrı login/session/timeout sınırındadır;
başarı cadence'i disposition'a göre deterministik jitter ile `2–24 saat`, hata
retry'si bounded exponential jitter, sekizinci hatada quarantine'dır. Raw
browser/provider error veya application number API/log/operasyon ekranına
çıkmaz. Admin Operations sekmesi yalnız aggregate lane sağlıkları, redacted
observation metadata, pending review ve audited quarantine resume gösterir.
Offer/final acceptance monitoring'i sonlandırmaz; yalnız enrolment, reject,
full quota, duplicate/already-registered ve withdrawal terminaldir.

Dedicated `Portal Automation Gate` Linux, Windows ve PostgreSQL 16 kapılarını
tanımlar. Yerel kanıt: fresh `92/92` + clean replay, portal pure `26/26`, dynamic
stage `4/4`, PostgreSQL observation/lane/Guardian/operations/artifact `7/7`, migration
authority `31 PASS + 1` Bash-unavailable SKIP, package manager `6/6`, workspace
ve hedef API/worker typecheck, 10 dil i18n, API ve Edcons production build PASS.
Exact code-bearing head `4f4ce4df3e01b0e71e84a64c02424847a1e6056f`
remote'a push edilmiştir; Institution Admissions `33882911515`, Portal
Automation `33882911634` ve Live-first Convergence `33882911333` Actions
run'larının üçü de SUCCESS'tir.

Proje sahibinin staging deploy onayıyla aynı exact head yalnız
`staging.findandstudy.com` ortamına alınmıştır. Checksum'lı pre-adoption backup
`staging-backup-20260904T140614Z-852b03b671e1` izole PostgreSQL 16.15 restore
tatbikatında ledger `90`, 13 sentetik user, sıfır application ve sıfır portal
submission üretmiştir; disposable container kaldırılmıştır. En az yetkili
migration runner staging ledger'ını `90/90 → 92/92` taşımıştır. Release
`staging-20260904T143054Z-4f4ce4df3e01`, runtime image SHA-256 kimliği
`7c4de1e8c79c16ab94423529e2a9f939d3882a573fcbeb5a14469dd479db601d`dır.
Yalnız staging app konteyneri recreate edilmiş; UID/GID `10042`, read-only
rootfs, cap-drop ALL, no-new-privileges, healthy, restart `0`, public health
HTTP `200` + `dbConnected=true`, altı ek örnek exact release PASS'tir. Final
disk `%80`, `21.072.498.688` byte boştur; prune yoktur.

Authenticated salt-okunur UAT Rules, Operations, Adapter Management,
Submission Board ve Audit Log sekmelerini doğrulamıştır. Trigger stage'ler
Application Pipeline'dan dinamik gelir ve terminal Enrolled/Rejected seçimleri
disabled'dır. `ALLOW_LIVE_INTEGRATIONS=false`, email disabled, background jobs
disabled, AI external reply kill-switch active ve portal worker sayısı `0`
kalmıştır; dış portal çağrısı, submit, poll, adapter upload veya ayar mutasyonu
yapılmamıştır. Production, `Next`, PR merge, gerçek credential/PII ve canlı dış
etki değiştirilmemiştir. Ayrıntı:
`PORTAL_AUTOMATION_CLOSED_LOOP_V1_IMPLEMENTATION_2026-09-04.md`.

Aynı gün staging adoption sonrası no-outbound sentetik adapter kapısı da
tamamlanmıştır. Exact deployed build image read-only rootfs ve `--network none`
ile v2 adapter production slice'ı `26/26` geçmiştir. Ayrı tmpfs PostgreSQL
16.15 konteyneri `--network none`, loopback `5433` ve exact `0→92` migration
ile çalışmış; adapter admin/version, observation, distributed lane lease, fair
claim, quarantine, Guardian idempotency, operations authorization ve artifact
testleri `8/8` PASS olmuştur. Test DB sonunda `92/92` ve user/application/
submission/observation/spec `0/0/0/0/0` olarak reconcile edilmiş, disposable
container kaldırılmıştır. İlk `5432` denemesi hard target pin tarafından
fail-closed reddedilmiş ve artık bırakmadan temizlenmiştir.

Canlı staging'de yalnız aggregate read yapılmıştır: active credential `0`,
portal university `0`, adapter spec `0`, lane `0`; messages, broadcasts,
portal submissions, finance mutation requests ve Journey outbox
denominator'ları `0/0/0/0/0` kalmıştır. UI Test Mode'da, automation/fallback/
fan-out/scheduler kapalı, Operations sayaçları sıfırdır. Health exact release,
ledger `92/92`, restart `0`, fatal log `0` ve leftover UAT container `0`
PASS'tir. Gerçek credential/university/adapter olmadığından portal worker
açılmamıştır. İlk gerçek partner; exact origin, encrypted credential reference,
immutable adapter version, dry-run ve ayrı activation approval ile tek staging
pilot olarak onboard edilmeden live worker veya outbound portal trafiği NO-GO'dur.

Aynı gün custom adapter graduation sınırı fail-closed sertleştirilmiştir.
Bilinmeyen veya admin panelden yüklenen her adapter artık deneysel/manual-only
başlar; üç ayrı durable başarı kanıtı olmadan auto-process açılamaz. API her
portal-university satırında server-authoritative `experimental`,
`staticExperimental`, `successCount`, `graduationThreshold` ve `graduated`
durumunu döner; UI registry dışı anahtarı da muhafazakâr biçimde kilitler. Kod
commit'leri `86c15011`, `2b0dbb86`, exact route-inventory head'i `575763b1`dir.
Bu head için Portal Automation `33888388971`, Convergence `33888388995` ve
Institution `33888389135` Actions run'ları SUCCESS'tir. Network-none adapter
slice `535/535`, registry `15/15`, disposable PostgreSQL graduation `9/9` ve
Portal Management projection `9/9` PASS'tir; API/Edcons direct typecheck PASS,
disposable konteyner kalmamıştır.

Pre-deploy checksum backup
`staging-backup-20260904T151905Z-4f4ce4df3e01` (`4.684.775` byte, SHA-256
`abc53f4b6c0ce35cd2fa43f04f63bb93de4c22114433685c48056ee69272ae8e`)
network-none PostgreSQL 16.15 restore drill'inde ledger `92`, 13 sentetik user,
sıfır application/submission üretmiştir. Exact staging release
`staging-20260904T152458Z-575763b13e6a`, runtime image
`sha256:ed82bb6320f0bfec30e0794f0249128a65a376885b90ece7655f0a9dc3e140fa`
olarak sağlıklıdır; restart `0`, UID/GID `10042`, read-only rootfs, cap-drop ALL
ve no-new-privileges korunur. Altı public health örneği exact release + HTTP
`200` + `dbConnected=true` geçmiştir. Ledger ve aggregate sayaç dizisi
`92|0|0|0|0|0|0|0|0|0|0|0`, worker `0`, dört kill-switch exact ve fatal log
`0`dır. Salt-okunur UI regresyonu kurallar/operasyon/adapter/üniversite
sekmelerini geçmiştir; dış eylem yoktur. İlk pilotin kanonik runbook'u
`PORTAL_AUTOMATION_FIRST_PARTNER_PILOT_RUNBOOK_2026-09-04.md`dir. Partner adı,
exact login origin, hesap/otomasyon izni ve encrypted UI credential girişi
gelmeden worker, real submit, status sweep, fallback veya fan-out NO-GO'dur;
credential chat'e yazılmaz. Production, `Next` ve merge değişmemiştir.

## 5 Eylül 2026 — Portal partner execution verification yerel eki

`codex/reporting-intelligence-center-20260903` çalışma ağacında, commit/push
yapılmadan Portal Automation onboarding ve execution kapıları sertleştirildi.
Additive `0092_portal_partner_verification_receipts.sql` ve fallback soft-delete
benzersizliğini düzelten `0093_portal_program_fallback_active_uniqueness.sql`
ile kanonik yerel ledger `94/94` oldu. Test Login ve Strict Dry Run artık partner generation,
adapter key, enabled spec ID/version/SHA-256, encrypted credential row/update
time ve runtime release kimliğine bağlı append-only receipt'tir; geçmiş çalışma
otomatik kanıt sayılmaz. En yeni current-binding sonuç otoritedir, başarısız
tekrar eski PASS'i iptal eder ve aynı idempotency key farklı evidence ile
kullanılamaz. Strict Dry Run receipt'i database composite FK ile exact
submission/application çiftine bağlıdır.

Manual/per-application enqueue, automatic trigger, inline drain, dedicated
worker, fallback, program refresh ve status-monitoring yolları execution öncesi
current evidence'i fail-closed yeniden doğrular. Dry run current Test Login +
strict v2 adapter; real submit/fallback/poll ayrıca current Strict Dry Run
ister. Credential, adapter version/approval veya partner routing değişikliği
queued işleri sabit review-required koduyla iptal eder, partneri inactive,
auto-process/fan-out'u off yapar ve generation artırır; running browser işi
varsa mutation `409` ile transaction bütünüyle reddedilir. Submit seçim listesi
yalnız current evidence'i olan aktif DB partnerlerini ve secret-free
`dryRunReady`/`realRunReady` durumunu döndürür. Environment-only credential ve
orphan registry adapter yeni partneri açamaz.

Partner Setup UI server-authoritative configuration → Test Login → activation
for verification → Strict Dry Run → manual pilot → automation → operations
akışını ve doğrudan next-action düğmelerini gösterir. Trigger stage seçimi
Application Pipeline kataloğundan dinamik kalır; yeni/drift etmiş/terminal
stage otomatik seçilemez. Uploaded specs common async runner'da inline ve worker
yollarında çözülür. Legacy dry diagnostic'ler hard dry mode'a alındı;
record-specific `complete-1959` package komutu kaldırıldı.

Temiz disposable PostgreSQL 16 kanıtı: fresh `0→94`, replay `94→94`, production
prefix `66→94→94` ve DB portal suite `91/91` (fallback API `7/7` dahil),
static portal contracts `61/61`, worker
lane/target/queue/writeback `4/4 + 2/2 + 5/5 + 9/9`, fallback runner `31/31`,
package manager `6/6`, migration
authority `31 PASS + 1` Bash-unavailable SKIP, workspace typecheck, 10 dil i18n,
API ve Edcons production build PASS. Soft-delete edilmiş fallback business key
partial unique index ile yeniden kullanılabilir; eşzamanlı aynı-key create
transaction kilidiyle tam bir `201` ve bir kontrollü `409` üretir. Hiçbir partner portalına browser çağrısı
yapılmadı. Staging, production, GitHub, live worker/credential/PII/external
delivery, merge ve `Next` değiştirilmedi. Yeni migration hiçbir historical
receipt üretmediği için adoption sonrasında her partner Test Login + Strict Dry
Run akışından ayrı geçirilmeksizin execution açılamaz.

## 5 Eylül 2026 — Operations & Growth foundation yerel eki

Claude review worktree'inde commit/push/deploy yapılmadan, mevcut
application/task/document/portal/integration omurgasını yeniden yazmayan ilk
operasyon dilimi eklendi. `/admin/operations` ve `/staff/work`; görev,
başvuru, belge, portal observation/proposal ve offer son tarihlerini bounded,
deterministik, read-only bir iş/istisna projeksiyonunda birleştirir. Evidence,
Integration, Offer/Visa/Enrolment ve Communication/Consent aynı workspace'te
mevcut kaynaklara bağlanır; consent/guardian authority veya workflow mutation
üretmez. Non-live integration testleri artık başarı sayılmaz; `simulated` veya
`not_supported` olarak görünür.

Additive `0097_social_operations_foundation.sql` ile sosyal hesap registry,
content brief, append-only maker-checker review, publication intent ve
append-only performance snapshot tabloları eklendi. Beş tablo FORCE RLS ve
tenant+organization scope kullanır. `/admin/social` ile `/api/social/*` yalnız
planlama, hesap referansı, takvim ve içerik onay foundation'ını açar; ham secret
ve external account ref tutulmaz, provider publishing/ad-spend/video üretimi
kapalıdır. Production rollout default-off, exact UUIDv7 scope ve least-privilege
executor kimliği ister. Manager approve edemez; creator kendi brief'ini
onaylayamaz.

Yerel PostgreSQL 16.15 ledger'ı veri reseti olmadan `97→98` taşındı; `5/5`
social tablo FORCE RLS ve 13 policy doğrulandı. Migration catalog `98/98`, pure
social `3/3`, operations queue `4/4`, workspace/API/Edcons typecheck, 10 dil
i18n, OpenAPI codegen ve API/Edcons production build PASS'tir. Local
Control Plane'de tenant/org seed olmadığı için sosyal UI güvenli biçimde
configuration-required gösterir. Staging, production, GitHub, `Next`, external
provider ve gerçek PII değiştirilmemiştir. Kanonik kayıt:
`OPERATIONS_GROWTH_FOUNDATION_IMPLEMENTATION_2026-09-05.md`.

## 9 Eylül 2026 — Public Web import preview ve replay-hardening yerel eki

`codex/public-web-foundation-20260908` üzerinde local-only olarak `3b93dee1cebf0fbce984d22916186e682e6a68f4` code-bearing commit'i oluşturuldu; tree `f057384d8a11cf304889b26c9a91cd3bb3f69e46`, karşılaştırma tabanı `e6edad6a3de34f1c597687753a8c18d0f8248bcb`, base→head binary patch SHA-256 `6b8b72dd3d4d73755d31ed4893aafe4cb2066f88a10cb29cf2aa7725355c0a8d`, fark 52 commit/144 dosya/+35.493/-247'dir. Kullanıcıya ait üç patch dosyası commit dışında korunmuştur.

Additive `0123_public_web_draft_intake_replay_hardening.sql` migration'ı journal'a işlendi; migration validator `124/124` PASS'tir. DB tarafı DB-current session/active-selection/authority yeniden doğrulaması, source snapshot `FOR SHARE` kilidi, scoped request key, serializable transaction, ambiguous-COMMIT sonrası durable `REPLAY` ve semantic source-change retry reddi sağlar. `fas_public_web_executor` için owner-private helper'lar ve kritik tablo DML'i fail-closed tutulur; route/UI, executor role grant, publish/index activation ve production/staging wiring açılmamıştır.

Public import zincirine adapter approval + maker-checker, redacted preview, Ed25519 kısa ömürlü preview receipt, server-only runtime boundary, preflight, private server plan ve receipt/plan/release-bound job contract eklendi. Manifest hâlâ declarative JSON'dur; executable mapping kodu, client scope/rol, ham içerik veya secret taşınmaz. Planner 100 kayıt/8 MiB/4 source-read ve 30 saniye bütçeli; executor store concurrency 2'dir.

Kanıt: public-web ilgili saf testleri 160/160; planner 20/20, executor 6/6, source resolver 12/12, intake builder 4/4 + command 6/6 + store 9/9, adapter approval 20/20, preview 14/14, receipt 8/8, runtime boundary 8/8, preflight 19/19, server plan 9/9, job contract 14/14; PostgreSQL intake/source/store suite PASS, public catalog/discovery/render regresyonları PASS, security 37/37, rate-limit 6/6, CI wiring 4/4, migration authority 31 PASS + 1 Bash-unavailable SKIP, workspace typecheck ve API production build PASS. Disposable DB `127.0.0.1:5433/fasos_apply_local` kullanıldı; production credential/PII/provider çağrısı yoktur.

Remote push, PR güncellemesi, staging/production deploy, `Find-And-Study-OS-Next` sync ve runtime aktivasyonu yapılmadı. Bağımsız review, exact-head remote CI, staging UAT, executor grant ve gerçek import pilotu sonraki NO-GO kapılarıdır. Kalıcı ayrıntı: `docs/PUBLIC_WEB_LOCAL_GATE_2026-09-09.md`, `docs/PUBLIC_WEB_STAGING_CANDIDATE_2026-09-09.md` ve `docs/ADR_2026-09-08_PUBLIC_WEB_CONTENT_AND_RENDERING_FOUNDATION.md`.

## 21 Eylül 2026 — Sistem Sağlığı yerel iyileştirmesi

`codex/public-detail-staging-20260919` üzerinde mevcut admin sağlık ekranı ve
salt-okunur endpoint geliştirildi. On ayrı kontrol, eksik/eski ölçüm ayrımı,
bağlantı havuzu beklemesi, portal kuyruk yaşı ve mevcut worker heartbeat'leri,
opt-in süreç bazlı p95/p99, etki/inceleme bağlantıları ve görünür sekmede 30
saniyelik yenileme eklendi. DB kontrolleri bounded READ ONLY transaction,
bağlantı/sorgu süre sınırı ve iki eşzamanlı kontrol sınırı kullanır. Yedek
kontrolü yalnız bounded dosya metadatasıdır; restore/offsite kanıtı değildir.
Otomatik onarım, dış gönderim, worker başlatma veya yeni migration yoktur.

Kanıt: backend/performance/read-path/security 78/78, frontend 17/17,
sentetik EN masaüstü/TR mobil/AR RTL tarayıcı 3/3 PASS; API/Edcons typecheck
ve yerel build, 23 locale i18n ve public bundle bütçesi PASS. Bağımsız yerel
review tamamlandı. Gerçek PostgreSQL smoke/staging UAT yapılmadı; deployment,
production, provider, runtime ayarı veya DB verisi değiştirilmedi. Ayrıntı ve
operasyonel backlog: `docs/SYSTEM_HEALTH_IMPROVEMENTS_2026-09-21.md`.

## 21 Eylül 2026 — Aşama e-postası ve ortak şablon yönetimi yerel eki

Kullanıcının uygulama onayıyla mevcut `message_templates`, `channel_accounts`
ve `email_queue` üzerinde onaylı/sürümlü e-posta şablonları, birden çok şifreli
SMTP hesabı ve Application Pipeline için bağımsız Automatic Email eklendi.
Direct/Agent/Sub-Agent kaynak seçimi alıcıyı değiştirmez; alıcı eşleşen aktif,
doğrulanmış öğrenci hesabıdır. İki kişi onayı, exact sürüm/revision, atomik
outbox/claim, belirsiz SMTP sonucunu otomatik retry etmeme ve geçmiş kayıtları
geriye dönük göndermeme sınırları vardır. WhatsApp akışı korunmuştur.

Yerel kanıt: birleşik API 130/130, genişletilmiş güvenlik zinciri 115/115
(örtüşen testler), UI 14/14, sentetik EN desktop/TR mobile/AR RTL 3/3 PASS;
API/Edcons typecheck/build PASS. Göreve özel boş PostgreSQL 16.15 üzerinde
additive `0124–0125` ve ledger 126/126 fresh/replay PASS. Üretim dump/PII
kullanılmadı. Yeni writer'lar legacy güvenlik karantinasında, external pilot
allowlist sıfırdır. Commit/push, staging/production deploy, gerçek SMTP
doğrulaması/gönderimi veya runtime aktivasyonu yapılmadı. Staging UAT ve
kontrollü sağlayıcı pilotu ayrı kapıdır. Operasyon/rollback ve dosya envanteri:
`docs/PIPELINE_EMAIL_AUTOMATION_2026-09-21.md`.

## 23 Eylül 2026 — Yerel güvenlik/performance hardening (deploy edilmedi)

Kullanıcının “işleri yapmaya devam et” onayıyla
`codex/public-detail-staging-20260919` branch'inde `c2b872ab…` tabanı üzerindeki
çalışma ağacında sharp 0.35.4 / nodemailer 9.1.1, explicit-off dış entegrasyon
politikası ve Academy handoff engeli, immutable local PUT yayıncısı, Course
Finder tek retry owner + 30s read bütçesi ve sınırlı thumbnail/başarıya bağlı
HTTP cache uygulandı. Mevcut yazmalı staging workflow UAT helper'ı run girişinde
ve Session ağ sınırında fail-closed karantinaya alındı; env opt-in açamaz.

Son birleşik yerel gruplar 338 PASS / 1 Windows file-symlink SKIP / 0 FAIL;
API/Edcons ve library typecheck, yerel build, 23 locale i18n, sitemap/bundle ve
normal writer/route inventory PASS. pnpm production graph audit 641 dependency
üzerinde 0 bilinen advisory; bu çalışan image/pentest veya production readiness
kanıtı değildir. External pilot allowlist sıfır ve legacy quarantine korunur.

Önemli sınır: GCS SDK pre-response stream iptali gerçek upstream iptalini
kanıtlamadığından yalnız bounded thumbnail yolu ağ başlamadan unsupported
placeholder verir; normal GCS download contract'ı korunur. GCS thumbnail adapter,
upload grant expiry/consume, PDF processing retry determinizmi, Linux fsync/
symlink, güvenli disposable E2E, replay/receiver koordinasyonu, load/CWV ve DR
açıktır. Source reservation process-RSS hard cap değildir. Crash sonrası local
upload lock otomatik çalınmaz. Commit/push/deploy, DB/migration, staging/
production/provider/runtime ayarı değiştirilmedi. Kanonik kapsam/dosya/test ve
backlog: `docs/SECURITY_PERFORMANCE_HARDENING_2026-09-23.md`.

## 28 Eylül 2026 — Güvenlik öncelikli yerel devam (deploy edilmedi)

Kullanıcının “başla” onayıyla aynı feature branch'in commit edilmemiş çalışma
ağacında dosya sahipliği kontrolü I/O öncesine taşındı; public acente upload'u
mevcut immutable publisher'a bağlandı ve Academy production receiver token'ı
canonical production base URL/ortam sınırıyla korundu. Ayrı process testinde
bulunan EEXIST sonrası lock kaldırma yarışı retryable Busy ile düzeltildi;
kilit çalma veya symlink/non-directory gevşetmesi yoktur. Mevcut CSRF middleware
aynı davranış/sırayla ayrı dosyaya alınarak gerçek auth/storage HTTP testinde
yeniden kullanıldı. Auth ürün davranışı veya receiver contract'ı değiştirilmedi.

Son birleşik API grubu 256 PASS / 1 Windows file-symlink SKIP / 0 FAIL;
Linux gate/staging quarantine/package-manager/public CI saf grubu 36 PASS.
Disposable PostgreSQL 16.15 üzerinde mevcut ledger 126/126 fresh PASS; yalnız
127.0.0.1:5433/fasos_apply_local ve göreve özel yeni cluster kullanıldı. Dar
auth/storage HTTP testi iki kez PASS: owner/anon erişimi, immutable yükleme,
CSRF ve logout sonrası eski cookie replay 401 doğrulandı. Tek rollback-only
fas_app bağlantısı kullanıldı; bütün public tablo sayıları geri döndü,
users/object_owners/sessions/diğer client sayıları 0/0/0/0. Sequence geri sarma
iddiası yoktur. Fixture storage temizlendi, yalnız göreve ait cluster durduruldu;
cluster dosyaları tutuldu. Tam browser/global bootstrap/pool concurrency testi
değildir. Typecheck/API yerel build ve normal writer/route inventory PASS;
641 dependency audit 0 bilinen advisory; external pilot allowlist sıfırdır.

Gerçek Linux kapısı BLOCKED: Docker daemon hazır değil; host/service değişikliği
yapılmadı. Hazır Linux ortamı için beş suite/minimum 61 assertion'lı fail-closed
runner eklendi; saf test başarısı gerçek Linux başarısı değildir. Tam app import'unun
eager notification seed ve LISTEN/reconnect yan etkileri izole testte bulundu;
bu mimari borç ayrı lifecycle/teardown işi olarak açıktır. General upload grant
expiry/consume, cloud upload/thumbnail, webhook replay, Academy receiver tarafı,
full E2E/load/CWV/DR kapıları tamamlanmadı. Staging/production/VPS/provider,
mevcut DB/PII, commit/push/merge/deploy değiştirilmedi. Kanıt, dosya envanteri,
rollout koşulları ve açık işler: `docs/SECURITY_DISPOSABLE_E2E_2026-09-28.md`.

## 28 Eylül 2026 — Student Register öncesi katalog eşleştirme (deploy edilmedi)

Kullanıcının ApplyBoard referans metnini uygulama onayıyla mevcut Student Register,
Catalog, Course Finder ve auth akışları genişletildi. Kayıt öncesinde uyruk,
eğitim seviyesi, hedef seviye, not ve dil beyanı alınır; aktif/açık katalogdan
açıklanabilir destinasyon/program önerileri gösterilir. Bilinmeyen veya evidence'i
eksik/süresi dolmuş kabul kuralı uygun sayılmaz, `review_required` olur; not
dönüşümü ve runtime AI yoktur. Üniversite genel kuralları program override'ı
yoksa miras alınır. Seçilen program kayıt anında yeniden kontrol edilir; yeni
kullanıcı, beyan profili ve doğrulama kodu tek transaction'da yazılır.

Additive `0126_student_registration_matching.sql` ve journal 127/127, göreve özel
disposable PostgreSQL 16.15 fresh migration 127/127 PASS. Workspace/API typecheck,
API production build, 11/11 eşleştirme testi ve student verification/rate-limit
regresyonu 12/12 PASS. Edcons 23-locale i18n, 114 contract testi, production
build, sitemap ve public bundle budget PASS.
Cluster durduruldu; staging/production/PII/provider, commit/push/deploy değişmedi.
Gerçek kaynaklı katalog veri girişi, 23 locale çeviri, hacim p95/p99 ve browser
UAT ayrı release kapılarıdır. Kanıt ve kapsam:
`docs/STUDENT_REGISTRATION_MATCHING_2026-09-28.md`.

## 5 Ekim 2026 — Pages öncelikleri (yerel; deploy edilmedi)

Kullanıcının Pages önceliklerini uygulama onayıyla
`codex/public-detail-staging-20260919` branch'inde, temiz `d85d75f3fcc8...`
başlangıcından mevcut dört public detay bileşenini kullanan sandbox taslak
önizlemesi, modüle yerel TR/EN metinleri ve editör kayıt/çıkış güvenliği
genişletildi. Katalog bloklarında bozuk yanıt/retry koruması eklendi. Taslak
önizlemesi gerçek katalog bilgilerini ve yayınlanmış düzeni salt-okunur alır;
private/external medya ve işlemler kapalı, draft public URL'si yoktur.
Önizleme render paketi public ilk yüklemeye eklenmez.

Birleşik browser 56/56, gerçek uygulama router hook'uyla tekrar 11/11,
detail-content 20/20, mevcut API saf regresyon 16/16, Edcons build öncesi
125/125, typecheck/i18n/build/sitemap/bundle-budget PASS. Test grupları
örtüşür; benzersiz test toplamı değildir. Gerçek verili browser testleri
staging'den anonim GET ile dört örneği alıp yerel kodda EN/AR ve üç genişlikte
render eder; staging login/yazı veya PostgreSQL/gerçek başvuru testi değildir.

Navigation API bulunmayan tarayıcılarda geri/ileri koruması global router'ın
önüne bağlanmadan garanti edilemez; scope genişletilmedi, dirty editörde açık
TR/EN uyarı vardır. Gerçek editoryal/çeviri/medya tamamlama, tam staging UAT
ve onaylı yayın kapıları açıktır. Auth/CRM/payment/Course Finder mantığı,
DB/migration, global router/i18n/design, CI/deploy değişmedi. Commit/push,
staging/production deploy ve gerçek içerik yayını yapılmadı. Kapsam, bütün
dosyalar, kanıt ve PARTIALLY READY sınırı:
`docs/PAGES_AUTHORING_LOCAL_2026-09-16.md` içindeki 5 Ekim eki.

### 27 Kasım 2026 — bağımsız iş pipeline'ları yerel inceleme eki

`codex/local-work-pipelines-20261127` branch'inde öğrenci Lead/Student/Application
akışlarından ayrı yerel iş panoları geliştiriliyor. Pano/tablo, stage/kart,
ekip erişimi, not/görev/geçmiş ve açık kanal/embed/web-to-lead source bağları
ayrı `local_work_pipelines` şemasını kullanır. Feature yalnız loopback
`127.0.0.1:5433/fasos_apply_local` + kapalı canlı entegrasyonla çalışır;
production activation fail-closed'dur. Bu işte staging/Apply deploy yapılmadı.
Yeni, sentetik verili cluster kullanıldı; gerçek veriler aktarılmadı.
17 yerel entegrasyon kontrolü PASS; frontend typecheck PASS; genel API
typecheck'teki önceki `embedLeadFormI18n.ts:41` hatası sürer. Kullanıcı geri
bildirimiyle ayrıntılı workspace UI'ı kaldırılıp mevcut Lead ekranının
kart/sütun/toolbar/tablo dili ve kısa düzenleme dialog'ları esas alındı.
Sekmelerle geçiş ve `+` ile yalnız ad girerek pipeline ekleme vardır.
Yerel browser'da pano/tablo, aşama yönetimi, pointer drag/drop ve geri alma,
kart kaydetme doğrulandı. Kanal/source ve CRM ayrımı değişmedi. Ayrıntılar:
`LOCAL_WORK_PIPELINES_2026-11-27.md`.

### 27 Kasım — yerel pipeline etkinlikleri
Bağımsız pipeline kartlarına Lead ekranı dilinde ayrı not/takip/geçmiş sekmeleri,
aynı sistem içi notifications + transaction-bound bus bildirimi ve admin/staff
dashboard projection eklendi. Takiplerde tarih/saat, sorumlu, açıklama, düzenle,
tamamla/yeniden aç vardır. Local launcher 30 sn reminder tick çalıştırır;
marker + notification atomiktir; üyelik kaldırma/archive hatırlatmayı engeller.
CRM follow-up/lead/student/application tabloları kullanılmaz. Mevcut Embed
formları source seçimi gruplandırıldı; /admin/embeds yönetim linki, yenile ve
başka board'a bağlı kaynağı kilitleme eklendi. 15 hedefli local API/DB senaryosu
PASS; UI not/dashboard/link/tamamlama/source PASS; frontend typecheck PASS.
API typecheck yalnız eski embedLeadFormI18n.ts:41 ur hatasında kalır.
Staging/Apply, dış e-posta/WhatsApp ve production wiring değişmedi.
Ayrıntılar LOCAL_WORK_PIPELINES_2026-11-27.md içinde.

### 27 Kasım — pipeline'a özel Excel
Yerel pipeline toolbar'ına XLSX export + önizlemeli XLSX/XLS/CSV import eklendi.
Export/import tüm sorgularda explicit board ID ve mevcut erişim kontrolünü
kullanır; başka board metadata/record ID reddedilir. Tekrarlı import kopya
açmaz; hatalı veya stale preview hiçbir kayıt yazmaz. 14 local API/DB + XLSX
round-trip kontrolü PASS. İç tarayıcı navigation/focus timeout nedeniyle UI
indirme/yükleme doğrulaması tamamlanmadı; UI PASS iddiası yoktur.
Kapsam/sınırlar: LOCAL_WORK_PIPELINE_EXCEL_2026-11-27.md. Deploy/push yok.

### 27 Kasım — pipeline seçici/favoriler
Tüm board'ların yatay listesi yerine sunucuda aranan açılır seçici kullanılır;
yalnız kullanıcı favorileri yataydır. Tercihler kullanıcı ID'sine göre bu
tarayıcıda saklanır; yetki artışı veya cihazlar arası sync yoktur. 14 hedefli
kontrol PASS. İzole local SSE development lease + cleanup 2 test PASS;
production stream/launcher değişmedi. İç tarayıcı reload/focus timeout nedeniyle
yeni görünüm UI doğrulaması tamamlanmadı. LOCAL_WORK_PIPELINE_PICKER_2026-11-27.md.

### 28 Kasım — yalnız local pipeline/Inbox eşleşmesi
Pipeline ekip erişimi seçimi ve ortak dar aşama/atama PATCH eklendi. Açık
conversationId bağı olan kartın aşama ve sorumlusu Mesajlar sağ panelinde görünür;
Mesajlar ataması aynı karta ve konuşmaya atomik yazılır, CRM zincirine yazılmaz.
Commit-bound inbox olayı, üyelik/revision doğrulaması ve atanmış üyeyi çıkarma
guardı vardır. 12 local API/DB kontrolü ve sentetik UI iki yön akışı PASS; frontend
typecheck PASS, API yalnız eski ur locale hatasında kalır. Local read-state unique
indeksi eksikliği ayrıca onarıldı; staging/Apply/deploy/push yoktur. Ayrıntılar
LOCAL_WORK_PIPELINE_INBOX_2026-11-28.md. Önceki UI timeout notları, seçici için
LOCAL_WORK_PIPELINE_PICKER_2026-11-27.md içindeki doğrulamayla supersede edilir.

### 28 Kasım — local pipeline ortak iletişim alanı
Elle kayıt ekleme/düzenleme aynı ortak PhoneInput bileşenini kullanır: katalog
ülke kodu araması, bayrak/kod, sayısal telefon girişi. Telefon ve e-posta tam
genişliktedir; PhoneInput'a geriye uyumlu id/name/disabled desteği eklendi.
Sentetik UI kaydında +1 koduyla kaydetme ve tekrar düzenlemede kodun korunması
doğrulandı; frontend typecheck PASS. ksks kullanıcı pipeline'ına test kaydı
eklenmedi; sentetik kayıt mevcut TEST pipeline'ında tutuldu. Deploy/push yok.

### 28 Kasım — pipeline ortak i18n
Local pipeline arayüzü 130 anahtarlı workPipelines namespace'ine taşındı; mevcut
23 dil dosyasında karşılığı vardır. Excel/favori/not/takip/dashboard/Mesajlar,
bildirim ve ortak telefon/atama metinleri kapsandı; kullanıcı içeriği ile Excel
makine sütunları korunur. Urduca dahil RTL ortak isRTL kullanır. i18n denetimi,
24 runtime testi, 23 dil React render, mevcut 3 bildirim testi ve frontend
typecheck PASS. Canlı
tarayıcı dil ekranı navigation/focus timeout nedeniyle görsel doğrulanamadı;
local servisler HTTP200/health başarılıdır. LOCAL_WORK_PIPELINE_I18N_2026-11-28.md.
Staging/Apply/deploy/push yoktur.

### 28 Kasım — bağımsız pipeline staging yayını
Kullanıcının staging yayın talebiyle explicit staging-only environment gate,
0144 additive schema/RLS ve Inbox read-state unique index, in-app reminder
startup/shutdown eklendi. Local feature source 94f4c61a; staging integration
8c44bafee32f37474b81284493ed328587762f50. Health ve 145/145 migration PASS;
27 gerçek staging sentetik API kontrolü, 23 locale parity/render PASS. Dış
iletişim ve Apply production kapalı/değişmedi. Test board'lar arşivlidir.
Oturum içi browser görsel kontrolü login gerektirdiği için tamamlanmadı.
Staging integration remote push mevcut sunucu GitHub auth yokluğu nedeniyle
bekler; committed source + bundle korunur. Detay: STAGING_WORK_PIPELINES_2026-11-28.md.

### 28 Kasım — staging pipeline gerçek UI/UX kontrolü
İç tarayıcıyla 23 dil ana ekranı, kayıt/telefon, drag/drop, not/takip,
bildirim/dashboard, XLSX indirme/aynı dosya önizlemesi, favori/kaynak seçimi
incelendi. Admin/staff dashboard çift mount düzeltildi; boş aktivite kutusu
gizlenir. Pipeline sözlük hataları ve atama menüsü copy'si düzeltildi; RTL'de
sidebar doğru tarafa alındı, iletişim alanları LTR isolate edildi. Local
ac850912, staging a6ecdc5706c608576e9153a7df701577abf53b27; frontend overlay
yayında, health PASS. TypeScript/i18n/render/build PASS. Aktif kanal yokluğu
nedeniyle Inbox UI ve uygulanmayan viewport nedeniyle mobil görsel kanıt yok.
Detay STAGING_PIPELINE_UI_REVIEW_2026-11-28.md; Apply production değişmedi.

### 28 Kasım — dashboard pipeline paneli kaldırıldı
Kullanıcı önceki ayrı dashboard kutusu talebini geri çekti. Admin ve staff
Dashboard içindeki WorkPipelineDashboardWidget import/mount'ları kaldırıldı;
mevcut Upcoming Follow-ups alanı korunur. Pipeline not/takip ve in-app
bildirim yetenekleri aynen kalır. Local 37be75fa, staging integration 73aa7d96;
release staging-20261128T053646Z-73aa7d96f254. Frontend build ve health PASS.
Canlı admin UI'da pipeline panel sayısı 0, Upcoming Follow-ups başlık sayısı 1
olarak doğrulandı. Ayrı pipeline dashboard kutusunu yeniden ekleme.

### 28 Kasım — pipeline takipleri mevcut Upcoming Follow-ups listesinde
Kullanıcı talebiyle ayrı panel eklenmeden mevcut /follow-ups/upcoming read
projection'ına pipeline takipleri dahil edildi. Tenant + board erişimi, staff
atanan/oluşturan kapsamı, admin createdBy filtresi, 7 gün/gecikmiş açık kapsamı
korunur. CRM takip satırı kopyalanmaz. İki kaynak tarih sırasıyla birleşip ortak
20 sınırından geçer; pipeline satırının linki ilgili board/card'ı açar.
Tamamlama sonrası ortak query invalidate edilir; dashboard 30 sn refresh alır.
Local HTTP/DB testinde tarih/completed/archive/filter/board privacy/agent deny,
global sort ve CRM satır sayısının korunması PASS. API/frontend build PASS.
Local source 375acb29; staging f56c6653f262e71b74b8dbd08505ae6755309e03,
release staging-20261128T054432Z-f56c6653f262; app healthy. Gerçek staging UI'da
mevcut Upcoming Follow-ups içinde TEST takip göründü, link doğru Edit record
penceresini açtı, tamamlanınca kayboldu. Ek panel sayısı 0, mevcut kutu sayısı 1.
DB migration yok; Apply production değişmedi. Deneme takip tamamlanmış bırakıldı.

### 28 Kasım — sistem arayüzü çeviri düzeltmeleri ve staging teslimi
23 locale / 10.985 key eşliği, mükerrer namespace ve placeholder kontrolleri
zorunlu kalite kapısında PASS. 4.305 sabit UI kaynağı ortak lookup'a taşındı;
137.696 locale girdisi AI inceleme/çeviri hattından geçti, 125.852 değer değişti.
Katalog/API/status kimlikleri, kod örnekleri, özgün adlar, kullanıcı içeriği ve
frozen sözleşmeler korunur. Sidebar Team workspace, Settings dil bildirimi,
RTL açıklamaları ve ekran okuyucu bildirim etiketleri düzeltildi. UI metinleri
iki lazy shard/locale halinde; mevcut bundle limitleri artırılmadı.
Local code e1f40758; staging source faea5ad3953e; release
staging-20261128T073747Z-faea5ad3953e, image ui-localization-complete.
Frontend typecheck, 190 normal build testi + 5 UI runtime testi, i18n/build/
bundle-budget PASS. Gerçek browser'da 23 dil geçişi, 3 RTL, 12 ana modül ve
TR katalog/pipeline/task kontrolü PASS; son tercih EN. API health/dbConnected
ve container healthy. DB migration/production/gerçek mesaj/imza işlemi yok.
Staging PublicPage tasarım deltasını koruyan cherry-pick entegrasyonu kullanıldı.
Geçici export final public paketten, tamamlanan worker container'ları temizlendi.
Ayrıntılı kapsam/sınırlar: STAGING_SYSTEM_TRANSLATION_QA_2026-11-28.md.

## Kalıcı kullanıcı talimatı — tüm değişikliklerde çok dilli teslim (28 Kasım 2026)

Bundan sonraki tüm geliştirme, düzeltme, tasarım ve özellik çalışmalarında çok dillilik başlangıçtan itibaren işin zorunlu parçasıdır. Çeviriler sonradan tamamlanacak ayrı bir iş olarak bırakılmaz.

- Yeni veya değişen kullanıcıya görünen tüm metinler ortak i18n yapısından gelmelidir: menü, başlık, form, buton, tooltip, doğrulama/hata/başarı mesajı, modal, boş/yükleniyor durumu, bildirim ve erişilebilirlik etiketi dahil.
- İlgili çeviriler aynı değişiklikte sistemin desteklediği TÜM dillerde tamamlanır. Şu an 23 dil vardır; kapsamın kaynağı güncel desteklenen dil listesidir, sabit bir EN/TR listesi değildir.
- Seçilen dilde başka dilden arayüz metni bırakılmaz; yalnız anahtar eklemek veya İngilizce metni diğer sözlüklere kopyalamak tamamlanmış çeviri sayılmaz. Terminoloji ve anlam tutarlılığı korunur.
- Değişkenler, çoğul/sayı/tarih/para biçimleri ve Arapça/Farsça/Urduca gibi RTL dillerindeki yön ve yerleşim dikkate alınır. Görünür metin çevirisi API yollarını, kimlikleri, rol/statü değerlerini veya örnek kodları değiştirmemelidir; marka ve doğrulanmış özel adlar korunur.
- Teslim/yayın öncesi i18n anahtar/placeholder eşliği ve ilgili kontroller çalıştırılır; değişen ekranın dil geçişi ve gerektiğinde RTL görünümü doğrulanır. Eksik çeviri varsa iş tamamlandı diye sunulmaz; somut engel açıkça belirtilir.
- Bu kural admin/staff, agent/sub-agent, student ve public arayüzlerde geçerlidir. Mevcut güvenlik, veri ve deployment yetki sınırlarını genişletmez.

### 28 Kasım — ayarlanabilir başvuru deadline hatırlatmaları
Yerel f647bb40; staging 1402358d36fe, release staging-20261128T083905Z-1402358d36fe.
0145 additive migration ile ledger 145→146 resmî hedef bağlı runner'da PASS;
checksum backup + network-none gerçek restore PASS. App healthy.
Settings/Notifications genel gün listesi; üniversitede INHERIT/CUSTOM/boş=OFF.
0–3650 gün, en çok20; varsayılan30/7 korunur, sabit seçenek zorunluluğu yok.
Revision/concurrency/ABA, transactional audit ve etkilenen bekleyen intent iptali
vardır; SENT değişmez. Tek aktif doğrulanmış dönem programlara miras kalır;
çoklu dönemde seçim istenir, cross-school/çelişkili tarihler API+DB'de reddedilir.
Course Finder ve public program Bilgi pencerelerine ortak takvim eklendi.
23 dil/18 yeni metin, DB/API/UI typecheck,10 pure + local DB/HTTP +190 build testi
PASS. Gerçek UI genel45/14/3/0, üniversite21/5, genel değişimde override koruma,
devralmaya dönme ve TR/AR RTL PASS. Ayarlar30/7 ve override yok durumuna döndü.
Önemli: gerçek staging dönem sayısı0,151.316 programda period/deadline override0.
Gerçek takvim verisi girilmemiştir; legacy intake metni deadline sayılmaz.
Sentetik preview ve gerçek gönderim kapalı kalır; tarih uydurma/production yok.
Ayrıntı: DEADLINE_REMINDERS_IMPLEMENTATION_2026-11-28.md.

### 28 Kasım — yeni acente Academy ilk yetki eşlemesi
Yeni agent/sub_agent ve application activation yollarında academy feature ile
academy.access eşlemesi eksikti; admin tick toggle sonraki sync ile düzeltiyordu.
Ortak agentAcademyAccess helper'ı yaratma/aktivasyon transaction'ına alındı;
admin edit yalnız Academy özelliği gerçekten değiştiğinde explicit override
edebilir. Initial modda mevcut true/false ret/grant korunur; provisional/staff
kendiliğinden grant alamaz. Agent/sub_agent auth ve user-scoped sidebar profili
30 sn yenilenir; agent_staff5 sn korunur. Yeni UI metni veya migration yok.
Local d2e0fad9; staging59a28b040637; release
staging-20261128T090314Z-59a28b040637. API/UI/DB typecheck,11 local DB+ilk login,
27 safety/provisioning ve190 build testi/i18n PASS. Staging'de mevcut2 enabled
plan/eksik yetki kaydı exact-scope auditli işlemle onarıldı; eksik0/audit2,
ledger146, apphealthy. Dış Academy handoff staging'de kapalı; production yok.
Ayrıntı AGENT_ACADEMY_INITIAL_ACCESS_2026-11-28.md.


## 29 Kasım 2026 — staging vize ikinci dilim

Ayrı feature branch `codex/staging-visa-workflow-20261129`, draft PR #43, code `7df3c947`. Staging integration `0c1f6c1c`, release `staging-20261129T092410Z-0c1f6c1cd45b`, ledger152/152. Ayrıntı `docs/VISA_PREPARATION_GUNCEL.md`. Gerçek application writer/öğrenci-belge/OCR/sağlayıcı gönderimi/pilot kapalı; yalnız TEST simülasyonu ve izole sentetik HTTP testleri. Onaysız kaynaklara sonuç yok. Sonraki oturum gerçek yetenek tamamlandı diye yorumlamaz. Önceki SEO işi bitirildi ve bu release’te korundu. Tüm UI değişikliklerinde mevcut 23 dil/RTL kapsamı korunacak.


## 29 Kasım 2026 — staging vize yönetim ekranı

Ayrı branch `codex/staging-visa-admin-workspace-20261129`, taslak PR #44; kod kaynağı `20c3c5e4`. Staging release `staging-20261129T112501Z-8cbc6b163139`, entegrasyon commit `8cbc6b1631396cbaaf31662fced7c0aca3e4e3b0`, HTTP health/dbConnected doğrulandı. Destinasyon kapsamı, odaklı gereklilik/adım editörleri, kaynak yetki türü, geriye uyumlu Excel ve yeni TEST toplam skor 95 tavanı eklendi. 41 yerel odaklı, 190 staging frontend + 46 odaklı build testi geçti. UI kaydet/reload ve mobil kontrolü yapıldı. Gerçek öğrenci/Application writer/OCR/provider ve partner PDF branding hâlâ bağlı değildir; global kaynak nüfusu ve temel kural paketi kalıtımı tamamlanmış değildir. Production ve gerçek gönderimler kapalı. Son durum ve kanıt: docs/VISA_PREPARATION_GUNCEL.md; tasarım: docs/VISA_ADMIN_WORKSPACE_2026-11-29.md. Önceki SEO işi korunur.


## 29 Kasım 2026 — tüm pipeline aşamalarında vize ayarı

Branch `codex/staging-visa-all-pipeline-stages-20261129`, taslak PR #45; runtime kaynaklar `267667a7` + `4cdf998f`. Staging release `staging-20261129T115602Z-f3de21d7ccf9`, integration `f3de21d7ccf94833da08a1ad4c9273e85ae3cb5c`; deploy/health PASS, DB aynı, migration yok. Lead/Student/Application ve bağımsız board aşamalarında ortak görünür anahtar ve ayrı kaydetme; tür+board+aşama izolasyonu, legacy Application/dedup uyumluluğu. 43 yerel odaklı +9 pasifleştirme HTTP tekrarı; staging 190 frontend+47 odaklı build PASS. UI üç core ve iki bağımsız stage kaydet/reload/izolasyon doğrulandı; test anahtarları kapalı bırakıldı. Gerçek event writer/student/model/send wiring hâlâ kapalıdır; özellik canlı pilot diye yorumlanmaz. Güncel kanıt docs/VISA_PREPARATION_GUNCEL.md. Tüm dillerde geliştirme kuralı korunur.


## 29 Kasım 2026 — stage erişimi ile rota seçimi ayrıldı

PR #46, branch `codex/staging-visa-stage-access-auto-route-20261129`; runtime kaynak `6ad73794` + `694726fd`. Staging release `staging-20261129T121232Z-b8997cdd7d27`, integration `b8997cdd7d27594013a771f4a65bc45723337b47`; sağlıklı/clean, migration yok. Pipeline stage Route code alanı kaldırıldı; erişim ülke filtresiz, kurallar altı kriterle tek onaylı/published rotadan otomatik seçilir. Eksik/çakışmalı kaynakta erişim dosyası olabilir ama assessment/AI/rapor yok; kaynak onaylanınca aynı dosya devam eder. Eski stage routeCode etkisiz; eski raporlar/bağlı rotalar değişmez. 46 local focused +190 staging frontend+49 focused build PASS; UI Visa OK rota seçimsiz Save/reload ve başlangıç false durumuna dönüş doğrulandı. Gerçek öğrenciler/event writers/provider/send/pilot kapalıdır. Güncel: docs/VISA_PREPARATION_GUNCEL.md.


### 29 Kasım 2026 — Vize admini: üç üst sekme ve dinamik katalog destinasyonları

Ürün sahibinin admin-only talebi uygulandı. Kalıcı model Overview / Destinations / Students; aktif ülke + aktif/açık okul + aktif, dolu olmayan kontenjanlı program üzerinden dinamik destinasyon okuması. Bilinmeyen kontenjan sıfır değildir. Katalog kopyası veya manuel ilgisiz destinasyon oluşturma yok. Ülke iç kenar menüsü; Students salt okunur yetkili TEST dosyaları (şu an 0); öğrenci/acente paneli sonraki dilimdir. Ortak AI/Excel kapsamı açıkça belirtilir; TEST simülatörü Overview altındadır. Radix Tabs iki kökü mevcut i18n dir değerini alır; bu RTL aktarımını yeni UI revizelerinde koru. 23 dil parity zorunludur. Taslak PR #47, kod 034d5438+c4d61816+99766496. Staging 43027bb6bc4d31bea06520f2dd200887ae29dba0 / staging-20261129T132528Z-43027bb6bc4d / editorial-43027bb6; deploy exit0, source clean, public health/dbConnected=true, runtime non-root/read-only, DB aynı. 48 local focused +7 HTTP regresyonu; son build190+4+46 PASS. EN/TR/AR, 390px mobil, Excel 5 satır unchanged önizlemesi doğrulandı; gerçek kaynak yayınlama/öğrenci/provider/send/production/migration/backfill yok. Güncel: docs/VISA_PREPARATION_GUNCEL.md ve docs/VISA_ADMIN_NAVIGATION_2026-11-29.md.


### 29 Kasım 2026 — Türkiye resmî kaynakları, yalnız UI taslak girişi

Dört tam kapsam (PK/PK/Karaçi; IN/IN/Yeni Delhi; US/US/New York; PK/US/New York), 15 kaynak kaydı / 7 resmî URL, 56 belge ve 21 süreç adımı staging admin Excel UI ile kaydedildi. Dört rota ve 15 kaynak editörü tek tek kontrol edildi. Export karşılaştırması ve 96/96 Değişmedi UI tekrarı PASS.

Güncel New York 61300e70… 2026 PDF'si resmî 2 Haziran menüsünden indirildi ve iki kaynak kaydına eklendi; sistemden indirilen PDF'nin SHA-256 değeri özgün dosyayla eşittir. New York'ta üç aylık banka/sponsor alternatifi, altı aylık sigorta ve ABD vatandaşlığına göre harç farkı korunur. Eski indeks dosyasındaki altı aylık banka, gelir ve gayrimenkul maddeleri kaldırıldı. Yeni Delhi'nin 22 Ocak 2020 listesi güncel uygulanabilirlik, yetki bölgesi ve kanal teyidi bekler (Conflict=true).

Diğer 14 kaynakta Conflict=false olsa da 15 yeni kaynak ve dört rota hâlâ yayımlanmamış taslaktır; bağımsız onay yoktur. Bütün dünya vatandaşlık/ikamet kapsamı tamamlandı iddia etme. Tarihler bugünkü idari yeniden kontrol tarihidir; resmî son geçerlilik tarihi değildir. Gerçek dosya sayısı 0; production, kod, deploy, migration, öğrenci, sağlayıcı veya gönderim değişikliği yapılmadı. Runtime 43027bb6 korundu. Ayrıntı: docs/VISA_TURKEY_OFFICIAL_SOURCES_2026-11-29.md.

### 29 Kasım 2026 — Moğolistan ikameti kaynak taslakları (en güncel sayılar)

Sekiz yeni MN ikamet/başvuru kapsamı UI ile taslağa kaydedildi (vatandaşlık MN, PK, IN, BD, NP, BT, CN, KZ). Seed hariç toplam 36 rota / 138 kaynak / 609 belge / 202 adım; seed dahil 37 rota / 139 kaynak. Ulanbator resmî PDF erişilebilir ve hash kaydedildi, HTML indeks 404: PDF revizyon/güncel uygulanabilirlik teyidi açık, 8 kaynak Conflict=true. Teyit verilmeden aktif değerlendirme yok. Sekiz rota ve sekiz kaynak editörü kontrol edildi. İlk 167 Create, tekrar 167 Unchanged, tam export UI roundtrip 990 Unchanged; kanonik importer testi PASS. Dosya 1000 satır tavanına yakındır; global kapsam için ortak paketler ve sürdürülebilir Excel işlemi hâlâ açık. Gerçek dünya kapsamı tamamlandı denmez. Kod/deploy/migration/production/gerçek öğrenci/provider/send yok. Öğrenci portalı değişiklikleri korunur; runtime 63fe2c4d / staging-20261129T172015Z-63fe2c4d8c69 değişmedi. Güncel not ve evidence: docs/VISA_PREPARATION_GUNCEL.md, docs/evidence/VISA_TURKEY_MONGOLIA_VERIFICATION_2026-11-29.json. Untracked PDF çıktıları korunur.

### 29 Kasım 2026 — Önceki Türkiye kapsam genişletmesi

UI üzerinden 24 yeni tam kapsam eklendi: toplam 28 rota, 130 rotaya bağlı kaynak/14 farklı URL, 498 belge, 162 adım. On vatandaşlık ve altı ikamet/başvuru ülkesi; seed ayrıca korunur (29 rota/131 kaynak). Yeni Delhi canlı Contact + 2022 VAC/yetki + 3 Mayıs 2024 genel sayfanın 2020 eğitim listesine yönlendirmesiyle yayınlanmış kanal/yetki bağı çözüldü; Conflict kaldırıldı. Bu 2026 liste revizyonu veya şahsi konsolosluk teyidi iddiası değildir. Dakka/Mosaic ve Nijerya/Sefa güncel duyuruları, Haziran Lagos açılışı ve yabancı ikamet farkları korunur.

28 rota ve 130 kaynak editörü tek tek UI kontrolü; ilk önizleme 722 Create+7 Update+16 Unchanged, son 745/745 Unchanged. Export kanonik karşılaştırması PASS. Tüm kayıtlar yayımlanmamış taslak, bağımsız onay yok; Students 0. Tam dünya kapsamı tamamlandı denmez. Tür başına 200 kayıt/dosya 1000 satır sınırı; global kapsam için ortak mission/kaynak paketleri ve vatandaşlık/statü istisnaları gerekir, bu işte runtime değişmedi. Bugünkü kaynak tarihleri idari tekrar-kontroldür, hukukî expiry değildir. Production, gerçek öğrenci, model/provider/send, migration veya deploy yok; 43027bb6 korunur. Ayrıntı docs/VISA_TURKEY_COVERAGE_EXPANSION_2026-11-29.md ve docs/evidence/VISA_TURKEY_EXPANSION_VERIFICATION_2026-11-29.json. Önceki untracked output/pdf/visa-workflow korunur.

### 29 Kasım 2026 — Ortak kaynak ve Excel teslimi (en güncel)

Staging kaynak head: ef05b7da527374384d4fdee55b2ce8794cecd362; release: staging-20261129T180429Z-ef05b7da5273. Ayrı kaynak dalı codex/staging-visa-shared-sources-20261129 / taslak PR #49; kod commitleri 70fcb4ef ve a16b3d26. Ortak kaynak ek rota seçimiyle kullanılır; yayında routeScopes dondurulur, eski scope ve sürüm pinleri korunur. Excel: 20.000 satır / 8 MiB / 48 MiB genişletilmiş veri; mevcut 4 MiB katalog sınırı, toplam satır bütçesi ve 2.000 rota/kaynak kaydı sınırı korunur. UI önizlemesi 100 satırlık sayfalara ayrılır. Yeni Kaynak Bağlantıları sayfası hücre karakter sınırını önler; eski 8/10 sütun ve AdditionalRouteCodes okunur. Moğolistan ikameti için sekiz rota ortak MN kaynağına bağlandı; diğer yedi kopya silinmedi, Conflict=true ve onay engelleri korundu. Seed dahil 37 rota, 139 kaynak, 610 belge, 203 adım, 2 PDF korunur; yedi rota referansı dışında içerik birebir aynı. Eski 990 satırlık dönüş ve son 997/997 Unchanged UI testi PASS; 1.191 satırlık sentetik önizleme kaydedilmedi. Son yayın adayında 261 test, 23 dil kontrolü ve TypeScript/build PASS. Production, migration, gerçek öğrenci, sağlayıcı, gönderim veya rota/kaynak yayını yok. Untracked PDF çıktıları ve diğer işler korunur. Ayrıntı: docs/VISA_PREPARATION_GUNCEL.md.


### 30 Kasım 2026 — Vize TEST bölüm95 ve tam ortalama

Kullanıcının A kararı uygulanmıştır; artık karar bekliyor diye yorumlama. TEST-SCORE-3-AREAS95-MEAN/presentation8: her bölüm0–95, genel=sum/4, ikinci cap/round yok. Beş renk UI/PDF'de aynı; eski raporlar immutable. PR55/kod6316082f; staging f40f0b341ee83aa103b7a06af553b3b3b869dee3 / staging-20261130T065435Z-f40f0b341ee8. Aynı student11/user15/application6 yeni completedv12:95/95/95/95→95; desktop/mobil/PDF4sayfa PASS, v10hash aynı, dedup12korundu. Dört resmî kaynak gerçek tekrar-inceleme sonrası yalnız TEST rota/kaynakv2; editor2/publisher3 mevcut sentetik hesaplar, rol/grant değiştirilmedi. Yeni16known-answerTEST belge sürümü, normal öğrenci rıza/gönderimi; gerçek OCR/AI değildir.307test/23dil/typecheck/build PASS, nonroot/read-only/health/DBkorundu. Production/Apply/migration/gerçek öğrenci/belge/send/pilot yok. Güncel: docs/VISA_PREPARATION_GUNCEL.md; ayrıntı docs/VISA_SCORE_MEAN95_2026-11-30.md.


### 30 Kasım 2026 — Öğrenci başvuru aç/kapat ve belge yanıtları

PR56, kod05e36b57/ad9e1bf1/e730734f; staging789f5fa3944e7f0c287fbd47db6efc342beb15c5 / staging-20261130T073009Z-789f5fa3944e. Kartlar bağımsız collapse/expand; ilk açık. Başvuruya bağlı katalog/custom talepleri öğrenci UI upload→canonical documents pending; özel talepler inceleme bekler. Talep row lock/yanıt kimliği, doğru student/application çifti, ayrı customother dosyaların korunması; scalar ANY SQL hatası inArray düzeltmesi. TEST user15/student11 app6/app7 UI desktop/mobil/keyboard ve3yükleme; adminGET belgeler40/42 app6pending, katalog8 yeni45 app7pending→talepclosed; crossapp korunur. Tam326+APIson104, UI/sharedaynı218+5: birleşik327PASS/23dil. Deploy/health/nonroot/read-only/DB/sourceclean PASS; production/migration/realstudent/send yok. Güncel docs/VISA_PREPARATION_GUNCEL.md ve docs/STUDENT_APPLICATION_REQUESTS_2026-11-30.md. Önceki output/PDF korunur.

### 30 Kasım 2026 — Vize eksik belge odağı

Yalnız VisaPortalCase sunumu: zorunlu eksik/yenileme rapordan önce doğrudan upload; mevcut/opsiyonel/N/A belgeler kapalı kompakt checklist, satır ayrıntısı korunur.23 dil sıfır-eksik metni ve stale-source guard; backend/PDF/skor/rıza/veri değişmez. Kaynak9b2fa80a/3d06bb6e, taslak PR57; staging bc358ea8bfffb08b5fc6e28c11ceb4a0f1db5a90 / staging-20261130T075246Z-bc358ea8bfff.327 PASS+1 disposable DB SKIP,23 dil SSR/parity/typecheck/build PASS. Normal TESTstudent11/app6 masaüstü/mobil390/Enter/açılır ayrıntı/v12 PDF önizleme PASS;16 belge/0 eksik ve12 rapor korundu. Eksik/yenileme senaryoları sentetik render testidir; tamam dosyası bozulmadı. Production/Apply/migration/gerçek belge/model/mesaj yok. Ayrıntı docs/VISA_PORTAL_FOCUSED_CHECKLIST_2026-11-30.md.

### 30 Kasım 2026 — Vize süreç tamamlama, sınırlı sentetik sağlayıcı

PR58 / branch codex/staging-visa-process-completion-20261130. Runtime098b7f5c, staging454cd866e743545c5a855cdcbfaa93daef7dc0a3 / staging-20261130T094424Z-454cd866e743; sonraki dc1a683d yalnız JPEG benchmark. TEST-DOCUMENT-REVIEW-1 exact sentetik byte manifesti, onaylı doğru kaynak/rota, öğrenci rızası/gönderimi, strict findings ve yayın anı revalidation ile çalışır; web/tools/serbest skor/gerçek öğrenci yok. PDF3+PNG2+JPEG2 gerçek OpenAI benchmark PASS. Yeni normal sentetik agency5/user16 → subagency6/user17, staff19, student12/user18, application8/finaldoc9; stage geçişi otomatik case açtı. UI child/staff upload/reuse ve student consent/submit; normal student API provider + cached replay → ön rapor v2 46fc15da-e9c4-4cdd-acbc-6b7e7eaba8db, isim çelişkisi ve kritik eksikte final engeli. PDF5 sayfa/child marka sahibi6 kontrol edildi. Eski case6:35 tarihsel belge sürümünde16 aktif belge,12 rapor, v12 PDFhash aynı. Yetki iptali/restore/cross-owner normal API PASS.

Kaynak bakım kuyruğu10 satır/sayfa + etkilenen rotalar; overview source editor route options, profile mirror option dedup, compact reuse ve admin conditional/conflict labels düzeltildi. Missing/report-ready olayları test outbox’ına, stale snapshot/config/consent/access ve canonical final proof kontrollerine bağlı; gerçek sender kullanılmaz. Son full build338PASS+1PGSKIP, ayrı disposable5437 HTTP11/11,23 dil/typecheck/buildPASS. Cluster durdu; final provider modeoff/manifest0, livefalse/emaildisabledtrue/jobsfalse/Journeyoff; nonroot/read-only/healthy/sourceclean/aynı DB. Production/Apply/migration/realstudent/send/pilot yok. Kaynakların dünya kapsamı tamamlanmış değildir:19 aktif destinasyon, mevcutTR38rota/140kaynak;136 inceleme, Nepido/Londra/Ulanbator erişim ve Voya HTML/PDF farkları, New Delhi/diğer teyitler açık. Bunları hazır/çözüldü sayma. Güncel docs/VISA_PREPARATION_GUNCEL.md, ayrıntı docs/VISA_PROCESS_COMPLETION_2026-11-30.md.

CI takip eki: PR58 ilk üç statik kapısı test-migration-authority’nin0143’te kalan beklenen listesinde durdu. PR57’de zaten bulunan0144–0151 SQL/journal byte’ları değişmeden sekiz mevcut kimlik6a694259 testine eklendi; validator152/152 ve31PASS+1 Bash-unavailable SKIP. Runtime/deployed454cd866 değişmedi; migration uygulanmadı. CI’nın son durumu PR58 Checks’ten ayrıca doğrulanmalı; tüm CI yeşil varsayma.


30 Kasım 2026 son vize kabul eki: ef8a78cc kaynaklı TEST-DOCUMENT-REVIEW-2, mevcut belge üzerinden kaynak/sürüm/hash bağlı koşullu applicability ve çelişkide unknown davranışını ekler. Staging source3a467ba95df7f8524a0406bc33d3a3584fc68666/release staging-20261130T100841Z-3a467ba95df7;340 otomatik+11 disposable HTTP ve8 sağlayıcı örneği PASS. Eski case6 raporları/PDF hash’i korunur; provider off, manifest0, gerçek gönderim/production/migration yok. Genel CI run46396775208 vize dışı Urduca SSR/React public list parity nedeniyle kırmızıdır; kapı gevşetilmedi ve merge-ready değildir. Kalan resmî kaynak kapsamı/erişim/çelişki engelleri docs/VISA_PROCESS_COMPLETION_2026-11-30.md içinde açık tutulur.


30 Kasım 2026 öğrenci UI dört kusur eki: PR59/codex-staging-student-visa-ux-fixes;94b01a7d+3736abc9 yalnız frontend. Staging b2293d4f5f9b16bee684a1cf2b273940e8355bd0/release staging-20261130T110331Z-b2293d4f5f9b. Profil aynası sadece dashboard görünümünde dedup; son rapor üstte/uzun sorun listesi kapalı;6 belge/sayfa; conditional unknown tutarlı; final butonu current verified applicable evidence ile açılır ve eksikte açıklamalı disabled.342PASS+1DBSKIP/23dil/typecheck/build. Normal açık user18/app8 desktop/mobile390/Enter/PDF PASS;3 kanonik belge,2 vize belge/2 rapor+rıza/submission/evaluation hashleri ve PDFhash aynı. Backend,skor,raporlar,kaynaklar,rıza,grantlar değişmedi; provider off/manifest0/real send off. Genel CI inherited Urduca public SSR copy drift kapısı açık, PRdraft. docs/STUDENT_VISA_UX_FIXES_2026-11-30.md ve Güncel ayrıntıdır.


30 Kasım 2026 Urduca CI eşliği eki: PR60/branch codex-staging-public-list-copy-parity; runtime928163c4 yalnız6 public SSR copy girdisi ur/tk/ky/kk/uz/tg’yi mevcut frontend JSON’larıyla eşler. test7517/e57/abfc609b staging sanitizer/cache wrapper farklarını güvenli kontrolleri koruyarak uyarlar; vize/DB/CMS/runtimeguard değişmez. Staging5fef702083729b67b780a9bfd1b94c1e95e99e6f/release staging-20261130T112937Z-5fef70208372.414PASS+1DBSKIP/23dil/typecheck/build;12 SSR URL ve Urduca UI +normal student18 vize/dashboard/PDF PASS.3 canonical/2 visa docs/2reports+rıza/submission/evaluation/PDF hash aynı. Provider off/manifest0/real send off/migration-production yok. Exact abfc609b CI Institution/Portal green,Convergence Windows+2PG green;Linux çeviriyi geçti,27 unclassified writer envanterinde durdu. Urduca engeli kapalı, genel CI yeşil değil; gate/allowlist gevşetilmez. Güncel ve docs/PUBLIC_LIST_COPY_PARITY_2026-11-30.md en yeni kanıttır.

30 Kasım 2026 writer sınıflandırma eki: PR61/codex-classify-quarantined-writer-inventory, kod3de3f421.27 eksik kayıt eklendi;239dosya/3076surface,0allow/239quarantine. Eski212kayıt/politika/precedence/scanner/workflow aynıdır;strict185high-critical reddi sürer.7scanner+11Linux gate=18PASS. Exact run46411363311 Windows+2PG SUCCESS;Linux typecheck/build/i18n/writerinventoryPASS,sonraki ayrı legacy-role inventoryFAIL (yerel77drift). Genel CI yeşil/merge-ready değildir; rol hashleri veya frozen manifest körlemesine yenilenmez. Vize kaynak/kod/UI/DB/belge/rapor/rıza/skor değişmedi;deploy/migration/model/send yok;staging5fef7020aynı. Untracked output/PDF korunur. Güncel ve docs/TENANT_WRITER_CLASSIFICATION_2026-11-30.md en yeni kanıttır.


30 Kasım 2026 legacy-role envanter eki: PR62/codex-classify-legacy-role-drift, son kod eccd95b4a49956a023ea8c50f23c791136f301f9.77drift/37mevcut+5yeni dosya review ile89dosya/1016registration/0hata;eski owner/enforcement/policy ve47unaffected kayıt korunur,42affected legacy_quarantine.88quarantine/1existingcorridor/0publicreviewed;strict87routefile reddi sürer. Writer239/3076/0allow/239quarantine ve scanner/workflowblobları aynı.29inventory/Linux gate testi+10credential gate+16CAS assertion PASS;23ek güvenlik grubu0fail. CI sonraki adımda read-only AI verifier bypassını gösterdi: integrations.ts mevcut gate OpenAI/Anthropic için secret read öncesi uygulanır,env varsayılanı/Weather politikası değişmez. Başvuru CAS yalnız eski statik test exact timestamp helper/predicate/atomicUPDATE/no-truncation için güncellendi;applicationruntime değişmedi. Exact eccd95b4 Convergence46414884888 4/4SUCCESS,Institution46414883861 3/3SUCCESS,Portal46414883874 3/3SUCCESS=10/10jobs. Vizecode/UI/PDF/DB/belge/rapor/rıza/skor aynı;deploy/migration/provider/send yok,staging5fef7020aynı. TaslakPR;strictNO-GO/frozenmanifest/independentreview ayrı,merge/deploy-ready sonucu çıkarma. Güncel ve docs/LEGACY_ROLE_INVENTORY_RECONCILIATION_2026-11-30.md en yeni kanıttır.


30 Kasım 2026 Türkiye kaynak review eki: codex/staging-turkey-source-review-20261130. Normal staging admin Excel Save draft ile135kaynak+36rota taslağı kontrol edildi;38rota/140kaynak/626gereklilik ve tüm rota scope/gereklilikleri korunur.9NewDelhi/Nepal yetkiURL düzeltildi, Myanmar resmî1Ocak2026 misyon listesiyle conflict=false/beşadım;8Moğolistan fotoğraf5x6 birimconflict korunur.140editör/0kod sapması,ilk1020satır836unchanged+182update+2new,tekrar1020unchanged;sonexport exact. App6 12rapor/v12 veapp8 2rapor/v2/16eksik,ikiPDFhash aynı.29/29testPASS.36rota/135kaynak bağımsız reviewer onayı bekler;yayın yok. İdari kontrol tarihini hukukî geçerlilik sayma;global coverage hazır deme. Runtime5fef7020 aynı;production/deploy/migration/realmessage yok. Ayrıntı docs/VISA_TURKEY_SOURCE_REVIEW_2026-11-30.md ve Güncel.


30 Kasım2026 vize bulk eki: PR64/codex-staging-visa-bulk-actions-20261130, kod2d5ab984.29frontend/test dosyası;4tabloda scoped seçim/CSV, destinasyon pause/resume, kaynak/rota mevcutCAS+independentreview üzerinden release, Students readonlylatestreports.500batch/ilkhatadadurma/kısmi sonuç/doubleclicklock.23dil,51yerelPASS/typecheck/build ve inventory0hata. İzole stagingadayı ac1251652a3509ec6a3aeb58ed2cb9b6b74007a8,357PASS+1DBSKIP/build0,APIhashaynı. DAĞITILMADI: eski5fef7020 korunur; sunucunun183stagingcommit zinciri remote’da yok, GitHub push auth ister; exactremotehead kapısını gevşetme. Yerel featurebranch’ini doğrudan staginge geçirip138ilgisiz dosyayı geriye alma. Katalog/workflowhashlerive38/140/12+2rapor/ikiPDFhash aynı. Hostpaket /tmp/staging-visa-bulk-actions-20261130;buildhazır/deployçalışmadı. GitHubpush girişinden sonra stagingUI/preservation kabulünü bitir; finalmobilkontrol açık. docs/VISA_BULK_ACTIONS_2026-11-30.md güncelkanıttır. Production/migration/model/realmessage yok.

30 Kasım 2026 Wishlist yönetim eki: taslak PR65/codex-staging-student-wishlist-20261130 kod aade67fd6d0ca24a08cb719b6940586bc85c32dd. Liste/kart, arama/ülke/sıralama/sayfalama, görünür sayfa seçimi, CSV, tekil/toplu kaldırma + Undo ve kişisel tercih sırası. Sıra/görünüm mevcut kullanıcıya özel browser prefs; server self-scoped bookmark API aynı. İlkhatadadurma/100limit/doubleclicklock/accountswitchstop/409selfread teyidi.9test/23dil/typecheck/Vitebuild PASS;yerel sentetik26program kısmi hata/Undo/hesap ayrımı/TR+ARdesktopPASS. Staging ve mobil kabul henüz yok. Host ac125165 üzerine package.json mevcut test zinciri korunarak yalnız yeni test eklenip cherry-pick: birleşik aday5a137a93110d2007a05f9193b6ad45a201fbb6cc;build başladı. Dağıtılmadı,GitHub host push auth bekler;web GitHub oturumu sunucu Git yetkisi değildir. Mevcut183stagingcommit/138ilgisiz dosyayı koru,feature branch’i doğrudan deploy etme. API/migration/rol/vizebelge-rapor/rıza değişmedi. Ayrıntı docs/STUDENT_WISHLIST_MANAGEMENT_2026-11-30.md.

Wishlist birleşik aday kabul eki:5a137a93 buildexit0/imageeditorial-5a137a93;229+22+115=366PASS/1DBSKIP/0FAIL;APIhashaynı,38rota/140kaynak/12+2rapor/workflow+ikiPDFhashaynı. Dağıtılmadı;GitpushauthvegerçekstagingUIbekler. Yerelorderreload/filterclearselection/detailprogram26URLPASS.

30Kasım2026 SONSTAGINGKABUL: Kullanıcıonaylırepo-scopedContentsRW/MetadataROtoken1Aralıkbitişiylehostexact5a137a93GitHubapushveapp-onlydeploytamamlandı.Release staging-20261130T151418Z-5a137a93110d;366PASS+1DBSKIP;sameDB/clean/nonroot/read-only/healthy/entegrasyon-email-jobsOFF/JourneyOFF. Wishlistnormaluser18 6→4→Undo6/liste-kart/mobilgerçek375PASS;vizeadminseçim/preview/own-draft0eligibleblock/CSV PASS.Rıza/belge/raporlar/katalog38-140/app6-12/app8-2 veikiPDFhashaynı. PR65cc1a2d42üçCISUCCESS;integrationexactheadCIilekarıştırma. Adminsonmobilkabulbu turdayapılmadı. Mevcutkaynaklarbağımsızreviewbekler,yayın/production/migrationyok. GüncelveWishlistkabuldökümanlarıesas;eski auth/deploybekler superseded.

30Kasım2026 SONWishlistPDF: PR66 kod67205ce3+93ce977c;staging850fdf46dc97b550c53f32650f250c451cd5ecc2/release staging-20261130T154159Z-850fdf46dc97.Deployexit0/369PASS1DBSKIP/APIhashaynı/sameDB/clean/nonroot/read-onlyhealthy. WishlistortakCourseFinderProgramCard+detay/ApplyDialog/liste;CSVyok,samegenerateProposalPdfmarkalılogo/renk/seçiliprogramPDF.Student18altıfavori/PDF/mobil375+listeinternalscrollPASS;tamprofiladıemailveuploadsteptest,noapplication/submit/docupload. Katalog/workflow38-140/app6-12/app8-2 veikiPDFhashaynı.93CIInstitution+PortalSUCCESS/Convergence4jobsSUCCESS. Yeniaccessyok;production/Next/migration/realmessagesyok. GüncelveWISHLIST_COURSE_FINDER_PDF_2026-11-30.mdsonkanıttır.

30 Kasım 2026 doğrudan öğrenci başvuru eki: PR67 kod5e3cce1fe53387ac9faf764fb6b489a8890c5ee4; staging0166fa9eaf6a291059c32205919d15b4fa29056c/release staging-20261130T171624Z-0166fa9eaf6a. Wishlist ve Course Finder öğrenci Başvur doğrudan self-profile belge adımını açar; Register New Student/seçim ara ekranı yok, Cancel kapatır. Staff/agent akışı aynı.17yerelPASS/23dil/hostBUILD_OK-DEPLOY_OK/APIhashaynı. Normaluser18 altıfavori/kart+liste/directupload/cancel/reopen/eksiksubmitdisabled/UIerror0PASS. Belgeupload/başvurusubmit/model/send yapılmadı; mevcut otomatik AI eğitim extract hattı korunur, interaktif AI önizleme eklenmedi. Katalog/workflow38rota140kaynak/app6-12app8-2rapor/ikiPDFhashaynı. Kod5e3 CI Portal46470815206/Institution46470815071/Convergence46470815096 üçüSUCCESS. Production/Next/migration/rolgrant yok. docs/STUDENT_DIRECT_APPLICATION_2026-11-30.md güncelkanıttır.
30Kasım2026 öğrenci navigasyon eki: PR68 kod95080eaf+b82f8552;staging68571f10b4e9142187bcc71787706bde16a96ce6/release staging-20261130T173042Z-68571f10b4e9. Sidebar Dashboard/Wishlist/MyProfile/MyDocuments/MyApplications/CourseFinder/gatedVisaProcess/Messages; ayrıMyAccount. Profil=kişisel+StudentInfo,Documents=mevcutbelge/request/upload/download,Account=yalnızLanguage/Security,footerSettings. Staff/agent/authorizationaynı.370PASS1DBSKIP/typecheck/build23dil;normaluser18desktop390px/settingspasswordform/uploadmodalcancel/finalPDFdownload/UIerror0PASS. Katalog/workflow38-140/app6-12app8-2rapor/ikiPDFhashaynı;APIhashaynı/sameDB/nonroot/read-onlyhealthy. b82CIConvergence46473463055/Institution46473462986/Portal46473463117SUCCESS. Belgeupload/kayıtsave/passwordchange/model/send/production/Next/migrationyok. docs/STUDENT_PROFILE_NAVIGATION_2026-11-30.md güncelkanıttır.
30 Kasım2026 ortak öğrenci intake kabulü: PR69 kod4acc4b0e, staging a2ec1176/release staging-20261130T182044Z-a2ec1176824a. Üç giriş ortak component; self-only bounded preview/proposal/atomic selected-field approval, pending own-doc classification, actor/unmount/CAS/replay guards. Eski öğrenci automatic education writer kapalı. UI upload/manual503fallback/explicitapproval/unselectedunchanged/profile restore/receipt reuse PASS. Eski3canonical belge birebir aynı;2sentetik yeni belge. Katalog38/140/workflow/12+2rapor/ikiPDFhash aynı. 3exact-codeCI SUCCESS46482692584/46482692674/46482692588. RealAI outbound kapalı, gerçek model okunmadı. Backend test edilmiş2cd ile exactsame source/output; son frontend build/deploy PASS. Production/Next/migration/grant/model/send yok. docs/STUDENT_AI_DOCUMENT_INTAKE_2026-11-30.md sonkanıttır.

30 Kasım2026 Exams kabulü: PR70 feature2b8f550f/staging9db45cad/release staging-20261130T185048Z-9db45cad5c61. Options ayrıExams;9officialscaleUIseed,immutablecode/minmaxstep/levels/source/deactivate. Ortak öğrenci/staff/agent/public/Inbox/AI/matching/requirementcontrols ve backendvalidation,untouchedlegacyretain,unknownscaleautorejectdeny. UI IELTS6.5save/reload/TOEFL121422/oldscoreintact/profile restore/admin0stepdisabled/seedidempotencePASS. Eski5canonicaldocidentical,vize38-140/workflow/12+2rapor/twoPDFhashsame. Build/deploy/exactcode3CISUCCESS46488037775/46488037855/46488037918. Feature240writer/1019registration;integration242writer/1028registration,0allow/quarantinepreserved. Production/Next/migration/grant/model/send/submit yok. docs/EXAM_SCORE_CATALOG_2026-11-30.md sonkanıttır.

30 Kasım 2026 GPA katalog eki: PR71/code bbae0532; runtime a783a357f4bce7bd15ec70dca431b69c71c905d8/release staging-20261130T192314Z-a783a357f4bc. Catalog Options ayrı Grading Systems4/5/100, bounded shared input+API422, source-scale preservation/no guessing, AI unknown no overwrite. CI üç SUCCESS; staging build/test237+34+32+22+115 PASS/1DBSKIP. Admin seed3/idempotent/step0deny, student18 3.75/4 persistence+4.5/4,5.01/5,101/100,3.755/4deny; restoredblank/allotherprofileexact.5docs/9exams/14reports/2PDFhash unchanged. Production/Next/migration/rolegrant/external flags unchanged. docs/GPA_CATALOG_2026-11-30.md ayrıntıdır.

30 Kasım 2026 Catalog scale tasarım eki: PR72/code7398d5c5; stagingb26761ac12a83fefa193bf7258d6fd517cc3baca/release staging-20261130T193505Z-b26761ac12a8. Exams/GradingSystems Degree/Language kompakt numaralı satır,+Add,ikonhover/focus ve standartDialog düzeni. Yalnız3frontenddosya; API/kural/katalog/veri değişmedi. CI3SUCCESS,typecheck/build/SSR PASS. GerçekadminUI2panel/Edit/Cancel/step0deny/keyboard/menu PASS; allcatalogJSON/5docs/14reports/2PDFhash aynı. docs/CATALOG_SCALE_STYLE_2026-11-30.md ayrıntıdır.

30 Kasım 2026 score role audit eki: PR73/code d1b3d3b7; staging42973364a94dce933911c07b61c76203a2e064ee/release staging-20261130T194930Z-42973364a94d. GPA/exam currentcatalog mount/focus refresh; delayedregistration canonicalscale/code+currentvalidation; public/Inbox AIrawpreserved.5normalroles/45negativeHTTP422/oldscoresunchanged; student/admin/subagentUI invaliddeny,validstudent3.75/4+IELTS6.5reload/restoredblank/allprofileexact; originalstudent18open. CI3SUCCESS/build237+35+32+22+115PASS/1DBSKIP; allcatalogJSON/5docs/14reports/2PDFhashsame. Production/Next/migration/grants/externalflagsunchanged. docs/SCORE_ROLE_CATALOG_AUDIT_2026-11-30.md ayrıntıdır. Önceki style release kaydı gerçek release-id193504 olarak düzeltildi.

30 Kasım 2026 gerçek AI intake kabulü: PR74/kod edcd0047+faa7b2ff; staging763afd5bc0aa4a23aa78472281ca7dbd61917cf7/release staging-20261130T201547Z-763afd5bc0aa. Sentetik2sayfaPDF gerçek OpenAI ile GPA3.75/4+IELTS_ACADEMIC6.5 doğru okundu; UI seçilialan+açıkonay/save/reload PASS. Onaysız400/invalidGPA422/hashdışı422/profileunchanged. Başlangıç20alan sonrestartsonrasıaynı. Öğrenci upload önceki aynı tür belgeyi arşivlemesin düzeltmesi: ilk testte arşivlenen49 exactguard+auditlegeri; yalnız recoveryupdatedAtdeğişti;5eski belge içeriği/diğermetadata,allcatalogJSON,38/140/workflow/12+2rapor/ikiPDFhashkorunur.2yeni sentetikPDF51/52,toplam7. Dar staging actor/student/bytehash/expiry/max2AItestizni kaldırıldı; globalsOFF/email-jobsOFF/JourneyOFF.206PASS1DBSKIP/typecheck/build;exactfaa7CI3SUCCESS46503698885/46503698812/46503699436. Production/Next/migration/grant/gerçekmesaj yok. docs/STUDENT_AI_SCORE_INTAKE_ACCEPTANCE_2026-11-30.md esas.
30 Kasım 2026 Weather Data yerleşim kabulü: PR75/code2844af03;stagingbbd79a04c6154f02670c64e4228cfb579c949c3e/release staging-20261130T203023Z-bbd79a04c615. YalnızCatalog.tsx;minmax0 kolon/kompaktsayaç/collapsibleSettings/mobilkategori/tableownscroll+stickyheader. Önce1100→1315overflow;son1100→1100/390→375. UIopenclose/keyboardswitchdependency/batch99→45/search/filter/empty/page/reloadPASS;console0/viewportreset.30controlASTaynı/APIbundlehashaynı.237frontend+9weatherPASS/typecheck/build/3exactcodeCISUCCESS46506148527/46506148493/46506148457. Weathersettings/tümcityrows(sadeceHTTPmeta.generatedAt hariç)/catalog/7doc,38rota140kaynak/workflow/14report/2PDFhashaynı. Save/testprovider/refreshAPI/production/Next/migration/credential/grantyok. docs/WEATHER_DATA_LAYOUT_2026-11-30.md ayrıntı.
30 Kasım2026 Weather gerçekişlevtesti: mevcutstagingrelease203023-bbd79a04 değişmedi. UI bağlantıtestiPASS+manual45/45/0fail23:37:14→16;45şehircachefresh,quota46/50. ŞifreliconfigSHA/integrationid-enabled-updatedAt/settingsJSONexact;keygösterilmedi. Otomatikdevam1Aralık00:37:18 planlandı,executiongözlenmedi. GECEOTOMATİKÇALIŞMIYOR: settingsautomatictrue fakat BACKGROUND_JOBS_ENABLED=false;APIlogHTTPwithoutSchedulers,workerindexgenelmanagerkapısında. UI00:05hesabıgerçektimerkanıtıdeğil. Geneljobsaçılmadı/ayar-code-deploy-restartyok. Weather-onlyworker+effectiveUIstatusayrıdüzeltmegerekir. Vize38/140/workflow/14rapor/2PDFhashaynı. docs/WEATHER_DATA_LAYOUT_2026-11-30.md ayrıişlevtestieki esas;host/tmp/staging-weather-functional-20261130.

1 Aralık 2026 bağımsız Weather scheduler kabulü önceki otomatik çalışma kusurunu supersede eder: PR76/code869675cb; staging36c7bac86174e5eb392e2af0d192ec66d4ed0939/release staging-20261130T205647Z-36c7bac86174. Yalnız CITY_WEATHER_WORKER_ENABLED=true; BACKGROUND_JOBS_ENABLED=false ve diğer env satırları korunur. Ayrı weather coordinator/advisory lock, gerçek running/nextRun UI ve kota-küçükparti devamı. Gerçek günlük timer 1Aralık00:05:00.001→00:05:00.204 İstanbul,4requested/4refreshed/0failed; quota46→50,fresh45→49,due63→59,weatherlock1/generallock0,ikinciweatherleaderdeny. UIActive/last-run/quota-disabledbuttons/console0PASS. Key encryptedconfigSHA+integrationmetadata/settingsJSON/catalog/7docs/38routes140sources/workflow/12+2reports/2PDFhashaynı. Build19backend+237frontend/typecheck/i18n23/securityinventoryPASS. Exactcode CI46511154096/46511154016/46511154103 GitHub billing-account-lock nedeniyle job başlamadan failed; CI yeşil iddiası yok/kontrolgevşetilmedi. Production/Next/migration/grant/diğerjobyok. docs/WEATHER_INDEPENDENT_SCHEDULER_2026-11-30.md esas.

1 Aralık 2026 vize konu raporu kabulü: PR77/code2655b9d9347ed74c3f1b3dff21ab8db48d8185c8; stagingae7baf7ddb004b16f5e1bc3f23228d56e6f060fc/release staging-20261130T213416Z-ae7baf7ddb00. Sunum9/policyTEST-SCORE-4-TOPICS95-MEAN dört öğrenci konusu + herkonuda dört eski kontrol; bölüm0–95/genel görünen4puan toplamı/4, kontrolmatrisindenPDFintegrity. Katalogkonuoverride+legacykodfallback+backwardcompatibleworkbook,23dil. UIstudent18/app8v3=5/0/0/0→1.25, açılırkontroller/preview1→2of5/downloadPASS;admin3normalAPIapp6v13=95x4→95/idempotent;adminUIv13currentPASS. Eski14snapshot/receiptprefix/consent/eval/docs aynı; yalnız2rapor+2receipt,son13+3;7doc/katalog38-140/2eskiPDFhashsame. İlkpreservehash yalnızderivedcurrentbayrağıfarkında fail; detaylısaltokunurnesnekanıtıylakabul,eskiPDFleraynı. Weatherkey/settings/envexceptReleaseexact,weatheronlyrunning/generaljobsOFF. 57backend+237frontend/typecheck/build/i18n/23SSR/inventory240/3089/errors0PASS. FinalCI46517522207/46517521991/46517521965 billinglock/jobstartyok;yeşiliddiasıyok. Production/Next/migration/model/send/grantyok. docs/VISA_TOPIC_REPORT_2026-12-01.md esas.
`n1 Aralık 2026 boarding rapor staging eki: PR78/kod c06175b183e9c02a1c7ca4706cb1829cec2aaa23; staging bc908af9b3148323a361c6a0130f97882459cfab/release staging-20261201T030112Z-bc908af9b314. Sunum10 gönderilen ucak-visa.pdf düzenini uygular: editorial başlık, uçaklı biniş kartı/kırmızı toplam, dört konu metriği, iki sütun belge kartları, numaralı adımlar/kaynaklar; halkalar yok. Dört konu öğrenci/acente checklist filtreleri, admin requirements ve source-bound review payload ile ortak; kontroller/95tavan/exact4mean korunur. Eski sunum2-9/snapshotlar aynıdır. 64backend/23dilSSR/i18n/typecheck/fullbuild/securityinventory PASS. App-only exact-source/nonroot/readonly/health/aynıDB deployPASS; profil12/7belge/katalog38-140/OpenWeatherkey-settings/envexceptRelease/workflow13+3rapor/receipt/2eskiPDFhash aynı. Student18 dörtfiltre+Enter+oldv3preview/download/console0PASS, v3PDFhash6e82b86e…same. Ancak rotanın önceden geçmiş reviewOn tarihi nedeniyle yeni completed command HTTP422 review_due ile reddedildi; kaynak/tarih/onay kapısı değiştirilmedi. Yeni sunum10 persisted report/UI-PDF kabulü henüz yok; yeni rapor için normal rota kaynak incelemesi gerekir. Admin Chrome oturumu reload sonrasılogin; yeniadminUIacceptanceiddiasıyok. CI46524435855/864/959 billinglock/jobstartyok;yeşiliddiasıyok. Production/Next/migration/model/send/diğerjobyok. docs/VISA_BOARDING_REPORT_2026-12-01.md esas.
