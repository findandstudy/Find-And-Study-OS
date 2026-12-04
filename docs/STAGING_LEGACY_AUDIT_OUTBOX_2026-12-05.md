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

Legacy helper çağrı sayısının sıfır olmaması tek başına açık anlamına gelmez: login/deny/export teşhisleri, dış provider sonuç özetleri ve mevcut domain receipt'leri bu envanterdedir. Bununla birlikte kalan otomatik lead atama/AI extraction, bazı import/translation/portal yardımcıları ayrıca transaction/outbox incelemesi gerektirir. Bu paket tüm legacy yazarların veya dış servislerin dönüşümünün bittiğini iddia etmez. Yeni outbox/audit yardımcıları mevcut tenant-writer quarantine sınıfında kalır. `dead/review` kayıtları operatör incelemesi gerektirir; bu pakette ayrı bir kuyruk yönetim ekranı veya otomatik belirsiz dış teslim tekrar denemesi açılmadı.

## 7. Yayın sonucu

Kaynak `c7e1a5e9847dd55c516c9f72c872f1b11c7a9d80`, release `staging-20261204T215835Z-c7e1a5e9847d`. [Taslak PR #100](https://github.com/findandstudy/Find-And-Study-OS/pull/100); merge yapılmadı. GitHub CI başlatılmadı/yeniden denenmedi.

- Güvenlik zinciri: **432/432** Node testi; ayrıca audit contract kontrolü PASS.
- Gerçek disposable PostgreSQL HTTP/transaction koridorları: **60/60**. Audit ve outbox insert fault, password/session rollback, tekrar/yarış, kaynak sınırları dahil.
- 156 migration dosyası canonical Git byte'larıyla eşleşti. Fresh 156 kurulumu, kanonik 155→156 yükseltme ve 156 replay PASS.
- Workspace typecheck, API build, tenant-writer ve legacy-role inventory PASS. Writer quarantine/allowlist gevşetilmedi (251/251 sınıflı dosya; dış allowlist 0).
- Staging imajında UI build **246/246**, i18n **23 dil** PASS.
- Yayın sonrası anonim + beş mevcut sentetik rol hesabında **96/96** erişim kontrolü PASS. Bunlar GET ve test login/logout kontrolleridir; gerçek iş verisi değişikliği yapılmadı.
- Staging outbox testi: aynı sentetik niyet **2** kez işlendi, **1** in-app notification, **0** dış teslim claim'i. Bildirim ve audit kaydı admin UI'da görüldü. Belge ekranı 24 belge / 2 başvuru durumunu korudu; finans ekranı ayrı dövizleri korudu. Gerçek provider gönderimi yapılmadı.
- Önce/sonra **31 iş tablosu + 374 özel dosya** hash eşliği PASS. Env ayarlarında yalnız release/image kimliği değişti. Diğer container kimlikleri değişmedi; Apply'a müdahale edilmedi.
- Güncel backup `staging-backup-20261204T215012Z-33e33f41`; network-none izole DB restore testinde 10 korunan tablo eşleşti. Offsite/storage restore tatbikatı iddiası yok.
- Sınırlı HTTPS smoke: 54/54 yanıt HTTP 200, en fazla 3 eşzamanlı istek. Bu kapasite/yük sertifikası değildir.

Kanıt: [release-evidence.json](../output/legacy-audit-outbox-20261205/release-evidence.json), [yerel sonuçlar](../output/legacy-audit-outbox-20261205/final-results.json), [rol erişimi](../output/legacy-audit-outbox-20261205/live-access.json).
