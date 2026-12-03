# Apply → Staging: güncel modül ve yetenek farkları

> Güncelleme — 3 Aralık 2026: Bu envanterdeki dört doğrulanmış fark staging release `staging-20261203T121109Z-ec011bb79549` ile kapatıldı. Kapsam, 49 test, UI kabulü ve veri koruma kanıtı: [yayın raporu](STAGING_FOUR_PARITY_FIXES_2026-12-03.md). Aşağıdaki bulgular değişiklik öncesi tarihsel envanterdir.

Tarih: 3 Aralık 2026. Tür: salt-okunur analiz. Gerçek veri taşıma, deploy, ayar değişikliği, portal submit veya mesaj gönderimi yapılmadı.

## 1. Sonuç

**Önceki “yeni Apply-only yetenek bulunmadı” sonucu yeni Apply sürümü için geçerli değil. Üç yeni davranış farkı ve ayrıca bir rol/ayar UX uyumsuzluğu doğrulandı. Tamamen kaybolmuş büyük bir Apply modülü bulunmadı.**

Apply, önceki raporun 2271a9ca sürümünden sonra dört commit ilerlemiş: currency düzeltmesi 4770dfda, Altınbaş preflight 4beef7d4, profil/belge ayrımı testi ba406495 ve belge durumu ayrımı 2b3d1b4f. Currency staging’de zaten karşılanmış; diğer üç davranışın tam karşılığı çalışan staging sürümünde yok.

## 2. Karşılaştırılan çalışan sürümler

| Ortam | Health release | Git kaynağı |
|---|---|---|
| Apply | 20261203T-2b3d1b4f | 2b3d1b4f54c2be6f80a281b2f8331cce965410bb |
| Staging | staging-20261203T093649Z-a1b80923dd84 | a1b80923dd843f22161dc28b683bbfd656982ebd |

Health başlangıç ve sonuç doğrulamasında HTTP 200, status=ok ve dbConnected=true verdi; release kimlikleri değişmedi. Branch’in daha yeni test/dokümantasyon commit’leri çalışan staging sürümü gibi sayılmadı. Bu, sunucudaki her dosyanın yeniden hash attest edildiği anlamına gelmez; health’in bildirdiği release ve ilgili Git snapshot’ları karşılaştırıldı.

## 3. Gerçek eksik / uyumsuz davranışlar

### N1 — Başvuru listesinde gerçek belge durumu ayrımı (P1)

**Apply:** `missing_docs` aşamasındaki kayıtta dört farklı bilgi gösteriyor: hâlâ yanıtlanmamış eksik belge, yüklenmiş/yanıtlanmış ve inceleme bekleyen belge, hiç belge bulunmaması, belge bulunduğu halde kontrol gerekmesi. API, açık talep, yanıtlanmış talep, öğrenci belge ve pending belge sayılarını döndürüyor; `stageReadiness.ts` sınıflandırıyor; ortak `StageBadgeWithDocs` gösteriyor. Staff Applications ve AgentApps aynı bileşeni kullanıyor.

**Staging:** ortak bileşen hâlâ stageLabel gösteriyor. API’da yeni dört sayaç ve bileşende sınıflandırıcı yok. Evrak yüklenmiş olsa da liste rozeti daha açıklayıcı duruma geçemiyor. Bu bulgu öğrenci dosyasının kaybolduğu veya stage’in mutlaka değişmesi gerektiği anlamına gelmez.

**Örnek:** Talep yanıtlanmış ve belge yüklenmiş → Apply “inceleme bekliyor”; staging aynı genel “Eksik Belgeler” etiketini kullanıyor.

**Uyarlama:** API projection + istemci tipi + ortak rozet + çeviriler birlikte taşınmalı. Belge varlığını onay/uygunluk saymamak; mümkünse başvuruya ait talepleri esas almak gerekir. Apply sınıflandırıcısı öğrenci genel belge sayısını da kullanıyor; başka başvuruya ait belgelerle hazır/onaylı sonucu üretilmemeli. Sınıflandırıcı mevcut pipeline aşamasını veya vize puanını değiştirmiyor.

