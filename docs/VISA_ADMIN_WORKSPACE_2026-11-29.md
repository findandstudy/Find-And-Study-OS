# Vize Hazırlığı — yönetim ekranı ve ürün sınırı

29 Kasım 2026 · Staging / sentetik veri

## Ürün modeli

Bu bir vize başvurusu veya ücretli danışmanlık portalı değildir. Mevcut başvurusunda final kabulü alınmış öğrenciye hazırlık desteğidir. Mevcut süreçte final kabulün içerdiği depozito teyidi tekrar istenmez. Kaynak toplama işi ile öğrencinin değerlendirilmesi ayrıdır. Değerlendirme yalnız onaylı rota ve geçerli kaynak sürümleriyle yapılır; web araması yapmaz.

## Yönetim ekranı

- **Genel bakış:** kayıtlı/rotalardan türetilmiş destinasyonlar, onaylı ve güncel tam rotalar, belge gereklilikleri, ilgilenilmesi gereken kaynaklar. Sayılar gerçek katalogdan hesaplanır; tahmini küresel kapsam yüzdesi yoktur.
- **Destinasyonlar:** rotası olmasa da ülke kaydı, görünen ad, iç not, hazırlığı duraklatma. Kaydetme CAS/revision ve metadata geçmişi kullanır. Bu kayıt kural onaylamaz; ülkenin tüm vatandaşlıklar için hazır olduğunu göstermez.
- **Rotalar:** vatandaşlık, ikamet, başvuru ülkesi, destinasyon, vize türü ve konsolosluk kapsamı. Ülke seçicileri yerelleştirilmiştir. Yayımdaki sürüm yeni taslak tarafından ezilmez.
- **Belge gereklilikleri / Süreç adımları:** aynı kanonik rotanın ayrı görünümleri ve odaklı editörleri. Zorunlu/koşullu/isteğe bağlı belgeler, koşulları ve kaynak kodları; sıralı açıklamalı süreç adımları. Başka bir veri kopyası üretilmez.
- **Kaynaklar:** kurum, URL, metin/PDF, kontrol ve geçerlilik tarihi. Devlet kurumu, konsolosluk ve yetkili sağlayıcı ayrımı. Yetkili sağlayıcı onaylanırken ayrıca resmî yetkilendirme referansı gerekir; bir URL bulunması tek başına yetkiyi doğrulamaz, bağımsız inceleme korunur. Eski kaynakların türü uydurulmaz.
- **AI ve test:** mevcut sürümlü talimat, bağımsız onay ve sentetik önizleme. Ürün erişim, belge tekrar kullanımı, onay, rapor ve skor kuralları görünür. Partner logosu desteği henüz bağlı olmadığı için bekliyor olarak işaretlidir.
- **Excel:** önceki dört sayfa korunur; isteğe bağlı Destinasyonlar sayfası eklenmiştir. Kaynaklar iki yeni isteğe bağlı sütun içerir. Eski sekiz sütunlu kaynak dosyaları kabul edilir ve mevcut yetki metadatasını silmez. Kural/kaynak değişiklikleri taslaktır; destinasyon kaydı operasyonel metadatadır. Hata/çakışma/tekrar/roundtrip ve satır numarası korunur.
- **Hazırlık akışı:** mevcut TEST aşama, onay, belge ve rapor test ekranı ayrı kalır; gerçek öğrenciler için açılmaz.

## Puan ve rapor

Yeni TEST değerlendirme politikası `TEST-SCORE-2-CAP95`: toplam hazırlık puanı en fazla 95/100. Alt alanın belge tamamlığı %100 olabilir; toplam puan bunu aşmaz. Skor vize sonucu/olasılığı değildir. Kritik eksik puandan bağımsız biçimde tamamlanmayı engeller. Eski indirilen raporlar ve frozen snapshot'lar yeniden yazılmaz; yeni politika mevcut giriş hash'ini değiştirir ve yeni değerlendirme ister.

Öğrencinin izinli kendi belge seti yeniden kullanılmalı, yalnız eksikler istenmeli; belge bulunması doğrulanmış belge anlamına gelmez. Öğrencinin bilgilendirilmiş onayı ve gönderimi olmadan AI başlamaz. PDF kişisel belge görselleri/pasaport/banka bilgisi içermez. Gerçek bireysel/agent/sub-agent marka çözümleyicisi bu teslimde bağlı değildir; mevcut TEST rapor markası korunur.

## Ölçekleme ve kalanlar

- Destinasyon temel kuralları ve vatandaşlık/ikamet/konsolosluk istisnalarını miras alan ayrı sürümlü kural paketleri sonraki veri modelidir. Şimdiki pilot katalogda 200 rota/4 MiB güvenli sınırı vardır; bunun 40×180 ülke kombinasyonunu üretimde taşıdığı iddia edilmez. Sınırlar kaldırılarak ölçek sorunu gizlenmedi.
- Her 180 ülke için ayrı kopya üretmek yerine resmî kaynağın gerçekten ortak olduğu kurallar temel pakette, farklar tam rota istisnasında tutulmalıdır. Kaynağın açık kapsamı olmadan vatandaşlık genellemesi yapılmaz. Bu kalıtım motoru henüz uygulanmadı.
- 30–40 destinasyonun gerçek kaynakları bu teslimde toplanıp onaylanmadı. Bilinmeyen veya güncel olmayan rota değerlendirmeyi durdurur.
- Gerçek final kabul writer'ı, gerçek belge/OCR ingest'i, gerçek öğrenci portalı/onayı, partner marka çözümleyicisi ve gerçek sağlayıcı gönderimleri henüz bağlı değildir. Canlı pilot açılmadı; gerçek e-posta/WhatsApp kapalıdır.

## Doğrulama

41/41 odaklı test: 9 katalog/Excel, 12 workflow domain, 3 PDF, 3 admin/i18n ve PostgreSQL/HTTP alt testleri. Yetki, CSRF, tenant izolasyonu, stale revision, idempotent metadata, geçmiş, kaynak yetki referansı, eski Excel, yeni Excel roundtrip, pasife alma, yayımdaki rota/yeni taslak ayrımı ve skor 95 sınırı dahil. API/UI TypeScript ve 23 dil key/placeholder kontrolü geçti. Dağıtım ve görsel kabul sonucu Güncel notuna ayrıca yazılır.

Önceki içerik/SEO işi ve diğer açık değişiklikler bu worktree'e karıştırılmadı. Önceki vize ikinci dilimi PR #43 / `7df3c947`; bu iş onun üzerine ayrı feature branch'tir.
