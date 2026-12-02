# Staging yetenek uyumu — yayın kanıtı

**2 Aralık 2026, 15:39 Türkiye saati.** Staging release `staging-20261202T123947Z-539a5c48b33e`; deployed commit `539a5c48b33e9cbbc5f847661c11ad6d7f09a8b3`. [Taslak PR #92](https://github.com/findandstudy/Find-And-Study-OS/pull/92). Bu raporu ekleyen sonraki commit dokümantasyondur; runtime kodu yukarıdaki exact commit'tir.

## Kapanan kod farkları

- **G01:** Acente e-posta proof expiry metadata + özel hata kodu; form/belge referanslarını silmeden yeniden doğrulama. Geç gelen doğrulama cevabı yeni e-postayı doğrulayamaz.
- **G02:** Yeni imza transaction'ında immutable teslimat niyeti. İşçi dört gün kapalı kalsa da yeni intent kaybolmaz. Geçmiş sözleşme enrollment'ı yapılmaz.
- **G04:** Tek mevcut queue/sender içinde off/prepare/canary/future ve DATA öncesi tekrar kontrol. Kapsam batch limitinden önce uygulanır; hazırlanan PDF yeniden seçilerek kuyruğu aç bırakmaz.
- **G07 uyumluluğu:** Apply eski session başlangıcı en erken timestamp olarak okunur. Staging'in 24 saat mutlak sınırı korunur.
- **G03 hazır/kapalı:** Opsiyonel read-only legacy receipt okuyucusu eklendi. Gerçek receipt/table adoption'ı yapılmadı; veri aktarımı öncesindeki ayrı kabul kapsamında açılabilir.

G05 sabit TEST sözleşme kurtarma script'i taşınmadı. G06 için staging'in daha güvenli ayrı worker/lease mimarisi korundu; eski inline force-reset geri eklenmedi. Uygulama ayrıntısı: `docs/STAGING_APPLY_CAPABILITY_PARITY_2026-12-02.md`.

## Test ve runtime kanıtı

| Kontrol | Sonuç |
|---|---|
| Exact source, network kapalı Linux hedefli testler | **91/91 PASS** |
| SMTP/connection/test-mail/agency upload/portal status policy regresyonları | **54/54 PASS** |
| Frontend build regresyonları | **241/241 PASS** |
| API + frontend typecheck, library build, production build | PASS |
| SSR/i18n/sitemap/bundle build kapıları | PASS |
| Gerçek local PostgreSQL 16 additive migration/immutable/pair/rollback testi | PASS; izole schema transaction sonunda geri alındı |
| Canonical staging migration runner | **154/154 PASS**, exact commit ve DB kimliği kontrol edildi |
| Staging HTTP health | 200; DB bağlı; yeni release |
| App container | healthy, UID/GID 10042:10042, root filesystem salt okunur |
| Apply HTTP health | 200; DB bağlı; eski release `20261129T-2271a9ca` aynı |

İlk Linux koşusunda yalnız yeni testin production-mode anahtar fixture'ı eksikti; izole test anahtarı eklenerek düzeltildi. İlk deployment girişimleri migration container'ının read-only Git bağlama noktası ve root-owned HEAD okuma önkoşullarında durdu; DB ledger 153 kaldı. Git izinleri genişletilmedi: ayrı çalışma kopyası ve nonroot migrator ile exact-source kontrolü korunarak yayın tamamlandı. Son portal politika koşusuna gerçek DB yerine network kapalı fixture URL'i verildi; 54 testin tamamı geçti. Bu testler SMTP inbox veya gerçek portal submit kanıtı değildir.

## Staging üzerinde UI / HTTP smoke

- Public agency formu Company → Turkey → Istanbul → Contact & verification adımına ilerledi. TEST alanları geri/ileri geçişte korundu. Mail adresi `parity-20261202@findandstudy.com`; yalnız geçici form dolduruldu, hesap veya başvuru oluşturulmadı.
- Yeni backend'e gerçekten HMAC-imzalı süresi geçmiş proof gönderildi: **403 / EMAIL_VERIFICATION_REQUIRED**.
- Geçerli proof başka e-posta için kullanıldı: **403 / EMAIL_VERIFICATION_REQUIRED**.
- Aynı e-posta için yenilenmiş proof: upload request-url **200**, upload hazır. Dosya PUT yapılmadı; storage veya belge kaydı yaratılmadı. Secret/token çıktıya yazılmadı.
- Admin Contracts ekranı açıldı; mevcut 0 session / 0 signed durumu korundu.
- Settings → Integrations → SMTP test formu açıldı. Kayıtlı sender `test2@safigroup.com.tr`, alıcı alan adı `findandstudy.com`, ayrı connection/test-mail kontrolleri görüldü; ayar kaydedilmedi ve yeni mail gönderilmedi.

UI'da gerçek 30 dakikalık oturum zaman aşımı beklenerek tam OTP + belge + yeniden onay senaryosu çalıştırılmadı. Süre mantığı ve aynı belge namespace'inin yenileme sonrası korunması izole testlerde, backend expiry/yenileme gerçek staging HTTP'de sınandı. Gerçek sözleşme imzalanmadı. Dört günlük worker duruşu da wall-clock beklemek yerine geçmiş tarihli fixture ile test edildi.

## Veri ve ayar koruması

Yayın öncesinde DB custom-format dump ve storage tar yedeği alındı; içerik listeleri ve SHA-256 doğrulaması PASS. Yayın sonrası ve UI/HTTP smoke sonrası:

- **21 veri grubunda fark yok.** Kullanıcı, öğrenci, acente, başvuru, belge, komisyon, şablon, marka, entegrasyon, ayar, sender hesabı, email queue, imza/session ve vize veri grupları karşılaştırıldı.
- **336 dosya / 14 rapor artefaktı aynı.** Dosya checksum ve boyutları karşılaştırıldı.
- Signed-contract karşılaştırması yalnız iki yeni nullable intent alanını hariç tutar; eski bütün alanlar korunur. Legacy 153 migration satırı/hash'ı aynı, tek additive migration sonrası ledger 154'tür.
- App/compose config karşılaştırmasında yalnız release/image kimliği ve planlı iki yeni modül flag'i hariç tutuldu. Mevcut SMTP anahtarı, SMTP test flag'leri ve diğer ayarlar aynı kaldı.
- `SIGNED_CONTRACT_DELIVERY_MODE=off`, `SIGNED_CONTRACT_LEGACY_RECEIPTS_READ_ENABLED=false`.
- `EMAIL_DELIVERY_DISABLED=true`, `ALLOW_LIVE_INTEGRATIONS=false`, `BACKGROUND_JOBS_ENABLED=false` korundu. Weather ve diğer worker/config ayarları değiştirilmedi.

Sunucu kanıtları: `/opt/findandstudy-staging/tmp/parity-63b7873b/` altında build/migration/deploy logları, HTTP proof smoke sonucu, üç preservation snapshot'ı, yedek listeleri/checksum'ları. Bu dizindeki secret/env/yedek dosyaları repoya alınmadı.

## Açık kalan bağımsız kabul

Gerçek Apply kayıtlarının aktarımı, receipt envanteri/adoption'ı, otomatik OTP/davet/stage/sözleşme gönderiminin kontrollü runtime canary'si ve gerçek portal/provider kabulü ayrıca yapılacak. Kod eşliği bu dış etkileri kendiliğinden açmadı.

Yeni writer dosyaları karantina sınıfına eklendi; **249/249 sınıflandırılmış, external pilot allowlist 0**. Eski catalog/destinations/finance role-inventory hash sapmaları bu çalışmada otomatik kabul edilmedi. [Exact-head GitHub CI run](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46882566404) job'ları başlamadı: GitHub annotation “The job was not started because your account is locked due to a billing issue.” CI yeşil değildir; yukarıdaki başarılı sonuçlar izole Linux/local PG çalışmalarıdır. PR draft kaldı, merge yapılmadı.
