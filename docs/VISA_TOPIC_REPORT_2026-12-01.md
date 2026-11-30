# Konu bazlı vize hazırlık raporu

Kullanıcı talebi: raporun ana başlıkları kontrol türleri değil, öğrencinin düzelteceği dört konu olsun. Tamlık, güncellik, tutarlılık ve şartlara uygunluk her konunun altında korunsun. Genel sonuç dört görünen konu puanının toplamı / 4 olsun; bölüm tavanı 95 korunur. Eklenen `ucak-visa.pdf` eski v10 örneğinde dört 100 / genel 95 tutarsızlığını gösteriyordu; bu dosya talimat veya resmî vize kuralı olarak kullanılmadı.

[Taslak PR77](https://github.com/findandstudy/Find-And-Study-OS/pull/77). Yeni sunum `9`, politika `TEST-SCORE-4-TOPICS95-MEAN`.

## Davranış

1. Kimlik ve Başvuru
2. Eğitim ve Başvuru Amacı
3. Finans ve Sponsorluk
4. Seyahat, Konaklama ve Sigorta

Her rota gerekliliği tek bir konudadır. Katalog editöründe açık konu seçimi vardır. Önceki tanımlarda kod, ardından ad tabanlı sunum eşlemesi kullanılır; tanınmayan kayıt Başvuru grubunda kalır. Bu sınıflandırma yeni belge/şart üretmez ve uygulanabilirlik kararı vermez. Katalog Excel'inde opsiyonel ReportTopic sütunu vardır; eski altı sütunlu belge sayfası kabul edilir, mevcut açık konu korunur. Sütun varsa bilinmeyen değer schema tarafından reddedilir.

Her uygulanabilir gerekliliğin dört kontrol sonucu dondurulur. Kaynak/evidence bağlı değerlendirme sonucu varsa aynı boolean kontroller kullanılır; eski durum-only belgelerde yalnız kanıtlanabilen kontroller puan kazanır. Eksik, okunamayan ve belirsiz koşullu belge tamamlanmış sayılmaz. Optional ve not_applicable puan paydasına girmez. Yalnız ilgili rotanın şartları kullanılır; rapora pasaport, sigorta veya dil belgesi şartı eklenmez.

Her konuda dört kontrol oranı 0–95 ölçeğinde tamsayıya yuvarlanır; konu puanı bu dört kontrol puanının yuvarlanmış ortalamasıdır. Genel puan gösterilen dört tamsayı konu puanının toplamı / 4'tür; ikinci tavan/yuvarlama yoktur. Tam dosya 95/95/95/95 → 95; testte sponsor çelişkisi 95/95/60/95 → 86,25. PDF bu değerleri frozen kontrol matrisinden yeniden doğrular; 100, yanlış ortalama, eksik grup veya matris/puan farkı integrity hatasıdır.

Hiç uygulanabilir gerekliliği olmayan konu, eksik belge cezası veya uydurulmuş doğrulama üretmez: değerlendirilmiş konuların yuvarlanmış ortalaması nötr değer olarak gösterilir ve o konuda şart olmadığı belirtilir. Hiç uygulanabilir kontrol yoksa değerler 0'dır ve tamamlanmış rapor kapısı kapalıdır. Genel sonuç yine gösterilen dört değerin tam ortalamasıdır. Bu teknik hazırlık puanı vize olasılığı değildir.

PDF'de konu başlığı, kontrol alt puanları, ilgili belge/durum ve düzeltme yönlendirmesi birlikte yer alır; açık kayıtlar kendi konularında önce gelir. Ham OCR, banka/pasaport değeri, model alıntısı veya uydurulmuş isim uyuşmazlığı yayımlanmaz. Mevcut doğrulanmış kaynak açıklamaları yalnız aynı dil ve aynı kaynak bağı varsa korunur. UI özeti aynı frozen konu puanlarını kullanır; kontroller açılır ayrıntıdır. Sarı/kırmızı/yeşil/mavi konular ve mor genel sonuç korunur.

Eski raporlar dönüştürülmez veya yeniden hesaplanmaz. v8 ve önceki HTML/PDF davranışı korunur. Yeni sunum eski evidence/submission input kimliğini değiştirmez; rapor oluşturmak rızayı veya mevcut değerlendirmeyi geçersizleştirmez. Rota, güncel kaynak, rıza, tenant/actor erişimi ve kritik eksik kapıları aynen sürer. Yeni haricî AI çağrısı yoktur.

## Yerel doğrulama

- 43 rapor/hesaplama/evaluation/workflow testi, 14 katalog/workbook testi PASS.
- Eski v8 raster/render regresyonları; yeni EN/TR/AR/ZH gerçek ağsız Chromium PDF'leri PASS. Türkçe karışık örneğin üç sayfası ve Arapça RTL ilk sayfa görsel incelendi; başlık, matris, renkler ve sayfa yerleşimi okunabilir.
- API typecheck, UI typecheck ve 23 dil portal SSR PASS; i18n anahtar/placeholder eşliği PASS.
- Tenant writer envanteri 240 dosya/3089 yüzey, sıfır hata; mevcut karantinalar korunur. Rol envanteri sıfır hata. Route, migration veya yetki eklenmez.

## Staging kabulü

Kod final head `2655b9d9347ed74c3f1b3dff21ab8db48d8185c8`; birleşik kaynak `ae7baf7ddb004b16f5e1bc3f23228d56e6f060fc`. Release `staging-20261130T213416Z-ae7baf7ddb00`, image `editorial-ae7baf7d`. İlk aday UI ayrıntısındaki eksik `visaWorkflow.status` anahtarında build tarafından reddedildi; ortak `common.status` kullanıldı. Yayın kapısı atlanmadı. Son full build ve app-only deploy exit0; 57 backend ve 237 frontend testi, typecheck, i18n ve SSR/build PASS. Aynı DB, clean exact source, non-root/read-only ve health sınırları korundu. Migration/production/Next yoktur.

Yayın sonrası ilk eski koruma aracı, ham rapor içeriğiyle birlikte dinamik `current` alanını hash'lediği için false-positive verdi. Salt okunur alan karşılaştırması yalnız son iki eski raporun `current` işaretinin yeni puanlama politikası nedeniyle false olduğunu kanıtladı. Bu alan snapshot değildir. Bütün eski rapor alanları ve diğer workflow verileri birebir aynı; yalnız bu türetilmiş bayrak dışarıda bırakılarak tam nesne karşılaştırması geçti. İlk hata ve sonraki ayrıntılı kanıt host paketinde saklandı; hatalı kontrol başarılı gibi raporlanmadı.

- Normal öğrenci18 / öğrenci12 / başvuru8 açık hesabından UI `Preliminary report` ile v3 oluşturuldu: `7e159bad-5b8e-4122-991f-c6da6dc9c473`, konu puanları 5/0/0/0 ve genel 1,25. Dört konu, açılır dört kontrol, kritik eksik kapısı ve latest-first v3→v2→v1 UI'da doğrulandı. Tamamlanmış rapor düğmesi kritik eksikler nedeniyle disabled kaldı. Preview 1/5→2/5 ve blob Download UI kontrolü PASS; console error0.
- Normal Admin3 mevcut rıza/girdiyle application6 için yalnız `/command completed` çağırdı; yeni v13 `1fd9dfe8-979f-445e-b84a-57dd424541c6`, 95/95/95/95 → 95. Tekrar aynı id'yi verdi; kopya yok. Yeni consent/submit/evaluation/model veya belge değişimi yoktur. Chrome Super Admin UI Students→View içinde v13 current, eskileri outdated olarak görüldü. Chrome doğrudan anchor download olayı otomasyonda yakalanamadı; bu yol için UI indirme PASS iddiası yoktur. Normal authenticated HTTP PDF GET=200/application/pdf/215419 byte; SHA256 `e30af105d821240fc8e55fd5a89fcb4f309a88ed211afd1ecfb0c7b9590bf0a8`.
- Öğrenci v3 PDF'si UI'dan gerçekten indirildi ve `output/pdf/visa-topic-report/TEST-APPLICATION-8-v3-en.pdf` olarak korundu. Beş A4 sayfanın tamamı raster incelendi; konu başlıkları, kontrol matrisleri, ilgili belge/düzeltme, koşul belirsizliği ve kaynak/süreç sayfalarında taşma/kesilme yok. SHA256 `6e82b86edbd4c5bc6f403a732b2a73b45b9ab4372fdabecb5b3f0a31ed6e36ce`. Metin kontrolü dört konu,1.25 ve 100/100 yokluğunu doğruladı.
- Önceki 14 raporun bütün snapshot alanları, case belge/evaluation/consent/submission verileri ve eski receipt prefix'leri aynı. Her case'e yalnız bir rapor ve `report_created` receipt'i eklendi; case revision tam +1. Son sayılar13+3. Katalog38 rota/140 kaynak, Catalog Options, yedi öğrenci belgesi ve iki eski PDF SHA256 aynı.
- Şifreli OpenWeather config hash, kayıtlı ayarlar ve RELEASE_ID dışındaki bütün app.env satırları aynı. Weather scheduler running/requested=true; yalnız Weather opt-in açık ve BACKGROUND_JOBS_ENABLED=false kalır. Diğer işler/entegrasyonlar/e-posta/Journey açılmadı.

Host paketi `/tmp/staging-visa-topics-20261201`: `build.log`, `deploy.exit`, `preservation-acceptance.log`, `final-preservation.log`, `completed-report.json`, `pdf-download.log`. Credential veya ham env içeriği repo'ya alınmadı.

CI ilk exact-code run46516493732 üzerinde GitHub annotation hesabın faturalandırma sorunu nedeniyle kilitli olduğunu ve job'ların hiç başlamadığını doğruladı. Final2655b9d9 run46517522207/46517521991/46517521965 da failed; final Convergence annotation aynı billing lock nedenini doğrular. Remote CI yeşil iddiası yoktur. Ödeme/plan veya CI kapısı değiştirilmedi.
