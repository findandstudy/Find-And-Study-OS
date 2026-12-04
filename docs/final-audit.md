# Teslim öncesi denetim — 4 Aralık 2026

Sonraki güvenlik paketi: şube erişimi ve belge silme düzeltmeleri `0d74cc1f` ile staging’e yayınlandı. Güncel dar kapsam, yayın/veri koruma kanıtı ve kalan güvenlik işleri [Staging güvenlik takip raporunda](STAGING_SECURITY_QUALITY_2026-12-04.md). Aşağıdaki önceki sürüm kayıtları tarihsel exact-source kanıtı olarak korunmuştur.

## Karar ve kapsam

**Hazır değil — koşulsuz ürün teslimi veya Apply yerine geçiş onayı verilmez.** Düzeltme paketi staging’e yayınlandı ve belirtilen kapsamda doğrulandı. Bu rapor, doğrulanan düzeltmeler ile doğrulanamayan ürün/işletim sınırlarını ayırır. Birkaç testin geçmesi güvenlik sertifikasyonu veya tüm 1.033 rota için uçtan uca kabul değildir. Apply bu çalışmada değiştirilmedi; gerçek veri eşitlemesi yapılmadı.

Başlangıç kaynak sürümü `34492559dcf5883d7ecf0b7a2469cafd4ac568ef`; başlangıç staging release `staging-20261204T171042Z-2e83b64981d6`. Çalışma dalı `codex/final-delivery-audit-20261204`; işlevsel düzeltme commit'i `964faebc2347c569ee991e8eb67c73c40da0874c`. Son runtime kodu `77f9df6327a4d35162df2b1bcc8ad4d3b8a5d97b`; release `staging-20261204T191827Z-77f9df6327a4` (4 Aralık 2026, 22:18:27 Türkiye saati). Bağımlılık/uyumluluk ve kaynak sürümüne bağlı doğrulamalar aşağıdaki sürüm ekinde ayrılmıştır. Başlangıçtaki ilgisiz untracked dokümanlar, çıktılar ve önizleme dosyaları korunmuştur.

Talimat kaynakları: kullanıcının 4 Aralık teslim denetimi brifi, mevcut konuşmadaki son ürün kararları, AGENTS.md, ilgili staging dağıtım belgeleri, package script'leri ve kaynak kodu. Erişilemeyen önceki görüşmeler okunmuş sayılmadı. Root README bulunmadı; deploy/staging/README.md incelendi; eski 124 migration sayısı güncel ledger kanıtı değildir.

## Ortam ve güvenlik sınırı

- İzole Docker internal network; PostgreSQL 16.15, yalnız `127.0.0.1:5433/fasos_apply_local`, ayrıcalıksız `fas_migrator`. Host portu yayınlanmadı. Başka uygulamanın DB'si veya production dump'ı kullanılmadı.
- `STAGING_AUDIT_DISPOSABLE=1`, `ALLOW_LIVE_INTEGRATIONS=false`, `EMAIL_DELIVERY_DISABLED=true`, `BACKGROUND_JOBS_ENABLED=false`; testlerin kritik başlangıç assertion'ları bu sınırları doğrular.
- Node 24 / exact pnpm 10.33.2; temiz Linux frozen-lockfile kurulumu. Windows host kurulu eski node_modules sonuçları yeni bağımlılık grafiğinin kanıtı değildir.
- Staging belgeleri, raporları, ayarları ve ilişkileri korunur. Kuruma başvuru, gerçek ödeme, sözleşme imzası veya gerçek kişiye mesaj tetiklenmez. Vize kaynak onayları otomatik açılmaz.
- Fixture actor enjekte eden route testleri ile gerçek Express oturumu/cookie/CSRF kullanan HTTP testi ayrı kanıt düzeyleridir. Kontrollü API hatalı yanıtlarıyla çalışan UI testleri gerçek sağlayıcı entegrasyonu değildir.

## Koddan envanter

Başlangıç tracked envanteri: 154 TSX sayfa, 91 API route dosyası, 80 schema dosyası, 7 API worker giriş dosyası. Kanonik route registry 1.033 registration, 816 requireAuth, 527 requireRole, 85 requirePermission yüzeyi sayar. Bunlar benzersiz yetenek veya güvenlik açığı sayısı değildir; basit literal tarama dinamik route'ları eksik sayabilir. Yeni current-authority kontrolleriyle direct-role check 37→41 oldu; route ve karantina paydası korunur. Writer inventory 249 dosya / 3.127 yüzey; karantina ve external allowlist=0 korunur. Normal drift kontrolü ile strict foundation NO-GO aynı şey değildir.

Modüller: public site/SEO/catalog, identity/onboarding, leads, students/profile/documents, agency/sub-agency/staff, course finder/wishlist/application, pipelines/tasks, visa evidence/evaluation/PDF, contracts/PDF, finance/collections/payout/service fees/export, notifications/messages/campaigns, CMS/blog/embed/translation, AI persona/extractor/intake, portal adapters/runner, weather, settings/integrations/audit/system health. Kaynak envanteri gerçek kullanım testi yerine geçmez.

## Gereksinim izlenebilirliği

