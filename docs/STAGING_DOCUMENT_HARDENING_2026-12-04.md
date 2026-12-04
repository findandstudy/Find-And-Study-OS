# Staging — belge audit / güvenli log / ZIP-PDF sınırları

## 1. Genel durum

Tarih: 4 Aralık 2026 (Europe/Istanbul). Kapsam: yalnız staging. Apply, gerçek veri eşitlemesi, GitHub CI ve foundation rollout kapsam dışıdır.

## 2. Tamamlanan düzeltmeler

- Belge POST/PATCH business değişimi ve audit receipt aynı PostgreSQL transaction’ındadır. Yeni sürüm ekleme, önceki sürümü emekliye ayırma, profil kopyası, missing-request yanıtı ve finalized upload grant tüketimi audit hatasında geri alınır. Audit metadata yalnız alan adları ve ilişki ID’leri içerir; belge adı, notu ve URL’si kaydedilmez. Fiziksel object storage PostgreSQL transaction’ının parçası değildir; mevcut upload doğrulama/recompression politikası değişmedi.
- Commit sonrası bildirim/fotoğraf/education/fulfillment hataları business işlemi başarısızmış gibi 500 döndürmez; güvenli operasyon olayı üretir. Bu hook’lar durable outbox’a dönüştürülmedi.
- Production API ve yedi worker girişinde console.error/warn yalnız izinli olay/kategori/kod ve sunucunun UUID trace ID’sini yazar. Ham Error.message/stack/cause, SQL/parametreler, URL, nesne payload’u yazılmaz. HTTP global hata yanıtı sabit mesajdır; eksik dosya yanıtı storage key içermez. Slow-request ve request-performance telemetrisi istemci ID’si veya ham URL kullanmaz. Bu, tüm INFO/business audit verisinin genel redaksiyonu ya da geçmiş log temizliği değildir.
- ZIP: 50 dosya, toplam 50 MiB giriş / 55 MiB çıktı. PDF: 20 dosya, toplam 25 MiB giriş / 25 MiB çıktı, 500 sayfa. Tek dosya 25 MiB, okuma 10 saniye, işlem iptal eşiği 30 saniye. İki aktif iş, dört kuyruk ve 5 saniye kuyruk bekleme sınırı, 768 MiB muhasebeleştirilen rezerv vardır.
- PDF parse ve ZIP üretimi 128 MiB JS heap sınırı olan sonlandırılabilir worker’da yapılır; istemci kopması/deadline thread’i sonlandırır. Slot kaynak/worker/yanıt cleanup tamamlanmadan serbest bırakılmaz. JS heap sınırı tüm native/external RSS için OS garantisi değildir; staging container 2 GiB sınırı ek savunmadır. DB cleanup mevcut statement/connection timeout’larına bağlı olduğundan 30 saniye iptal eşiği mutlak uçtan uca kapanma süresi iddiası değildir.
- Metadata sorguları base64 gövdeyi topluca yüklemez; bounded içerik okuması kullanılır. Eksik/bozuk kaynak atlanarak kısmi ZIP/PDF başarılı döndürülmez. Yetki ve belge binding’i çıktıdan önce yeniden doğrulanır. URL-only belgeler uzak ağdan çekilmez; tekil indirme davranışı korunur.
- Kaynak sınırı hata mesajı mevcut UI düzeninde 23 dile çevrildi. Rol/tenant gates, migration SQL, ayarlar ve limitleri gevşeten env override eklenmedi.

## 3. Test sonuçları

Kaynak commit: `39d6df7aee649d91c4b545e098d59e7524ff9302`. İzole DB yalnız `fasos_apply_local`, `127.0.0.1:5433`, kapalı dış entegrasyon ve tmpfs kullanmıştır; gerçek staging verisi fixture’a taşınmadı.

| Kontrol | Sonuç |
|---|---|
| Tüm workspace typecheck | PASS |
| `test:security-regressions` | 432 Node testi PASS, 0 FAIL / 0 SKIP |
| `test:delivery-owned-corridors` gerçek PG/HTTP | 32 test PASS, 0 FAIL / 0 SKIP |
| Yeni hedefli worker/log/HTTP/PG testleri | 12 PASS; yukarıdaki zincirlerle örtüşür, toplamlarına tekrar eklenmez |
| Mevcut belge / rol komşuluk testleri | 9 / 10 PASS |
| Canonical API + UI build | PASS; UI 246 test, 23 dil anahtar/placeholder eşliği |
| Role/writer inventory | PASS; quarantine/rollout/enforcement sayıları değişmedi |
| Staging mevcut 5 sentetik rol + anonim erişim | 96/96 PASS, 0 FAIL / 0 SKIP |
| Staging HTTPS bounded GET | 54/54 HTTP200; eşzamanlılık en fazla3, yük testi değildir |
| Staging UI ZIP / tekil indirme | PASS; CRC ve benzersiz güvenli adlar, iki dosya, tekil içerik SHA eşliği |
| Staging UI PDF merge | PASS; mevcut24/25 kaynakları1+1→2sayfa; metin/sıra ve Poppler render piksel eşliği |
| Staging gerçek global hata logu | PASS; bozuk JSON’da canary yok, tek sabit SyntaxError+trace kaydı; client’a400/genelmesaj |

