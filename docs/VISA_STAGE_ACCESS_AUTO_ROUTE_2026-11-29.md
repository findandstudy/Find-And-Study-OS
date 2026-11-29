# Aşama erişimi ile vize rotası ayrımı

29 Kasım 2026 · Staging / sentetik veri

Aşama kuralı yalnız etkinlik, alıcı grubu ve merkezi e-posta/WhatsApp seçimlerini tutar. Route code aşama editöründen ve aşama kuralı sözleşmesinden kaldırıldı. Eski istemcilerin gönderdiği routeCode, yeni kayıtta elenir ve değerlendirme rotasını belirleyemez. Mevcut dosyaların rota ve rapor snapshot’ları değiştirilmez.

Aşamanın hedef ülke filtresi yoktur. Aynı aşamadaki uygun başvuru sahiplerine dosya erişimi açılır. Bu, başvuru/kabul-depozito uygunluğu ve öğrenci rızasının kaldırılması değildir. Recipient öğrenci/acente/both ve bildirim kanalları aynı kaldı.

Kurallar yalnız öğrencinin vatandaşlık, ikamet, başvuru ülkesi, hedef ülke, vize türü ve konsolosluk bölgesiyle birebir eşleşen tek yayımlanmış rotadan alınır. Eksik kapsamda ülke tahmini, ilk bulunan rotaya düşme veya AI/web araması yoktur. Birden fazla eşleşme de değerlendirmeyi durdurur. Kaynak güncelliği, kaynak sürüm pinleri ve talimat onayı değerlendirme sırasında ayrıca zorunludur.

Rota yoksa erişim dosyası açılır fakat checklist/değerlendirme/rapor üretimi bekler. Kaynak daha sonra onaylandığında aynı dosyanın görünümü otomatik eşleştirilir; izinli ilk komut bağlamayı aynı transaction içinde audit receipt ile kaydeder. İkinci dosya veya tekrar davet yaratılmaz. Daha önce bağlanmış dosyanın rotası sessizce başka bir rotaya çevrilmez. Hazırlık bağlantısı bildirimi, resmî kuralların hazır olduğunu iddia etmez; yalnız erişim bildirimi olduğundan kaynak eksikliği bağlantıyı bloke etmez. Alıcı doğrulaması/izin/suppression/quiet-hours ve uygunluk kontrolleri korunur.

Test: 46/46 odaklı katalog, Excel, HTTP/PostgreSQL, workflow, PDF ve admin testi; API/UI TypeScript ve 23 dil parity PASS. Türkiye/Kanada aynı stage, eksik/farklı ikamet-başvuru-vize türü-bölge, çakışan rota, eski stage routeCode’un etkisizliği, onaysız rotada erişim ancak değerlendirme yok ve onay sonrası aynı dosyada consent senaryoları dahil.

Gerçek event writer, gerçek öğrenci portalı/pilot ve gerçek model/e-posta/WhatsApp gönderimleri kapalı kalır. Test factory öğrenci bilgileri artık stage rotasından türetilmez; kendi sentetik başvuru verisini kullanır. Ülke sayısı veya rota kapsamı büyüdü diye canlı pilot açılmış sayılmaz. SQL migration/backfill yok.
