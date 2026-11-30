# Öğrenci profil ve belge navigasyonu — 30 Kasım 2026

## Düzen

Öğrenci sidebar sırası Dashboard, Wishlist, My Profile, My Documents, My Applications, Course Finder, Visa Process, Messages; ayrı Account grubunda My Account. Visa Process mevcut sunucu erişim cevabı enabled olduğunda görünür, diğer öğrencilere erişim açılmaz. Agent menüsü ve diğer roller değişmez.

- `/student/profile`: önce eski Profile kişisel bilgi kartı, ardından Student Info kayıt/pasaport/eğitim alanları. Mevcut kaydetme ve avatar işlemleri korunur.
- `/student/documents`: eski Documents içeriği; belge listesi/indirme/yükleme, checklist ve eksik belge talepleri aynı bileşen ve API'lerle.
- `/student/account`: yalnız Language ve Security; sayfa başlığı Settings. Alt hesap menüsündeki Profile & Settings öğrenci için Settings olur.
- Dashboard Upload Document doğrudan My Documents'a gider. Eksik profil uyarısı yeni My Profile konumunu söyler. 23 dil eşliği korunur.

Veri kopyalanmaz/taşınmaz; yalnız mevcut self-owned arayüzler ayrı route'lara ayrılır. Yeni backend, endpoint, DB/migration, rol grant'ı, consent, model veya dış mesaj yoktur. Üç sayfa mevcut StudentShell/ProtectedRoute altında kalır. Production/Next değişikliği yoktur.

## Kaynak ve doğrulama

Taslak [PR68](https://github.com/findandstudy/Find-And-Study-OS/pull/68), feature kod `95080eaf8a4a805faa878f280c7a711adcb4fc67` + `b82f85520e9686d59cfe8d428181cffc4793f774`.

Staging baseline `0166fa9eaf6a291059c32205919d15b4fa29056c` korunarak integration `68571f10b4e9142187bcc71787706bde16a96ce6` hazırlanır. Account'taki çakışma yalnız eski sekme barındaydı: yeni profile koşullu bölümü alınırken mevcut full-width, RTL ve AccountPasswordForm korundu. API/lib/deploy dosya farkı yoktur.

Yerel ilk dil eşliği ve son dil eşliği PASS (23 dil); TypeScript PASS; mevcut dashboard/account/upload-finalization regresyonu 12 PASS (19 upload consumer kontrolü dahil). Writer239/3076/0allow/239quarantine ve legacy-role89/1016/errors0; sınıflandırma veya güvenlik kapısı değiştirilmedi.

## Staging kabulü

Son source `68571f10b4e9142187bcc71787706bde16a96ce6`, release `staging-20261130T173042Z-68571f10b4e9`, image `findandstudy-staging-app:editorial-68571f10`; BUILD_OK/DEPLOY_OK. 233frontend+22visa+115API=370PASS,1DBSKIP,0FAIL; typecheck/build/23dil PASS. API dist aggregate `de80b926534930d15c40a1998bfe83e598733feffb5e9845a1554d5b465f107f` aynı. App-only/sameDB/nonroot/read-onlyrootfs/healthy ve exact-remote-head/rollback kapıları korunur.

Normal student18 UI: sidebar exact sıra; My Profile kişisel kart+Student Record/pasaport/eğitim; My Documents üçbelge, Upload Document penceresi/Cancel ve final kabul PDF indirme; My Account yalnız Language/Security, mevcut AccountPasswordForm; footer Settings PASS. Profil ve Settings 390px ekran taşması yok; Documents390px sayfa taşması yok, tablo kendi içinde547px yatay kayar. Viewport resetlendi, My Profile açık bırakıldı. UI error log boş. Kaydetme/upload/passwordchange/mesaj/model veya başvuru submit çalıştırılmadı. Test sırasında Wishlist kullanıcının mevcut iki favorisiyle gözlendi; favori yazımı yapılmadı.

Katalog/workflow önce-sonra aynı:38rota/140kaynak; app6 12rapor/app8 2rapor. Kataloghash `40e1ef705eabf2fed2adbdb6c0ba297018b78fdc45b2c70c0c7feab34528f033`, workflowhash `c107a1d461e102b0900d1508b138132120cc20a69a2cdb060497d5cf413578ae`. App6v12PDF `cc1a21e44933277b51d52d09712700f11d08f94e7cb3353a0516707938cd7a44`, app8v2PDF `51ea1978c9249878d6d82245b707d120a22c88a3b8a4b80ab62b2a1d154daaf2` aynı.

Code head b82f8552 exact CI: Convergence46473463055, Institution46473462986, Portal46473463117 tamamıSUCCESS. Integration staging kanıtı ile featurebranch CI ayrı tutulur. Draft/review ve merge kapıları sürer; sonraki dokümantasyon head'i bu code-head kanıtı diye gösterilmez.