| Gereksinim | Kaynak | Ekran/API | Rol | Beklenen sonuç | Risk | Doğrulama yöntemi | Durum |
|---|---|---|---|---|---|---|---|
| Başvuru ve yan kayıtlar atomik | Teslim brifi §7, konuşma | POST course-finder applications | öğrenci/staff | Hata halinde application/document/finance kalmaz | P1 kısmi kayıt | Gerçek HTTP + PG trigger fault | Doğrulandı; son sürüm eki |
| Sahip olunan dosya başvuruya aktarılır | Ortak belge akışı kararı | storage/documents/course finder | öğrenci | Orijinal dosya korunur, yabancı öğrenci reddedilir | P1 yetki/veri | Gerçek oturum+CSRF+yükleme+DB | Doğrulandı; son sürüm eki |
| Belge kaynak/hedef yetkisi | Brif §5–6 | POST/PATCH documents, leads | staff/admin | İzin dışı hedef veya dosya I/O öncesi reddedilir | P1/P0 potansiyel sızıntı | DB hash/no-write, foreign bytes hash, row-lock race | Doğrulandı: 15 checkpoint |
| Tahsilat/ödeme tekrar ve yarış güvenliği | Brif §8 | finance payment routes | finance rolleri | Bir komut bir ledger; kapasite aşılmaz | P1 çift ödeme | Gerçek PG concurrent/replay/audit fault | Doğrulandı: staff payout 5/5 |
| UI ödeme komutu kimliği | Brif §4, §8 | dört ödeme modalı | finance rolleri | Aynı retry aynı key; değişen komut yeni key | P1 mükerrer ödeme | Davranış testi + route replay | Doğrulandı; son sürüm eki |
| Ondalıklı komisyon/taksit | Kullanıcı finans kararları | CF/finance/preview | admin/staff | 1001×%13=130.13; 3.33=1.67+1.66 | P1 yanlış para | Bağımsız literal beklenenler | Doğrulandı |
| Kur farkı olan personel neti | Brif bilinmeyen politika yasağı | finance breakdown/export/UI | finance rolleri | Farklı para birimleri doğrudan çıkarılmaz | P1 yanlış net | Kod kanıtı; iş kuralı sorusu | Onaylanan ayrı para birimi politikası uygulandı; son test eki |
| Arşivden ilişkileri geri alma | Brif §7 | students restore | admin/staff | Aynı silme grubu tüm ilişkileri döner | P1 kayıp görünümü | Gerçek PG microsecond restore | Doğrulandı |
| Profil GET hatası mevcut kaydı ezmez | Brif §4 | student/profile | öğrenci | Error/retry; hazır olmadan save yok | P1 profil kaybı | Built UI EN desktop, TR/AR mobile | 3/3; son exact sürüm tekrar eki |
| Draft/refetch/save hatası | Brif §4 | student/profile | öğrenci | Yerel düzenleme korunur | P1 kayıp giriş | Kontrollü 503/refetch/PUT fault | Doğrulandı; iki oturum CAS ve rollback de eklendi |
| Dil tercihi kaydı | Dil kararı, brif §12 | student/agent account | öğrenci/acente/sub/staff | Önce kalıcı PATCH; hata görünür ve retry | P2 yanlış tercih | Built UI dört rol | 4/4; son exact sürüm tekrar eki |
| Catalog GPA/Exams | Son kullanıcı kararları | catalog options, profile/intake | öğrenci/acente/admin | Katalog ölçeği/sınırları geçerli | P1 geçersiz puan | GPA/exam/intake regresyonları | İzole test doğrulandı; her canlı rol formu tekrar edilmedi |
| AI alanları öğrenci onayıyla yazılır | Son kullanıcı kararı | shared document intake | öğrenci | Öneri onaydan önce profile yazılmaz | P1 rızasız değişiklik | Intake regresyonu + CF öğrenci autoEnrich off | Kontrollü doğrulandı; gerçek OCR sağlayıcı kanıtı yok |
| Vize dört konu, 95 tavanı ve ortalama | Son vize brifi | visa/PDF | öğrenci/staff | Konu puanları≤95, genel tam ortalama | P1 yanlış rapor | Topic/evaluation/worker/PDF testleri | Doğrulandı; yeni rapor üretimi fixture |
| Gereksiz rota belgesi eksik sayılmaz | Vize brifi | applicability/evidence | öğrenci/staff | Şart uygulanmıyorsa eksik yok | P1 yanlış yönlendirme | Known-answer/unknown/stale worker senaryoları | Doğrulandı |
| PDF çok alfabe ve ondalık | Brif §11–12 | Boarding report | öğrenci/staff | Okunabilir, toplam kesilmez | P2 rapor | Gerçek Chromium PDF + Poppler render | EN/ZH/AR ilk sayfa görsel doğrulandı; çok sayfalı render testi geçti |
| Sözleşme kapsamı | Brif §5, §9 | contracts render/sign scope | partner/admin | Yetkisiz imza/veri yok | P1 | Scope/context/render testleri | İzole test; gerçek imza yapılmadı |
| E-posta teslimi ve webhook | Brif §10 | email queue/template/webhook | ilgili roller | Consent/gate, doğru alıcı/retry | P1 | Policy/fault/signature regresyonları | İzole; gerçek teslim/sandbox kabulü doğrulanmadı |
| Hava durumu kota/worker | Önceki yetki, brif §9 | city weather | admin | Kota korunur, diğer jobs açılmaz | P2 | Quota/fault/cache testleri | İzole; bu sürümde gerçek provider çağrısı yapılmadı |
| Yetki ve tenant ayrımı | AGENTS, brif §5 | route/storage/exports | tüm roller | Çapraz erişim reddi | P0 | Guard suites, owned HTTP ve scoped DB testleri | Seçilmiş koridorlar; tüm route'lar için sertifika yok |
| Migration fresh/upgrade/replay | Brif §7, §15 | lib/db | migrator | Eski prefix korunur, clean replay | P1 | Disposable PG fresh/prefix/replay | Kanonik 0→155, 154→155, 66→155 ve clean replay doğrulandı |
| Yedek/geri yükleme | Brif §15 | staging backup operator | operator | Snapshot izole restore eşliği | P1 | Önceki staging DB restore10table hash | Bu yayından önce DB dump + izole restore10table eşliği; ayrıca374dosya/31.010.074byte storage restore; offsite açık |
| Performans | Brif §14 | system health/public/API | anonim/admin | Süre, hata ve DB wait ölçülür | P1/P2 | Staging read-only ölçüm | Noktasal; yük/5M kapasite iddiası yok |
| SEO/noindex | Önceki staging kısıtı | public/proxy/sitemap | anonim | Staging indekslenmez | P2 | Son HTTPS probe + final smoke | Noindex/nofollow+HSTS; robots disallow; sitemap404 beklenen mode=off |
| White-label/DR | Brif §15 | new tenant/install | operator | Secret/veri karışmaz; restore çalışır | P1 | Kaynak ve disposable install | Tam müşteri provision/offsite DR doğrulanmadı |

