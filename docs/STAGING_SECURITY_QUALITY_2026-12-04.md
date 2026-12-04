# Staging — şube erişimi ve belge silme güvenliği

Tarih: 4 Aralık 2026. Kullanıcı kapsamı: şube erişimi ve belge silme açıklarını düzelt/test et/staging’e yayınla; Apply’a dokunma, mevcut veri ve ayarları koru; kalan güvenlik eksiklerini sırala. GitHub CI ödeme/yeniden çalıştırma işi beklemede.

## Kaynak ve karar

Başlangıç branch head’i `d53cb508258e7850ec2739e73b4324321b0c7e59`, başlangıç runtime `77f9df6327a4d35162df2b1bcc8ad4d3b8a5d97b`, release `staging-20261204T191827Z-77f9df6327a4`. Yeni branch `codex/staging-security-quality-20261204`. Yayın adayı `0d74cc1fed4d53af027ea2f04a90999acecd5afa`; deployment sonucu kapanış ekinde yazılır.

Bu paket iki somut açığı ve ilgili silme/audit/özel belge önbellek sınırlarını daraltır. Bütün ürünün bağımsız güvenlik sertifikasyonu değildir; önceki `final-audit.md` içindeki açık kapsamlar sürer. Yeni schema, migration, rol/izin genişletmesi veya veri eşitlemesi yoktur. Legacy null-branch görünürlüğü ve mevcut admin kapsam politikası değiştirilmemiştir.

## Yeniden üretim, neden ve düzeltmeler

| Kimlik | Önem | Önce / etki | Kök neden | Son davranış |
|---|---|---|---|---|
| SQ-01 | P1 | Personel başka şubedeki kendisine atanmış veya atanmamış öğrenci belgesini okuyabiliyordu. | `studentAccess.ts` yalnız `records.view_others` ve özel agency yolunda şube sınırını kontrol ediyordu; doğrudan atama/atanmamış kayıt erken izin alıyordu. | Tüm non-admin staff izin yollarından önce şube kontrolü; uygunsuz hedef404. Atanmış öğrencilerin filtresiz belge listesi de aynı branch predicate’iyle daraltıldı. |
| SQ-02 | P1 | Belge başka öğrenciye taşındığı sırada bekleyen tekli DELETE204 / bulk200 ile yeni sahibinin belgesini silmeye devam ediyordu. | Yetkili kaydı okuma ile koşulsuz UPDATE arasında sahiplik değişebiliyordu. | Tekli işlem exact student/application binding CAS; bulk deterministik ID sıralı row-lock sonrası tüm binding’leri tekrar doğrular. Bir üye değişirse409 ve tüm işlem rollback. |
| SQ-03 | P1 | Audit insert fault sırasında silme204 dönebiliyor ve silme kalıyordu. | Ayrı/non-throwing legacy audit çağrısı. | Soft-delete ve audit aynı DB transaction; audit hatasında500 ve hiçbir hedef silinmez. Fiziksel dosya silinmez. |
| SQ-04 | P1 | Öğrencinin branch/assignment/agency bağı, belge ID’si aynı kalırken değişebilir. | Yalnız belge sahiplik CAS’ı parent grant değişimini yakalamaz. | Non-admin komutunda yetkilendirilen öğrencinin branch/assignedTo/agent/user/deleted binding’i tx içinde sıralı SHARE lock ile tekrar okunur ve commit’e kadar korunur; değişmişse409. |
| SQ-05 | P2 | `parseInt` ile `123suffix`123 sayılıyor; bozuk bulk üyeleri sessizce ayıklanıyordu. | Kısmi ve gevşek kimlik ayrıştırması. | Delete ID’leri positive safe PostgreSQL INT; dizi en fazla2.000, tüm üyeler geçerli olmalı; tekrarlar tekilleşir. Geçersiz komut400, yazma yok. |
| SQ-06 | P2 | Özel belge/orijinal fotoğraf-PDF yanıtı erişim kaldırıldıktan sonra tarayıcı önbelleğinden kullanılabilir. | Orijinal byte akışında private max-age300. | Yeni belge ve orijinal photo-source yanıtları private/no-store. Middleware yalnız belge yollarında; ilgisiz public API cache’i değişmez. Normal küçük fotoğraf thumbnail cache politikası korunur. Daha önce indirilmiş/kaydedilmiş dosyanın geri alınabildiği iddia edilmez. |

