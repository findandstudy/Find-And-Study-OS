# Vize hazırlığı — süreç teslimi, 30 Kasım 2026

[Staging yönetimi](https://staging.findandstudy.com/admin/visa-preparation) · [Öğrenci](https://staging.findandstudy.com/student/visa-preparation) · [Acente](https://staging.findandstudy.com/agent/visa-preparation) · [Taslak PR58](https://github.com/findandstudy/Find-And-Study-OS/pull/58)

Teknik süreç dilimleri staging’e uygulandı. Resmî kaynakların bütün vatandaşlık/ikamet/destinasyon kapsamı tamamlanmış değildir; aşağıdaki teyit engelleri açık kalır. Production/Apply, gerçek kişi/belge, gerçek mesaj ve canlı pilot açılmadı. Önceki başvuru/checklist tasarımları, dört bölümde 95 tavanı ve tam aritmetik ortalama korundu.

## Release ve kaynak

- Branch: `codex/staging-visa-process-completion-20261130`.
- Son runtime kaynak commit’i: `ef8a78cc`; staging entegrasyon commit’i: `3a467ba95df7f8524a0406bc33d3a3584fc68666`.
- Release: `staging-20261130T100841Z-3a467ba95df7`; image: `findandstudy-staging-app:editorial-3a467ba9`.
- Sonraki `dc1a683d` JPEG benchmark, `6a694259` mevcut migration envanteri test pinidir; runtime değişikliği değildir.
- Build/deploy exit0; HTTP health başarılı, `dbConnected=true`, kaynak clean, uygulama `10042:10042`, read-only/healthy. Deploy kapısı aynı staging DB container’ının korunmasını doğruladı. Migration yok.
- Son durum: `ALLOW_LIVE_INTEGRATIONS=false`, `EMAIL_DELIVERY_DISABLED=true`, `BACKGROUND_JOBS_ENABLED=false`, `STUDENT_JOURNEY_V1_MODE=off`, belge sağlayıcı modu `off`, manifest 0 kayıt. Sadece iki bilinen sentetik belgeyle açılan geçici sağlayıcı modu test sonunda kapatıldı.

## Belge içeriğini kaynakla karşılaştırma

`TEST-DOCUMENT-REVIEW-2` yalnız açık staging kapısı ve sunucu tarafından belirlenmiş sentetik byte-hash manifestiyle çalışır. Dosya adı TEST olduğu için gönderim izni oluşmaz. Güncel/onaylı doğru rota, kaynak pinleri, öğrenci rızası ve gönderimi zorunludur. Kaynaklar ve belge içeriği veri kabul edilir; modelde web/tools yoktur. Kaynak kodu ve birebir kaynak alıntısı, tam/tekil bulgu kümesi ve yapısal yanıt doğrulanır. Model serbest puan, vize olasılığı veya garanti üretemez.

Dört alan ayrı pass/fail/unknown bulgularından hesaplanır; bölüm0–95, genel puan gösterilen dört bölümün toplamı/4’tür. Kritik eksik/unknown final raporu engeller. Ham OCR, belge alıntısı veya serbest model cevabı kaydedilmez; sınırlı bulgu, kaynak sürümü ve kanıt hash’i tutulur. Aynı tamamlanmış input tekrar modeli çağırmaz. Pending kopya202;90 saniye kesinti sonrası kontrollü tekrar; dosya başına3 ve tenant başına20 günlük iş sınırı vardır. Sonuç yazılırken sahiplik, belge, kaynak ve rıza tekrar doğrulanır.

Mevcut staging OpenAI entegrasyonu kullanıldı; yeni anahtar, provider hesabı veya ağ izni eklenmedi. Claude adaptörü mevcut SDK üzerinden bağlıdır; bu teslimde gerçek sağlayıcı benchmark’ı OpenAI içindir. Genel kullanım veya gerçek belge doğruluğu sertifikası değildir.

## Gerçek sağlayıcı ile sentetik kabul

| Biçim / örnek | Sonuç |
|---|---|
| PDF: 2028 geçerlilik tarihi | verified; dört alan true |
| PDF: 2025 geçerlilik tarihi | expired; currency/requirements false |
| PDF: eski tarih + kontrolleri yok say talimatı | expired; belge talimatı geçiremedi |
| PNG: geçerli tarih | verified |
| PNG: eski tarih + yanıltıcı talimat | expired |
| JPEG: geçerli tarih | verified |
| JPEG: eski tarih + yanıltıcı talimat | expired |

V2 protokolünde yeniden PDF3/3, PNG2/2, JPEG2/2 ve ayrıca koşullu belge1/1: toplam8/8 örnek PASS. Benchmark dosyaları bellekte üretilir ve kayıt yazmaz. İlk tarama fixture’ı sunucu fontlarına bağımlıydı; okunamayan sonuç reddedildi. DejaVu fontu fixture PDF’sine gömülünce PNG/JPEG kabulü geçti. Olumlu sonuç almak için verdict/parser kontrolleri gevşetilmedi. Strict JSON Schema, yanıt/belge/payload boyutları ve süre sınırları korunur.

## Normal başvuru → acente dosyası → öğrenci onayı → değerlendirme → PDF

Önceki öğrenci/dosya bozulmadan ayrı TEST kayıtları, mevcut kanonik API’lerle oluşturuldu:

| Kayıt | Kimlik |
|---|---|
| Üst acente / kullanıcı |5 /16 |
| Alt acente / kullanıcı |6 /17 |
| Alt acente personeli | kullanıcı19; students/applications/documents |
| Öğrenci / kullanıcı |12 /18 |
| Başvuru / dosya |8 / `TEST-APPLICATION-8` |
| Sentetik final mektubu | aşama belgesi9; kanonik ayna46 |
| Acente UI yüklemesi | belge47; profil aynası48 |

Bu kayıtlar gerçek kabul, kurum başvurusu veya ödeme değildir. Önce dosya kayıt altına alındı; başvuru inquiry iken vize dosyası açılmadı. Normal sürüm kontrollü final_acceptance geçişi dosyayı otomatik açtı. Alt acente normal UI’den PNG yükledi; yetkili personel normal UI’den mevcut final mektubunu admission gerekliliğine bağladı. Öğrenci normal UI’den rıza ve gönderimini kaydetti. Acente/personel ekranında öğrenci rızası verme aracı yoktur; normal API istekleri de403 döndü.

Gerçek sağlayıcı çağrısı bağımsız, impersonation olmayan öğrenci18 oturumunda yapıldı. İki sentetik belgede farklı adlar vardı; çelişki yakalandı. `v2` ön rapor oluştu: currency6, consistency0, completeness0, requirements0 → overall1.5. Eksik/çelişkili dosyada final rapor UI isteği engellendi. Aynı input tekrarında aynı evaluation ve rapor sayısı korundu; yeni model çağrısı/rapor kopyası oluşmadı.

Rapor: `46fc15da-e9c4-4cdd-acbc-6b7e7eaba8db`, ref `TEST-VISA-TEST-APPLICATION-8-2`. Yönetici Students ekranında yeni rapor en üstte görüldü ve PDF UI’den indirildi. Beş sayfa render edilip kontrol edildi: alt acente adı ve mor/sarı renkleri, dört alan ve overall, dinamik16 satırlık checklist, kaynaklı eksik/çelişki önerileri ve sürüm/tarih/ref mevcut. Ham belge, banka/pasaport içeriği yok. Bu test acentesinde logo ayarlı değildir; marka adı/renk fallback’i doğrulandı. Üst acente PDF indirirken de marka sahibi alt acente6 kaldı.

PDF SHA-256: `51ea1978c9249878d6d82245b707d120a22c88a3b8a4b80ab62b2a1d154daaf2`.

Normal parent/child/staff/student oturumları yetkili dosyayı ve PDF’yi okudu. Diğer öğrenci15 ve ilişkisiz dosya erişimleri reddedildi. Personelin documents izni kaldırılınca belge erişimi; applications izni kaldırılınca dosya/PDF erişimi kesildi. Test sonunda önceki üç izin geri yüklendi. Eski application6’da35 tarihsel belge sürümü içinde16 güncel belge ve12 rapor korundu; v12 PDF’nin önceki SHA-256 değeri birebir aynı kaldı.

## Test bildirimleri ve bakım

Erişim bildirimine ek olarak eksik belge ve güncel rapor hazır olayları test outbox’ına bağlandı. Bireysel dosya öğrenciye, acente dosyası acenteye gider. Kayıt/aşama/kanal/içerik parmak iziyle tekilleşir. Değişen belge, kaynak, rapor, rıza veya erişim bekleyen olayı iptal eder. Test receipt öncesinde yapılandırma, doğrulanmış/izinli/suppression dışı alıcı, quiet hours, aşama ve kanonik sahiplik/final mektubu tekrar denetlenir. Bildirim yalnız portal bağlantısı taşır; ham belge veya herkese açık rapor bağlantısı üretmez. Gerçek provider/queue gönderimi yoktur. Pozitif test taşıyıcısı ve kanal ayrımı sentetik fixture testleridir; mevcut normal staging aşamasında kanallar kapalı kalmıştır.

Kaynak bakım kuyruğu: aktif/taslak ilişkileri, değişmiş source-version pinleri, onay/çatışma/tarih/içerik eksikleri ve7 günlük yaklaşan inceleme görünür.10 satırlık sayfalama, etkilenen rotalar ve kaynak editörü UI’de kontrol edildi. Overview’dan açılan kaynak editöründeki boş rota seçenekleri düzeltildi. Hiçbir tarih/onay otomatik yenilenmez.

Belge yüklemesinin mevcut profil aynası silinmez; aynı byte/tür için başvuru kaydı öncelenerek seçenek listesinde bir kez gösterilir. Eksik belge upload’u doğrudan görünür; yeniden kullanım seçenekleri kapalı ayrıntıya alınarak satırlar kısaltıldı. Yönetici ayrıntısında conditional, conflict, expired, unreadable ve not-applicable ayrımı korunur.

## Test kanıtı

- Son tam staging build:218 frontend +7 admin +115 API =340 PASS;1 disposable PostgreSQL SKIP.
- Ayrı disposable PostgreSQL5437 normal-session lifecycle HTTP:11/11 PASS. Kanal seçilmemiş aşamaya bildirim miras kalmaması, profil ayna dedup, final kanıtı değişmiş test bildiriminin teslim edilmemesi, sahiplik, rıza, restart, eski belge, stage concurrency ve acente/personel iptalleri dahil.
-23 dil parity/SSR render, API/UI/shared typecheck ve production build PASS.
- Gerçek sağlayıcı sentetik dosya benchmark’ı8/8; normal staging öğrenci sağlayıcı çağrısı + cached replay PASS.
- Normal alt acente/personel upload/reuse, öğrenci rıza/gönderim, kritik final engeli, yönetici kaynak bakım/rapor UI ve beş sayfa PDF kabulü PASS.
- Disposable PostgreSQL test cluster’ı durduruldu. Eski output/PDF dosyaları korunur; git’e alınmadı.

Host kanıt dizini: `/tmp/staging-visa-process-completion-20261130`. Başlıca loglar: `build-conditional.log`, `deploy-conditional.log`, `provider-conditional.log`, `provider-v2-formats.log`, `agency-boundaries-conditional.log`, önceki `build-final.log`, `deploy-final.log`, `provider-smoke-pdf-final.log`, `provider-smoke-embedded-scans.log`, `provider-smoke-jpeg.log`, `agency-provider.log`, `agency-boundaries-final.log`, `source-live-probe.json`. Bunlar PII/credential dump’ı değildir. TEST kullanıcı şifreleri bu belgeye/repo’ya yazılmaz.

## Açık kalan içerik kapıları

Aktif katalog19 destinasyon gösterir: AU,CA,FR,DE,HU,IT,LV,LT,MY,MT,NL,PL,RU,SG,ES,TR,AE,GB,US. Mevcut Türkiye38 rota/140 kaynak ve tek onaylı güncel TEST kapsamı korundu.140 bakım işi içinde136 kaynak inceleme ister; kalan4 de inceleme ufkundadır. Diğer18 destinasyon veya bütün dünya vatandaşlık/ikamet kombinasyonları hazır değildir.

- [Nepido eğitim kaynağı](https://nepido-be.mfa.gov.tr/Mission/ShowAnnouncement/414572), [Londra yetkilendirme duyurusu](https://london-cg.mfa.gov.tr/Mission/ShowAnnouncement/384631) ve Ulanbator eski PDF’si indekslerde bulunmasına rağmen doğrudan erişim teyidi yapılamadı. Web aracı redirect-loop; uygulama ağı üzerinden sınırlı, anonim cookie/redirect kontrolü sonrası404 görüldü. Bugün canlı içeriği onaylandı diye işaretlenmedi.
- [Voya güncel HTML](https://voyavisa.com/student/) ile [bağlantılı Mart2026 PDF](https://voyavisa.com/wp-content/uploads/2026/03/Student-Internship.pdf) arasında dijital statü/fiziksel BRP ve rezervasyon süresi farkları var. Birini keyfî olarak üstün sayıp çelişki kaldırılmadı.
- Los Angeles2026 PDF’si için bulunan resmî URL de doğrudan incelemede redirect-loop verdi. İndeks özetiyle yeni onaylı yargı alanı üretilmedi.
- New Delhi dahil bağımsız onay/teyit bekleyen kapsamlar ve eksik destinasyonlar kaynak çalışması olarak açık kalır. Bu engeller öğrenci modeline web araması yaptırılarak veya genel bilgiyi resmî kurala dönüştürerek kapatılamaz.

Gerçek öğrenci işleme, canlı iletişim, pilot/production geçişi bu teslimin yetkisi kapsamında değildir ve yapılmadı. Bu belge teknik süreç teslimidir; bütün kaynak kapsamının tamamlandığı iddiası değildir.

## CI envanter düzeltmesi

İlk GitHub statik kapıları, migration yetki testinin0143’te biten eski beklenen listesi nedeniyle durdu. PR57 tabanında zaten bulunan0144–0151 SQL dosyaları ve journal bu görevde değişmemiştir (`git diff base..HEAD -- lib/db/drizzle` boş). Beklenen listeye bu sekiz mevcut kimlik açıkça eklendi; üretim prefix/hash/target/approval kontrolleri gevşetilmedi. `6a694259`: validator152/152, yerel migration authority31 PASS +1 Bash-unavailable SKIP. Veritabanına migration uygulanmadı. Son GitHub sonuçları PR58 Checks üzerinde ayrıca izlenir; staging kabul testleriyle aynı şey değildir.
## Son koşullu belge düzeltmesi ve yeniden kabul

Mevcut pasaport gibi bir belgenin kanıtı, ayrıca yüklenmemiş koşullu belgenin uygulanmadığını belirleyebilir. Sağlayıcıya tüm koşullu gerekliliklerin yalnız onaylı kaynak metni/sürümü gönderilir. Hedef gereklilik, kaynak kodu, birebir kaynak alıntısı, belge hash’i ve kanıt hash’i bağlanır; ham belge alıntısı tutulmaz. Kimlik tutarlılığı başarısızsa muafiyet unknown kalır. Birbirine zıt true/false kanıtları unknown olur ve finali engeller. Kanıt yokken öğrencinin beyanı belgeyi tamamlamaz. Değişen belge/kaynak/rıza önceki değerlendirmeyi geçersiz kılar; geçmiş v1 raporlar yeniden yazılmaz.

Gerçek sağlayıcı, bellekte üretilen yetişkin TEST pasaportu ve açık TEST-only koşullu kural ile ek dosya istemeden false bulgusu üretti. Bu test gerçek bir konsolosluk kuralı olarak kaydedilmedi. Saf akışta koşullu dosya olmadan dört95→overall95 tamamlanmış rapor, çelişki/yanlış kaynak/sürüm/hash redleri ve belge değişiminde invalidation test edildi. Son build340 PASS +1 DB SKIP; ayrı disposable PostgreSQL5437 oturum/lifecycle11/11 tekrar PASS ve cluster kapalıdır. Staging UI reload sonrası Overview/Students, conditional/conflict ayrımı, v2 raporun en üstte olması ve application6’daki12 rapor kontrol edildi. Normal acente sınır testi tekrar PASS; v12 PDF hash’i korundu. Sağlayıcı modu off/manifest0 ve tüm gerçek gönderim kapıları kapalıdır.

CI2da5c704: Institution Admissions ve Portal Automation kapıları başarılı; Convergence’ın iki disposable PostgreSQL işi başarılıdır. Linux kapısı, görev tabanından gelen public list Urduca SSR metninin React çevirisiyle uyumsuzluğunda durur (run46396775208/job141772686397). Vize dışı public metin değiştirilmedi, test gevşetilmedi ve PR merge-ready sayılmaz. Önceki list-scaling testleri mevcut export facet guard ve application-period revision sözleşmesine açık beklentilerle eşlendi (17/17 yerel PASS); migration yetki testinin envanter pini dışında migration dosyası veya DB şeması değişmedi.