## Bulgular: neden, düzeltme ve kanıt

### F-01 — P1: Başvuru yarım kalıyordu

Önce: geç adımda service-fee insert'ini trigger ile hata yaptırınca HTTP500 dönmesine rağmen application/document/commission kalıyordu. Kök neden ayrı DB write'ları ve transaction dışı audit idi. Sonra: application, belge referansları, won stage, finance ve audit aynı transaction; öğrenci/ilişki ve belge binding'i kilit altında yeniden doğrulanır. Portal/stage enqueue yalnız commit sonrası. Pool starvation riskini azaltmak için agent commission lookup aynı tx executor'u kullanır. `course-finder.ts`, `agentCommission.ts`, owned HTTP regresyonu.

### F-02 — P1: Personel ödeme yarışı ve tekrar

Önce: 100 hakedişe concurrent60+60 iki201 ile ledger120; aynı-key20 retry toplam40; audit fault sonrası ledger25 kalıyordu. Sonra: staff/currency advisory lock, satır kilidi, kuruş bazlı FIFO, actor-bound durable idempotency receipt, audit/ledger tek transaction. Beklenen:201/400→60;201/200→20; audit fault500→0. Gerçek PG testi bu üç sonucu ve sınır doğrulamasını ölçer. UI dört modal aynı komut retry anahtarını saklar; çift tıklama syncref ile sınırlandırılır, receipt upload retry'da tekrar edilmez.

### F-03 — P1: Kuruşların kaybı/taksit toplamı

CF integer rounding kaldırıldı:130.13 korunur. Ortak cents-safe helper ilk/ikinci taksit toplamını exact tutar; yeni service-fee subcent/uygunsuz amount reddedilir. Mevcut tarihî taksit tutarı0 dahil preview'da korunur. İlk düzeltme tek başına tarihî total edit politikasını çözmüyordu; son onaylanan kural F-10 ve sıfır değer uyumluluğu F-14’te uygulanmıştır.

### F-04 — P1: Belge taşıma/yükleme kapsamı

Önceki yetki yalnız kaynak belgeyi kapsıyordu; yeni hedef owner/app ayrıca sınanmıyordu. Staff'ın yabancı fileKey'i üzerinde içerik işleme/cleanup, sonradan grant reddine rağmen I/O yapabilirdi. Sonra kaynak+hedef scope, owner/app tutarlılığı ve uploader ownership I/O öncesi doğrulanır. PATCH source binding CAS ile admin'in concurrent taşıdığı belgeye eski staff yetkisi uygulanmaz:409. Yabancı dosya bytes hash'i ve tüm document table hash'i reddin veri değiştirmediğini doğrular. Legacy fileUrl meşru yolu kaldırılmadı.

### F-05 — P1: Arşiv geri yükleme hassasiyeti

PostgreSQL timestamp microseconds JS Date'e inerken kayboluyor; aynı silme grubundaki child kayıtlar eşleşmiyordu. Restore row-lock içinde exact DB deletedAt::text→timestamptz kullanır. Test fixture'ı mevcut application CAS sözleşmesinin updatedAt önkoşulunu sağlamak üzere düzeltildi;428 kontrolü kaldırılmadı.

### F-06 — P1/P2: Profil hatası ve dil kaydı

Profil GET failure boş kayıt sayılmıyor; hata/retry ve save fence var. Dirty draft background refetch veya failed PUT yüzünden kaybolmuyor. Dil tercihi önce PATCH ile kaydedilir; başarısızsa görünen dil değişmez. EN1440/TR390/AR390 ve dört rol için built UI fault testleri. Bu kontrollü UI kanıtı canlı sağlayıcı testi değildir; iki oturumlu gerçek server CAS kanıtı ayrıca F-11’dedir.

### F-07 — P2: PDF ondalık toplamının kesilmesi

Gerçek render'da86.25/100 toplamı kart sınırına yaklaşıp kesiliyordu. Yalnız uzun score için sayı fontu48→42; toplam/puan anlamı değişmedi. İlk QA image CJK fontsuzdu; staging canonical Dockerfile zaten Noto CJK içerdiğinden bu eksiklik ürün kusuru sayılmadı. QA image font parity ile tekrar üretildi; EN, ZH ve AR ilk sayfaları Poppler çıktısı üzerinden görsel olarak kontrol edildi; çok sayfalı üretim testi de geçti.

### F-08 — P1: Bağımlılık danışmaları ve zorunlu uyumluluk

İlk production audit59 danışma/16 paket ailesi (2critical,17high,31moderate,9low) verdi; bu59 erişilebilir exploit demek değildir. Örneğin proxy-addr kritik advisory subnet trust koşulunda; uygulama numeric trustproxy1 kullanır. cross-spawn kritik Windows batch koşulunda; staging Linux. Buna rağmen kurulu etkilenen grafik hedefli patch'lerle yenilendi. Nodemailer/sharp ve transitif parser/URL/sanitizer paketleri sabitlendi; framework toplu yükseltmesi yapılmadı. Zod4.6.6 geçişi `.issues`, iki parametreli record ve14 coerce UUID pipe uyumluluğu gerektirdi; generator sonrası dar/idempotent normalizasyon kalıcılaştırıldı. Yeni frozen Linux kurulumunda runtime mail oluşturma/native image/PDF ve giriş doğrulama testleri zorunludur. Final audit sonucu sürüm ekindedir.