## Testler ve kanıt düzeyi

Test hedefi hard-pinned `postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local`; PostgreSQL16.15, internal Docker network, host portu yok, disposable tmpfs. `STAGING_AUDIT_DISPOSABLE=1`, live integrations=false, email disabled=true, background jobs=false. Gerçek production/staging dump’ı fixture’a aktarılmadı. Route testlerinde server-owned fixture actor enjekte edilir; gerçek Express/session/cookie/CSRF owned-corridor testi ayrı kanıttır.

Yeni `test-document-delete-integrity-postgres.ts`: gerçek PG üzerinde10 alt senaryo + parent =11 PASS:

- Farklı şube/atanmış ve atanmamış hedef; `view_others` da şube sınırını aşamaz. Detay, download, student list/download, ZIP, extract ve filtresiz listede red.
- Aynı şube, izinli `view_others`, admin ve legacy null-branch pozitif kontrolleri.
- Yalnız belge endpoint’lerinde no-store; ilgisiz endpoint’e cache-header yayılması yok.
- Bozuk/fazla/tekrarlı ID’lerde tam doğrulama; reddedilen kaydın deletedAt değeri aynı.
- Tekli ve bulk sahiplik taşıma yarışı: gerçek `pg_stat_activity` lock wait gözlenir, sonra başka owner’a taşıma;409, tüm üyeler korunur.
- Tekli ve bulk parent branch transferi: gerçek lock wait + değişiklik;409 ve belge korunur.
- Audit trigger fault: gerçek500, tekli/bulk hedeflerin tamamı aktif kalır.
- Yetkili silme204/200, tam bir audit ve doğru soft-delete; sahipsiz belgeyi non-admin silemez.

İlk baseline koşumunda ilgili negatif senaryolar gerçekten başarısız oldu: başka şube erişimi, cache header, bozukID, iki sahiplik yarışı ve audit rollback. Ham log `output/security-quality-20261204/delete-before.log`. Düzeltme sonrası önce11/11, sonra birleşik koridor koşumu26/26 PASS. İlk birleşik koşumda başka bir finans testindeki `50.01+50.00` JS double karşılaştırması100.009999… üretti. Test gevşetilmedi: kalıcı PostgreSQL NUMERIC taksit toplamı = toplam eşitliği exact DB ifadesiyle sınanıyor; literal taksit/tutar kontrolleri ayrıca duruyor.

Fotoğraf komşu testinin eski fixture’ı yalnız PATH’i temizleyip tüm renderer’ların kapandığını varsayıyordu. Portable renderer PATH’ten bağımsız çalıştığı için fallback tetiklenmiyordu. Geçerli1×14.400 sayfalı PDF, portable renderer’ın <1px aspect bütçesi reddini gerçekten üretir; dış binary’ler kapalıyken protected fallback ve yeni no-store source header’ı doğrulanır. Normal PNG/JPEG ve PDF thumbnail davranışı ayrı kontrollerle korunur. Ürün renderer’ı devre dışı bırakılmadı.

Son kaynak için komut/exit/timing kayıtları `output/security-quality-20261204/final-results.json`; bu dosya doğrulanmadan yayın başarılı diye yazılmaz. Başlıca komutlar:

```text
pnpm --filter @workspace/api-server run typecheck
pnpm --filter @workspace/api-server run test:security-regressions
pnpm --filter @workspace/api-server run test:delivery-owned-corridors
pnpm --filter @workspace/api-server run test:doc-access-control
pnpm --filter @workspace/api-server run test:rbac-route-integration
pnpm --filter @workspace/api-server run test:student-photo
pnpm --filter @workspace/api-server run test:student-photo-thumbnail
pnpm --filter @workspace/api-server run build
node scripts/audit-legacy-role-gates.mjs
node scripts/audit-tenant-writers.mjs
```

İlk API typecheck fixture’daki eski shared-library declaration’ları yüzünden başarısız oldu; canonical source’tan `tsc --build --force` sonrasında tekrar geçti. Bu kaynak hatası veya izin kontrolü gevşetmesi değildir. Rol registry’sinde yalnız ilgili source hash’leri güncellendi; sayılar/enforcement/karantina/allowlist değiştirilmedi. Tüm UI dilleri/çeviriler aynı; yeni kullanıcı metni/ekran yok. Mevcut conflict hata kodu/metni kullanılır.

