# Staging — legacy audit ve kalıcı iş niyetleri

## 1. Kapsam ve sınır

Apply değiştirilmez. Staging verileri, özel dosyalar ve ayarlar korunur. GitHub CI çalıştırılmaz/yeniden denenmez; yerel ve disposable PostgreSQL kanıtı kullanılır. Yeni dış entegrasyon/otomasyon yetkisi açılmaz.

## 2. Kök neden

Legacy `logAudit` / `writeAudit` yardımcıları hata yutabiliyordu; iş verisi commit olduktan sonra audit başarısız olabiliyordu. Bazı bildirim ve türev güncellemeler yalnız request sürecindeki promise üzerinde yaşıyordu. Process sonlandığında bu niyet kaybolabiliyor; dış servisin cevabı belirsizse kör tekrar mükerrer gönderime yol açabiliyordu.

## 3. Değişiklikler

`transactionAudit.ts` sonucu iş transaction'ı içinde yazar; hata commit'i engeller. Öğrenci/başvuru/belge, rol/şube, finans/fatura, katalog/program, embed, sözleşme şablonu ve diğer seçili yapılandırma yazımlarına uygulanır. Şifre güncelleme, session iptali ve audit tek transaction'dır. Belge fotoğraf projection'ı aynı transaction'da hesaplanır.

`0155` additive migration: kalıcı legacy outbox, dış teslim deneme claim'leri ve kullanıcı/iş bazlı tek in-app bildirim indeksi. İş verisi + audit + outbox aynı transaction'dır. Kuyruk mevcut aktör rolü/aktifliği, öğrenci erişimi/şube ve belge sahiplik bağını yeniden kontrol eder. Claim/lease, sınırlı batch ve 8 deneme vardır. Belirsiz dış teslim `review` durumuna gider; otomatik yeniden gönderilmez. Mevcut kanal, recipient, privacy ve runtime kapıları korunur.

Bu, uygulama seviyesinde legacy dayanıklılık düzeltmesidir; tenant foundation rollout'u veya tüm sistemi kapsayan exactly-once dış servis garantisi değildir.

## 4. Doğrulama

Gerçek disposable PostgreSQL üzerinde HTTP audit fault injection, password/session rollback, application/finance/intent birlikte commit, process kesintisi sonrası retry, in-app dedup, aktör/recipient iptali, rol/şube değişikliği, belirsiz dış teslim ve deneme sınırı sınanır. Workspace typecheck, mevcut güvenlik/regresyon ve belge sahiplik/silme/finans koridorları tekrarlanır. Kesin kaynak ve sonuçlar yayın sonrası kanıt kaydına eklenir.

## 5. Yayın planı

Canonical Git kaynak, migration source-byte doğrulaması, güncel backup + izole restore testi, reserved notification key preflight; 155→156 ledger yükseltmesi. Yalnız staging app container değiştirilir. Başarısız sağlık kontrolünde önceki image/config geri alınır; additive migration geri silinmez. Korunan iş tabloları ve özel dosyalar öncesi/sonrası hash ile karşılaştırılır.

## 6. Kalan borcun yorumu

Legacy helper çağrı sayısının sıfır olmaması tek başına açık anlamına gelmez: login/deny/export teşhisleri, dış provider sonuç özetleri ve mevcut domain receipt'leri bu envanterdedir. Bununla birlikte kalan otomatik lead atama/AI extraction, bazı import/translation/portal yardımcıları ayrıca transaction/outbox incelemesi gerektirir. Bu paket tüm legacy yazarların veya dış servislerin dönüşümünün bittiğini iddia etmez. Yeni outbox/audit yardımcıları mevcut tenant-writer quarantine sınıfında kalır.

## 7. Yayın sonucu

Henüz yayın kanıtı eklenmedi. Bu bölüm yalnız gözlenen sonuçlarla güncellenecek.
