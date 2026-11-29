# Öğrenciye hitap eden hazırlık raporu

## Değişiklik

`presentationVersion=5` kişiye hitap eden bir karşılama, doğrulanmış/açık kontrol sayılarına bağlı özet ve destekleyici bir yol haritası ekler; son sürüm 6 tipografiyi, koşul cümlesi noktalamasını ve kapanış sayfalamasını iyileştirir. Açık konular önce gelir. Eski teknik durum tablosu yeni raporlarda her belge için açıklamalı eylem kartlarına dönüşür; mevcut iç içe halkalar ve marka snapshot'ı korunur. Eksik/okunamayan, süresi geçmiş, çelişkili, belirsiz koşullu ve doğrulanmış durumlar ayrı açıklanır. Hazır belge tekrar istenmez, belirsiz koşul doğrudan zorunlu belgeye çevrilmez. Sıcak zeminler ve yeşil hazır kartları kullanılır.

Bu dilim vize olasılığı veya başarı yüzdesi üretmez. Dosyanın açıklığını/tamamlığını güçlendiren öneriler onaylı gereklilik adı, koşul ve gerçek kontrol durumundan türetilir. Puanlama ve tamamlanma kapısı değişmez. Her indirmede yeni model/web çağrısı yapılmaz.

Onaylı rota koşulları ve varsa mevcut girdi hash'i/kaynak kodu/doğrudan kaynak alıntısıyla eşleşen tamamlanmış provider açıklaması yeni rapora dondurulur. Stale, yanlış kaynaklı ve ham kaynak kesiti olan simülasyon açıklamaları aktarılmaz. Açıklama yalnız eşleşen dilde gösterilir; durum bazlı yönlendirmeler mevcut 23 rapor dilinde hazırdır. Kaynak başlıkları ve koşulları onaylı kaynak dilinde kalır.

Eski raporlar değiştirilmez. Aynı girdi/marka/yönerge tekrarında kopya rapor oluşmaz; güncel açıklama değişirse yeni rapor sürümü oluşur. HTML özel karakterleri ve `$` replacement dizileri düz veri olarak korunur.

## Yerel test

- API TypeScript PASS.
- Workflow / normal başvuru köprüsü / PDF: 27 PASS; son PDF seti 7 PASS.
- 23 dil kapsamı ve placeholder eşliği, koşul belirsizliği, doğrulanmış belgeyi yeniden istememe, current/stale/provider/simulation açıklama ayrımı, immutable eski snapshot ve aynı açıklamada idempotence test edildi.
- Gerçek ağsız Chromium EN/TR/AR/ZH ve uzun çok sayfalı rapor geçti. İngilizce taslak raster görsel kontrolü yapıldı.

## Staging

- Son release: `staging-20261129T205006Z-e523f94242d2`; entegrasyon head `e523f94242d2f3696ed61f7a7c1b5f449f66e328`, kaynak commit'leri `ee83ccea` ve `fcc6b6c4`.
- Staging API typecheck/build PASS; 61 API PASS +1 opt-in DB SKIP, 4 admin PASS; sıfır failure. Frontend değişmedi, önceki doğrulanmış çıktı korundu.
- Exact source/image/release, uygulamanın non-root/readonly sınırı, DB container kimliğinin sabitliği ve kapalı canlı integration/delivery/job/Journey kontrolleri sonrası `DEPLOY_OK`. Migration veya production işlemi yok.
- Aynı TEST öğrenci #11 / başvuru #6 için UI ile v6 ön rapor oluşturuldu ve indirildi. Report ID `daae6abe-1262-4059-835f-72fddb45bb9f`, ref `TEST-VISA-TEST-APPLICATION-6-6`, tarih 2026-11-29. Skor 6/100, 1 doğrulanmış ve 15 açık kontrol korundu. Yeniden üretim isteği rapor sayısını 6'da tuttu.
- Son PDF 4 sayfa / 206640 byte; tüm sayfalar raster incelendi. Karşılama/özet, gerçek durumlara bağlı eylemler, iki koşullu belgenin kapsam teyidi, kabul belgesini tekrar istememe, grafik/logo, kaynaklar ve kapanış doğru. İlk v5 taslağındaki gereksiz beşinci kapanış sayfası son sürümde yok.
- Eski v4 PDF UI'den yeniden indirildi; SHA-256 değişmedi: `67ca40ea9a54752e63996f131cf8e772b6aeae37bf5a713b9e4f71eabfba3fed`.
- Gerçek öğrenci, gerçek mesaj, gerçek AI çağrısı veya vize sonucu öngörüsü yok. Bu dilim serbest metin danışman değerlendirmesi editörü değil, kaynak/durum temelli öğrenci yönlendirmesidir. Gerçek portal ve acente erişimi açılmadı.