## Veri koruma ve yayın

Yayın öncesi31 tablo için count+row-hash ve374storage dosyası için path/content SHA-256 snapshot’ı alındı. Önceki23 tabloya beş visa_preparation tablosu (report_artifacts dahil), roles, branches ve agent_branches eklendi. Başlangıç snapshot’ı değiştirilmeden yayın öncesi/sonrası karşılaştırılır.

Fresh staging-only dump22.971.410byte, SHA-256 `1963f72a0466ff0f5a908b96b1dcd285a2933604b4379faec66d3bbb7bcae808`; ayrı network=none PG restore10table eşliği7.39s PASS. Bu DB restore kanıtıdır; offsite veya yeni storage restore tatbikatı değildir. Önceki storage restore kanıtı ayrı rapordadır.

Canonical image exact Git source/clean worktree/migration source-byte/frozen dependency/install ve UI build kapılarıyla üretilir. SQL değişmediği için155→155 source-bound staging ledger doğrulaması yapılır. Yalnız staging app image/release yenilenir; Apply, proxy, DB container ve diğer worker/container kimlikleri korunur. API key, izinler, sender approval ve worker gates değiştirilmez. Hata halinde önceki source/image/env geri alınır; business DB/files üzerine otomatik restore veya downmigration yoktur.

Staging’de mevcut belge silme/düzenleme denemesi yapılmaz; yıkıcı/yazmalı negatif testler yalnız disposable DB’de yapılır. Staged rol/API/UI okuma kontrolleri ve korunan tablo/dosya eşliği yayın kanıtıdır; gerçek staging’de tüm race koşullarının tekrarlandığı söylenmez.

## Kalan güvenlik işleri — öncelikli ve kapsamı açık

| Öncelik | Kalan iş | Kanıtın sınırı / etkisi | Sonraki kapanış |
|---|---|---|---|
| P1 | Diğer document POST/PATCH ve legacy mutation’larda veri+audit transaction sınırı | `logAudit` legacy helper DB hatasını loglayıp yutuyor; bu paket DELETE/bulk için onu kaldırdı. Diğer yolların her biri bu turda fault test edilmedi. | Kalan yüksek etkili write’ları tek transaction+durable audit’e al; audit/late-write fault ve no-partial-state testi. |
| P1 | Hata loglarında PII/SQL-parametre redaksiyonu | `app.ts` error boundary `err.message` logluyor; gerçek HTTP fault testinde sentetik öğrenci adı içeren SQL-parametre mesajı loga geçti. Client’a500 için generic hata dönmesi log gizliliğini tek başına çözmez. Gerçek kişi verisi loglara enjekte edilmedi. | Merkezi izinli alan/exception-class/request-ID log sözleşmesi; secret/PII fixture’larıyla log ve yanıt sızıntı testleri. |
| P1 | ZIP/merge-PDF toplu byte/admission sınırları | Belgelerin bazı export yolları hâlâ full-buffer load kullanıyor; thumbnail gibi ortak bounded read/admission her yolda yok. Bu turda exhaustion/load üretimi yapılmadı. | Kaynak byte/toplam byte/adet/süre/concurrency bütçesi; iptal edilen stream cleanup; sınır/overload testleri. |
| P1 / geçiş kapısı | Legacy yetkilendirmenin tamamı ve tenant DB izolasyonu | Normal registry drift PASS, bütün legacy endpoint’lerin signed active-context/RLS koridoruna geçtiği anlamına gelmez. Strict foundation NO-GO sürer. | Endpoint bazlı actor/branch/tenant/object matrisi + gerçek DB deny kanıtı; ayrı rollout/review. Default-off foundations’ı topluca açma. |
| P1 / doğrulama | Tam bağımsız güvenlik incelemesi ve gerçek provider/sandbox negatif matrisleri | Seçilmiş test koridorları bütün saldırı yüzeyini veya e-posta/OCR/portal teslimini sertifikalandırmaz. | Bağımsız reviewer; yetkili sandbox’ta callback/signature/replay/SSRF/revocation/failure matrisi. Gerçek dış işlem tetikleme onayı ayrı tutulur. |
| P1 / işletim | Offsite restore ve yüklü çalışma/toparlanma | Aynı host DB restore ve düşük trafikli GET ölçümü host kaybı/soak/load kanıtı değildir. | Bağımsız hedefe yedek aktarımı+restore, temsilî izole yük/queue lag/error budget/kill-recovery ölçümü. |
| P2 / işletim | Uygulama yenilenirken kısa erişim kesintisi | App container değişimi sırasında bir UI yenilemesi geçici502 gösterdi; healthy sonrasında UI, belge indirme ve rol kontrolleri geçti. Bu release zero-downtime değildir. | Ayrı planlanmış readiness/drain ve blue-green geçişi; ortak proxy/Apply’a bu task’ta dokunulmaz. |
| Beklemede | GitHub CI | Kullanıcı ödeme işini bekletiyor; local/container testleri CI yeşili sayılmaz. | Ödeme sonrasında exact reviewed commit üzerinde CI; bu task’ta manuel tekrar başlatılmadı. |

