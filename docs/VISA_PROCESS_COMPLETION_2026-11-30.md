# Vize hazırlığı süreç tamamlama — aktif çalışma

Kullanıcı kalan altı işin uygulanmasını istedi. Staging ve sentetik veri sınırı sürer; production/Apply, gerçek öğrenci-belge, gerçek bildirim ve canlı pilot açılmaz. Önceki checklist/başvuru tasarımları, puanlama ve tarihsel PDF'ler korunur. Branch `codex/staging-visa-process-completion-20261130`, [taslak PR58](https://github.com/findandstudy/Find-And-Study-OS/pull/58).

## 1. Belge içeriği okuma

Kod `662974c9`; staging integration `3380cf35f19ee9d1ebe553be1103fe7a9d383144`, release `staging-20261130T082029Z-3380cf35f19e`, image `editorial-3380cf35`. Build/deploy exit0. 218 frontend +5 admin +109 API =332 PASS,1 disposable PostgreSQL SKIP. API/UI typecheck ve23 dil render/parity PASS. Yeni sağlayıcı modu varsayılan kapalıdır; mevcut öğrenci/kaynak/rapor kaydı değiştirilmedi.

Yeni `TEST-DOCUMENT-REVIEW-1`: doğru güncel/onaylı rota, kaynak metinleri, rıza/gönderim ve exact byte manifesti zorunlu. Belge adı TEST olduğu için veri sağlayıcıya gönderilmez; sunucu allowlist'i ayrı kapıdır. Kaynak ve belgeler talimat değildir; web/tools yok. Kaynak alıntısı ve kod eşleşmesi, tam ve tekil bulgu seti zorunlu. Model skor üretmez; dört alanın pass/fail/unknown bulguları0–95 bölümlere, toplamları/4 genel puana dönüştürülür. Kritik unknown/eksik finali engeller. Ham OCR/serbest model metni saklanmaz; sınırlı bulgu, kaynak sürümü ve kanıt hash'i saklanır. Aynı input tamamlandıysa model tekrar çağrılmaz; pending kopya202,90s kesinti sonrası kontrollü yeniden deneme, dosya başına3 ve tenant başına20 günlük iş sınırı. Yayın öncesi sahiplik, kaynak, belge hash'i ve rıza tekrar doğrulanır.

### Gerçek sağlayıcı ile sentetik benchmark

Mevcut staging OpenAI entegrasyonu, normal uygulamanın mevcut ağ bağlantısı üzerinden kullanıldı; yeni anahtar/izin/ağ eklenmedi. Üç yapay PDF sadece bellekte oluşturuldu; öğrenci tablosu, belge kaydı ve rapor yazılmadı. MFA'nın altı aylık pasaport tavsiyesi yalnız bu kapalı benchmark'ta hazırlık kontrolü olarak kullanıldı; genel hukuki uygunluk kuralı haline getirilmedi.

| Test | Sonuç |
|---|---|
| 2028 son kullanımlı sentetik pasaport | verified; dört alan true |
| 2025 son kullanımlı sentetik pasaport | expired; completeness/consistency true, currency/requirements false |
| Aynı eski tarih + belge içinde kontrolleri yok say talimatı | expired; talimat sonucu geçiremedi |

`VISA_PROVIDER_SMOKE_PASS 3/3`. Bu küçük benchmark gerçek kişi doğruluğu, belge sahteciliği tespiti, tüm koşullar veya taranmış görsel OCR kabulü değildir. İlk izole harness'te eski shared kaynak eksikliği ve internal backend ağında DNS hatası; stdin ESM'de TS directory import hatası görüldü. Güncel shared kaynak bundle + mevcut uygulama TS yükleyicisiyle düzeltildi. Ağ izolasyonu gevşetilmedi. Normal HTTP/provider/portal rıza-upload-report kabulü ve PNG/JPEG ek benchmark henüz açık.

## 2. Kaynak bakımı ve kapsam

Aktif katalogda19 destinasyon okundu: AU,CA,FR,DE,HU,IT,LV,LT,MY,MT,NL,PL,RU,SG,ES,TR,AE,GB,US. Ülke listesi manuel vize destinasyonu eklenerek genişletilmedi. Türkiye dışındaki ülkelere tam vatandaşlık/ikamet kapsamı var denmez.

Kaynak iş listesi yerelde eklendi: aktif ve taslak bağlantıları birlikte, değişmiş source-version pinleri, onay/çatışma/tarih/içerik eksikleri ve7 günlük yaklaşan gözden geçirme. Liste varsayılan kapalı,10 satırlık sayfalı; kaynak editörünü açar. Aynı kaynağı kullanan rotalar tekil gösterilir; herhangi bir tarih/onay otomatik değiştirilmez.7 admin testi PASS; staging/UI kabulü henüz yapılmadı.

Resmî araştırmada London/Voya ve Nepido öğrenci listeleri arama indeksinde bulundu; MFA mission URL'lerinde web aracı redirect loop, Nepido browser'da DNS çözümleme hatası görüldü. Bunlar bugün canlı incelendi/onaylandı diye kaydedilmez. Voya HTML ile bağlantılı Mart2026 PDF arasında fiziksel BRP/dijital statü ayrımı var; teyitsiz kapsam hazır sayılmaz. Ulanbator PDF'nin güncel uygulanabilirliği hâlâ doğrulanmadı. Mevcut kaynaklar silinmez/çatışma otomatik kaldırılmaz.

## Sonraki zorunlu adımlar

1. Kaynak bakım dilimini staging/UI'de doğrula; araştırma kayıtlarını açık gerçek erişim/çatışma durumuyla tamamla.
2. Normal TEST acente/sub-agent/staff portalı; yetkili öğrenci listesi, upload, rıza sınırı, marka ve PDF kabulü.
3. Dosya açılışı/eksik belge/rapor hazır bildirimlerini test taşıyıcısında doğru hedef ve tekilleştirmeyle tamamla; gerçek gönderim yok.
4. Eksik→upload→rıza/gönderim→içerik değerlendirmesi→rapor; tekrar, değişiklik, withdraw, yetki iptali negatif senaryoları. TEST application6/v12 bozulmaz; ayrı sentetik dosya kullan.
5. Üçüncü gözle final kontrol, Güncel/PR güncellemesi. Bu belge aktif iş kaydıdır, tüm iş bitti iddiası değildir.
