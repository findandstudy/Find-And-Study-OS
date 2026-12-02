# Yeni kayıtlarla staging kabul çalışması

Tarih: 2 Aralık 2026. Test grubu: `e2e-20261202-245d13`.

## Kapsam ve yöntem

Apply gerçek kayıtları taşınmadı; Apply üzerinde kod, ayar veya servis değişikliği yapılmadı. Yeni öğrenci/acente, bağlayıcı olmayan TEST sözleşmeleri, TEST aşaması, ayrı TEST göndericisi ve TEST e-posta şablonu kullanıldı. Plan: [STAGING_RUNTIME_ACCEPTANCE_PLAN_2026-12-02.md](STAGING_RUNTIME_ACCEPTANCE_PLAN_2026-12-02.md).

Ana staging'in toplu gönderim/entegrasyon/arka plan kapıları açılmadan, aynı staging veritabanına bağlı, dış portu yayınlanmayan geçici bir kabul sürecinde gerçek API router'ları çalıştırıldı. SMTP gerçekti. Son gönderim sınırında exact TEST alıcı listesi, toplam 16 deneme bütçesi, süre sonu ve yalnız staging DB/vetted SMTP/yerel fixture socket izinleri uygulandı. Genel kuyruk boşaltma veya eski kayıtları otomatik gönderime alma yapılmadı. OTP ve ilk parola kurulum bilgileri yalnız yeni sentetik test kayıtlarından özel dosyalara alındı; gerçek kullanıcıların kimlik bilgileri kullanılmadı. Parolalar, OTP, token, SMTP anahtarı ve oturum çerezleri bu raporda veya Git'te bulunmaz.

Bu çalışma tam bir insan tarafından e-postadaki OTP okunup tarayıcıya yazılan uçtan uca test olarak sunulmaz. Gerçek e-posta teslimatı, gerçek HTTP doğrulama/login ve ilgili UI/PDF kontrolleri ayrı kanıtlandı. Yeni kurum sandbox bilgileri olmadığından dış üniversite portalına sahte başvuru yapılmadı.

## Bulunan ve düzeltilen ürün hataları

| Sorun | Önceki davranış | Düzeltme |
| --- | --- | --- |
| Sözleşme daveti | SMTP kabulü olmasa da gönderim sayacı/tarihi ilerleyebiliyor, `emailSent=true` dönebiliyordu | İlk gönderim, self-fill, yeniden gönderim ve hatırlatmada sayaç/tarih yalnız kesin kabulden sonra ilerliyor; audit ve cevap gerçek sonucu taşıyor |
| İmza doğrulama kodu | Asenkron bildirim sonucu beklenmeden başarı dönüyordu | Dış transactional gönderim sonucu bekleniyor; kapalı kural/başarısız gönderim `503 verification_delivery_unconfirmed` veriyor |
| Yönetici mesajları | Başarısız e-postada da “sözleşme gönderildi/yeniden gönderildi” yazabiliyordu | UI `emailSent === true` şartını kullanıyor; diğer durumda bağlantının oluştuğunu fakat e-postanın doğrulanamadığını bildiriyor; 23 dilde metin |
| Onboarding yeniden daveti | SMTP sonucu yönetici cevabında görünmüyordu | Sonuç API ve audit'e taşındı, UI aynı sonucu kullanıyor |
| Acente OTP metni | Kullanıcı adı HTML içine kaçışsız yerleştiriliyordu | Mevcut ortak HTML escaping ile adın HTML'e dönüşmesi engellendi |

Yetki, gönderici onayı, şablon onayı veya alıcı kapsamı gevşetilmedi. Üç eski rol envanteri sapması dosya farkları ve deny testleri incelenerek yenilendi. Normal rol denetimi hatasız; writer envanteri 249/249 sınıflı, dış pilot allowlist 0. Global legacy quarantine/Control Plane geçişinin tamamlandığı iddia edilmiyor.

## Gerçek staging kabul sonuçları

