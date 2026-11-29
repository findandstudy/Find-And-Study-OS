# Vize hazırlığı — tüm pipeline aşamalarında yönetim

29 Kasım 2026 · Staging / yalnız TEST

- Lead, Student ve Application aşama düzenlemesinde ortak Vize Hazırlığı aç/kapat anahtarı. Basic Information sonrasında görünür; ayrı kaydetme ve başarı bildirimi vardır.
- Bağımsız pipeline ayarlarında her kayıtlı aşamada aynı bileşen. Yeni pipeline/aşama önce normal yoldan kaydedilir. Visa ayarı ana aşama kaydından ayrı olduğu arayüzde açıkça belirtilir.
- Birden fazla aşama desteklenir. Kimlik `entityType + boardId + stageKey` bileşimidir. Eski türsüz ayarlar yalnız Application sayılır; mevcut eski davet dedup anahtarı korunur. İki bağımsız pipeline aynı aşama kimliğini kullansa da ayar karışmaz.
- API mevcut rol/session/CSRF, tenant, revision/CAS ve audit receipt sınırını kullanır. Etkin core aşama gerçekten ilgili entity_type içinde bulunmalıdır. Bağımsız aşama aynı tenant'ın kayıtlı ve arşivlenmemiş board'unda bulunmalıdır. Silinmiş/arşivlenmiş aşama test aktivasyonunu ve test taşıyıcısını durdurur.
- Bir başvuruya tek dosya korunur. Pipeline seçimi kabul/depozito uygunluğu, güncel ve onaylı kaynak, öğrenci rızası/gönderimi veya belge doğrulamasının yerine geçmez. Gerçek Lead/Student/Application/work-card event writer'ları henüz bu TEST modülüne bağlı değildir; checkbox'ların kaydı gerçek öğrenci erişimi açıldığı anlamına gelmez. Gerçek model/gönderim/pilot kapalıdır.
- Yeni metinler 23 dilde tamamlandı. Mevcut kaynaklar, raporlar ve pipeline durumları değiştirilmedi. Yeni SQL migration yok.

## Test

43/43 odaklı katalog/Excel/HTTP/PostgreSQL/workflow/PDF/admin testi geçti. Yeni senaryo aynı isimli Lead/Student/Application ve iki ayrı board aşamasında kayıt, birini pasifleştirme, bir başvuruya tek dosya, farklı tenant board reddi, arşivlenmiş board reddi ve eski Application uyumluluğunu içerir. API/UI TypeScript ve 23 dil key/placeholder kontrolü geçti.

HTTP test fixture ilavesi: `artifacts/api-server/scripts/visa-workflow-scope-fixture.sql`. Bu bir migration değildir; yalnız marker'lı `127.0.0.1:5437/fasos_visa_workflow_test` disposable kümesinde test sahibi ile hazırlanır. Başka DB/port/user reddedilir. Staging'e uygulanmaz.

Dağıtım ve UI kabul kanıtı `VISA_PREPARATION_GUNCEL.md` içine yazılır. Önceki admin workspace PR #44 korunur; bu değişiklik onun üstüne ayrı branch'tir.
