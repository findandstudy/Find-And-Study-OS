# Öğrenci Wishlist yönetimi — 30 Kasım 2026

Güncel durum: staging dağıtımı ve aynı normal test öğrencisiyle UI kabulü tamamlandı. Source `5a137a93110d2007a05f9193b6ad45a201fbb6cc`, release `staging-20261130T151418Z-5a137a93110d`. Aşağıdaki hazırlık aşamasındaki beklemeler bu son kabul kaydıyla supersede edilir.

## Son staging kabulü

- Kullanıcının eylem anındaki açık onayıyla yalnız Find-And-Study-OS repo Contents read/write + zorunlu Metadata read-only tokenı oluşturuldu; 1 Aralık 2026 bitişi. Değer sohbete/loga yazılmadı, sunucuda credential helper ile saklanmadı. Tokenla mevcut staging183 commit zinciri ve iki feature exact aday dalına push edildi; remote exact-head kapısı geçildi.
- Dağıtım exit0, yalnız app container güncellendi; DB container kimliği/start zamanı aynı. UID/GID10042, read-only rootfs ve healthy; clean source exact5a137a93. Gerçek entegrasyon/email/jobs kapalı, Journeyoff kaldı. Production/Next/migration değişikliği yok.
- Normal user18/student12: başlangıçtaki6 favori görüldü. Grade10+Grade9 isimli onayla kaldırıldı (4 kaldı); Undo2 sonrası6 favori ve aynı altı program geri geldi. Liste/kart geçişi ve reload sonrası tercih, doğruCAD ücretleri, görünür işlem menüleri doğrulandı.
- Mobil talep390 override'ında gerçek DOM375px olarak ölçüldü: kartlar tek sütun, pageWidth=375; liste780px kendi alanında yatay kayar, pageWidth375 kalır. Geçici viewport resetlendi. Masaüstü kart ekranı görsel kontrol edildi.
- Öğrenci vize ekranı2 mevcut belge/16eksik, kayıtlı rıza, v2 ön rapor1,5 ve iki rapor geçmişi aynı. PDF normal UI'dan indirildi; SHA-256 `51ea1978c9249878d6d82245b707d120a22c88a3b8a4b80ab62b2a1d154daaf2` birebir aynı.
- Dağıtım sonrası catalogue/workflow/two-PDF snapshot hazırlık öncesiyle aynı:38rota/140kaynak ve app6 12rapor/app8 2rapor. Vize kaynak taslakları yayınlanmadı; bağımsız onay gerekliliği sürer.
- Frontend feature docs head `cc1a2d421f4379e75597efbb6ee4133e8cb3b3cf`: Convergence46446057649, Institution46446057643, Portal46446057693 üç workflow SUCCESS. Sunucu integration exact head'i ayrı olup bu CI kanıtıyla karıştırılmaz;366PASS sunucu build kanıtı vardır. PR65 draft kalır.

## Davranış

- Liste ve sistemin program kartlarıyla uyumlu kart görünümü; arama, ülke, sıralama ve 10/25/50/100 satırlık sayfalama.
- Tekil ve görünür sayfa seçimi; seçili programların CSV özeti, toplu kaldırma, işlem öncesi isimli onay ve aynı oturumda geri alma.
- Her satır/kartta görünür işlem menüsü: program detayına git, tercih sırasında yukarı/aşağı taşı ve kaldır. Düzenleme kişisel tercih sırasıdır; katalog programı düzenleme yetkisi verilmez.
- Tercih sırası ve görünüm mevcut kullanıcı anahtarlı tarayıcı tercihlerinde saklanır; cihazlar arası eşitleme iddiası yoktur. Bookmark'lar mevcut sunucu API'sinde kalır.
- Hesap değişiminde bileşen yeniden kurulur; eski hesabın işlemi yeni hesaba devam etmez. Backend mevcut self-scoped kullanıcı kimliğini kullanır; client owner ID gönderilmez.
- En fazla 100 kayıt, sıralı işlem, ilk hatada durma, başarılı/hatalı/bekleyen sayıları ve çift tıklama kilidi. Belirsiz yazım otomatik tekrar edilmez. Undo sırasında legacy 409 ancak self-scoped okumada kayıt bulunursa başarılı sayılır.
- Para birimleri korunur; farklı para birimleri ortak bir ücret gibi karşılaştırılmaz. Sıfır ücret geçerlidir; süresi geçmiş/gelecekteki ücret belirtilmemiş gösterilir. CSV formülleri nötralize edilir.
- 23 dilde anahtar ve placeholder eşliği. API, schema, migration, rol, vize raporu, belge veya rıza akışı değiştirilmez.

## Doğrulama

- Yeni 9 birim testi PASS: arama/ülke, sıralama, para birimi, fiyat geçerliliği, bozuk tercihler, filtreli sıralama, kısmi hata, seçim sınırları, CSV güvenliği. Testler mevcut frontend build kapısına eklendi.
- i18n: 5357 kullanılan anahtar, 11167 İngilizce anahtar, 23 dil eşliği PASS.
- Vite production build PASS; mevcut sourcemap ve büyük bundle uyarıları sürer.
- Yerel loopback sentetik UI: 26 program, sayfa başına 10 kayıt, karışık checkbox, 3 seçili programın onayı; ilk başarılı silme + ikinci kayıtta enjekte hata + üçüncü kayda dokunmama, Undo ile 26 kayda dönüş PASS.
- Hesap18 kart tercihi, hesap99 ayrı tek program ve varsayılan liste görünümü PASS. Türkçe ve Arapça masaüstü görsel kontrol PASS.
- Staging UI ve mobil kabul henüz tamamlanmadı; bu belge bunları geçmiş saymaz. Sentetik fixture ürün paketine alınmaz.
- Son TypeScript kontrolü PASS. Yerel UI tercih sırası yenileme sonrası korunur, filtre seçimi temizler ve program26 detay bağlantısı `?programId=26` açar.
- PR65 kodu `aade67fd6d0ca24a08cb719b6940586bc85c32dd`. Sunucu birleşik adayı `5a137a93110d2007a05f9193b6ad45a201fbb6cc`: eski staging183 commit zinciri + vize bulk + Wishlist. Tek package.json çatışması mevcut staging build/test listesi korunup yalnız Wishlist testi eklenerek çözüldü.
- Sunucu tam build başarılı, image `findandstudy-staging-app:editorial-5a137a93`; test grupları 229+22+115 = **366 PASS**, 1 DB SKIP, 0 FAIL. Typecheck/i18n/23 dil SSR/build başarılı.
- API dist SHA-256 eski sürümle aynı: `de80b926534930d15c40a1998bfe83e598733feffb5e9845a1554d5b465f107f`. Hazırlık sonrası katalog/workflow ve iki mevcut PDF hash'i önceki vize bulk snapshot'ıyla birebir aynı; 38 rota/140 kaynak ve iki casenin12+2 raporu korunur. Bu dağıtım sonrası kabul değildir; deploy çalıştırılmadı.

## Dağıtım sınırı

Yerel feature branch staging'e doğrudan dağıtılamaz: sunucunun 183 ek staging commit'i ve diğer mevcut düzeltmeleri korunmalıdır. Wishlist kod commit'i, hazırlanmış vize bulk adayının üzerine izole biçimde alınmalı; exact remote head, clean source, mevcut API dist eşliği ve katalog/workflow/PDF koruma kontrolleri geçtikten sonra yalnız staging app güncellenmelidir. Production ve Next değişmez.