| Senaryo | Sonuç ve kanıt sınırı |
| --- | --- |
| Yeni öğrenci | Register 201, gerçek OTP SMTP kabulü, e-posta hesabında ileti, verify 200. Profil ilk kayıttan sonra oluşuyor; ilk `/students/me` 404 tek başına hata değil. Profil kaydı 200, yönetici kullanıcı listesi 403 |
| Acente e-posta doğrulaması | OTP isteği ve doğrulama başarılı. İlk proof gerçek duvar saatinde 30 dakika beklendikten sonra kullanıldı ve 403 `EMAIL_VERIFICATION_REQUIRED` ile reddedildi |
| Süresi dolan proof sonrası belge | Önceden gerçek yükleme URL'siyle yüklenen TEST PNG korundu. Yeni OTP/proof sonrası aynı belge referansıyla başvuru 201; ikinci yükleme gerekmedi |
| Acente onayı | Atanmış personel yokken 409 doğru biçimde reddedildi. Staging'de hiç şube olmadığı görüldü; ayrı TEST şube oluşturuldu. TEST personel atamasıyla onay 200 |
| İlk giriş ve kapsam | Yeni acentede normal ilk parola kurma ve login 200; kendi `/agents/me` 200; `/users` ve kendisine ait olmayan TEST öğrenci 403 |
| TEST sözleşmesi | Açıkça bağlayıcı olmayan, hukuki/finansal/acente yükümlülüğü ve kurum gönderimi yaratmayan şablonlar. Gerçek resmî imza kopyalanmadı; sentetik görsel kullanıldı |
| Sözleşme PDF | Gerçek finalize/render akışıyla PDF üretildi; yönetici Contracts UI'dan indirildi. İki sayfa render edilip gözle incelendi. PDF eki ayrıca Info gelen kutusundan okunarak iki sayfalık TEST sözleşmesi ve delil sayfası doğrulandı |
| Off/prepare/canary | Off gönderim yapmadı. PDF, mevcut render-only worker tarafından zaten hazırlandığı için prepare'a render başarısı atfedilmiyor. Exact yeni canary kayıt SMTP kabulü sonrası delivered oldu; ikinci çağrı yeni e-posta üretmedi |
| Aşama bildirimi | Ayrı TEST gönderici ve şablonla gerçek outbox/pinned sender/gönderim yolu çalıştı; ileti gelen kutusunda bulundu. Tekrar tüketme yeni gönderim üretmedi |
| Onay ayrılığı | Göndericiyi oluşturan aktörün kendi doğrulaması 403; başka mevcut TEST admin doğrulaması 200. Şablon self-approve 409; farklı TEST admin onayı 200 |
| Gönderici kapatma | TEST gönderici inactive/verified=false yapıldıktan sonra sonraki TEST aşaması yeni gönderim intent'i üretemedi. TEST şablon sürümü retired ve TEST aşama otomatik e-postası kapalı bırakıldı |

Yeni TEST kimlikleri: öğrenci 17/18, acente başvurusu 1, acente 9, TEST şube 1, TEST imzalı sözleşmeler 1–3, TEST şablonlar 21/22, TEST gönderici 2, TEST e-posta şablonu 3/sürüm 5. Bunlar staging fixture kimlikleridir; gerçek Apply kayıtları değildir. Eski kaynakla üretilen hatalı TEST gönderim sayacı örneği geçmiş kanıtı olarak korundu; geçmiş kayıtlar geriye dönük yeniden yazılmadı.

## E-posta teslimatı

SMTP kabulü, kuyrukta `sent` ve gelen kutusunda görünme ayrı ayrı değerlendirildi.

- Yeni doğrudan `info+...@findandstudy.com` adresinde sözleşme daveti, PDF ekli imzalı kopya, öğrenci OTP ve aşama bildirimi gelen kutusunda bulundu.
- PDF eki: `TEST-NON-BINDING-e2e-20261202-245d13-signed.pdf`, 41.801 byte, iki sayfa. İçerik TEST ONLY/NON-BINDING ve delil sayfasıyla doğrulandı.
- UI'dan indirilen diğer TEST PDF: 41.440 byte, iki sayfa; SHA-256 `bae7dfacdff577230c3fa48745d7cd47654b2ef3b647183933ef7248d3bdabac`.
- İlk denemelerde bazı iletiler SPAM etiketindeydi. Daha sonraki sorguda doğrudan alias iletileri INBOX'ta görüldü; bu çalışma sırasında “spam değil” işlemi uygulanmadı.
- Bazı serbest catch-all TEST adreslerinde SMTP kabulü olmasına rağmen ileti aramada bulunamadı. Bu adresler için “gelen kutusuna teslim edildi” denmiyor.
- İlk iletinin başlıklarında ilk kaynak SPF pass, forwarding sonrası SPF softfail ve final DMARC fail/quarantine görüldü. Bu, mail yönlendirme/kimlik doğrulama incelemesi gerektiren kanıttır; tek başına tüm teslimat sorunlarının kesin nedeni olarak sunulmaz.
- Mevcut SMTP hesabı ve ayarları değiştirilmedi. Üçüncü taraf gönderici domain'inin DNS/SPF/DKIM/DMARC kayıtlarına veya catch-all yönlendirmesine müdahale edilmedi.