Kanıt: [Apply rozet](https://github.com/findandstudy/Find-And-Study-OS/blob/2b3d1b4f54c2be6f80a281b2f8331cce965410bb/artifacts/edcons/src/components/StageBadgeWithDocs.tsx), [Apply sınıflandırıcı](https://github.com/findandstudy/Find-And-Study-OS/blob/2b3d1b4f54c2be6f80a281b2f8331cce965410bb/artifacts/edcons/src/lib/stageReadiness.ts), [Apply API](https://github.com/findandstudy/Find-And-Study-OS/blob/2b3d1b4f54c2be6f80a281b2f8331cce965410bb/artifacts/api-server/src/routes/applications.ts).

### N2 — Profil eksiği ile belge eksiğini ayırma (P1)

**Apply:** otomatik ve manuel portal kuyruğu, eksik/uyumsuz profil bilgisi nedeniyle bloklandığında mevcut aşamayı koruyor. `missing_docs` parking çağrısı yalnız missingDocuments gerçekten doluysa yapılıyor. İkinci kimlik doğrulaması hatasında da belge aşamasına park etmiyor.

**Staging:** bu iki preflight yolunda profil alanı veya kimlik uyumsuzluğu da parking çağrısı yapıyor. `mandatoryDocs.ts` gerçek UPDATE’i yalnız halen **inquiry** aşamasındaki, silinmemiş başvuruda gerçekleştiriyor. Dolayısıyla fark “her aşamadaki başvuruyu taşır” değildir; yanlış **inquiry → missing_docs** geçişidir.

**Örnek:** Bütün belgeler mevcut, yalnız bir profil cevabı eksik → Apply kuyruğu durdurur ve inquiry’yi korur; staging parking yolunu çağırır ve inquiry kaydını eksik belgeye çevirebilir.

**Uyarlama:** kuyruğu bloke etme korunurken profil/kimlik ve belge nedenleri ayrılmalı. Gerçek belge eksiğinde parking, mevcut ownership/verification/worker/lease ve audit sınırları korunmalı.

Kanıt: [Apply auto](https://github.com/findandstudy/Find-And-Study-OS/blob/2b3d1b4f54c2be6f80a281b2f8331cce965410bb/artifacts/api-server/src/lib/portalAutoTrigger.ts), [Apply manual](https://github.com/findandstudy/Find-And-Study-OS/blob/2b3d1b4f54c2be6f80a281b2f8331cce965410bb/artifacts/api-server/src/lib/portalManualEnqueue.ts), [Staging parking sınırı](https://github.com/findandstudy/Find-And-Study-OS/blob/a1b80923dd843f22161dc28b683bbfd656982ebd/artifacts/api-server/src/lib/mandatoryDocs.ts).

### N3 — Altınbaş için vize desteği cevabını erken zorunlu tutma (P1)

**Apply:** ortak Altınbaş preflight manifest’i visaSupport alanını zorunlu tutuyor. Öğrencinin cevabı bilinmiyorsa iş kuyruğa/browser’a ulaşmadan hazır değil sonucuna dönüyor; açık Yes veya No kabul ediliyor. CRM’de needsVisaSupport=null, payload’da undefined; true/false ise açık Yes/No olarak taşınıyor.

**Staging:** aynı alan payload’da ve son Altınbaş questionnaire guard’ında var, ancak ortak erken manifest’te zorunlu değil. Diğer bütün koşullar tamamlandığında eksik cevapla preflight ready=true dönebiliyor. Son form guard’ı yine durdurur; staging sessizce yanlış “No” gönderiyor diye bir bulgu yok. Eksik olan **erken engelleme**, tüm doğrulamanın yokluğu değil.

**Uyarlama:** mevcut ortak preflight’a alan eklenmeli; API enqueue ve runner aynı manifest’i kullanmaya devam etmeli. Cevap belge/nationality/adresten tahmin edilmemeli. Mevcut student alanı zaten bulunduğundan yeni gerçek veri taşıma veya tablo ekleme gerekmiyor.

Kanıt: [Apply manifest](https://github.com/findandstudy/Find-And-Study-OS/blob/2b3d1b4f54c2be6f80a281b2f8331cce965410bb/lib/portal-adapters/src/preflight.ts), [Staging payload](https://github.com/findandstudy/Find-And-Study-OS/blob/a1b80923dd843f22161dc28b683bbfd656982ebd/lib/portal-runner/src/profile.ts), [Staging geç form guard’ı](https://github.com/findandstudy/Find-And-Study-OS/blob/a1b80923dd843f22161dc28b683bbfd656982ebd/lib/portal-adapters/src/universities/altinbas/flow-fields.ts).

### N4 — Admin/manager için global Settings kaydetme uyumsuzluğu (P2)

**Apply:** ortak PATCH /settings, MANAGER_ROLES yani super_admin/admin/manager kabul ediyor. **Staging:** aynı endpoint yalnız super_admin kabul ediyor. Buna rağmen staging Settings sayfası admin/manager için organization formlarını ve kaydetme butonlarını gösteriyor; SaveButton yalnız saving sırasında disabled oluyor.

**Etkilenen örnekler:** Branding, Company, SEO, Email Branding, Documents/PDF ve Advanced ortak saveSection yolunu kullanıyor. Bu kullanıcılar formu düzenlenebilir görüp kayıt sırasında reddedilebilir. Kişisel profil ve dil uçları, ayrı pipeline/academic-year/quick-links API’leri aynı ortak PATCH’e eşitlenmemeli; “bütün ayarlar herkes için bozuk” denmiyor.

**Uyarlama:** API’nin mevcut güvenlik kapısını kaldırmak yerine rol/yetenek sözleşmesiyle UI aynı hale getirilmeli. Politika Super Admin-only kalacaksa diğer roller açıkça salt okunur görmeli; alan bazlı delege düzenleme istenecekse ayrıca güvenli scope/onay tasarlanmalı. Bu görevde admin hesabıyla yazma denemesi yapılmadı; bulgu UI→saveSection→API guard kod zincirinden doğrulandı.

Kanıt: [Staging Settings UI](https://github.com/findandstudy/Find-And-Study-OS/blob/a1b80923dd843f22161dc28b683bbfd656982ebd/artifacts/edcons/src/pages/staff/Settings.tsx), [Staging settings API](https://github.com/findandstudy/Find-And-Study-OS/blob/a1b80923dd843f22161dc28b683bbfd656982ebd/artifacts/api-server/src/routes/settings.ts).

## 4. Apply’da daha geniş olup otomatik geri taşınmaması gereken seçenekler

| ID | Apply’da bulunan seçenek | Staging farkı | Sınıflama |
|---|---|---|---|
| D1 | API içinden reset-stuck / inline portal işlemi | Worker-owned recovery, release/lease bağı, eski reset endpoint’i 409 | Bilinçli yürütme mimarisi; eski force-reset kopyalanmamalı |
| D2 | Geniş staff grubunun portal ayar/kurum/adapter yönetimi | 14 portal yönetim yolunda ADMIN_ROLES; staff/consultant/editor/accountant dışarıda, manager hâlâ içeride | Rol politikası; tüm staff’a credential/aktivasyon yetkisi açılmamalı |
| D3 | users.manage_roles permission’ıyla delege rol yazımı | POST/PATCH/DELETE roles yalnız Super Admin | Güvenlik/SoD politikası; doğrudan eski guard’a dönülmemeli |
| D4 | Manager ve staff grubunun global broadcast oluşturması | POST /broadcasts yalnız super_admin/admin ve human-authority kontrolü | Toplu iletişim yetkisi; normal birebir mesaj gönderme kaybı değil |
| D5 | SESSION_ABSOLUTE_TTL_MS ile 1 saat–7 gün ayarı | Sabit 24 saat; eski sessionCreatedAt için uyumluluk mevcut | Oturum politika seçeneği; otomatik uzun TTL kopyalanmamalı |
| D6 | Daha gevşek export/kanal yönetim kontrolleri | Export’ta ayrıca ilgili view permission; kanal değişikliklerinde humanAdmin doğrulaması | Yetki sağlamlaştırması; özellik eksiği diye gevşetilmemeli |

Ham AST middleware farkı 46; doğrudan rol/aktör guard imzası farkı 30. Bunlar 30 kayıp özellik veya 46 güvenlik açığı değildir. Parser/validator sırası, wrapper ve ayrı handler kontrolleri vardır. Yukarıdaki tablo somut değişen operatör seçeneklerini gruplar. ADMIN_ROLES bu codebase’de super_admin/admin/**manager** içerir.

## 5. Tüm modül kapsamı

Aşağıdaki 25 grup Apply’daki 71 route kaynak dosyasının tamamını kapsar. “Mevcut” ifadesi UI/API/servis karşılığının varlığını anlatır; bütün tenant, rol, program ve gerçek provider kombinasyonlarının yeniden canlı test edildiği anlamına gelmez.

| Modül grubu | Durum |
|---|---|
| Giriş, kullanıcı, roller, API token | Admin/manager rol yönetimi staging’de daha sınırlı; D3. Giriş/şifre/token modülü kaybı bulunmadı. |
| Personel, şube, otomatik atama | Apply yüzeyleri mevcut; kullanıcı ilişkisi taşıma işleri veri/config sınıfında. |
| Settings, entegrasyon, Quick Links | N4: admin/manager için ortak global ayar kaydetme UI–API uyumsuzluğu. SMTP ve test mesajı yeteneği mevcut. |
| Lead CRM, veri kalitesi, kişi akışı | CRUD, toplu import/işlem ve atama yüzeyleri mevcut; kaldırılmış Apply endpoint’i yok. |
| Öğrenci, profil, eğitim, Wishlist | Apply yeteneklerinin karşılığı mevcut. Staging’in ayrı profil/belge ekranları ve ortak AI onay akışı ek yetenek. |
| Başvurular, belge talepleri, gereksinimler | N1: belge durum rozetinin yeni özet verileri eksik. N2: portal preflight sonrası yanlış inquiry→missing_docs geçişi. |
| Katalog, kurum, destinasyon, seçenekler | Apply temel yüzeyleri mevcut; Exams/Grading/Weather ve ek tanımlar korunmalı. Ücret/içerik kayıtları bu analizde özellik sayılmadı. |
| Course Finder ve public başvuru | Currency dayanıklılığı staging’de de mevcut; eksik listesinde değil. Kart/detay/PDF/başvuru zincirinin karşılığı var. |
| Acente başvurusu, OTP, aktivasyon | Önceki email-proof expiry toparlama açığı kapalı; süre sonu ve form/belge state koruması mevcut. |
| Acente, sub-agent, ekip, agent embed | Apply girişleri ve API yüzeyleri mevcut. Gerçek acente/personel hesaplarının taşınması ayrı. |
| Sözleşme, şablon, marka, imza, PDF | Kalıcı teslimat intent’i, canary/prepare/stop ve legacy receipt okuyucusu mevcut. Sabit kayıt 47 kurtarma CLI’ları genel ürün eksiği değil. |
| Komisyon, tahsilat, hizmet bedeli, kurum/şirket kontratları | Apply’ın 36 finance registration’ı staging’de var; yeni Apply-only finans yeteneği bulunmadı. Gerçek tutar mutabakatı yapılmadı. |
| Task, takip, pipeline | Apply yetenekleri mevcut; staging bağımsız work pipelines ve deadline kontrolleriyle daha geniş. |
| Inbox, mesaj, kanal hesapları, webhooks | Temel yetenekler mevcut. Global broadcast ve non-human yönetim kısıtları D4/D6 kapsamında; normal birebir mesajlaşma eksiği değildir. |
| Kampanya ve mesaj kampanyası | Apply yüzeyleri mevcut; provider bağlantısı ve canlı gönderim kabulü ayrı. |
| Bildirim, tercihler, kurallar, e-posta kuyruğu | Apply yüzeyleri mevcut; staging ek deadline/rule/audit katmanları içeriyor. Gerçek inbox teslimatı kod varlığından çıkarılamaz. |
| AI bot, persona, extractor, varsayılanlar | Apply yüzeyleri mevcut; staging’in belge onayı, katalog sınırları ve yönetim doğrulamaları korunmalı. |
| Website, CMS, içerik, popuplar | Apply yüzeyleri mevcut; staging sayfa/SEO/çeviri/publication tarafında daha geniş. Eksik içerik satırı, eksik özellik değildir. |
| Dashboard, istatistik, aktivite | Apply stats/activity yüzeyleri mevcut; staging trend ve raporlama tasarımları ek. Sayı farkları veri farkı olabilir. |
| Audit ve kalite | Temel yüzeyler mevcut; bazı görünürlük paketleri genişletilmiş. Route guard farkları ayrıca sınıflandırıldı. |
| Portal otomasyonu, routing, adapter, fallback | N2/N3 yeni farklar. Inline/force-reset yerine worker-owned yürütme bilinçli D1 farkı. Staff yönetim yetkileri D2 kapsamında daralmış. |
| Belge, storage, Excel/PDF export | Apply yeteneklerinin karşılığı mevcut; PDF fotoğraf çıkarma var. Export’ta ek permission denetimleri D6. |
| Academy SSO | SSO API mevcut. Dış Academy uygulamasının kendi iç özellikleri bu repository incelemesinin dışında. |
| Health ve router bağlama | Apply girişleri mevcut; health, DB connected ve sürüm kimlikleri yeniden okundu. |
| Embeds ve web-to-lead | Apply temel yüzeyleri mevcut. Önceki 217 provider-name/hidden-pipeline düzenleme sorunu giderilmiş; pasif referanslar görünür. |

Staging’e özgü vize hazırlığı/değerlendirme, Exams/Grading Systems, Weather Data, gelişmiş Wishlist/PDF, bağımsız work pipelines, institution admissions ve public-web governance bu listede Apply’dan taşınması gereken kayıp modül olarak gösterilmedi.

## 6. Yenilenen yapısal envanter

| Ölçüm | Apply | Staging |
|---|---:|---:|
| Runtime kaynak dosyası | 1.110 | 1.847 |
| Frontend sayfa dosyası | 94 | 176 |
| Frontend Route bildirimi | 92 | 126 |
| Doğrudan API registration | 762 | 1.033 |
| ORM tablo tanımı | 130 | 255 |
| OpenAPI operationId | 131 | 182 |
| Kaynak journal migration girdisi | 66 | 154 |

- Eksik Apply sayfa yolu, normalize method/path, OpenAPI operation ve ORM tablo adı bulunmadı.
- Apply ORM tanımlarındaki 1.893 property anahtarı staging’de de bulundu. Bu, bütün tip/constraint/davranışların aynı olduğu kanıtı değildir.
- Apply journal’ındaki 66 SQL blob aynı. Hazırlanmış/journal dışı SQL ve gerçek DB ledger’ı bundan ayrı; bu analiz gerçek Apply DB ledger sayısını yeniden sorgulamadı.
- 1.110 Apply runtime dosyasından 475’i aynı blob, 626’sı aynı yolda değişmiş, 9’u aynı yolda yok. Sekizi eski özel sözleşme delivery/recovery modülleri; staging karşılıkları farklı yapıda mevcut. Yeni dokuzuncu dosya stageReadiness.ts, N1’deki gerçek farkın parçası.
- API adapter-spec prefix’inin beş yeniden adlandırılmış karşılığı normalize edildi. Dosya sayısı bir özellik yüzdesi olarak kullanılmadı.

## 7. Yöntem, sentetik doğrulama ve sınırlar

1. Çalışan release’ler yeniden okundu; exact Git snapshot’ları üzerinde tüm dosya/route/page/OpenAPI/ORM-property yüzeyi çıkarıldı.
2. Önceki derin incelemeye göre Apply’daki dört yeni commit’in 25 dosyalık farkı ve staging’in e1791f65→a1b80923 aralığındaki 7 dosyalık ayar/embed farkı ayrıca incelendi. Diğer modüller önceki kanıtlarıyla bağlanıp giriş/servis/rol karşılıkları yeniden kontrol edildi.
3. Yeni preflight ve rozet helper’ları iki commit’in gerçek kaynaklarından, browser/DB/provider açmadan çalıştırıldı. Altınbaş unknown/Yes/No sonuçları 6 gözlem, readiness çıktıları 4 gözlem verdi.
4. Gerçek auto/manual preflight blokları AST ile alındı, DB parking çağrısı stub edilerek 12 sentetik dal gözlemi yapıldı. Apply profil/kimlik engelinde parking çağırmıyor, staging çağırıyor; gerçek belge eksiğinde ikisi de çağırıyor. Bunlar canlı DB stage update veya kurum portalı testi değildir. Gerçek parking’in yalnız inquiry’de UPDATE yaptığı ayrıca izlendi.
5. Rol/global ayar uyumsuzluğu ve diğer operator seçenekleri middleware, shared role sabitleri, frontend erişim koşulu ve API çağrısıyla izlendi. Tüm rollerle yeni canlı oturum açılıp bütün düğmelere basıldığı iddia edilmez.
6. Önceki 164 yerel/izole CI komutunun geçmesi staging’in kendi sözleşmelerini doğrular; yeni Apply davranışlarına eşitlik kabulü yerine geçmez. N1–N3 için yeni parity kabulleri gerekir.

Bu görevde 626 ortak değişmiş dosyanın her satırı elle yeniden okunmuş veya her iş koşulu canlı çalıştırılmış değildir. Sonuç, tüm modül yüzeyleri üzerinde güncel codebase envanteri, önceki kanıta bağlı delta incelemesi ve belirlenen farklar için hedefli uçtan uca kod izidir; “başka hiçbir fark olamaz” garantisi değildir.

## 8. Özellik açığı sayılmayan kalanlar

- Kaynak kullanıcı karşılığı bulunmayan iki üniversite personel ataması; gerçek acenteye bağlı iki pasif embed; bozuk kaynak üniversite referansları ve kaynakta dosyası bulunmayan görseller: kimlik/config/veri uyumu işleridir.
- Ücret, burs, depozito, gerçek başvuru, belge, rapor ve finans satırları: kullanıcının kararına göre ayrı gerçek veri aktarımı kapsamıdır.
- Normal e-posta/otomasyon açılışı, catch-all inbox teslimatı, kurum sandbox kabulü ve gerçek provider credential/routing/cutover: runtime operasyonudur. Bu analizde yeni aktivasyon yapılmadı veya mevcut bütün flag’ler yeniden attest edilmedi.
- GitHub billing kilidi CI altyapısıdır; yerel 164 komutluk doğrulama ayrı kanıttır. GitHub CI yeşil diye sunulmaz.
- Önceki G01/G02/G04 doğrudan açıkları kapalı; G03 legacy uyumu kodda mevcut ve gerçek veri adoption’ı ayrı; G05 sabit eski kayıt aracı, G06/D1 mimari, G07/D5 oturum politikasıdır.

## 9. Önerilen sıradaki uygulama

1. N3: Altınbaş visaSupport erken manifest ve unknown/Yes/No API/runner parity testleri.
2. N2: profil/kimlik ve belge engellerini ayırma; inquiry aşaması, gerçek belge eksiği, custom stage, manuel ve otomatik yolların testleri.
3. N1: uygulamaya ait belge özet verisi, ortak rozet ve bütün gerekli diller; farklı başvuruya ait belge veya yalnız pending yükleme otomatik onay/advance üretmemeli.
4. N4: onaylı rol politikasını bozmadan organization Settings için UI–API write/read-only sözleşmesi ve admin/manager/Super Admin kabulü.

Bu dört madde için yeni gerçek veri taşıma gerekli görünmüyor. D1–D6 güvenlik/mimari tercihleri otomatik revert/cherry-pick konusu yapılmamalı. Bu rapor bir uygulama/deploy değildir.

## Ek A — Apply route dosyalarının tamamı

Aşağıdaki sayılar doğrudan GET/POST/PUT/PATCH/DELETE kayıtlarıdır; tekil dış URL veya eşit davranış sayısı değildir.

| Kaynak dosya | Apply | Staging |
|---|---:|---:|
| academySso.ts | 1 | 1 |
| activity.ts | 11 | 11 |
| activityV1.ts | 2 | 2 |
| agentApplications.ts | 19 | 19 |
| agentEmbed.ts | 2 | 2 |
| agentOnboarding.ts | 14 | 14 |
| agents.ts | 38 | 38 |
| ai-defaults.ts | 4 | 4 |
| ai-extract.ts | 4 | 4 |
| ai-extractors.ts | 7 | 7 |
| ai-personas.ts | 12 | 13 |
| aiBots.ts | 10 | 10 |
| apiTokens.ts | 5 | 5 |
| applicationStageDocuments.ts | 11 | 11 |
| applications.ts | 13 | 13 |
| audit.ts | 3 | 3 |
| auth.ts | 10 | 10 |
| branches.ts | 6 | 6 |
| campaigns.ts | 7 | 7 |
| catalog.ts | 21 | 36 |
| channelAccounts.ts | 7 | 7 |
| cms.ts | 8 | 8 |
| companyContracts.ts | 7 | 7 |
| content.ts | 9 | 9 |
| contractBrands.ts | 4 | 4 |
| contractTemplates.ts | 9 | 12 |
| contracts.ts | 12 | 13 |
| course-finder.ts | 10 | 10 |
| dataQuality.ts | 4 | 5 |
| degreeDocumentRequirements.ts | 3 | 3 |
| destinations.ts | 2 | 3 |
| documents.ts | 14 | 14 |
| education-records.ts | 2 | 2 |
| effectiveDocRequirements.ts | 2 | 2 |
| embed.ts | 29 | 30 |
| export.ts | 3 | 3 |
| finance.ts | 36 | 36 |
| followUps.ts | 3 | 3 |
| health.ts | 4 | 4 |
| inbox.ts | 55 | 57 |
| index.ts | 0 | 0 |
| integrations.ts | 6 | 6 |
| leadAssignmentRules.ts | 4 | 4 |
| leads.ts | 24 | 24 |
| messageCampaigns.ts | 4 | 4 |
| messages.ts | 24 | 24 |
| notifications.ts | 11 | 14 |
| personFeed.ts | 6 | 6 |
| pipeline.ts | 3 | 5 |
| popups.ts | 7 | 7 |
| portalAutomation.ts | 39 | 44 |
| portalMgmt.ts | 22 | 25 |
| portalProgramFallbacks.ts | 4 | 4 |
| portalUniversityExclusions.ts | 5 | 5 |
| programDocumentRequirements.ts | 3 | 3 |
| public-apply.ts | 3 | 3 |
| publicSigning.ts | 8 | 8 |
| quality.ts | 8 | 8 |
| quickLinks.ts | 5 | 5 |
| roles.ts | 6 | 6 |
| settings.ts | 8 | 8 |
| staffCards.ts | 23 | 23 |
| stats.ts | 3 | 3 |
| storage.ts | 5 | 7 |
| students.ts | 26 | 27 |
| tasks.ts | 9 | 9 |
| universities.ts | 18 | 27 |
| universityContracts.ts | 6 | 6 |
| users.ts | 10 | 10 |
| webhooks.ts | 7 | 7 |
| website.ts | 32 | 53 |

## Ek B — Yeniden üretilebilir kanıtlar

- `output/compare-apply-staging-codebase-20261203.cjs`
- `output/APPLY_STAGING_CODE_INVENTORY_2026-12-03.json`
- `output/APPLY_STAGING_CODE_INVENTORY_SUMMARY_2026-12-03.json`
- `output/compare-apply-staging-behaviors-20261203.cjs`
- `output/APPLY_STAGING_BEHAVIOR_DIFF_2026-12-03.json`
- `output/APPLY_STAGING_SCHEMA_PROPERTIES_2026-12-03.json`
- `output/APPLY_STAGING_ROUTE_GUARD_DIFF_2026-12-03.json`
- `output/APPLY_STAGING_ROLE_POLICY_DIFF_2026-12-03.json`
- `output/APPLY_STAGING_MODULE_COVERAGE_2026-12-03.json`
- `output/APPLY_STAGING_RUNTIME_FILE_DELTA_2026-12-03.json`
- `output/APPLY_STAGING_ANALYSIS_HEALTH_2026-12-03.json`

Önceki raporların geçerliliği tarih/sürümle sınırlıdır; güncel kalan farklar için bu rapor esas alınır.
