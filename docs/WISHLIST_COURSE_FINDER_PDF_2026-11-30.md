# Wishlist — Course Finder görünümü ve PDF

Kaynak: [taslak PR66](https://github.com/findandstudy/Find-And-Study-OS/pull/66), kod `67205ce35e6ffe81156018f29cf4f745926e9984` ve öğrenci profil aktarımı `93ce977c68ac1d2c125185fa8f46525bf7466a10`. **Staging'e dağıtıldı:** son source `850fdf46dc97b550c53f32650f250c451cd5ecc2`, release `staging-20261130T154159Z-850fdf46dc97`. Önceki staging `5a137a93` üzerine toplam beş frontend/test dosyası ve profil düzeltmesi; API/schema/migration/rol farkı yok.

## Değişiklik

- Kart görünümü Course Finder'ın doğrudan ortak ProgramCard bileşenini kullanır; alternatif bir kart şablonu tutulmaz. Mevcut Course Finder kullanımı için ek işlem slotu opsiyoneldir.
- Liste aynı görsel yapıya uygun logo/program/süre, okul, derece, ülke/şehir, dil, ücret/enrolment, intake, durum ve işlem sütunları taşır.
- Program/okul detayları ve başvuru açma mevcut Course Finder diyaloglarıdır. Bir başvuru oluşturulmaz veya gönderilmez; normal diyalog ve mevcut sunucu yetkileri geçerlidir.
- CSV/Excel çıktısı kaldırılır. Seçilen kayıtlar Course Finder'ın aynı generateProposalPdf oluşturucusuyla, tenant logosu/renkleri, karşılaştırmalı ücretler ve seçilen eğitim düzeylerinin belge listesiyle PDF olur. Öğrenci komisyonu ve hizmet bedeli gizlidir; ücret ayarlama yetkisi eklenmez.
- Zengin veriler mevcut role-filtered Course Finder endpointinden sadece görünür/seçilen sayfa için alınır: en fazla100 ID,4eşzamanlı istek, kullanıcı+dil+program cache anahtarı. Bütün katalog indirilmez. Yanlış ID cevabı reddedilir; PDF'de eksik program sessizce atlanmaz.
- Süresi dolmuş fiyat, zengin katalog cevabıyla tekrar canlandırılmaz. Liste/kart tercihleri, kişisel sıralama, scoped seçim, kaldırma/Undo ve hesap değiştirme sınırları korunur.

## Yerel kanıt

-12 Wishlist +26 mevcut PDF/branding =38PASS. Sayfa sınırı, dört istek concurrency, sıra, yanlış ID, eski fiyat ve gizli ticari alanlar denetlendi.
-23dil key/placeholder, TypeScript ve Vite production build PASS; mevcut sourcemap/bundle-size uyarıları sürer.
-Sentetik UI: Course Finder kartı, zengin liste, ortak detay diyaloğu ve yalnız iki seçili programla PDF indirme PASS. Fixture'da uygulama takvimi endpointi bulunmadığından detay penceresinin takvim alanı test ortamı hata durumu gösterir; bunu staging hatası sayma.
-PDF iki sayfa Poppler ile render edildi ve görsel incelendi. PDF.js metin kontrolü yalnız Program2+Program3, Program1yok, Passport checklist var, commission/service fee yok doğruladı. Sentetik marka logosu yerine güvenli initials fallback kullanılır; gerçek staging logo kontrolü ayrıca yapılır.

## Dağıtım kabulü

- Son integration850fdf46 tam sunucu build:232+22+115=369PASS,1DBSKIP,0FAIL; TypeScript/i18n/23dilSSR/build PASS. API dist SHA-256 `de80b926534930d15c40a1998bfe83e598733feffb5e9845a1554d5b465f107f` öncekiyle aynı.
- App-only deployexit0; DB container kimliği/start zamanı aynı; clean source, UID/GID10042, read-only rootfs, healthy. Gerçek entegrasyon/email/jobs kapalı/Journeyoff. Production/Next/migration yok.
- Normal student18/student12 aynı6 favoriyle liste/kart, doğru ücret/intake/durum, seçili6 PDF indirme PASS. PDF Find & Study logosu ve marka renkleriyle tek sayfada6 programı gösterir; final18:42 çıktısı Poppler ile tekrar render edilip incelendi. Bu programların Grade9/10/11/12 düzeylerinde katalog gerekliliği dönmediğinden belge listesi uydurulmadı; sentetik configuredBachelor testi iki sayfada checklist'i kanıtlar.
- Ortak ApplyDialog'da tam auth user aktarımıyla TEST Visa Agency Student adı ve e-postası doğru; Continue to Documents normal mevcut upload kutularını açtı. Başvuru gönderilmedi, belge yüklenmedi veya öğrenci eklenmedi.
- Dar ekran gerçek DOM375px: kart tek sütun/pageWidth375, liste1123px yalnız kendi scroll alanında/pageWidth375. Viewport resetlendi. Bu görünüm242952ad'da ölçüldü; sonraki850fdf46 yalnız profil props düzeltmesidir.
- Dağıtım sonrası katalog hash `40e1ef705eabf2fed2adbdb6c0ba297018b78fdc45b2c70c0c7feab34528f033`, workflow hash `c107a1d461e102b0900d1508b138132120cc20a69a2cdb060497d5cf413578ae` aynı.38rota/140kaynak, app6 12rapor ve app8 2rapor korunur. Vize PDF6 `cc1a21e44933277b51d52d09712700f11d08f94e7cb3353a0516707938cd7a44` ve PDF8 `51ea1978c9249878d6d82245b707d120a22c88a3b8a4b80ab62b2a1d154daaf2` aynı.
- Kod67205ce3 Convergence46451749141/Institution46451747903/Portal46451748503 SUCCESS. Son kod93ce977c için Institution46452771659 ve Portal46452771553 SUCCESS; Convergence46452771662 Linux/Windows/ikiPostgreSQL dört job SUCCESS doğrulandı. IntegrationheadCI kanıtıyla karıştırılmaz.