Zod4 partial altında gönderilmeyen alanlara default yazılması da yakalandı. `sparsePartial` yalnız gelen üst alanları günceller; explicit null/false/0 değerlerini ve gönderilen nested alanın default doğrulamasını korur. Altı helper ve13 gerçek persona-route senaryosu geçti; ilgili staff/pipeline/config PATCH tüketicileri de güncellendi.

Kaynaklar: [OWASP ASVS](https://asvs.owasp.org/), [proxy-addr maintainer advisory](https://github.com/jshttp/proxy-addr/security/advisories/GHSA-jqcg-44mw-7w3h), [cross-spawn maintainer advisory](https://github.com/moxystudio/node-cross-spawn/security/advisories/GHSA-ghv9-86vm-4v8m). Bu inceleme ASVS sertifikasyonu değildir.

### F-09 — P1: Karma dövizden yanlış net

Onay: para birimlerini ayrı göster, tek karma net hesaplama. Ortak currency map, API summary, üniversite kırılımı, komisyon önizleme/liste/sıralama, nakit ve iki Excel çıktısına uygulanır. EUR100−USD20 → EUR100 / USD−20; eski tek net alanı çoklu dövizde null. Personel payout kapasitesi hem GET hem POST'ta exact payout.currency ile eşleştirilir; tarihî EUR40, USD100 hakedişi tüketmez. Prim paidByCurrency gerçek currency'den gelir; denomination bilinmiyorsa pending `—`/review gerekir. Gross footer'lar da potential kapsamı korunarak ayrı dövizde gösterilir. Hiçbir tarihî finans kaydı veya kur değeri değiştirilmedi.

### F-10 — P1: Hizmet bedeli edit ve tahsilat yarışı

Onay: tahsilatsız kayıtta yeni toplamdan taksitleri hesapla; tahsilatlı doğrudan değişikliği engelle. Advisory+rowlock, re-read, positive/two-decimal validation ve audit aynı transaction. 100.01 → 50.01+50.00. Aynı PATCH içinde önce PaidAt kaldırıp tutarı değiştirme ve aynı istekte PaidAt ekleyip reprice reddedilir. İki concurrent komut doğru sıraya girer; audit fault tüm tutar/taksitleri geri alır. Legacy current-paid-marker sınırı O-04'te belirtilmiştir.

### F-11 — P1: İki oturumda profil kaybı

GET private/no-store ile exactUTC6digit profileVersion verir. Existing PUT `expectedProfileVersion` ister; yoksa428, biçim hatasında400, stale409. Kullanıcı ve öğrenci satırlarında NO KEY UPDATE, tek first-create, exact microsecond karşılaştırma ve txaudit vardır. Foreign-key audit KEY SHARE ile lock-order testi gerçek PG'de gözlendi. Catalog GPA/exam kontrolleri aynı tx executor'u kullanır; DB_POOL_MAX1 testi uncommitted kuralları görür ve global pool beklemez. Account/Public Application/CF tüketicileri güncellenir; kirli draft refetch ile sessizce yeni sürüme taşınmaz.

### F-12 — P1: Yanıt kaybında çift başvuru

Önce aynı actor/key/body201/201 ile2app/2commission/2fee. Şimdi actor-bound key hash+canonical request hash+bounded frozen response receipt'i application/doc/finance/audit ile tek tx. Key zorunlu428, hatalı400, farklı payload409; aynı komut201/200 ve tek write. Replay current actor/agency/parent membership ve student/application active bağını kilit altında doğrular, yeni katalog fiyatını/yüklemeyi/provider enqueue'yu tekrarlamaz. Ayrı anahtarlarla bilinçli yeni başvuru serbesttir. Receipt UPDATE/DELETE immutable trigger'la reddedilir. UI retry komutu ve document snapshot'ını korur; mutable upload alias'ı bağımsız review'da yakalanıp klonlandı.

### F-13 — P1: İşletim doğrulaması: kanonik migration byte'ları

Git-clean kontrolü satır sonu dönüşümünü tek başına dışlamaz; Windows `git archive` bile core.autocrlf ayarını uygulayabilir. Drizzle gerçek byte hash'i kullanır. Bu fark fixture preflight'ta yakalandı; geçmiş ledger değiştirilmedi. Fixture `git -c core.autocrlf=false -c core.eol=lf archive` ile hazırlandı. Staging Docker build artık SQL dosyalarının exact HEAD blob byte'larına eşliğini bounded/time-limited bir kontrolle doğrular; CRLF veya değiştirilmiş SQL reddedilir. Kanonik155fresh/upgrade/replay tekrarlandı.

### F-14 — P2: Sıfır tutarlı eski hizmet bedeli düzenlemesi

Staging UI incelemesinde tarihî toplamı0 olan kayıtlar görüldü. Tam formun değişmeyen0 toplamı göndermesi yeni pozitif tutar kontrolünden400 dönüyordu. İzole gerçek router testinde önce400/expected200 yeniden üretildi. Kilit altında okunan mevcut toplam da0 ise yalnız değişmeyen `totalAmount=0` kabul edilir; pozitif kayıt→0 reddi ve tahsilat/currency/taksit korumaları korunur. Paid/unpaid sıfır kayıt için15/15 politika testi, gerçek PostgreSQL’de6/6 test ve bağımsız dar diff incelemesi geçti. Staging’de gerçek finans kaydı kaydedilmedi; no-write UI ve veri hash eşliğiyle yayın doğrulandı.

## Nedenler ve kontrol ağı

```mermaid
flowchart TD
 A[Transaction dışı bağlı write] --> B[500 sonrası yarım başvuru]
 B --> C[Tek transaction + tx audit + rollback fault testi]
 D[Önce oku sonra kilitsiz ödeme] --> E[Concurrent fazla ödeme]
 E --> F[Staff/currency lock + row lock + cents]
 G[Retry için yeni anahtar] --> H[Yanıt kaybında çift ledger]
 H --> I[Form komutuna sabit key + durable receipt]
 J[Yalnız kaynak yetkisi] --> K[İzin dışı hedefe taşıma]
 K --> L[Kaynak ve hedef scope + binding CAS]
 M[Yetki öncesi dosya I/O] --> N[Yabancı bytes değişimi]
 N --> O[Owner grant önce + hash no-change kanıtı]
 P[GET hatası boş kabul] --> Q[Profilin ezilmesi]
 Q --> R[Ready fence + retry + dirty draft]
 S[Timestamp hassasiyeti kaybı] --> T[Arşiv child restore eksik]
 T --> U[Exact PostgreSQL timestamp + restore testi]
 V[Farklı currency doğrudan çıkarma] --> W[Yanlış finans neti]
 W --> X[Onaylı ayrı döviz haritaları + null karma net + UI Excel testi]
```

## Test kanıtlarının okunması

Ham loglar `output/final-delivery-audit-20261204/` altında yereldir; kalıcı rapora PII, key, cookie veya gerçek belge adı alınmadı. Test sayıları bağımsız kapsam yüzdesi değildir; parent/subtest sayıları ve tekrarlar toplanarak tek büyük başarı sayısı üretilmedi.

- **Son kod `77f9df63`:** `final77-results.json` içindeki7 işin7’si exit0: API typecheck, tam security-regressions zinciri, finance-policy15/15, gerçek fee PostgreSQL6/6, API build ve role/writer drift envanterleri. Security zincirinin son audit-durability-contract alt kapısı178/178. Son sunucu canonical build de migration byte155PASS, frozen install, UI246test/i18n/SSR/Vite build ve runtime image üretimini tamamladı.
- **Bir önceki geniş taban `ae1a6e05`:** `exact-results.json`13/13 iş exit0; workspace typecheck, security,26işlevsel dosyada184/184, owned HTTP/PG koridorları14/14, UI246/246+23locale, profil3/3, dil4/4, finance EN1440/TR390/AR3903/3, API build, route/writer ve source-byte regression. Ayrı DB_POOL_MAX1 gerçek transaction/catalog testi1/1. `ae1→77` runtime farkı yalnız finance.ts sıfır toplam uyumluluğudur; frontend, dependency lock ve SQL byte’ları aynıdır. Bu taban sonuçları son commit üzerinde çalışmış gibi etiketlenmez.
- **Artefakt:** güncellenmiş619dependency grafiğinde gerçek native image/mail stream/PDF23test geçti. EN/ZH/AR PDF ilk sayfaları görsel incelendi. Excel çıktıları gerçek workbook parse ve UI bucket assertions ile doğrulandı; gerçek Excel viewer görsel kontrolü açık kalır.
- **Migration:** kanonik0→155,154→155 ve66→155+clean replay PASS. Staging runner exact commit/DB/backup/changeID/applied-prefix bağlarıyla154→155, son kodda155→155 doğruladı. Apply ledger’a dokunulmadı.

**Yakalanan başarısızlıklar:** ilk dependency geçişinde UUID/SIT typecheck ve eski random-key source assertion’ı; Zod4 partial’ın omitted-default davranışı; fault testinde gerçekten yarım başvuru/çift ödeme; sıfır toplam400 regresyonu düzeltildi ve tekrarları geçti. Test ortamı kaynaklı olmayan storage root, Chrome executable, client-state boot, eski CRLF export ve fresh olmayan prefixDB denemeleri güvenli biçimde başarısız oldu; fixture düzeltilip ayrı tekrar kanıtı alındı. Eksik storage root veya source byte güvenlik kontrolü gevşetilmedi. İlk hatalı koşumlar nihai başarı olarak sayılmadı.

**Çalışmayan CI:** [exact77 kodlu Actions run47405021804](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/47405021804), dört job için GitHub UI’da “The job was not started because your account is locked due to a billing issue.” gösterdi. Runner atanmadı, test adımı çalışmadı. Yerel/Linux/container sonuçları CI yeşili olarak sunulmaz; faturalama kilidi kalkınca exact reviewed head CI yeniden çalıştırılmalıdır. Windows’ta güncel locked-install/typecheck CI kanıtı bu turda alınmadı.

## Açık riskler ve somut kapanış adımları

| Kimlik | Önem / durum | Neden ve etki | Somut sonraki adım |
|---|---|---|---|
| O-01 | Kapandı / yeni politika | Kullanıcı karma dövizde tek net yerine ayrı para birimlerini onayladı. API/UI/Excel ve prim ödemeleri ayrıldı. | EUR100/USD−20 literal; gerçek router/Excel ve tarayıcı testleri. Legacy gross scalar alanları dış uyumluluk için kaldı; UI bunları artık karma döviz toplamı yapmaz. |
| O-02 | Kapandı / P1 | Aynı anahtar2istek→2application/commission/fee gerçek HTTP/PG ile doğrulandı. | Additive0154 immutable actor-bound receipt, atomik write, current-scope replay;11 checkpoint ve23client senaryosu. |
| O-03 | Kapandı / P1 | Profil tam formu iki oturumda eski veriyi ezebiliyordu. | Mikro saniyeli profileVersion/expectedProfileVersion;428/409, NO KEY UPDATE, txaudit, ilk create tekilleştirme;6gerçekPG checkpoint +3tarayıcı senaryosu. |
| O-04 | Onaylanan güncel-marker kuralı kapandı; tarihî sınır açıkça belirtilir | Ödemesiz toplam değişince taksitler cents ile hesaplanır; mevcut/yeni PaidAt varken para/taksit/currency değişimi409. | Aynı tx lock+audit, dört concurrent tur, rollback. Eski UI ayrı işlemle PaidAt kaldırmaya devam edebilir; bu veride immutable service-fee makbuzu yoktur. Ömrü boyunca tahsil edilmiş olma/refund politikası icat edilmedi; kalıcı tarihî fence ayrıca policy+ledger ister. |
| O-05 | Kritik doğrulama / açık | Gerçek e-posta teslimi, OCR provider, portal submit/status ve provider hata/retry matrisi bu task'ta dış etkiler kapalı iken ölçülemez. | Yetkili sandbox hesapları ve test alıcılarıyla provider receipt+callback doğrulaması. Queue yazılması teslim sayılmaz. |
| O-06 | İşletim / açık | Aynı host DB ve ayrı dizine dosya restore kanıtı offsite DR değildir. | 374 dosya aynı hostta ayrı geçici dizine bounded restore/hash PASS; kaynak değişmedi. Bağımsız offsite restore tatbikatı hâlâ gerekli. |
| O-07 | Kapsam / açık | 1.033 route'ın tüm rollerle tüm mutation/exports/UI kombinasyonu çalıştırılmadı. XLSX gerçek görsel açma ve tam import matrisi tamamlanmadı. | Risk matrisiyle kalan koridorları gerçek rol/session+data assertions ile kapat; Excel'i gerçek viewer'da aç. Test sayısını kapsam yüzdesi diye sunma. |
| O-08 | Güvenlik gate / açık | Legacy karantina strict foundation NO-GO ve tam bağımsız security signoff sürer. Seçilmiş finance/profile/retry/PDF incelemeleri tamamlandı; tam bağımsız security review turu araç engeli nedeniyle tamamlanamadı. | Başka reviewer exact final diff ve kırmızı kapıları değerlendirir; normal inventory drift PASS strict GO yerine geçmez. |
| O-09 | Performans / açık | Noktasal düşük trafikli ölçüm kapasite/load/soak/DR kanıtı değildir. | Yetkili izole temsilî veriyle p95/p99, memory, DB wait, queue lag, errorbudget ve toparlanma workload'u. |

159 TODO/FIXME/swallowed-catch adayının bulunması159 kusur değildir. Örnek secret pattern yalnız testteki bilerek geçersiz fake credential idi; gerçek sır rapora kopyalanmadı. Bu dar tarama kapsamlı secret scan yerine geçmez.

## Kurulum, yayın ve geri dönüş

Additive0154_application_creation_request_receipts.sql boş bir receipt tablosu ekler; ledger155 olur. Eski154 SQL/timestamp/hash korunur, backfill veya mevcut kayıt dönüşümü yoktur. Yeni dependency graph frozen lockfile ile **taze kurulmalıdır**; eski node_modules kopyalayarak yayın kabul edilmez. Canonical staging image Noto CJK/core/emoji ve Chromium içerir. Var olan API key, sender approval, integration gates, worker allowlist ve storage mount korunmalıdır.

Yayından önce exact reviewed commit/clean tree, staging hedef/release, private DB backup ve mümkün olan izole restore, korunan tablo+dosya hash snapshot'ı doğrulanır. Yalnız staging app image değiştirilir; Apply ve ortak proxy yeniden başlatılmaz. Health/readiness, gerçek rol read-only probe, public noindex/asset ve UI tekrar bakılır. Hata halinde önceki image+env/source/compose kimliği geri alınır; gerçek DB veya dosya üzerine otomatik restore yapılmaz. Eski image additive tabloyu kullanmaz; rollback sırasında yeni tablo/155 ledger geriye silinmez. Down migration veya otomatik gerçek DB restore yapılmaz. Eski istemciler yeni profile/idempotency önkoşulları için sayfayı yenilemelidir.

## Değişiklik özeti

- API: CF atomiklik + durable command receipt/current authority, profil microsecond CAS + tx catalog executor, staff payout lock+idempotency, currency-safe finance/Excel, tahsilatlı reprice fence ve zero-history uyumluluğu, document source/target/CAS, exact archive restore.
- UI: öğrenci profil readiness/error/dirty draft, dört rol dil save recovery, dört finans payment modalında command key ve upload retry koruması.
- PDF: uzun ondalık toplam font ölçüsü.
- Bağımlılık: audit'e dayalı hedefli pins/overrides, Zod4 dar source ve generator uyumluluğu; Linux security exact-version assertions güncellendi.
- Test: gerçek PG/HTTP fault/concurrency/no-write testleri, kontrollü built-UI recovery, para literal sonuçları; eski hatalı retry source assertion'ı kaldırılıp güvenli key reuse assertion'ı eklendi.

## Son sürüm doğrulama eki

**Yayınlandı:** runtime `77f9df6327a4d35162df2b1bcc8ad4d3b8a5d97b`; image `findandstudy-staging-app:final-audit-77f9df6327a4`; release `staging-20261204T191827Z-77f9df6327a4`. HTTPS health200/dbConnected=true, kaynak clean/exact commit ve çalışan imageID eşliği doğrulandı. [Draft PR#97](https://github.com/findandstudy/Find-And-Study-OS/pull/97) merge edilmedi. Sonradan gelen yalnız rapor commit’i runtime revision değildir.

### Staging rol ve UI kontrolü

Beş mevcut sentetik rol (student, agent, sub-agent, agent staff, sub-agent staff) + anonim için 96/96 read-only erişim kontrolü geçti. Yalnız bu test hesaplarının login/logout işlemleri yazma yaptı; business mutation yok. Admin/settings/finance deny, öğrenci self/foreign scope, agency hierarchy, CSRF yanlış-token403, session revocation401 ve Course Finder/Wishlist okuma kapsandı. Bu matris her role her mutating endpoint için kabul değildir.

Gerçek açık admin UI’da Finance/Service Fees, ayrı CAD/USD footer’lar, gerçek katalog programlarıyla Course Finder ve System Health kontrol edildi; son release UI’da görüldü. Son release sonrası bu sekmede yakalanan console error0. Hizmet bedeli/ödeme/başvuru kaydedilmedi. System Health9/10 ölçüm tamamladı; portal heartbeat0/0 ve liveness **unknown**; email/WhatsApp intentionally disabled. Bu boş sinyaller çalışan provider kanıtı sayılmadı.

Öğrenci profil GET’inde exact6digit version ve private/no-store tekrar kontrol edildi. Public sayfalar, robots ve health noindex/nofollow+HSTS döndü. Staging sitemap mode=off için `/sitemap.xml`404 intentionaldır; robots `Disallow:/` kapısı korunur.

### Sınırlı performans ölçümü

54 HTTPS GET, en fazla3 eşzamanlı bağlantı; 6 hedefin her birine 9 istek, tümü200. Son ölçüm özetleri aşağıdadır. Yeni TLS bağlantıları kullanıldı; backend cold-start/load/soak veya tüm kullanıcı coğrafyaları ölçülmedi. TLS1.3 sertifikası doğrulandı. Bu ölçüm önceki sürüme karşı kontrollü performans karşılaştırması değildir.

| Hedef | İstek / HTTP200 | p50(ms) | p95(ms) |
|---|---|---|---|
| `/en` | 9 / 9 | 174.97 | 192.96 |
| `/en/programs` | 9 / 9 | 166.28 | 203.69 |
| `/en/countries` | 9 / 9 | 175.75 | 573.98 |
| `/api/health` | 9 / 9 | 164.99 | 183.92 |
| `/api/public/countries?limit=50` | 9 / 9 | 173.32 | 195.0 |
| `/api/course-finder?limit=10` | 9 / 9 | 171.04 | 329.22 |

### Veri ve işletim korunması

23 korunan tablo için satır sayısı+canonical row hash; 374 storage dosyası için path+content SHA-256 yayından önce/sonra eşit. Settings/integrations, users/students/agents, applications/documents/visa workflow, commission/payout/fee/invoice/ledger, catalog ve kontrat kayıtları dahil. Yeni receipt tablosu boş0 ve immutable trigger1 doğrulandı. Audit/session gibi meşru işletim yazıları bu korunan business-table eşliğine dahil edilmez. Korunan tablolara/dosyalara ait hash değerleri veya kayıt içeriği yayınlanmaz.

Yayın öncesi private DB dump22.963.708byte; SHA-256 `d8d305e37465a35e904d87c2c07da695c59238d7f769a3f9dd139b13c87ef100`. Ayrı network=none PostgreSQL restore7.3s, seçilen10tablo eşliği PASS. Storage ayrı private dizine bounded restore374dosya/31.010.074byte, content hash ve kaynak before/after eşliği PASS (0.384s). Dosya arşivi31.744.000byte. Offsite restore yapılmadı.

Yalnız staging app container yenilendi; diğer container kimlikleri aynı. app.env’de RELEASE_ID ve compose.env’de appimage dışındaki satırlar aynı; API key ve ayarlar korundu. UID/GID10042:10042, readonly rootfs, cap-dropALL, no-new-privileges,2CPU/2GiB/256PID, healthy/restartCount0 doğrulandı. Portal/integration/email açılmadı. Var olan network/volume için Compose ownership uyarısı görüldü; kaynaklar yeniden oluşturulmadı/değiştirilmedi. Rollback script’i önceki source+image+env’yi geri alır; DB/files restore veya downmigration yapmaz. Rollback bu yayında tetiklenmedi; canlı rollback arızası enjekte edilmedi.

Sunucu kanıtları host-private `tmp/final-delivery-audit-20261204/` ve `patch77/` altındadır; credential/env dosyaları rapora alınmadı. İşbu görevdeki beş izole yerel Docker fixture container’ı ve kendilerine ait internal network, kanıt kopyaları alındıktan sonra kaldırıldı; diğer yerel container kimliklerinin değişmediği doğrulandı; sunucu image/backup retention bu task’ta değiştirilmez.

### API ve bağımlılık notları

`GET /api/students/me` → `profileVersion`; PUT → zorunlu `expectedProfileVersion` (ilk-create null),400/428/409 hata kodları. `POST /api/course-finder/apply` → zorunlu128karaktere kadar güvenli `Idempotency-Key`; current scope sonrası200replay/201create,409farklı command. İlgili custom-fetch tüketicileri güncellendi; eski sekmeler yenilenmelidir. Additive0154/ledger155 geri silinmez; schema backfill/data migration yoktur.

Son production dependency audit619 prod dependency/0 advisory; bu ASVSsertifikasyonu değildir. Built public assets’te dar PEM/AWS/provider-key-shape taraması0eşleşme; tüm olası sır tiplerinin yokluğunu kanıtlamaz. Patch sonrası fresh frozen dependency kurulumu kullanıldı. Kritik dış sağlayıcı, offsiteDR, tüm route/role/import matrisi, Windows exact-head CI ve tam bağımsız security review kapanmadan koşulsuz ürün teslimi/Apply yerine geçiş kararı verilmez.

## Tekrar üretim girişleri ve dosya eşlemesi

Komutlar exact pnpm10.33.2 ve commit77 ile yeni frozen install üzerinde çalıştırıldı. DB komutları **yalnız disposable** `fasos_apply_local` hedefinde ve başlangıç env guard’larıyla çalıştırılır; aynı fixture DB üzerinde sırayla yürütülür. Aşağıdaki girişler gerçek script’lere aittir; production veya Apply için talimat değildir.

| Komut / giriş | Kanıt ve sınır |
|---|---|
| `pnpm run typecheck` | Geniş workspace tabanı ae1; son77 API typecheck ve canonical UI build ayrıca PASS |
| `pnpm --filter @workspace/api-server run test:security-regressions` | Son77 tam zincir PASS; local Linux, GitHub CI çalışmadı |
| `pnpm --filter @workspace/api-server run test:delivery-owned-corridors` | Gerçek DB/HTTP belge, payout, profil, replay ve fee koridorları; ae1’de14 test; son77 fee değişimi ayrı6 test |
| `pnpm --filter @workspace/api-server run test:delivery-finance-policy` | Son77 actual-router/doubles/Excel parse15 test |
| `pnpm --filter @workspace/api-server exec tsx --test scripts/test-service-fee-policy-postgres.ts` | Son77 disposable gerçek PG6 test |
| `DB_POOL_MAX=1 ... tsx --test scripts/test-exam-catalog-transaction-postgres.ts` | Ayrı process; uncommitted catalog visible, waitingCount0; ae1 runtime executor son77’de aynı |
| `pnpm run test:migration-source-bytes` | Exact bytes kabul; CRLF/SQL drift reddi |
| `node scripts/audit-legacy-role-gates.mjs` / `node scripts/audit-tenant-writers.mjs` | Son77 normal drift PASS; strict foundation kabulü değildir |
| `pnpm --filter @workspace/edcons run build` | Canonical final77 image build içinde246 test + i18n/SSR/Vite/asset budget PASS |
| `node lib/db/run-staging-migrations.mjs` | Yalnız guarded staging build image; exact source/DB/backup/prefix doğrulaması ile155/155 PASS |
| `python output/final-delivery-audit-20261204/live_readonly_audit.py` | Son77 staged96 kontrol +54 bounded GET; sentetik mevcut hesap login/logout dışında business write yok |

| Bulgu | Başlıca değişen dosyalar (repo köküne göre) | Doğrulama girişi |
|---|---|---|
| F-01/03/12 | `artifacts/api-server/src/routes/course-finder.ts`, `src/lib/agentCommission.ts`, `lib/db/drizzle/0154_application_creation_request_receipts.sql` | `test-student-application-owned-flow.ts`, `test-course-finder-application-idempotency-postgres.ts` |
| F-02/09/10/14 | `artifacts/api-server/src/routes/finance.ts`, `lib/api-zod/src/financeCurrency.ts`, `artifacts/edcons/src/pages/staff/Finance.tsx` | `test-staff-payout-atomicity-postgres.ts`, `test-finance-currency-service-fee-policy.ts`, `test-service-fee-policy-postgres.ts` |
| F-04 | `artifacts/api-server/src/routes/documents.ts`, `src/routes/leads.ts` | `test-document-mutation-target-scope.ts` |
| F-05/06/11 | `artifacts/api-server/src/routes/students.ts`, `src/lib/examCatalog.ts`, `artifacts/edcons/src/pages/student/Account.tsx` ve ortak application/intake tüketicileri | `test-self-profile-concurrency-postgres.ts`, `test-exam-catalog-transaction-postgres.ts`, profil/dil built-browser senaryoları |
| F-07 | `artifacts/api-server/src/lib/visaPreparation/reportBoarding.ts` typography | Gerçek Chromium + Poppler EN/ZH/AR sentetik rapor render |
| F-08 | workspace package manifest/lock, API validation schemas, Orval normalization hook | Frozen install, dependency audit, native runtime/PDF ve full security/typecheck |
| F-13 | `lib/db/verify-migration-source-bytes.mjs`, `deploy/staging/Dockerfile` | Source-byte fixture + canonical fresh/prefix + staged runner |

Vite bazı geç-yüklenen locale chunk’ları için500kB uyarısı verdi; gizlenmedi veya limit yükseltilmedi. Ölçülen initial JS gzip156.813byte, CSS57.995byte, maksimum locale gzip114.513byte; mevcut budget kontrolü PASS. Bu uyarı tek başına kullanıcı performans kusuru veya giderilmiş darboğaz sayılmadı.


## 4 Aralık — belge audit, redaksiyon ve ZIP/PDF kapanış eki

Önceki eklerde açık bırakılan **document POST/PATCH audit transaction**, **API/worker error log redaksiyonu** ve **document ZIP/PDF bounded export** başlıkları `39d6df7aee649d91c4b545e098d59e7524ff9302` ile staging’e yayınlandı. Release `staging-20261204T204528Z-39d6df7aee64`; Apply değişmedi. 432güvenlik +32ownedPG, workspace typecheck, canonical UI246/23dil ve staging96erişim+54GET PASS. UI’dan ZIP ve mevcut iki PDF merge indirildi; PDF kaynak metin/sıra/Poppler raster eşliği PASS. Gerçek bozuk JSON canary’si production hata logunda bulunmadı.155/155ledger,31business tablo ve374dosya eşliği korunmuştur. Bu sayılar örtüşen testleri tekrar toplayan birleşik bir test sayısı değildir.

Ayrıntılar ve kalan sınırlar: [STAGING_DOCUMENT_HARDENING_2026-12-04.md](STAGING_DOCUMENT_HARDENING_2026-12-04.md). Diğer legacy mutasyonların audit/outbox kapsamı, tüm route tenant/RLS bağımsız sertifikasyonu, native/RSS adversarial parser kapsamı, offsite/gerçek yük/DR ve GitHub CI ödeme kapısı kapanmış sayılmaz. Fiziksel object storage PostgreSQL rollback kapsamı değildir; bu görevde mevcut fiziksel dosyalar ve ayarlar hash ile korunmuştur.