Öneri: Canlı gönderim açılmadan önce gönderici domain sahibiyle DKIM/SPF/DMARC ve forwarding zincirini doğrulayın; exact catch-all adreslerini gelen kutusu/spam/bounce kanıtlarıyla tekrar ölçün. `unknown` sonuçları otomatik yeniden göndermeyin; alıcıya çift ileti riski vardır.

## Otomatik ve SQL testleri

| Test grubu | Sonuç |
| --- | --- |
| Frozen Linux API regresyonu | 115/115; internet ve DB ağı kapalı fixture süreci |
| Frontend regresyonu | 241/241; 23 dil kontrolü ve production build başarılı |
| Sözleşme/mail yeni regresyonları | 10/10; Linux grubuna da dahil, toplamlarla ikinci kez sayılmamalı |
| Güvenlik/katalog/finans kapsamı | 34/34; ilgili PostgreSQL gerektiren test yerel disposable DB'de |
| PostgreSQL aşama/portal lifecycle/status queue | 14/14; sentetik yerel DB. Lease/idempotency/rollback/release pin/poison suspension/approval testleri |
| Eski sözleşme receipt gerçek SQL | 1/1; yalnız localhost:5433/fasos_apply_local. Transaction içinde sentetik tablolar; sonunda ROLLBACK ve tablo yokluğu doğrulandı |

SQL receipt testi: doğru kanıt sent; yanlış acente, iptal, kabulden sonraki imza tarihi, farklı evidence, farklı alıcı veya boş receipt unconfirmed; PDF byte/hash değişikliği unconfirmed; sending pending ve ambiguous attention. Staging'de legacy tablo oluşturulmadı veya gerçek receipt içe aktarılmadı.

Dört günlük gecikme senaryosu kontrollü zaman/fixture testidir; gerçek dört gün bekleme olarak sunulmaz. Portal bileşen testleri gerçek kurum kabulü veya üretim portalı testi değildir.

İlk Linux build denemelerinde önbellek workspace bağımlılıklarının eksik kopyası ve DB gerektiren bir testin ağsız gruba alınması görünür hata verdi. Bağımlılık kapsamı tamamlandı, gerçek DB testi ayrı yerel grupta tutuldu; başarısız denemeler yeşil gösterilmedi. Son frozen sonuç yukarıdadır.

## Veri ve ayar koruma

Test öncesi DB/storage yedeği alındı; dump listesi ve arşiv listesi doğrulandı, checksum kaydedildi. Test sonu başlangıçtaki 21 kayıt grubu hash'lerinde fark yok; 336 mevcut dosya ve 14 vize raporu aynı. Yeni TEST çalışması 14 yeni storage dosyası ekledi. Eski belge, rapor, finans kaydı, SMTP entegrasyonu veya ayar silinmedi/değiştirilmedi.

Geçici kabul süreci `fasos-runtime-acceptance-v5` durduruldu. TEST gönderici devre dışı, TEST e-posta sürümü retired, TEST stage gönderimi kapalı. Genel pending/processing mail kuyruğu son kontrolde boştu; ambiguous/unknown test denemeleri karantinada bırakıldı ve otomatik retry yapılmadı.

## Yayın ve kalan sınırlar

