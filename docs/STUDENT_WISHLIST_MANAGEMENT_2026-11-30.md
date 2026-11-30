# Öğrenci Wishlist yönetimi — 30 Kasım 2026

Durum: kaynak uygulaması ve yerel sentetik UI doğrulaması tamamlandı; staging dağıtımı yapılmadı. Sunucunun mevcut staging commit zincirini GitHub'a gönderebilmesi için Git kimlik doğrulaması bekleniyor. Açık GitHub web oturumu sunucunun Git istemcisini yetkilendirmez.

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

## Dağıtım sınırı

Yerel feature branch staging'e doğrudan dağıtılamaz: sunucunun 183 ek staging commit'i ve diğer mevcut düzeltmeleri korunmalıdır. Wishlist kod commit'i, hazırlanmış vize bulk adayının üzerine izole biçimde alınmalı; exact remote head, clean source, mevcut API dist eşliği ve katalog/workflow/PDF koruma kontrolleri geçtikten sonra yalnız staging app güncellenmelidir. Production ve Next değişmez.
