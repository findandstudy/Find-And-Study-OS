# Öğrenci vize arayüzü — dört kusur düzeltmesi

Kapsam: yalnız staging, mevcut normal TEST öğrenci18 / student12 / application8. Belgeler, raporlar, rıza ve değerlendirme girdileri korunur. Production, gerçek gönderim, sağlayıcı çağrısı ve migration yok.

- Dashboard aynı öğrenci/tür/durum ve aynı object key veya byte içeriğine sahip profil aynasını tek kartta gösterir. Farklı başvurular, belge türleri, durumlar ve içerikler birleştirilmez; kaynak kayıt silinmez. Kart sayıları aynı görünüm üzerinden hesaplanır.
- En güncel rapor özeti belge alanından önce gelir. Rapordaki uzun eksik listesi kapalı ayrıntıdadır. Eksik/yenilenecek belgeler altışar satırlık sayfalardadır; her satırda doğrudan yükleme alanı ve mevcut belgeyi yeniden kullanma ayrıntısı korunur.
- Koşullu unresolved belgeler Unknown gösterir; eksik zorunlu belge ve çelişkili/eskimiş belge durumlarından ayrıdır.
- Final rapor butonu ancak güncel kaynak/evidence/evaluation ve uygulanabilir doğrulanmış gereklilikler tamamlandığında açılır. Eski rapor, tümü N/A veya opsiyonel dosya bunu açamaz. Eksikte görünür açıklama aria-describedby ile bağlıdır; backend son doğrulaması aynen korunur.

Kaynak commitleri:94b01a7d ve3736abc9. Taslak PR59, PR58 üzerine eklenmiştir. Yerel10 saf test ve23 dil SSR PASS; UI typecheck PASS. Son staging build220 frontend +7 admin +115 API =342 PASS,1 disposable DB SKIP. UI/API typecheck ve production build PASS. Bu dilim yalnız frontend olduğundan yeni provider/DB testi veya veri yazımı yapılmadı.

Başlangıç koruma kanıtı: normal öğrenci API’sinde3 kanonik belge, vize dosyasında2 belge ve2 rapor. Yalnız hash ve sayım saklanır; sunucu geçici kanıtı /tmp/staging-visa-process-completion-20261130/student-ux-preserved.json. Belge ya da rapor içeriği bu notta tutulmaz.

## Staging ve aynı hesapta UI kabulü

- Entegrasyon source: b2293d4f5f9b16bee684a1cf2b273940e8355bd0.
- Release: staging-20261130T110331Z-b2293d4f5f9b; image findandstudy-staging-app:editorial-b2293d4f; deploy exit0.
- Mevcut staging paketindeki student-portal-application ve account-password test girişleri cherry-pick çatışmasında korunarak yeni test bunlara eklendi. İlgisiz kod değiştirilmedi.
- Health/dbConnected, aynı DB container,10042:10042/read-only/healthy ve clean staging source deploy kapısında doğrulandı. Gerçek entegrasyon false, email disabled true, jobs false, document provider off, manifest0.
- Kullanıcının açık normal TEST Visa Agency Student oturumu (user18) kullanıldı; impersonation veya rol değişikliği yok.
- Dashboard: pasaport bir kez; final mektubuyla toplam2 kart /1 bekleyen. Kanonik API3 kayıt içerir; profil aynası silinmemiştir.
- Vize: son rapor v2/1.5 üstte, sorun ayrıntısı kapalı.16 belge için1–6,7–12,13–16 sayfaları ve son sayfada pasif Next; Previous için Enter kontrol edildi.
- İkinci sayfada geçmiş pasaport ve ebeveyn yetkisi Conditional · Unknown, doğrudan upload alanları korunur. Zorunlu eksik ve çelişkili belge etiketleri ayrı kaldı.
- Final butonu disabled=true; aria-describedby görünür kritik eksik açıklamasına bağlıdır. Rapor listesi2 kayıt olarak kaldı.
- 390×844 mobil: sayfalama/Unknown/final engeli çalışır; contentWidth375 <= viewport390, yatay taşma yok. Test sonunda viewport resetlendi.
- PDF indirme ve5 sayfalık önizleme çalışır. İndirilen mevcut v2 SHA-256:51ea1978c9249878d6d82245b707d120a22c88a3b8a4b80ab62b2a1d154daaf2; önceki değerle birebir aynı.
- Salt okunur önce/sonra karşılaştırması: STUDENT_UX_DATA_UNCHANGED 3 2 2. Kanonik belgelerin tam API yanıtı ve vize belgeleri/raporları/rıza/gönderim/değerlendirme hash’leri aynı. UI tarayıcı error logu boş.

Host kanıtları önceki görev dizininde: build-student-ux-final.log, deploy-student-ux.log, student-ux-preservation.py ve hash/sayım kaydı. Mevcut output/PDF çıktıları korunmuş, git’e alınmamıştır. Genel CI’nın PR58’den gelen Urduca public SSR/React copy drift engeli bu sekiz frontend dosyasıyla çözülmüş sayılmaz; taslak PR59 merge-ready/production-ready değildir.