Yayınlanan kod: `e1791f658a0ca380d2786c0471407fb394fd335e`. İnceleme: [taslak PR #93](https://github.com/findandstudy/Find-And-Study-OS/pull/93).

- Staging release: `staging-20261202T141012Z-e1791f658a0c`; public health HTTP 200, `dbConnected=true`.
- Runtime image: `b8df4bb39dea`; revision label exact commit ile eşleşti. UID `10042:10042`, read-only rootfs korundu.
- API/frontend/library typecheck ve API/frontend production build başarılı. Migration çalıştırılmadı; staging ledger 154 olarak kaldı.
- Tüm yeni TEST kayıtları dahil yayın öncesi/sonrası 21 kayıt grubu ve 350 dosyalık tam ölçüm aynı. Ek olarak ilk test öncesi eski kayıt/dosya karşılaştırması UI kontrolünden sonra tekrarlandı: fark yok.
- App/compose env karşılaştırmasında yalnız release ID ve image değişti; diğer bütün değerler aynı. Ana staging: email disabled, live integrations false, background jobs false, signed-contract delivery off, legacy reader false.
- Yayın sonrası Contracts UI yeniden yüklendi; üç TEST imzalı kayıt göründü. Yeni PDF UI'dan indirildi: 41.801 byte; SHA-256 `839c06125d978112a7eaec7686c73e3f2260550aa497adc101ffdcff9aba9686`.
- Gönderim kapalıyken yeni TEST session 3'te UI Resend denendi: “Link created; email delivery was not confirmed” mesajı görüldü. DB'de `send_count=0`, `last_sent_at=NULL`, `last_reminder_at=NULL` kaldı.
- Ana kaynak ve bundle içinde `/api/__acceptance` yok; GET 404. POST'un global CSRF tarafından 403 verilmesi tek başına endpoint yokluğu kanıtı sayılmadı.
- Genel e-posta kuyruğunda sent 15, unknown 13, pending/processing 0. Unknown sonuçları otomatik tekrar gönderilmedi.
- Geçici sürecin durduğu doğrulandı; bu çalışma için oluşturulan SMTP/admin/reviewer/OTP kopyaları ve kabul sürecinin cookie jar'ları temizlendi. Özel test hesap bilgileri public rapora çıkarılmadı.
- Apply salt-okunur health kontrolünde hâlâ `20261129T-2271a9ca`, HTTP 200 ve DB bağlı; Apply yayını yapılmadı.

Exact kod head'i için GitHub Actions koşuları başlatıldı fakat hesap billing kilidi nedeniyle job'lar çalışmadı. [Notification run](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46898498437) ve [Convergence run](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46898498464) annotation'ları bunu açıkça söylüyor. Yerel/izole başarı GitHub CI başarısı olarak sunulmuyor; billing ayarı veya ödeme işlemi yapılmadı.

Önceki fark envanteriyle eşleme:

| Başlık | Bu çalışma sonrası durum |
| --- | --- |
| G01 proof expiry | Gerçek süre dolumu, yeni proof ve aynı belgeyle devam kanıtlandı |
| G02 durable contract intent | Yeni kayıt/PDF/tek gönderim runtime kabulü ve kontrollü gecikme regresyonları geçti |
| G04 scoped contract delivery | Off/prepare/canary ve tekrar gönderimsizlik yeni TEST kayıtlarıyla doğrulandı; ana ortam off kaldı |
| Transactional mail runtime | OTP/davet/PDF/aşama akışları test edildi; başarısızlığı başarı gösteren üç davranış düzeltildi; catch-all teslimat sınırı aşağıda açık |
| G03 geçmiş SQL receipt uyumu | Sentetik gerçek SQL testi geçti; Apply geçmiş receipt envanteri/mapping/veri aktarımı kapsam dışında |
| G06 worker geçişi | Yerel PostgreSQL release/lease/retry/lifecycle testleri geçti; gerçek kurum sandbox kabulü henüz yok |
| G07 oturum uyumu | Mevcut mutlak süre koruması değişmedi; session-lifetime regresyonu Linux grubunda geçti. Apply eski oturumlarını taşıma/TTL politikası bu çalışmada değiştirilmedi |
| G05 tek eski TEST kaydının kurtarılması | Gerçek/eski kayıt taşıması kapsam dışı; ayrı eski-kayıt kurtarma işlemi yapılmadı |

Tamamlanmamış dış sınırlar: catch-all/forwarding teslimat güvenilirliği, gerçek kurum sandbox/provider kabulü ve GitHub Actions hesabı altyapı durumu. Bunlar ürün test başarısı veya data migration ile karıştırılmamalı. Apply gerçek veri aktarımı hâlâ ayrı çalışmadır.
