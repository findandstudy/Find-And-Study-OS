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
- Üniversite/program ücretleri ve tüm katalog içerik verilerinin üzerine yazılması ayar eşitliğiyle karıştırılmaz. Kullanıcı yanıtına göre ücret ve içerik verileri sonraki aşamaya bırakıldı.

## Doğrulama

- Embed regresyonları: 25/25 PASS.
- API ve frontend TypeScript kontrolleri: PASS.
- API üretim derlemesi ve frontend tam build/regresyon zinciri: PASS.
- Legacy role-gate envanteri: 91 route dosyası, 1.033 kayıt; yetki sayıları değişmedi, errors=[]; yalnız değişen dosyanın hash’i güncellendi.
- Tenant writer envanteri: 249 dosya, 3.119 yüzey, sınıflandırılmamış yok; dış pilot allowlist 0 olarak kaldı.
- Onarım öncesi staging özel yedeği alındı ve pg_restore listesi doğrulandı. Öğrenci, başvuru, belge ve komisyon satırlarının içerik fingerprint’leri onarım sonrası aynı kaldı.
- Linux güvenlik doğrulayıcısı Windows’ta beklendiği gibi LINUX_RUNTIME_REQUIRED verdi; Linux staging izole build ortamındaki 61 test daha sonra PASS oldu.

## Yayın ve son UI kabulü

- Kaynak commit: `a1b80923dd843f22161dc28b683bbfd656982ebd`.
- Staging release: `staging-20261203T093649Z-a1b80923dd84`; HTTP 200, dbConnected=true, container healthy.
- Linux izole build: exact pnpm 10.33.2, network none, ayrıcalıksız 10042:10042, staging credential/DB mount olmadan PASS.
- Linux güvenlik kapısı: 61/61 PASS. Embed testleri 25/25 PASS. Frontend build zincirindeki testler 241/241 PASS; API/frontend typecheck ve üretim build PASS.
- Sadece staging app container değişti; Apply ve diğer container kimlikleri aynı kaldı. Ortam dosyalarında yalnız release/image kimliği değişti; gönderim ve entegrasyon güvenlik kapıları korundu. Migration yapılmadı; ledger 154.
- UI: SEO Keywords test değeri kaydedildi, reload sonrası görüldü, eski boş değer geri alındı. Settings’in Email Branding URL’si ve reload sonrası seçili bölümü doğrulandı.
- Test sonrası settings satırının önceki snapshot ile farkı yalnız updated_at ve amaçlanan iki onarımdır: WhatsApp iletişim numarası ile auto-convert başlangıç aşaması. Başka ayar yan etkisi yok.
- UI: botu olmayan ve pasif bot/pipeline bağlı iki ayrı içe alınmış embed başarıyla kaydedildi. Provider seçimi Claude olarak görünüyor. API anahtarı, bot, extractor, pipeline ve pasif durumun aynı kaldığı DB’den doğrulandı.
- UI: pasif botlar görünür, Inactive etiketi mevcut. Exams 9, Grading Systems 3, Weather Data Key saved ve katalog düzeni tekrar kontrol edildi.
- Üniversite yapılandırmasında 39 boş kurum türü kanonik public/private olarak tamamlandı; iki mevcut personel eşlemesi doğru hedef kimlikleriyle birleştirildi, bir boş online payment URL tamamlandı, iki aktiflik ve bir durum değeri kaynakla eşitlendi. Mevcut staging ek atamaları silinmedi.
- Kaynak kullanıcı karşılığı bulunmayan iki üniversite personel ataması tutuldu; rastgele kullanıcı atanmadı ve yeni rol/yetki verilmedi. Bunlar kimlik/veri eşlemesi sırasında çözülecek açık referanslardır.
- Şirketin eksik WhatsApp iletişim alanı dolduruldu; mesajlaşma provider’ı veya otomatik gönderim açılmadı.
- Önceden mevcut 350 dosya hash’i aynı. Eski aktarımdan sonra iki ek runtime dosyası oluştuğu için önceki “tam 20 yeni dosya” kontrolü mevcut toplamda geçerli değildir; eski dosya bütünlüğü, credential ve personel kontrolleri bağımsız olarak tekrar geçti. Hiçbir ek dosya silinmedi.
- Vize workflow belgesi fresh işlem öncesi PostgreSQL dump’ından bellekte okunarak güncel belgeyle birebir karşılaştırıldı: aynı, mevcut 16 rapor korunmuş. Bu sayı önceki günün 14 raporlu eski kabul kaydından farklıdır; bu çalışmanın başlangıç yedeği esas alındı.
- Öğrenci/başvuru/belge/komisyon fingerprint’leri işlem öncesiyle aynı. SMTP/OpenAI/OpenWeather kayıtları önceki güvenilir snapshot ile aynı; taşınan sekiz şifreli payload RAM’de doğrulandı, secret çıktısı üretilmedi.

Kapsam kullanıcının yanıtıyla kesinleştirildi: **yalnız ayar/yapılandırma; ücret, burs, depozito tutarı ve içerik verileri sonra**. Bu alanlar değiştirilmedi. Kaynakta eksik görsel dosyaları, gerçek acente/kullanıcı bağı ve kırık üniversite referansları sessizce uydurularak tamamlanmaz; ilgili bekletmeler korunur.


## GitHub review / CI durumu

Taslak PR: https://github.com/findandstudy/Find-And-Study-OS/pull/94. Merge yapılmadı.

`356fc2356111e707666ab1e65e15ba79e1196b2b` exact-head üzerinde Actions run `47079539840` dört job için failure kaydetti; GitHub UI Annotations açıkça “The job was not started because your account is locked due to a billing issue.” diyor. Job’lar çalışmaya başlamadı; bu sonuç test başarısızlığı diye sunulmaz ve CI yeşil kabul edilmez. Diğer üç PR workflow’u da aynı anda başlamadan failure döndü. Yerel Windows ve izole Linux build/test kanıtları yukarıda ayrıca raporlandı; GitHub faturama kilidi kalkmadan uzaktaki CI tamamlanamaz.
