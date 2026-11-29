# Kalıcı içerik kalitesi ve çapraz bağlantılar

Kapsam: yalnız staging. Mevcut sayfa tasarımları, yayın/onay, tenant ve dil sınırları korunur. Production, gerçek mesaj ve migration yok.

1. Blog AI üretiminde soru niyeti, özgün karşılaştırma/karar desteği, kısa giriş, iddia–kaynak eşleşmesi ve anlamlı sonraki adım kuralları. Gövde/FAQ/source tek kaynak kuralı korunur. Kaynak görseli otomatik kopyalanmaz; görsel yoksa özgün konu diyagramı kullanılır. Test kullanıcı adı kamuya yazar diye verilmez; editör gerçek yazar/kuruluş seçebilir.
2. Ortak typed içerik referansı: article/destination/city/university/program + sabit kayıt kimliği. Yalnız yapılandırılmış public scope, yayımlanmış ve geçerli aynı-dil hedefleri okunur. AI hedef URL uyduramaz. Katalog aile ilişkileri + açık içerik ilişkileri + konu uygunluğu; genel rehberlere rastgele kurum eklenmez. Sınırlı, tekil bağlantılar; boş sonuç gizlenir.
3. Blog editöründe ilişkileri seçme ve otomatik seçim desteği. Aynı ilişkiler ters yönde detay sayfalarının ilgili rehberlerini besler. Render anında güncel canonical hedef çözülür; kaldırılmış/taslak/eksik çeviri dışlanır.
4. Ortak SSR ve client bağlantı alanı beş türde; metin içinde yalnız açık, uygun hedefler. Tüm23dil için ortak etiketler. Güncel adaylar yayın değişimlerinde yeniden okunur; cache scope/dil sınırında.
5. Odaklı graph/yayın/dil/yetki/boş sonuç testleri, API/UI typecheck/build/i18n. Staging guarded deployment, UI'da yeni AI blog ve beş türün bağlantıları; kayıt ve gözlemlenen sınırlamalar bu dosyada güncellenir.

Bu çalışma otomatik inceleme iddiası, sahte uzman, kaynakları sorgulamayan yeni gerçekler veya Google görünürlüğü garantisi üretmez.
