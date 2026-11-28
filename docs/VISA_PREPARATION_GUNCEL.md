# Güncel — Vize Hazırlığı

28 Kasım 2026 · İlk teslim · Staging

- [Vize Hazırlığı yönetimi](https://staging.findandstudy.com/admin/visa-preparation), Katalog ve Akademi menüsü altında. Mevcut yönetici oturumu gerekir.
- [Dört sayfalı TEST Excel şablonu](https://staging.findandstudy.com/api/visa-preparation/workbook/template) ve [Excel dışa aktarımı](https://staging.findandstudy.com/api/visa-preparation/workbook/export) aynı yetkiyle açılır.
- [Staging sağlık yanıtı](https://staging.findandstudy.com/api/health) dağıtım sırasında `staging-20261128T205252Z-c858009a4860` ve `dbConnected=true` döndürdü.
- [Taslak PR #41](https://github.com/findandstudy/Find-And-Study-OS/pull/41) · [Kaynak commit’i](https://github.com/findandstudy/Find-And-Study-OS/commit/ee3db295f91c74fb0b85c4834914d008c0c00da6) · Staging entegrasyon commit’i `c858009a4860cbecea841f31681d215a2db07d79`.

## Teslim edilenler

- **Rotalar ve Kurallar.** Vatandaşlık, ikamet ülkesi, başvuru ülkesi, hedef ülke, vize türü ve konsolosluk bölgesi. Belge zorunluluğu, koşulu ve kaynağı ile sıralı süreç adımları ayrı düzenlenir. Aramada ve filtrelerde gerçek taslak, onaylı ve pasif durumları kullanılır. Kaynak engelleri ve gözden geçirme tarihi listede görünür.
- **Kaynak Kütüphanesi.** Kurum, HTTPS kaynak bağlantısı, metin veya panelden yüklenen PDF, kontrol ve geçerlilik tarihleri. PDF ayrı saklanır ve yetkili indirmede özeti doğrulanır. Testte örnek bağlantılar ve sentetik PDF kullanıldı.
- **Onay ve geçmiş.** Mevcut katalog yönetimindeki roller taslak hazırlayabilir. Taslağı düzenlemeyen bir yönetici yayımlar. Yeni taslak aktif sürümün yanında saklanır. Rota, onaylandığı kaynak sürümlerine bağlıdır. Kaynak süresi geçtiğinde, çelişki işaretlendiğinde veya kaynak sürümü değiştiğinde önizleme durur.
- **Excel.** Rotalar, Kaynaklar, Belgeler ve Süreç Adımları. Satır numarasıyla yeni, güncellenen, değişmeyen, çakışan ve hatalı kayıtlar gösterilir. Uyuşmazlık varken aktarım kaydedilmez. Aktarım yalnız taslak ekler veya değiştirir. PDF dosyaları panel üzerinden eklenir.
- **AI Talimatları ve Test.** Dil, üslup, biçim ve yazım talimatı sürümlenir. Önizleme, onaylı rota, talimat ve ilgili kaynakları gerektiren sentetik bir simülasyondur. Gerçek model kullanımı ve dosya değerlendirmesi sonraki dilimdedir.

## Doğrulama

| Ortam | Kanıt |
| --- | --- |
| Staging tarayıcısı | Dört sekme, Katalog ve Akademi menüsü, taslak filtresi, kaynak düzenleyici ve AI talimatı düzenleyicisi. TEST Excel’i indirildi ve dört yeni satır önizlendi. Rota ile kaynak taslak kaydedildi. Dışa aktarılan dosya yeniden önizlendiğinde dört satır değişmemiş göründü. Onaysız rota için önizleme “Approval required” gösterdi. |
| Staging’de geçici PostgreSQL 16 | HTTP oturumu ve roller, oturum taklidi, CSRF, bağımsız onay, sentetik PDF yükleme ve indirme, Excel çakışması ve idempotency, eşzamanlı kaydetme, onaylı sürümün korunması, tenant izolasyonu ve kritik eksikte tamamlanma engeli. Beş test geçti. Ağ erişimi kapalı geçici veritabanı kullanıldı. |
| Derleme | Altı odaklı birim testi, API ve arayüz TypeScript ve build kontrolleri, 23 dilde anahtar ve yer tutucu eşliği geçti. |
| Staging şema | `0149_visa_preparation_catalog.sql` mevcut staging yedeğinin checksum doğrulamasından sonra, yetkili migration çalıştırıcısıyla eklendi. Ledger 149/149’dan 150/150’ye çıktı ve üç yeni tabloda zorunlu RLS doğrulandı. |

Staging yönetim ekranındaki `TEST-EDUCATION`, `TEST-SOURCE` ve `TEST-INSTRUCTIONS` taslakları örnek olarak duruyor. Yayımlama ve arşivleme doğrulaması staging sunucusundaki izole test veritabanında ayrı sentetik hesaplarla yapıldı.

## İkinci dilimde açık kalanlar

- Application Pipeline’da birden çok aşama, hedef ve kanal ayarı, doğrulanmış alıcı/gönderici ve şablon seçimi. Final Kabul aşaması seçilebilmeli ve mevcut depozito teyidi yeniden istenmemeli.
- Başvuruya bağlı tek dosya, yetkili manuel erişim, mevcut belgeyi kullanma, acente kapsamı, öğrencinin bilgilendirilmiş onay ve gönderim kanıtı.
- İzinli kanıt ve kaynaklardan değerlendirme, kritik eksik engeli, tarih/sürüm/referans içeren ön ve tamamlanmış PDF, aynı aşama ile kanalda davet tekrarını önleme ve izole test taşıyıcısı.

Mevcut Application Pipeline otomasyonu kendi alıcılarını ve teslim kuyruğunu kullanıyor. Vize için sentetik alıcıya ve başvuruya bağlı ayrı teslim ve onay kanıtı henüz kurulmadığından bu otomasyona vize tetikleyicisi bağlanmadı. Gerçek öğrenci, e-posta, WhatsApp ve canlı pilot kapsam dışındaydı. Dağıtım hedefi staging ile sınırlıydı.