Yeni testler; audit fault’unda kayıt/retirement/PATCH/request/grant rollback ve kaynak PNG byte korunmasını, metadata audit’te özel not/URL olmamasını, page order/501-page reddini,51ZIP/21PDF reddini, malformed ID, missing-file partial-output reddini, worker abort/deadline cleanup, source overflow/timeout/async destroy, kuyruk yoğunluğu ve byte rezervinin cleanup’a kadar tutulmasını kapsar. Tüm olası kötü PDF’ler için sertifika değildir.

İlk fixture koşusunda admission validator iç içe limit nesnelerini de sayısal kabul etmeye çalıştı; yalnız dört admission alanını doğrulayacak şekilde düzeltildi. Test fixture’daki API alan adı ve zorunlu uploadedBy eksikleri de düzeltildi. Final exact-source zinciri tamamen yeşildir. Staging migration operatöründeki ilk change-ID biçimi güvenli biçimde reddedildi; kapı değiştirilmeden UTC+source bağlı ID ile155→155PASS alındı.

Build’deki mevcut büyük locale chunk/sourcemap uyarıları ve CJS’de kullanılmayan ESM fallback `import.meta` uyarısı saklanmadı. Üretilen CJS API üzerinde gerçek ZIP ve PDF worker’ı staging UI’da çalıştı; bütçe kontrolü PASS. Özel log geçmişi silinmedi. GitHub CI çalıştırma/tekrar/ödeme yapılmadı.

## 4. Staging yayını

Yayın tamamlandı: `staging-20261204T204528Z-39d6df7aee64` (4Aralık23:45Europe/Istanbul). İmaj: `findandstudy-staging-app:document-hardening-39d6df7aee64`. HTTPS health HTTP200, dbConnected=true, exact release/image bağı doğrulandı. Migration runner exact source ve155/155prefix ile PASS; SQL migration eklenmedi.

Yalnız staging app container değişti; diğer sunucu container kimlikleri ve Apply değişmedi. App readonly filesystem/cap-drop/non-root sınırları ve diğer worker/gönderim kapıları korunur. App replacement kısa geçici erişim kesintisi oluşturabilir; sıfır kesinti iddiası yoktur. Runtime’ın sağlık yanıtı uptime6s iken alındı; sistem genelindeki ölçülmeyen servisler için koşulsuz sağlık iddiası yoktur.

## 5. Veri ve ayar koruması

Yayın öncesi/sonrası ve UI/HTTP testleri bittikten sonra31korunan tablonun satır sayısı+içerik hash’leri ve374private dosyanın yol+içerik hash’leri eşleşti. Belgeler, vize raporları, finans, kullanıcı ilişkileri, katalog ve ayarlar korunmuştur. Env’de yalnız release/image satırları değişmiştir. Oturum/audit/telemetri kayıtlarının test sırasında oluşması beklenir; bunlar business tablo eşliğiyle karıştırılmaz.

Fresh DB dump22.971.770byte; SHA256 `4a2b7e653b7c4215b7b781061c72a8eb89214029b7862f7e2f255cd44b10c43e`. Manifest/dump/restore checksum bağı doğrulandı. Ağsız disposable restore’da10korunan tablo eşleşti. Bu görevde storage restore/offsite tatbikatı yapılmadı. Yerel üç disposable container ve yalnız bu işe ait internal network kaldırıldı; diğer çalışan yerel container kimlikleri değişmedi.

## 6. Kalan güvenlik ve operasyon sınırları

Bu çalışma bütün legacy route’ların tenant/RLS sertifikasyonu veya bağımsız penetrasyon testi değildir. Diğer legacy mutasyonların audit/outbox kapsamı, bağımsız güvenlik incelemesi, üretim yük/DR tatbikatı ve CI ödeme kapısı ayrı işlerdir. Mevcut public/legacy quarantine ve rollout kapıları korunur.


## 7. Değişiklik ve kanıt dizini

- `artifacts/api-server/src/routes/documents.ts`: POST/PATCH transaction audit, export metadata ve bounded handler.
- `artifacts/api-server/src/lib/operationalLog.ts`, `app.ts`, `auth.ts`, `requestPerformance.ts` ve yedi worker entry: güvenli hata/trace sınırı.
- `documentOperationBudget.ts`, `documentOperationWorker.ts`, `documentExport.ts`, `documentByteLimits.ts`: kaynak/iş/okuma/çıktı sınırları.
- `artifacts/api-server/scripts/test-document-hardening*.ts`: gerçek worker/HTTP/PG hata ve kapasite regresyonları; package script’leri mevcut güvenlik/owned zincirine bağlar.
- StudentDetail ve23locale: mevcut arayüzde yerelleştirilmiş işlem hatası. Registry yalnız exact route source hash yenilemesidir.
- [Sanitize kanıt özeti](STAGING_DOCUMENT_HARDENING_2026-12-04.evidence.json), yerel ayrıntılar `output/document-hardening-20261204/` ve sunucuda root-private operator kanıtı.
- [Draft PR99](https://github.com/findandstudy/Find-And-Study-OS/pull/99). Merge yapılmadı. Deployed code commit yukarıdadır; teslim kanıtı sonradan docs-only commit ile eklenir.
