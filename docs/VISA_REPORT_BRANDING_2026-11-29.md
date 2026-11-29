# Vize raporu — marka kimliği ve grafikler

## İç içe halkalar — ikinci tasarım revizyonu

Kullanıcının aktivite halkası referansıyla yeni `presentationVersion=4`: belge tamamlığı, güncellik, tutarlılık ve gereklilikler için dört eş merkezli halka; yanında sabit sırada renk anahtarı/başlık/gerçek puan. Genel hazırlık puanı bu kırılımın altında ayrı ve büyük gösterilir. Sıfır puanlı alanın ilerleme yayı çizilmez; iz halkası soluk kalır. Ortada tamamlandı anlamına gelebilecek onay simgesi kullanılmaz. Marka paletinden türetilen dört ton, mevcut diller ve RTL korunur.

Önceki sunum sürümleri ve PDF dosyaları değiştirilmez. Yeni tasarım yeni rapor sürümü yaratır. Yeni test farklı alan puanlarında yay uzunluklarını, sıfır değerde boş halkayı ve genel puanın kırılımdan sonra geldiğini doğrular. Yerel workflow/PDF/bridge testleri 24 PASS; ek halka testi ve gerçek EN/TR/AR/ZH render seti 5 PASS.

Staging kabulü: `staging-20261129T202841Z-1460ebde894f`, entegrasyon head `1460ebde894fb2c3b341c63a2786b03ce165e721`; kaynak commit'leri `194a3fe5` ve `c04b5f91`. API typecheck/build ve 59 API PASS +1 opt-in DB SKIP, 4 admin PASS; `DEPLOY_OK`. Aynı TEST başvuru #6 UI'de v4 ön rapor üretti: `TEST-VISA-TEST-APPLICATION-6-4`, report ID `e19abfb8-f50c-4540-b15a-121126608cb0`. UI indirmesi 3 sayfa / 185701 byte; üç sayfa raster incelendi. Dört halka, sabit sıralı renk anahtarı, başlıklar ve altta genel skor doğru; puan 6/100 korunur. Yerel RTL tasarımında da yön ve hizalar kontrol edildi. Eski raporlar, belgeler ve skor politikası değişmedi; migration, production veya gerçek gönderim yok.

## Davranış

Yeni raporlar `presentationVersion=3` ile toplam skor halkası ve dört alan kartı/çubuğu kullanır. İlk grafik sürümü 2 de tarihsel olarak desteklenir; sürüm 3 süreç adımlarını kaynak koduyla aynı sayfada tutar. Bunlar hazırlık kontrollerinin görselleştirmesidir; vize olasılığı değildir. Puanlama, 95 toplam tavanı ve kritik eksik kapısı değişmez. Mevcut 23 rapor dili ve RTL aynı etiketleri kullanır.

Marka, indiren kişinin rolünden değil sunucuda seçilmiş dosyanın sahibinden çözülür. Doğrudan dosyada mevcut platform PDF/tema ayarları; acente dosyasında kendi acente hesabının logo ve renkleri kullanılır. Alt acente üst acentenin logosuna zorlanmaz. Eksik/çoklu acente eşleşmesi başka markaya sessiz geçmez. Bu dilim gerçek acente veya öğrenci portal erişimini açmaz; normal başvuru köprüsünün sentetik/direct sınırı korunur.

Logo yeni rapor üretilirken sunucuda normalize edilir: PNG, en fazla 1024×1024, 256 KiB ve SHA-256. Kaynak raster için 16 milyon piksel ve bounded okuma sınırı vardır. Yalnız sahibin kayıtlı yerel nesnesi veya mevcut güvenli public contract-logo snapshot yolu kullanılır. Harici URL, SVG ve hatalı/büyük dosya reddedilir; render sırasında dış ağ açılmaz. Çok açık marka renklerinde metin/grafik için okunabilir koyu ton kullanılır.

İsim, renk ve logo rapor snapshot hash'ine dâhildir. Logo byte hash'i render öncesi de doğrulanır. Yeni marka/tasarım yeni rapor sürümü üretir; aynı girdi/marka tekrarında kopya olmaz. Önceki snapshot ve PDF artefaktları değiştirilmez; eski sunum sürümünün renderer yolu korunur.

## Yerel doğrulama

- API TypeScript geçti.
- Workflow / PDF / normal başvuru köprüsü: 24 test geçti.
- 23 dil etiketi, EN/TR/AR/ZH gerçek Chromium, uzun çok sayfalı render ve dış ağ engeli doğrulandı.
- Raster normalizasyonu, hatalı logo hash'i, SVG/loopback reddi, kaynak metninin HTML escaping'i, acente sahipliği ve eksik sahipte fail-closed test edildi.
- İngilizce sentetik grafik düzeninin ilk sayfası raster görsel kontrolünden geçti.

## Staging doğrulaması

- Son release `staging-20261129T200626Z-6db5b63d56cc`, image `findandstudy-staging-app:editorial-6db5b63d`. Kaynak kod commit'leri `8fb94e9f`, `5ba2da45`, `fbe184b1`; staging entegrasyon head'i `6db5b63d56cc41803a84dd8898acb4c8289122bf`.
- İlk tam staging derlemesinde API/frontend typecheck ve build geçti. Son backend adayında 58 API testi PASS, 1 opt-in DB SKIP ve 4 admin testi PASS; sıfır failure. Değişmeyen frontend çıktı dosyaları ilk başarılı tam derlemeden korundu.
- Deploy exact previous/source/image/release, non-root `10042:10042`, readonly rootfs, DB container kimliğinin sabitliği, dört kapalı integration/delivery/job/Journey ayarı ve public health release/DB kontrolünden geçti; `DEPLOY_OK` görüldü. Migration ve production işlemi yok.
- Aynı öğrenci #11 / başvuru #6 üzerinden UI ile rapor v3 oluşturuldu ve indirildi: ID `6b24197f-6ca4-4959-8653-5728b18b7bff`, ref `TEST-VISA-TEST-APPLICATION-6-3`, 2026-11-29. Skor 6/100 korunur. Tekrar üretme isteği rapor sayısını 3'te tuttu (v1, ilk grafik v2, son sayfalama v3).
- Son PDF 3 sayfa / 175508 byte / 1 gömülü logo. Üç sayfa raster olarak incelendi: gerçek Find And Study logosu, toplam halka, dört alan çubuğu, kaynak kartları ve kaynaklarıyla birlikte sayfalanan süreç adımları doğru. Ham öğrenci belgesi veya hassas kimlik/finans numarası yok.
- İlk v1 PDF tekrar UI'den indirildi; SHA-256 eski dosyayla aynı: `91cb9abcaae2eb00a1f3c40c632c2cec74b30b7ba1b2c353e486f9cd7e5357b4`. Eski snapshot/artefakt yeniden yazılmadı.
- Platformun mevcut logo ayarı kullanıldı; genel renk ayarları boş olduğu için mavi fallback paleti seçildi. Hiçbir marka ayarı değiştirilmedi. Acente seçimi unit testte sentetik DB yanıtıyla doğrulandı; gerçek acente vakası veya portalı açılmadı. SVG/harici URL-only logo desteği bu dilimde yoktur; yerel raster logo gerekir.
