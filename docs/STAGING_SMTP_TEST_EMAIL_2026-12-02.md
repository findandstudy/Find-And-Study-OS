# Gerçek SMTP test e-postası

Önceki Test işlemi yalnız SMTP bağlantısı/AUTH kontrolüydü. Alıcı alanı, SMTP DATA gönderimi ve mesaj kabul sonucu yoktu. Bu değişiklik o eksikliği giderir; bağlantı testi ile mesaj testi ayrı kalır.

Entegrasyon kartında ve SMTP Accounts içinde **Test e-postası gönder** açılır. Alıcı varsayılanı oturumdaki yöneticinin e-posta adresidir; yönetici değiştirebilir. Staging alıcısı sunucuda açıkça izin verilen alan adlarından tek bir mailbox olmalıdır. Gönderici alıcıyı belirlemez.

Form son kaydedilen göndericiyi sunucudan okur. Gönderim öncesinde config token ve yönetici/oturum yetkisi DNS/transport hazırlığından sonra tekrar kontrol edilir. Ayarlar değişmişse eski ayarla göndermek yerine `SMTP_TEST_CONFIG_CHANGED` döner. Legacy SMTP bağlantılı hesabın testi yeni kaydedilmiş entegrasyonu kullanabilir; bu işlem eski onayı veya pinned kuralları yenilemez.

Gerçek test gönderimi ayrı ve varsayılan kapalı `SMTP_TEST_EMAIL_ENABLED=true` + `SMTP_TEST_EMAIL_ALLOWED_DOMAINS` + SMTP connection policy kapılarından geçer. Normal `emailDeliveryAllowed`, kuyruk, arka plan işleri ve ikinci yönetici onayı değişmez. Yalnız sabit metin, tek alıcı ve açık envelope kullanılır; özel gövde/şablon/ek/öğrenci verisi kabul edilmez.

İstek başına UUID ve config/alıcı bağı, süreç ömrü içinde aynı isteğin tekrar gönderilmesini engeller. Yönetici başına dakikada bir, süreçte saatte en fazla 20 ve en fazla iki eşzamanlı test vardır. Bekleyen iş timeout sonrasında slotunu gerçekten bitene kadar korur. Sonuç belirsizse otomatik tekrar yoktur. Bu RAM kaydı kalıcı exactly-once ledger değildir; yeniden başlatma sonrasında manuel tekrar ayrı bir testtir.

`accepted` yalnız exact alıcı, message ID ve başarılı SMTP receipt ile gösterilir. `rejected` ve `unknown` ayrı görünür. SMTP kabulü gelen kutusu teslimatı veya SPF/DKIM/DMARC/inbox yerleşimi kanıtı değildir. Test kimliği konu satırında ve UI'da bulunur. Audit kaydı test kimliği ve durumu içerir; şifre/provider cevabı/alıcı PII'si audit'e eklenmez.

Arayüz Türkçe ve İngilizce metin içerir; diğer dillerde açık İngilizce fallback kullanılır. Credentials hiçbir response'a çıkmaz. Yeni dış etki writer envanterinde karantinada sınıflandırılmıştır; tarayıcı yeni wrapper'ı keşfeder. Mevcut güvenlik kapıları gevşetilmez.

SMTP e-posta testleri; kaydetme/config değişikliği, tek alıcı/CRLF/domain sınırı, duplicate ve hız sınırı, timeout/unknown, policy revocation, SMTP refusal/receipt, secret redaction ve gerçek router'ın öğrenci/disabled reddini kapsar. Eski frontend güvenlik regex'i, mevcut daha kısıtlı visa/document kanal koşulunu da exact kontrol edecek şekilde güncellenmiştir.