Bu liste yeni bir kapsamlı taramada hiç başka açık bulunmayacağı iddiası değildir. Mevcut bilinen işler ile doğrulanmamış güvenlik kapıları ayrılmıştır. Bu çalışmada yeni bağımsız security signoff alınmadı.

## Kapanış eki

**Yayınlandı:** runtime kaynak `0d74cc1fed4d53af027ea2f04a90999acecd5afa`; image `findandstudy-staging-app:security-quality-0d74cc1fed4d`; release `staging-20261204T195616Z-0d74cc1fed4d` (4 Aralık2026,22:56:16 Türkiye saati). Sonraki yalnız doküman commit’i runtime revision değildir.

Son kaynak üzerinde10 doğrulama işi10/10 exit0: API typecheck, full security-regressions zinciri, owned HTTP/PG26/26, document-access9/9, RBAC10/10, photo13/13, thumbnail9/9, API build, normal role ve writer drift kapıları. Security zincirinin son audit-durability-contract alt kapısı178/178. Kanonik sunucu build’de migration source-byte doğrulaması, frozen install ve UI246/246+i18n/SSR/Vite build PASS. Yeni SQL olmadığı için gerçek staging ledger155→155 PASS; hedef/source/backup guard’ları korunur. İlk operator denemesi yedek attestation adını beklenen biçimde vermediği için fail-closed reddedildi; gerçekten hash/restore doğrulanmış manifest kanonik attestation formatına bağlanıp tekrar geçti. Guard, ledger veya eski SQL değiştirilmedi.

Son staging release’inde beş mevcut sentetik rol + anonim96/96 erişim kontrolü;54 bounded GET’in tamamı200. Öğrenci kendi mevcut2belgesini listeliyor; download200 ve list/download private/no-store; yabancı öğrenciye erişim reddi ve logout sonrası401 doğrulandı. Bunlar login/logout dışında business mutation yapmadı. Gerçek açık admin UI’da öğrenci listesi, test öğrenci detay/belge sekmesi ve mevcut dosyanın başarılı indirilmesi görüldü. System Health UI aynı release’i gösterdi; ölçülen9/10 sinyal, portal heartbeat bilinmiyor ve ilgili dış teslimler kapalı. Healthy sonrası bu sekmede kaydedilen console error0. Silme/taşıma/race denemeleri staging’de mevcut kayıtlar üzerinde çalıştırılmadı.

Son UAT sonrasında31 tablo ve374dosya hash eşliği **ALL_PROTECTED_TABLES_AND_STORAGE_UNCHANGED**. `report_artifacts` ve diğer vize kayıtları kapsamdadır. env satırlarında release/image dışı değişiklik yok; API key ve ayarlar korundu. Diğer VPS container kimlikleri aynı; Apply değiştirilmedi. UID/GID10042:10042, readonly rootfs, cap-dropALL, no-new-privileges,2CPU/2GiB/256PID, healthy/restartCount0 yeniden doğrulandı. Rollback hazırlanmıştı, tetiklenmedi; canlı arıza enjekte ederek rollback denenmedi.

İki yerel disposable fixture container’ı ve onlara ait internal network kanıtlar saklandıktan sonra kaldırıldı; diğer yerel container kimlikleri aynı. Sunucu yedek/image retention veya başka projenin dosyaları temizlenmedi. Sanitized özet `STAGING_SECURITY_QUALITY_2026-12-04.evidence.json`; ayrıntılı yerel loglar `output/security-quality-20261204/`. CI manuel tekrar başlatılmadı ve başarılı varsayılmadı. Yeni bağımsız security signoff yok; belirtilen kalan işler açıktır.
