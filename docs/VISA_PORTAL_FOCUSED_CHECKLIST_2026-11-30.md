# Öğrenci vize belgeleri — odaklı düzen

Kapsam yalnız `VisaPortalCase` belge sunumudur. Eksik veya yenilenmesi gereken zorunlu/uygulanabilir koşullu belgeler, son rapordan önce **Documents to add** alanında doğrudan mevcut upload/reuse kontrolleriyle görünür. Sağlıklı güncel checklist'te eksik yoksa bu açıkça yazılır. Metadata hatası/yüklenmesi, boş checklist ve eski kaynak durumu yanlış tamamlık üretmez.

Mevcut, isteğe bağlı ve uygulanmayan belgeler varsayılan kapalı checklist altında kompakt satırlardır. Her satırın ayrıntısı açıldığında eski değiştirme/bağlama/açıklama kontrolleri korunur. Mobilde uzun ad ve açma oku aynı satır düzeninde kalır; metin sarılabilir. Native disclosure klavye ile kullanılabilir. 23 dilde sıfır-eksik metni eklendi; RTL için fiziksel sol/sağ boşluk eklenmedi.

Kaynak kod: `9b2fa80a`, mobil düzeltme `3d06bb6e`; [taslak PR57](https://github.com/findandstudy/Find-And-Study-OS/pull/57). Puanlama, PDF, rıza, backend, yetki, veri ve önceki başvuru ekranları değişmedi. Yeni değerlendirme, belge sürümü veya rapor oluşturulmadı.

Yerel typecheck, diff check ve 23 dil parity/render PASS. Render senaryoları: zorunlu eksik dosya, süresi geçmiş dosya için doğrudan upload, sağlıklı sıfır-eksik, mevcut/isteğe bağlı kompakt gruplama, kapalı liste, rapordan önce yerleşim, eski kaynakta yanlış tamamlık olmaması, agent rıza sınırı.

Tamamlanmış TEST application6'yı eksik göstermek için mevcut belgeler silinmez veya bağlantıları kaldırılmaz; eksik/yenileme senaryolarının kanıtı sentetik render fixture'larıdır.


Staging integration: bc358ea8bfffb08b5fc6e28c11ceb4a0f1db5a90; release staging-20261130T075246Z-bc358ea8bfff; image editorial-bc358ea8. Build/deploy exit0. API/shared kaynak farkı yok; API dist doğrulanmış önceki image'dan korundu. UI typecheck/build, 218 frontend +5 admin +104 API =327 PASS, bir disposable-PostgreSQL testi SKIP; 23 dil render ve key/placeholder parity PASS. Health/dbConnected, nonroot/read-only/healthy, aynı DB container ve gerçek gönderim kapalı bayrakları deploy betiğinde doğrulandı.

Normal TEST user15/student11/application6 ile UI kabulü: eksik alanı rapordan önce,16 sağlanan/0 zorunlu eksik, açık sıfır-eksik açıklaması, varsayılan kapalı16 satır. Açıldığında kompakt satırlar; tek satır ayrıntısında Upload/Explain korundu. Enter ile kapatma geçti.390px mobilde uzun adların oku aynı satırda kaldı; document scrollWidth375/viewport390, yatay taşma yok. Viewport sıfırlandı; reload sonrası liste yine kapalı. Son raporv12, dört bölüm95/genel95,12 rapor geçmişi ve checked/disabled rıza kaydı korundu; v12 PDF önizleme1/4 açıldı. Mevcut TEST belgeleri, onay, rapor ve başvuru kayıtlarında mutasyon yok. Production/Apply, migration, gerçek öğrenci/belge/model/mesaj yok.
