# Öğrenci doğrudan başvuru — 30 Kasım 2026

Wishlist ve Course Finder ortak `ApplyDialog` kullanır. Öğrenci hesabında Başvur doğrudan mevcut öğrenci profiline bağlı belge yükleme adımını açar. Öğrenci seçimi, Continue to Documents ara adımı ve Register New Student gösterilmez. Cancel pencereyi kapatır; yeniden açılış yine belge adımıdır. Staff/agent öğrenci seçme ve kayıt akışı korunur.

Self profile yüklenmeden veya hata durumunda gönderim açılmaz; öğrenci kimliği `/students/me` profilinden çözülür. Auth user ID belge sahibi yapılmaz. Gönderim self-profile eşliğini yeniden kontrol eder. Backend, rol grant'ı, migration veya AI endpoint değişikliği yoktur.

AI kapsamı: mevcut belge kaydetme sonrası otomatik eğitim bilgisi çıkarma hattı korunur. Bu değişiklik yeni bir etkileşimli AI önizleme/onay ekranı eklemez; staff AI endpoint'ini öğrencilere açmaz ve public endpoint üzerinden yetkiyi aşmaz. Staging dış entegrasyonları kapalı olduğundan gerçek model çağrısı test edilmedi.

## Kaynak ve staging

- Taslak [PR67](https://github.com/findandstudy/Find-And-Study-OS/pull/67), kod `5e3cce1fe53387ac9faf764fb6b489a8890c5ee4`.
- Staging baseline `850fdf46dc97b550c53f32650f250c451cd5ecc2` korunarak iki dosya integration `0166fa9eaf6a291059c32205919d15b4fa29056c` üzerine taşındı.
- Release `staging-20261130T171624Z-0166fa9eaf6a`, image `findandstudy-staging-app:editorial-0166fa9e`; BUILD_OK/exit0 ve DEPLOY_OK. App-only, aynı DB, health kontrolü, rollback ve exact-remote-head kapıları kullanıldı. Production/Next değişmedi.
- API dist aggregate SHA-256 değişmedi: `de80b926534930d15c40a1998bfe83e598733feffb5e9845a1554d5b465f107f`.

## Kabul

Yerel belge akışı + Wishlist testleri 17 PASS; çeviri eşliği 23 dilde PASS. Host typecheck/build ve regresyon paketi 370 PASS/1 DB SKIP/0 FAIL, BUILD_OK. Normal staging öğrenci18 hesabında altı favori korundu. Kart ve liste Başvur butonları doğrudan belge adımını açtı; Register New Student sayısı0. Cancel/yeniden açma ve eksik dört zorunlu belgeyle disabled submit kontrol edildi. UI error log boş. Başvuru gönderilmedi, belge yüklenmedi, mesaj/model çağrılmadı.

Önce/sonra katalog ve workflow hash'leri aynı: 38 rota,140 kaynak; app6 12 rapor,app8 2 rapor. Katalog `40e1ef705eabf2fed2adbdb6c0ba297018b78fdc45b2c70c0c7feab34528f033`; workflow `c107a1d461e102b0900d1508b138132120cc20a69a2cdb060497d5cf413578ae`. Önceki PDF'ler aynı: app6 `cc1a21e44933277b51d52d09712700f11d08f94e7cb3353a0516707938cd7a44`; app8 `51ea1978c9249878d6d82245b707d120a22c88a3b8a4b80ab62b2a1d154daaf2`.

Kod head CI: Portal46470815206, Institution46470815071 ve Convergence46470815096 tamamı SUCCESS. Exact integration staging kabulü ile feature PR CI kanıtı ayrıdır; merge/review kapıları sürer.
