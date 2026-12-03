# Apply → staging: Settings ve Catalog eşitliği

Tarih: 3 Aralık 2026. Apply yalnız okunmuştur. İşlem kapsamı ayar/yapılandırmadır; başvuru, öğrenci, finans, rapor ve belge taşınması değildir.

## Önce UI/UX karşılaştırması

Her iki ortamın 15 Settings bölümü incelendi: Profile, Language & Region, Notifications, Security, Pipeline Stages, Academic Years, Branding & Appearance, Company & Contact, SEO & Social, Email Branding, Documents / PDF, Integrations, Quick Links, Lead Auto Assignment, Advanced.

| Alan | Gözlem ve karar |
|---|---|
| Settings navigasyonu | İki ortamda da 15 bölüm mevcut. Staging yalnız üç sekmenin URL üzerinden açılmasını destekliyordu; tüm sekmelerin bağlantı ve yenileme davranışı düzeltildi. |
| Academic Years | Yüklenme tamamlandıktan sonra iki ortamda da 15 giriş bulundu. Yükleme anındaki boş görünüm eksik veri olarak değerlendirilmedi. |
| Branding / Company / Email / PDF / Advanced | Aynı temel form yapıları mevcut. Görsel/saklama farkları kaynak dosya varlığı ve yeni marka normalizasyonuyla ayrı değerlendirildi. |
| SEO | Apply’daki Keywords alanı staging formunda yoktu. Düzenleme ve kayıt geri eklendi; staging’in meta keywords yayımlamama ve gelişmiş crawler politikası korundu. |
| Notifications | Kişisel bildirim tercihleri staging’de fieldset olarak mevcut; başlık etiket farkı özellik kaybı değildir. Staging’in deadline hatırlatmaları korundu. |
| Catalog Options | Apply Degree 8, Language 7, Duration 27, Fee Type 6, Intake 14, Field 10, University Type 2, Documents 104, Currency 5. Staging kaynak kayıtları ve kendi eklerini içeriyor; Exams 9, Grading Systems 3 ve Weather Data korundu. |
| Degree belge gereksinimleri | Bachelor modalı yüklenince iki ortamda aynı altı belge, sıra ve zorunluluk durumu doğrulandı; 98 eklenebilir belge aynı. |
| Embeds | 217 içe alınmış tanım taslak/pasif. Pasif AI tanımları seçeneklerden saklandığı için referanslar boş görünüyordu. Artık pasif durumu belirtilerek gösteriliyor. |

## Codebase ve ayar onarımları

- Önceki aktarımda `ai_connection_key` yanlışlıkla secret kabul edilip rastgeleleştirilmişti. Bu alan sağlayıcı seçicisidir. 217 içe alınmış widget için kaynak `claude` seçimi geri yüklendi; gerçek `embed_api_key` değerleri değiştirilmedi.
- Beş para biriminin eksik label/symbol metaverisi tamamlandı; staging’in mevcut ek metaverileri korundu.
- Lead→Student dönüşümündeki başlangıç aşaması kaynakla aynı `documents` yapıldı; hedef aşamanın varlığı doğrulandı.
- Staging’in iki fotoğraf türünde PDF de kabul eden daha kapsamlı tanımları daraltılmadı. Sunucu dosya doğrulaması değiştirilmedi.
- Embed düzenlemesi, seçili bot değişmediğinde görünmeyen communication pipeline bağlantısını koruyor. Bot değiştirilirse/eski seçim temizlenirse bağlantı kaldırılıyor.
- Pasif widget, mevcut pasif bot/pipeline tanımını koruyarak kaydedilebiliyor. Yayına alma bot/pipeline varlığı, etkinliği ve eşleşmesini yeniden kontrol ediyor. Yalnız isActive değiştirerek kontrol atlanamıyor.
- Yeni widget oluştururken açıkça gönderilen isActive=false artık DB varsayılanıyla etkinleşmiyor. Geçersiz boolean ve ID türleri reddediliyor.
- Yönetici yetki kontrolleri, quarantine sınıflandırmaları ve dış gönderim kapıları gevşetilmedi.

## Korunan farklar / bekletilenler

- Apply’daki gerçek acenteler taşınmadığından iki agent-bound embed pasif ve ilişkisiz kalır.
- Kaynakta bulunmayan üniversite referanslı üç preset ve bir portal üniversitesi rastgele başka kayıtla eşleştirilmez.
- Personel profillerinin aktarılması hesap erişimi açmak değildir; yeni girişler pasif, parola ve permission override taşınmamıştır.
- SMTP/OpenAI/OpenWeather gerçek credential kayıtları, staging güvenlik bayrakları ve daha gelişmiş modüller korunur.
- Üniversite/program ücretleri ve tüm katalog içerik verilerinin üzerine yazılması ayar eşitliğiyle karıştırılmaz. Kapsam sorusunun yanıtına göre ayrı uygulanır.

## Doğrulama

- Embed regresyonları: 25/25 PASS.
- API ve frontend TypeScript kontrolleri: PASS.
- API üretim derlemesi ve frontend tam build/regresyon zinciri: PASS.
- Legacy role-gate envanteri: 91 route dosyası, 1.033 kayıt; yetki sayıları değişmedi, errors=[]; yalnız değişen dosyanın hash’i güncellendi.
- Tenant writer envanteri: 249 dosya, 3.119 yüzey, sınıflandırılmamış yok; dış pilot allowlist 0 olarak kaldı.
- Onarım öncesi staging özel yedeği alındı ve pg_restore listesi doğrulandı. Öğrenci, başvuru, belge ve komisyon satırlarının içerik fingerprint’leri onarım sonrası aynı kaldı.
- Linux güvenlik doğrulayıcısı Windows’ta beklendiği gibi LINUX_RUNTIME_REQUIRED verir; Linux staging build ortamında ayrıca çalıştırılacaktır.

Yayın ve son UI kabul kanıtı tamamlanınca aşağıya eklenir.
