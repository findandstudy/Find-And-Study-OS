# Yeni kayıtlarla runtime kabul planı

2 Aralık 2026. Başlangıç release: staging-20261202T123947Z-539a5c48b33e.

Apply gerçek veri aktarımı kapsam dışı. Ana staging API'nin email/jobs/live kapıları, mevcut credentials, sender onayları, belgeler ve raporlar korunacak.

1. Exact release/ledger ve bounded DB/storage preservation snapshot + yedek al.
2. Yeni run-ID ile yalnız @findandstudy.com test adresleri oluştur. Mevcut kayıtları değiştirme; gerekli yönetici işlemleri için mevcut staging UAT aktörünü normal login ile kullan.
3. Ana uygulama ayarlarını açmak yerine ayrı, dış portu yayınlanmayan geçici kabul sürecinde gerçek API router'larını çalıştır. Index/startup seeder/worker başlatma. SMTP gerçek olacak; transport son sınırında exact alıcı allowlist, mail bütçesi ve süre sonu kontrolü uygulanacak. Socket egress yalnız staging DB, vetted SMTP adresleri ve process-local fixture portlarına açık olacak. Böylece diğer entegrasyonlar/gerçek alıcılar ve eski kuyruk taraması çalıştırılmayacak.
4. Yeni öğrenci register → gerçek OTP mail → inbox → verify/login; acente email-proof → upload → expired-proof rejection → yeni OTP/reverify → aynı belgeyle devam. Davet/aktivasyon ve mümkün olan rol görünürlük kontrolleri.
5. Yeni, açıkça bağlayıcı olmayan TEST sözleşmesiyle frozen PDF, durable intent, prepare/canary/off ve gerçek PDF ekli mail/inbox kanıtı. Tarih kontrollü dört günlük gecikme testi; geçmiş kayıtları enroll etme.
6. Yeni stage/template/sender test verisiyle aşama bildirimini dene. Mevcut sender/şablon onay sınırlarını aşma; eksik onay varsa gönderilmiş gibi raporlama.
7. Portal queue/lease/retry/stale recovery için sentetik iş ve kontrollü fixture. Kurum sandbox'ı yoksa canlı kuruma sahte başvuru gönderme; gerçek provider kabulü ayrı açık sınırdır.
8. SQL receipt uyumunu sentetik kanıtlarla test et; gerçek Apply receipt'i taşıma. Güvenlik envanteri drift'lerini yalnız dosya farkları ve deny testleri incelendikten sonra düzelt; assertion kapatma.
9. Bulunan ürün hatalarını testle düzelt, exact-source build ve staging rollout yap. Yeni test kayıtları açıkça TEST olarak kalır; asıl kayıt/ayar/dosya hash'leri tekrar karşılaştırılır. Rapor SMTP kabulü, inbox ve UI/API kanıtlarını ayırır.

GitHub billing sorunu hesap işlemi gerektirir; otomatik ödeme/billing değişikliği yapılmaz. Yerel/izole testler CI başarısı diye sunulmaz.
