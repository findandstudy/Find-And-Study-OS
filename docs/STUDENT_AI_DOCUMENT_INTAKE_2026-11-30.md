# Ortak öğrenci AI belge yükleme — 30 Kasım 2026

Taslak [PR69](https://github.com/findandstudy/Find-And-Study-OS/pull/69). Öğrenci My Documents, Wishlist ApplyDialog ve staging Course Finder'ın mevcut öğrenci Review & Submit akışı aynı `StudentDocumentIntake` bileşenini kullanır. Anonymous public form ve staff/agent işlemleri korunur. Staging'in öğrenciye özel PublicProgramApplicationDialog dalı UI kontrolünde ayrıca tespit edilerek ortak bileşene bağlandı; başvuru soruları veya program gereklilik politikası geri alınmadı.

## Sözleşme

- En çok5 dosya, dosya başına5MB, toplam10MB; AI PDF/JPG/PNG okur. Kamera taraması mevcut scanner üzerinden. Aynı seçimde aynı dosya yinelenmez.
- Yeni dosyalar mevcut private upload/finalize/grant + document registration hattıyla kütüphaneye eklenir. Eski dosyalar silinmez/değiştirilmez. Belge kaydı, AI okuması ve profil onayı ayrı adımlardır; iptal veya provider hatası kayıtlı dosyaları kaybettirmez.
- Öğrenci explicit AI okuma rızası verir. Yeni self-only preview route yalnız authenticated student, server-resolved self profile ve kendisine ait non-deleted document ID'lerini kabul eder. Public/staff AI endpoint'i öğrenciye açılmaz.
- Mevcut outbound policy provider credential/byte okumadan önce değerlendirilir. Kullanıcı başına rate limit, mevcut AI scheduler, iki aktif AI preview,10MB toplam bounded byte read/10s file read ve provider timeout korunur. Sahte AI sonucu üretilmez.
- AI yalnız allowlisted profil alanlarını ve dar belge türü önerilerini üretir. Modelden role, owner, email, grant ve verification durumu alınmaz. Öğrenci mevcut/önerilen değerleri görür, farklılıklar belirtilir; alanları düzenleyip tek tek seçer ve ayrıca profile yazma onayı verir. Seçilmeyen alanlar yazılmaz.
- Server-side strict schemas, self actor/ownership,10dk random proposal ID, row locks, seçilen alanların güncel değerleri ve belge evidence hash'i aynı transaction'da yeniden doğrulanır. Profil/kimlik isim eşliği ve audit atomic yazılır. Unknown/expired/foreign/replayed-different/stale işlemler reddedilir; exact retry ikinci mutation üretmez.
- Proposal belleği200 global/4user, snapshot65536 ve pre-provider current profile32768 UTF-16 code unit ve10dkTTL ile sınırlıdır;30s cleanup vardır. Process restart'ta review yenilenir, dosyalar kaybolmaz. Çok processli rollout için ortak durable proposal store ayrı iştir; bu staging tek API process kanıtıdır.
- Belge türü değişikliği yalnız kendi create_document receipt'i bulunan pending, non-reviewed, non-stage belgede açık onayla mümkündür. Protected/verified/stage belgeler değişmez; AI okuması admin verification değildir.
- Öğrenci document POST'undaki eski fire-and-forget education writer devre dışıdır; öğrenci onayı atlanamaz. Staff/agent eski otomatik davranışı değişmez.
- Kısmi yüklemelerde kayıtlı ID'ler ve henüz teyit edilmemiş upload object'i tutulur; retry aynı object receipt'ini self library'den teyit eder. Account switch/unmount eski taslak veya callback'i yeni hesaba taşımaz.
- Ortak pencerenin kaydettiği ID'ler başvuru adaptörlerine dedup ile aktarılır; yeniden upload yapılmaz. API'nin mevcut self ownership ve application binding gate'leri aynıdır.

## Doğrulama ve staging

Feature kod zinciri8935840c/1522332c/e3cef48e/22a409b9/fafc857c/646e6edc/4acc4b0e. Yerel6 backend policy/cache testi,20 frontend shared-flow/Wishlist/finalization testi; integration self-application adapter18 test PASS. Son iki adapter testi receipt forwarding/dedup ve invalid ID'nin profile write öncesi reddini kanıtlar. 23 dil key/placeholder eşliği ve TypeScript kontrolleri geçer. Writer240/3081,0allow/240quarantine; role90/1018/errors0,89quarantine/1existingcorridor. Scanner/policy/strict deny gevşetilmedi.

İlk staging runtime8cddc42f / release staging-20261130T175945Z-8cddc42fa2b0 üzerinde normal student18/student12 ile gerçek UI upload ve onay transaction'ı test edildi. Sentetik PNG other türünde kaydedildi; read rızası yokken AI butonu kapalıydı. Ortam policy'si AI çağrısını503 ile reddetti; dosya korundu, manuel review açıldı. Onaydan önce profil aynıydı. Yalnız seçilen address alanı değişti; yazılı fakat seçilmemiş highSchool taslağı kaydedilmedi. Student UI üzerinden test adresi eski değerine döndürüldü; görünen tüm profil input değerleri önceki snapshot ile aynıydı. Şifre, gerçek belge, gerçek kişisel veri veya dış mesaj kullanılmadı.

Wishlist üzerinden ikinci sentetik dosya HS Diploma slotuna yalnız kaydet ile eklendi:1/4 provided ve3remaining disabled submit görüldü. Profile otomatik education yazımı olmadı; aynı profil snapshot'ı korundu. Başvuru gönderilmedi. Bu iki sentetik ek belge bırakılır; eski üç canonical belge korunur.

AI servisi staging'de kapalıdır. Gerçek model çıktısıyla canlı extraction/recognition testi yapılmadı; manuel sonucu AI üretmiş gibi gösterilmedi. Provider aktivasyonu ve gerçek dış çağrı bu teslimatın kanıtı değildir.

Son integration a2ec1176824a97dc8f35193535b4e1312855b286 / release staging-20261130T182044Z-a2ec1176824a için BUILD_OK ve DEPLOY_OK doğrulandı. Backend source artifacts/api-server, lib ve deploy ağacı test edilmiş 2cd43e83 ile birebir eşleşir; API output byte karşılaştırması sonrası taşındı, son frontend yeniden derlendi. App-only deploy, aynı DB, non-root/read-only runtime ve outbound/email/jobs/Journey kapıları korunur.

Son sürümde normal öğrenci hesabında üç giriş aynı upload/AI consent/save-only penceresini açtı. Wishlist HS Diploma On file ve 1/4 progress korunur; Course Finder mevcut Review & Submit sorularını korur. My Documents 5 belge gösterir. Önceki3 canonical document JSON kaydı bütün alanlarıyla aynı; iki yeni sentetik test belgesi eklenmiştir. Katalog38rota/140kaynak, workflow hash, app6 12/app8 2 rapor ve iki mevcut PDF hash'i değişmedi. Son arayüz kontrolünde console error yoktur; önceki policy503 denemesi bilinçli hata yoludur.

Exact feature code4acc4b0e için üç CI SUCCESS: Portal46482692584, Institution46482692674, Convergence46482692588. Production, Next, migration, role grant ve dış model/message çağrısı yoktur. PR69 draft olarak kalır.
