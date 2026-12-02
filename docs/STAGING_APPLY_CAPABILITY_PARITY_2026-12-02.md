# Apply → Staging yetenek uyumu — 2 Aralık 2026

Kapsam: Apply `2271a9ca` ile staging `03fbcf93` karşılaştırmasındaki davranış açıkları. Gerçek veri aktarımı, Apply deploy'u, geçmiş sözleşme gönderimi ve genel background/email aktivasyonu bu değişikliğin kapsamında değildir.

## Uygulanan değişiklikler

| Açık | Staging çözümü | Korunan sınır |
|---|---|---|
| G01: acente e-posta doğrulamasının süresi dolunca devam | Backend süre sonunu ve ayırt edilebilir hata kodunu döndürür. Form yeniden doğrulamaya geçer; girilmiş alanlar ve yüklenmiş belge referansları korunur. Eski istek cevabı yeni e-postayı doğrulayamaz. | Proof hâlâ 30 dakika; upload sahipliği ve backend doğrulaması değişmez. |
| G02: ilk sözleşme teslimatının üç gün sonra tarama dışında kalması | Yeni imzanın transaction'ı immutable teslimat niyeti oluşturur. Bu niyet gün sayısından bağımsız seçilir; SMTP receipt olmadan teslim edildi sayılmaz. | Eski satırlar null kalır, toplu enrollment yoktur. Aynı shared queue ve exact PDF/idempotency kontrolleri kullanılır. |
| G03: eski Apply teslimat receipt'leri | Opsiyonel salt-okunur okuyucu, imza/session/acente/alıcı/PDF/evidence/SMTP receipt bağlarını ve PDF byte hash'ini doğrular. | Varsayılan kapalı; tablo yoksa hata vermez. Tablo/receipt verisi kopyalanmadı. Çelişkili queue kanıtını eski receipt ile örtmez. |
| G04: sözleşmeye özgü kontrollü gönderim | `off`, render-only `prepare`, exact ID+mailbox `canary`, cutoff sonrası yeni intent için `future`. Shared SMTP sender, DATA öncesinde kapsamı tekrar doğrular. | İkinci kuyruk veya sender yok. Genel email/live gate'leri aşılamaz; durdurulan iş pending kalır. |
| G07: Apply eski oturum timestamp'i | Eski `sessionCreatedAt`, mevcut `issued_at` ile birlikte en erken geçerli başlangıç olarak okunur. | Staging'in mutlak 24 saat sınırı uzatılmaz veya yeniden başlatılmaz. |

Canary/future kapsamı batch limitinden **önce** uygulanır; eski kapsam dışı satırlar seçilen işi aç bırakamaz. Prepare aşamasında PDF'si hazırlanmış satır yeniden seçilerek yeni belgeleri bloke etmez.

## Bilerek geri taşınmayanlar

- G05: Apply'daki sabit TEST sözleşme 47 enrollment/kurtarma script'i genel ürün özelliği değildir. Gerçek veri taşıma sırasında ihtiyaç varsa exact kayıt + ayrı onay + dry-run kanıtıyla ele alınmalıdır. Yeni migration bu kaydı sahiplenmez.
- G06: Eski API içi portal execution/force-reset geri getirilmedi. Staging'in ayrı worker, lease ve operasyon sınırı korunur. Portal credential/provider/canlı submit kabulü ayrıca yapılmalıdır.
- Apply'ın yedi güne uzatılabilir session TTL'i staging'in daha sıkı korumasının yerine geçirilmedi.

## Yapılandırma ve operasyon

Staging için `SIGNED_CONTRACT_DELIVERY_MODE=off`, `SIGNED_CONTRACT_LEGACY_RECEIPTS_READ_ENABLED=false` açıkça ayarlanır. Mevcut SMTP anahtarı ve ayarları korunur; normal email ve genel jobs açılmaz. Mode tanımlanmayan mevcut ortamlarda eski davranış korunur; açık fakat geçersiz mode fail-closed'dur.

Kontrollü gönderim ayrıca `NODE_ENV=production`, normal email/live izinleri, `SIGNED_CONTRACT_SMTP_ENABLED=true` ve aşağıdaki kapsamı gerektirir:

- Canary: `SIGNED_CONTRACT_SMTP_SCOPE=canary`, `SIGNED_CONTRACT_SMTP_CANARY_CONTRACT_ID`, `SIGNED_CONTRACT_SMTP_CANARY_RECIPIENT`.
- Future: `SIGNED_CONTRACT_SMTP_SCOPE=future`, canonical UTC ISO `SIGNED_CONTRACT_SMTP_FUTURE_FROM`. Hem imza hem kalıcı intent bu tarihten itibaren olmalıdır.
- Prepare SMTP/enqueue/notification/teslim edildi işareti üretmez; worker'ın ayrıca çalıştırılmış olması gerekir.
- Off yeni sözleşme gönderimini ve queued sözleşmenin DATA adımını durdurur. Diğer e-posta türlerine yeni modül filtresi uygulamaz; onların kendi gate'leri geçerlidir.

`0153_signed_contract_delivery_intent.sql` yalnız iki nullable alan, pair constraint, partial index ve immutable UPDATE guard ekler. Geçmiş veriye UPDATE yoktur. Canonical staging migration runner exact commit, clean tracked tree, least-privilege migrator, DB kimliği, yedek ve exact ledger prefix gerektirir. Eski image'a rollback bu additive schema ile uyumludur; DB snapshot'ını geri yüklemek gerekmez.

## Doğrulama

Yerel hedefli testler: sözleşme transaction/rollback, durable intent, PDF eşliği, retry/lease/concurrency, SMTP module stop, exact scope, legacy receipt doğrulama, session lifetime, agency proof expiry. Gerçek local PostgreSQL 16'da transaction ile izole migration testi: geçmiş enrollment yokluğu, immutable alanlar, dört günden eski intent, constraint ve rollback PASS. Fixture sonunda tüm schema geri alındı; long-lived kayıtlar değiştirilmedi.

Yayın/build/UI kanıtları tamamlandığında ayrı release raporuna kaydedilir. Mock SMTP kabulü gerçek inbox teslimatı değildir. Önceki SMTP test mailinin ulaşması OTP/davet/sözleşme otomasyon kabulü sayılmaz.

## Gerçek veri aktarımından önce kalan kabul

1. Apply DB/receipt/storage envanteri, ID bağları ve dosya checksum'ları; bu paket veri eşitlemez.
2. Opsiyonel receipt reader'ı ancak gerçek tablo ve izinler incelendikten sonra açma.
3. İş kuyruğu ve alıcı kapsamını görerek OTP/davet/stage/PDF sözleşme için ayrı kontrollü runtime canary; eski backlog'u topluca göndermeme.
4. Portal worker/provider credential ve gerçek submit için ayrı operasyon kabulü.

Bu başlıklar yeni ürün modülü kaybı değil; veri adoption ve dış etki aktivasyon kapılarıdır. Güvenlik envanterinde yeni dosyalar karantinada sınıflandırılmış, dış pilot allowlist'i genişletilmemiştir. Önceden mevcut bağımsız route inventory sapmaları bu işte otomatik kabul edilmez.
