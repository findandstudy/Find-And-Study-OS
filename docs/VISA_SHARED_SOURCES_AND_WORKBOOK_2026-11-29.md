# Vize Hazırlığı — Ortak kaynaklar ve Excel kapasitesi

29 Kasım 2026 · Yalnız staging · Taslak PR #49

## Model

Bir kaynak içeriği tek kayıtta tutulur. Mevcut ana routeCode korunur; admin, aramalı ek rota listesinden diğer kapsamları açıkça seçer. Belge ve süreç maddeleri bu ortak sourceCode'u kullanabilir. Vatandaşlık, ikamet, başvuru ülkesi, hedef ülke, vize türü ve konsolosluk bölgesi rotada kalır. Kaynak paylaşımı başka bir ülkeye veya vatandaşlığa otomatik kapsam yaratmaz.

Kaynak yayımlanırken her bağlı rotanın kapsamı routeScopes içine dondurulur. Eski kaynak sürümlerinin tek scope alanı aynen okunur. Sonradan kapsamın değiştirilmesi, kaynak değişimi, kaynak sürüm pininin farklılaşması, sürenin dolması veya Conflict engeli değerlendirmeyi durdurur. Bağımsız onay koşulu değişmedi; taslak düzenlemesi eski yayımlanmış sürümü ezmez.

## Excel sözleşmesi

- En fazla 20.000 veri satırı, 8 MiB dosya, 48 MiB genişletilmiş ZIP verisi. Dosya adı/path, formül, ZIP tutarlılığı ve sıkıştırma denetimleri korunur.
- Rota ve kaynak için en fazla 2.000 kayıt. Katalog genelindeki satır bütçesi tüm rotaları, kaynakları, belgeleri, adımları, destinasyonları ve ek kaynak bağlarını birlikte sayar. İçe aktarma ve dışa aktarma aynı bütçeyi kullanır. Katalogdaki mevcut 4 MiB JSON/veritabanı sınırı korunmuştur; sınırsız kapasite iddiası yoktur.
- Önizleme 100 satır/sayfa; gerçek Excel sayfa adı ve satır numarası korunur. Tüm satırlar doğrulanmadan Save draft açılamaz.
- Yeni exportta altı sayfa bulunur: Destinasyonlar, Rotalar, Kaynaklar, Kaynak Bağlantıları, Belgeler, Süreç Adımları.
- Kaynak Bağlantıları: SourceCode ve RouteCode. Aynı kaynak için farklı rotalar ayrı satırlardır. Ana rota Kaynaklar.RouteCode alanında kalır. Bu düzen Excel'in 32.767 karakterlik hücre sınırına takılmayı önler.
- Önceki sekiz/on sütunlu Kaynaklar dosyaları okunur; eski dosyanın içermediği yetki, PDF ve ek bağlantılar korunur. Ara biçimde kullanılan AdditionalRouteCodes sütunundaki virgülle ayrılmış kodlar da okunur; yeni export bu sütunu boş bırakır ve ek bağları ayrı sayfaya yazar. Yeni tam dosyada boş ek bağlar bağlantı bulunmadığını ifade eder.
- Aynı bağlantı satırının yinelenmesi çakışmadır. Bilinmeyen kaynak/rota kabul edilmez. Aktarım yalnız taslak oluşturur; onay/publish yapmaz.
- Export dosyası indirilmeden aynı sıkıştırılmış dosya güvenlik zarfıyla doğrulanır; kesilmiş veya tekrar alınamayan dosya üretilmez.

## Mevcut verinin korunması ve örnek uygulama

Moğolistan'da ikamet edip başvuran MN, PK, IN, BD, NP, BT, CN ve KZ vatandaşlığı kapsamlarının aynı resmî PDF metnine sahip olduğu alan alan karşılaştırıldı. TEST-TR-MN-MN-ULA-LIST kaynağına yedi ek rota bağlandı. Bu rotalardaki maddeler ortak sourceCode kullanır. Diğer yedi eski kaynak kaydı silinmedi; hiçbir kaynak içeriği/koşulu/bağlı PDF kaybedilmedi. Conflict=true ve bağımsız onay engelleri korundu.

Seed dahil 37 rota, 139 kaynak, 610 belge, 203 adım ve iki PDF bağlantısı korunur. Yalnız yedi rotanın kaynak referansı değişti; diğer içerikler birebir eşleşti. Mantıksal kayıt sayısı aynı; normalize Excel'e yedi açık bağlantı satırı eklendiği için export 990'dan 997 satıra çıkar.

## Kanıt

- 14 katalog/Excel testi: legacy uyumluluğu, draft/onay, kapsam ve sürüm pinleri, idempotency, 2.404 satırlık roundtrip, sınır reddi, 1.200 rota bağlantısının hücre sınırını aşmadan export edilmesi, duplicate bağ çakışması.
- 18 iş akışı/PDF testi: kaynak, consent, synthetic izolasyonu, değişmez rapor, dış ağsız render.
- 23 dilde yeni alanlar ve key/placeholder parity.
- Staging UI: eski 990 satırın tamamı Unchanged; 1.191 satırlık sentetik dosya geçerli önizleme aldı ve kaydedilmedi. Ortak kaynak aktarımı 141 Update / sıfır hata; tekrar 141 Unchanged. Sekiz rota editörü ve yedi seçili ek kapsam kontrol edildi. İlk sürümün full export/reimport'u 990 Unchanged.
- Son normalize Excel yayını: staging-20261129T180429Z-ef05b7da5273 / source ef05b7da527374384d4fdee55b2ce8794cecd362. Build ve deploy exit0; public health ok/dbConnected=true. Kaynak clean; DB kimliği/start zamanı, non-root/read-only ve gönderim kapıları korunur.
- Son UI export/reimport: **997/997 Unchanged**, yedi Kaynak Bağlantıları satırı, sıfır hata/çakışma. Kanonik alan karşılaştırması da PASS. Son exact-candidate build frontend 206 + visa admin 4 + blog/visa/workflow/PDF 51 = **261 PASS**; TypeScript/build/i18n kontrolleri başarılı.

Production, migration/backfill, gerçek öğrenci, gerçek mesaj, AI sağlayıcısı veya bağımsız rota/kaynak yayını yoktur. Öğrenci Course Finder ve önceki diğer değişiklikler korunur.
