# Vize Hazırlığı — ikinci dilim uygulama sırası

Yetki: 29 Kasım kullanıcı talebi. Yalnız staging/sentetik veri; production, gerçek öğrenci verisi, gerçek mesaj, canlı pilot yok. İlk dilim ee3db295/507c03ef korunur. Ayrı branch: codex/staging-visa-workflow-20261129.

## Kanıtlanan başlangıç

- `lib/api-zod/src/visaPreparation.ts`: TEST kodları, rota/kaynak/talimat sürümleri; dosya/onay/rapor sözleşmesi yok.
- `src/lib/visaPreparation/catalog.ts`: bağımsız yayın, kaynak-sürüm pinleri, eski/çelişkili kaynakta engel; preview simülasyon.
- `src/lib/visaPreparation/store.ts`: staging/local DB hedefi ve fas_app bağı; transaction-local tenant RLS.
- `0149_visa_preparation_catalog.sql`: katalog, kaynak PDF ve yayın receipt tabloları; öğrenci dosyası veya outbox yok.
- `src/routes/visaPreparation.ts`: yalnız mevcut admin oturumu; öğrenci/acente portal route'u yok.
- `EditStagesDialog.tsx`: application aşamasında mevcut WhatsApp/e-posta seçimleri var; vize hazırlığı bağı yok. Gerçek bildirim kuyrukları yeniden kullanılacak bir gönderim yetkisi değildir.

## Sıra ve kapılar

1. Saf domain sözleşmesi: sentetik application kimliği, tek aktif dosya/seçim, aktivasyon kanıtı, aşama kuralı/kanal, owner/agent grant, öğrenci consent+submission, belge sürümü/provenance, koşullu kontroller, deterministik TEST skor politikası, immutable rapor. Saf negatif testler geçmeden2'ye geçme.
2. Ayrı RLS persistence ve API: yalnız sentetik namespace, güncel session/yetki, revision/idempotency/audit, aynı transaction içinde mock bildirim receipt'i. Disposable PostgreSQL/HTTP ile izolasyon, revoke, tekrar, yarış ve rollback testleri geçmeden3'e geçme. Sayısal skor ağırlıkları gerçek ürün için onaylanmış sayılmaz; TEST-SCORE-1 yalnız sentetik demonstrasyon.
3. Mevcut admin/pipeline ve öğrenci/acente tasarımına arayüz entegrasyonu. Kural/gönderici/şablon mevcut merkezlerden seçilir; yeni şablon editörü kurulmaz. Fixture portalında onayı admin/acente veremez. Tüm23dil, RTL, mobil, loading/error/retry.
4. Ön/final rapor: gerçek PDF, tarih/sürüm/ref, source/rule/score snapshot, limited identity, sensitive-data allowlist, güncel yetki kontrollü download. Eski byte/hash korunur; güncellik yeniden kontrol edilir. İngilizce asıl ve sunum dili aynı değerlendirmeden. PDF render/görsel/taşma testleri.
5. Aşama tekrarları ve test taşıyıcısı: uygunluk/alıcı doğrulama/izin/suppression, stage/channel/event dedup, config/source/selection değişiminde iptal. Hiç SMTP/WhatsApp çağrısı yapma; gerçek kuyruklara vize mesajı ekleme.
6. Exact staging migration/release kapıları; önce backup/restore ve ledger kimliği. Gerçek UI sentetik örnekle kanıt. Sonra üçüncü göz olarak K01–K17/EK01–EK12 matrisi, yetki/veri çıkışları ve hata toparlanmasını yeniden incele; bulguları kapat.

Güncel sayısal migration namespace'i staging ledger ile ayrıca doğrulanacak. Yerelde mevcut son migration0149; blog hattında0150 mevcut. Çakışma/gap yaratmadan0151 yalnız exact staging prefix üzerinde hazırlanacak. Canlı migration bu plan dosyasının oluşturulmasıyla otomatik çalıştırılmaz.

## Canlı olmayan sınır

Gerçek applicant verisi ve gerçek iletişim/pilot hiçbir aşamada açılmaz. Sentetik akışın tamamlanması gerçek vize kurallarının doğruluğu, normatif uzman incelemesi, gerçek OCR doğruluğu, sağlayıcı hukuku veya production-ready iddiası değildir. Kaynak taraması/model arızası bilinmeyen olarak kalır; vize sonucu tahmini üretilmez.
