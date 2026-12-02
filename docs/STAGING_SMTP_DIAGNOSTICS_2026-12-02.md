# Staging SMTP tanılama düzeltmesi — 2 Aralık 2026

## Doğrulanan sorun

Staging Integrations > SMTP > Test, genel canlı entegrasyon kapısı nedeniyle SMTP bağlantısı kurmadan simülasyon cevabı veriyordu. Accounts bölümündeki doğrulama ise bağlantı testi ile gönderici onayını birleştiriyordu; aynı yöneticinin onayı ve kapalı otomatik teslimat nedeniyle bu işlem de kullanılamıyordu.

## Uygulama

- Yalnız SMTP bağlantı/AUTH kontrolü için `SMTP_CONNECTION_TEST_ENABLED=true` seçeneği. Bu seçenek e-posta gönderimini, kuyruk işlemeyi veya gönderici onayını açmaz.
- Accounts için ayrı, salt okunur `test-connection` işlemi; mevcut insan yönetici yetkisi, aktif oturum ve impersonation reddi korunur.
- Ortak 15 saniyelik üst süre, iki eşzamanlı bağlantı sınırı, hesap başına bir dakikalık sınır ve transporter cleanup.
- Gönderici revision/config ve bağlı legacy entegrasyon fingerprint kontrolleri; eşzamanlı değişiklik başarı olarak gösterilmez.
- AUTH/TLS/DNS/timeout için güvenli hata kodları; ham SMTP hata metni ve kimlik bilgileri arayüze taşınmaz. 23 dilde açıklamalar.
- Mevcut aktivasyon işlemindeki ikinci yönetici ve teslimat politikası değişmedi. TLS/SSRF kontrolleri gevşetilmedi.

## Yerel kanıt

74/74 test: SMTP politika/tanılama, gerçek router yetki ve revision kontrolü, entegrasyon izolasyonu, sender/template, kuyruk teslimatı ve stage-email politikası.

Writer envanteri: 246 dosya, 3113 yüzey, sınıflandırma hatası yok. Role envanterinde yalnız bu değişikliğin iki route girdisi güncellendi. Önceden var olan catalog/destinations/finance hash sapmaları ayrı kalır; bu rapor genel CI yeşili iddiası değildir.

## Yayın ve doğrulama sözleşmesi

Yalnız staging uygulaması güncellenir; Apply, DB şeması, SMTP şifreleri ve otomatik gönderim ayarları korunur. Yayından önce DB/storage yedeği, önce/sonra aggregate veri ve dosya hash karşılaştırması yapılır. Başarı için staging UI üzerinden kayıtlı SMTP bilgileriyle gerçek bağlantı testi ayrıca gözlenmelidir. Bağlantı doğrulaması e-postanın alıcıya teslim edildiği veya gönderici onaylandığı anlamına gelmez.
