# Bağımsız Weather Data zamanlayıcısı

30 Kasım 2026'da başlayan kullanıcı talebi: genel arka plan işlerini açmadan yalnız Weather Data otomatik güncellemesini düzelt; anahtar ve ayarları koru, staging'e uygula ve test et.

[Taslak PR76](https://github.com/findandstudy/Find-And-Study-OS/pull/76). Feature kodu `869675cb4801ce9fef8b01a80411cb95bdcfc5fa`. Birleşik staging kaynak `36c7bac86174e5eb392e2af0d192ec66d4ed0939`; release `staging-20261130T205647Z-36c7bac86174`.

## Uygulama

Weather job genel scheduler listesinden ayrıldı; yalnız kendi job grubunu ve sabit ayrı PostgreSQL advisory lock namespace'ini kullanan coordinator ile başlar/durur. `CITY_WEATHER_WORKER_ENABLED` tanımlıysa yalnız exact `true` kabul edilir; eksikse eski genel background gate davranışı korunur. Staging'de yalnız bu yeni flag=true eklendi. `BACKGROUND_JOBS_ENABLED=false`, global integrations=false, email disabled ve diğer bütün ortam ayarları korundu. OpenWeather'a ait mevcut provider izni ve veritabanı ayarları değişmedi.

Worker shutdown kendi timer'larını kapatır, devam eden işi bekler ve kendi kilidini bırakır. API status gerçek yerel scheduler running/startedAt/nextRunAt durumunu verir. Timer yoksa yanıltıcı sonraki gece tarihi üretilmez. UI aktif/pasif durumunu gösterir; duraklatılmış uyarısı23 dilde vardır. Saatlik kotanın küçük bir partiye izin verdiği durumda kalan işler dört-parti sınırı içinde devam eder.

## Tamamlanan kontroller

-19 weather/background testi PASS: strict flag, genel işler kapalıyken yalnız weather start, çift weather leader reddi, iki kilit namespace'inin bağımsızlığı, shutdown ve dört-parti/az-kota devam koşulu. API/frontend typecheck ve i18n23 dil PASS.
- Host API build ve frontend build PASS;19 backend ve237 frontend testi PASS,0 FAIL. Role inventory ve240 writer dosyasının sınıflandırması sıfır hata; quarantine/allowlist sınırları gevşetilmedi.
- App-only deploy exit0; staging DB container aynı, non-root/read-only sınırları korunur. Genel worker log'u disabled; yalnız1 weather job grubu başladı. PostgreSQL lock sayacı weather1/general0. Ayrı bağlantının weather lock edinme denemesi false.
-23:58:17 İstanbul öncesi çalışma durumu: scheduler running=true, startedAt23:56:51, nextRunAt1 Aralık00:05:00. Startup sweep yok; cache45 ve kota46/50 aynı kaldı. UI Active rozeti ve00:05 tarihi gerçek server timer'ıyla eşleşti.
- Şifreli integration config SHA-256/id/enabled/updatedAt ve settings JSON aynı. Batch45/automatic=true/key configured=true korunur. Ortam dosyasında yeni weather flag ve release ID dışındaki bütün satırlar birebir aynı. Katalog ve7 öğrenci belgesi aynı.

## CI dış engeli

Exact kod için Convergence46511154096, Institution46511154016 ve Portal46511154103 çalışmaları failed görünüyor; job'lar hiç başlamadı. [GitHub run annotation](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46511154096), hesabın faturalandırma sorunu nedeniyle kilitli olduğunu bildiriyor. Log adımları yok; bu sonuç test hatası veya başarılı CI değildir. Kontroller değiştirilmedi; ödeme/plan değişikliği yapılmadı.

## Gerçek zamanlayıcı kabulü — 1 Aralık 2026

Saat veya kayıtlı ayarlar değiştirilmeden ve manuel düğmeye basılmadan günlük timer İstanbul saati 00:05:00.001'de çalıştı; 00:05:00.204'te tamamlandı. Requested=4, refreshed=4, failed=0. Önceki bağlantı ve manuel testinden kalan dört kota hakkı kullanıldı: kota 46→50/50, fresh 45→49, due 63→59. Dört-parti sınırı içinde sonraki otomatik devam 01:06:00.208'e planlandı; mevcut manuel devam 00:37:18.449 olarak korundu. Bu gelecekteki devamların çalıştığı henüz iddia edilmez.

Gerçek çalışma sonrası scheduler running=true; PostgreSQL weather lock=1/general lock=0, genel işler kapalı. UI Active, son çalışma 01.12.2026 00:05:00, 4 başarılı/0 hata, 49 fresh/59 due ve 50/50 kota gösterdi. Kota dolduğunda Test connection ve Refresh due cities düğmelerinin ikisi de disabled; console error yok.

Son kontrolde şifreli config hash/id/enabled/updatedAt, ayarlar JSON'u, önceki ortam satırları, katalog ve yedi öğrenci belgesi aynı. Vize envanteri 38 rota/140 kaynak; iki case'in 12+2 raporu, workflow hash ve iki son PDF hash'i birebir aynı. Health deployed release ile eşleşir, dbConnected=true. Host kabul aracı exit0. Production/Next, migration, rol/grant veya diğer arka plan işleri değiştirilmedi.

Host kanıt paketi `/tmp/staging-weather-worker-20261130`; `nightly-check.log`, `nightly-check.exit=0`, `nightly-status.json` ve `preserve-after.log`. Ham env yedeği ve credential içerikleri rapora alınmaz.
