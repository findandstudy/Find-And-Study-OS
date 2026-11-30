# Eski rol envanteri sapmalarının uzlaştırılması — 30 Kasım 2026

[Taslak PR62](https://github.com/findandstudy/Find-And-Study-OS/pull/62), PR61 üzerine kuruludur. Envanter commit'i `118cef403b9ee1a5dfbb122d2a17daef14e23768`, güvenlik takip commit'i `3cd9025168765aa7113c2574ac90f42d318204a4`, CAS test uyarlaması `eccd95b4a49956a023ea8c50f23c791136f301f9`.

## İncelenen fark

77 envanter hatası 37 mevcut rota dosyasının hash/sayaç sapması ve 5 eksik dosyadan oluşuyordu. Rota bildirimleri, router middleware'leri ve ilgili rol/permission/actor kontrolleri incelenerek snapshot ve dosya notları güncellendi. Bu işlem bütün eski uçların güvenli olduğuna dair tam authorization denetimi veya Control Plane geçişi değildir.

Yeni dosyalar:

- `deadlineReminders.ts`: manager authentication/role, iki yol üzerinde dönen GET/PUT kaynak bildirimleri.
- `visaPreparation.ts`: staging scope, admin rolü, doğrudan insan oturumu, API token/impersonation reddi.
- `visaWorkflow.ts`: staging scope, aktif/doğrulanmış doğrudan insan oturumu, case/agency sahipliği, kaynak/kanıt ve rıza/gönderim kontrolleri.
- `website-translation-jobs.ts`: router çapında admin authentication, review-state/distinct-reviewer kontrolleri.
- `workPipelines.ts`: staff authentication, API token reddi ve tenant/actor bağlı board/card işlemleri.

Bu 42 dosyanın hepsi **legacy_quarantine** durumundadır. Eski 84 kaydın enforcement/owner alanları ve politika korunmuştur; etkilenmeyen 47 kayıt birebir aynıdır. Önceden corridor_migrated olan tek dosya aynen bırakılmış, yeni bir promotion yapılmamıştır.

Router çapında middleware ve paylaşılan adminOnly dizileri nedeniyle bazı lexical `publicRouteCandidates` gerçek public API anlamına gelmez. Snapshot bu adayları silmez. Sayaçlar kaynak kod bildirimlerini sayar: örneğin deadline reminder loop'u iki bildirimden dört runtime endpoint üretir. 1.016 sayısı runtime endpoint sertifikası değildir.

## Doğrulama

| Alan | Önce | Sonra |
| --- | ---: | ---: |
| Kayıtlı rota dosyası | 84 | 89 |
| Rota kaynak bildirimi | 930 | 1.016 |
| requireAuth | 774 | 808 |
| requireRole | 498 | 522 |
| requirePermission | 80 | 85 |
| requireScope | 0 | 0 |
| Direct role check | 32 | 37 |
| Auth-only aday | 129 | 132 |
| Public aday | 236 | 297 |

Normal audit: **0 hata**. Strict audit: beklenen exit 1, **87 rota bildiren dosya hâlâ legacy karantinada**. Toplam 88 legacy_quarantine dosya içinde rota mount/composition dosyası da vardır; 1 corridor_migrated, 0 public_reviewed.

Yeni disposable scanner testleri **11/11 PASS**: auth/role kaldırma, body/hash drift, yeni rota/yeni dosya, eksik/stale kayıt, invalid enforcement, boş owner, CRLF eşliği ve strict reddi. Writer scanner ve Linux güvenlik yürütücüsü testleriyle toplam **29/29 PASS**.

CI zincirinin hardening sonrası 23 grubu da izole sentetik fixture'larla yerelde tekrar çalıştırıldı: **23 grup / 0 başarısız grup**. Bunlar CAS/web-form replay, cache, import/grant, integration/pipeline/config, CMS/campaign/task/staff/notification atomikliği ve audit durability kontrollerini içerir. DB hedefi yalnız erişilemez localhost:1 sentetik fixture adresidir; staging/production verisine bağlanılmadı. Bu grup sonucu ile yukarıdaki assertion sayıları farklı ölçülerdir, toplanmaz.

Writer audit de **239/239 dosya, 3.076 surface, 0 hata, 0 pilot allowlist / 239 quarantine** olarak korunmuştur. İki scanner ve CI workflow'u aynı Git blob kimliklerine sahiptir; skip/continue-on-error/allowlist eklenmemiştir. Yeni testler yerelde çalıştırılmıştır; mevcut CI komutları değiştirilmemiştir.

## CI'nın görünür kıldığı credential-check kusuru

İlk CI iki envanteri geçtikten sonra `test-integration-connection-safety.ts` içindeki altı varyantta durdu. OpenAI/Anthropic read-only Models API kontrolleri mevcut live-integration kapısını atlıyordu. `integrations.ts` test endpoint'inin mevcut kapatma koşuluna OpenAI ve Anthropic key kontrolü eklendi. Açık kapatma/invalid env değerleri artık bu yollarda da credential decrypt/DNS/provider oluşturmadan simulated sonucu verir. Test beklentileri gevşetilmedi; OpenAI mevcut tüm disabled varyantlarına ayrıca eklendi. **10/10 PASS**, gerçek ağ/DB/provider yok; unset-production varsayılanı yalnız test double ile ayrıca doğrulanır. Weather'ın ayrı politikası ve mevcut env varsayılanları değişmez. İlgili tek kaynak hash'i bu değişiklik için yeniden kayıtlandı; role/route sayaçları aynı kaldı.

İkinci CI credential-check testlerini geçti, daha sonraki eski optimistic-concurrency assertion'ında durdu. Uygulamadaki mevcut `exactApplicationVersion` + exact PostgreSQL timestamp CAS yerine eski `eq(updatedAt, expectedUpdatedAt)` metnini arayan test uyarlanmıştır. Güncel exact sürüm çözümlemesi, SQL eşitlik koşulu, aynı koşulları kullanan atomik UPDATE ve precision-truncation yasağı ayrı doğrulanır. Conflict/audit/finance/notification testleri korunur: **16/16 PASS**. Başvuru runtime kodu değiştirilmedi.

## Vize verisi ve runtime

Vize/frontend/PDF/rol kontrolü/tenant kodu değiştirilmedi. Tek uygulama kodu farkı yukarıdaki outbound kapatma düzeltmesidir ve yalnız branch'tedir. Staging'e deploy, DB bağlantısı/yazımı, migration, kaynak onayı, upload, değerlendirme, rıza veya yeni rapor üretimi çalıştırılmadı. Mevcut öğrenci/acente ekranları, belgeler ve raporlar değiştirilmedi; bu görev yeni UI/PDF testi iddiası taşımaz. Staging source `5fef702083729b67b780a9bfd1b94c1e95e99e6f` / release `staging-20261130T112937Z-5fef70208372` aynı kalır. Untracked PDF/output klasörleri korunur.

## CI

[İlk Convergence run46413240041](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46413240041), `118cef40` üzerinde iki inventory kapısını geçti; Windows+2PG SUCCESS, Linux credential-check testinde FAIL. `3cd90251` run46414158948 credential-check testini geçti, eski CAS assertion'ında durdu.

**Son exact kod commit'i `eccd95b4a49956a023ea8c50f23c791136f301f9`:**

- [Convergence run46414884888](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46414884888): **4/4 SUCCESS**. Linux job141834931310 typecheck/build/i18n, writer inventory, legacy role inventory ve live security regressions adımlarını geçti; Windows ve iki PostgreSQL işi de başarılı.
- [Institution run46414883861](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46414883861): **3/3 SUCCESS**.
- [Portal run46414883874](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46414883874): **3/3 SUCCESS**.

Toplam **10/10 CI işi SUCCESS**. Bu sonuç bağımsız review, frozen convergence manifesti veya strict rollout NO-GO sınırları yerine geçmez. Frozen manifest/branch koşulu değiştirilmedi; taslak PR merge edilmedi, staging/production dağıtımı yapılmadı.
