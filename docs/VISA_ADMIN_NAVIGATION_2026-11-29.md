# Vize Hazırlığı — Admin navigasyonu ve katalog destinasyonları

29 Kasım 2026 · Staging / yalnız TEST · öğrenci ve acente portalı kapsam dışı

## Uygulanan model

- Üst menü: Overview, Destinations, Students. Mevcut DashboardLayout ve ortak kart, sekme, tablo, modal bileşenleri kullanılır.
- Destinasyon, ayrı ülke yaratma ekranından değil mevcut katalogdan gelir. Aktif ülke + aktif/açık kurum + en az bir aktif program gerekir. Kontenjan 0 veya negatifse program sayılmaz; bilinmeyen kontenjan sıfır yapılmaz. Bilinmeyen başvuru tarihleri uydurulmaz.
- Kurum ülkesini eşleştirmede sistemin mevcut kanonik ülke eşleştiricisi kullanılır (ör. Turkey/Türkiye/TR). Bulanık ülke tahmini yoktur. Katalog verisi kopyalanmaz veya değiştirilmez.
- Bir ülke seçildiğinde iç kenar menüsünden kapsam/kurallar, belgeler, süreç, kaynaklar, AI talimatları, Excel ve işleyiş açıklaması açılır. Ülke, rota editöründe sabittir. Rota tek formda belge ve süreç alanlarını da düzenleyebilir; ayrı zorunlu bir sihirbaz yoktur.
- Destinasyonun açık olması, vize kaynaklarının onaylı/güncel olduğu anlamına gelmez. Hazırlık durumu ayrı gösterilir. Ülke pasifleşse de eski kurallar, yayımlanmış sürümler ve raporlar silinmez; aktif destinasyon listesinde gösterilmez.
- AI talimatları ve Excel aktarımı mevcut sistemde ortak kapsamdadır. Ekran bunu açıkça belirtir; ülke seçilmesi Excel dosyasını sessizce daraltmaz veya başka ülke kayıtlarını silmez. Önizleme, satır hatası, çakışma ve yalnız taslağa aktarım korunur.
- Preparation workflow, ülke alanında işleyiş açıklamasıdır. Ortak TEST simülatörü Overview altında kapalı bir açıklama alanındadır; ülkeye özgü bir araç gibi gösterilmez.
- Students, mevcut yetkili TEST dosyalarını arama ve salt okunur detay ile gösterir: kurum/program, destinasyon, kaynak engeli, rıza/gönderim durumu, belge eksikleri ve tarih/sürüm/referans/skor içeren mevcut raporlar. Rapor indirme mevcut yetkili endpoint üzerinden yapılır. Gerçek dosya açma, öğrenci yerine rıza verme veya belge yükleme yeteneği eklenmez.
- Yeni açıklamalar 23 dilde eklenmiştir; mevcut ortak çeviri anahtarları ve RTL uyumlu yönsel boşluklar kullanılır.

## Sınırlar

Yalnız admin düzenlemesi. Gerçek öğrenci/acenteye erişim açılmadı. Otomatik web araştırması, AI çağrısı, gerçek e-posta/WhatsApp, canlı pilot yok. Tenant, oturum/CSRF, bağımsız kaynak onayı, sürümleme, TEST dosya sınırı ve önceki pipeline anahtarları korunur. Migration, backfill veya Apply production değişikliği yok.

## Kaynak ve doğrulama

- Taslak PR: https://github.com/findandstudy/Find-And-Study-OS/pull/47
- Kaynak commitleri: `034d5438` + `c4d61816` + `99766496`.
- Yerel: 48/48 katalog/Excel/HTTP/PostgreSQL/workflow/PDF/admin testi; API/UI TypeScript; 23 dil anahtar ve placeholder parity PASS. Son arayüz düzeltmesinde 4/4 admin testi, UI TypeScript ve dil parity tekrar PASS.
- Katalog testleri: kanonik ülke adı, kapalı okul, pasif program, dolu kontenjan, pasif ülke, program pasifleştirilince ülkenin listeden çıkması ve transaction rollback sonrası geri gelmesi. Onaylı vize kaynağı bulunmayan aktif destinasyon hazır sayılmaz. Eski ülke metadatası korunur.
- Ek fixture SQL yalnız `127.0.0.1:5437/fasos_visa_workflow_test`, marker ve owner guard'ıyla disposable DB'de kullanıldı; staging migration değildir. Disposable DB test sonrası durduruldu.
- Ek HTTP/PostgreSQL regresyonu 7/7 PASS: aktif programı bulunmayan ülke için metadata PUT 422 verir ve revision değişmez.
- UI ilk staging kontrolü: 19 katalog destinasyonu, üç üst sekme, Türkiye içindeki yedi yönetim sekmesi, ülke kilidi ve değişmeden ayar kaydı doğrulandı. Onaysız TEST rota önizlemesi “Approval required” ile engellendi. Students gerçek dosya göstermiyor; mevcut TEST dosya sayısı 0.
- İngilizce ve Türkçe üst menü/iç menü/Students metinleri kontrol edildi. Arapça testte Radix sekmelerinin LTR varsayılanı görüldü ve mevcut i18n dir değeri iki Tabs köküne geçirildi. Son staging sürümünde iki Tabs kökü rtl, masaüstü iç menüsü sağda ve mobil yön doğru olarak doğrulandı.
- Mobil 390×844: ölçülen sayfa genişliği 375–390 px, yatay sayfa taşması yok. İç menü kendi alanında kayıyor. Excel export indirildi, aynı dosya UI ile yüklenip önizlendi: Destinasyonlar, Rotalar, Kaynaklar, Belgeler ve Süreç Adımları satırları beşi de Değişmedi; commit yapılmadı.
- Son staging integration: `43027bb6bc4d31bea06520f2dd200887ae29dba0`; release `staging-20261129T132528Z-43027bb6bc4d`; image `findandstudy-staging-app:editorial-43027bb6`. Deploy exit=0, public health/dbConnected=true, kaynak temiz, app healthy/non-root/read-only. Gerçek gönderim bayrakları kapalı, DB konteyneri aynı; migration/backfill yok.
- Birleşik son build: 190 frontend +4 admin +46 blog/vize domain/PDF testi PASS. Dil başlangıçtaki İngilizceye döndürüldü, viewport resetlendi. İlk 715de027 ara sürümü son RTL sürümüyle supersede edilmiştir.
