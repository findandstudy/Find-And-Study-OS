# Güncel — 30 Kasım 2026, gerçek AI GPA ve sınav puanı kabulü

[PR74](https://github.com/findandstudy/Find-And-Study-OS/pull/74) / [Kabul kanıtı](STUDENT_AI_SCORE_INTAKE_ACCEPTANCE_2026-11-30.md). Staging763afd5b/release201547. Gerçek OpenAI sentetik PDF'den3.75/4+IELTS Academic6.5 doğru okudu. Seçim+açıkonay/kayıt/yenileme PASS; başlangıç profil20alan geri yüklendi. Öğrenci upload eski belgeyi otomatik arşivlemesin düzeltmesi dağıtıldı. Eski5belge korunur; ilk testte arşivlenen49 auditlegeri getirildi, yalnız recoveryupdatedAt değişti. İki yeni sentetikPDF51/52;14rapor/ikiPDFhash/katalog/workflow aynı. Dar AItestizni kaldırıldı, globalsOFF korunur; gerçek öğrenci AI rollout'u değildir.206PASS1DBSKIP/build/typecheck/üçexactcodeCISUCCESS. Production/Next/migration/grant/gerçekmesaj yok.

---
# Güncel — 30 Kasım 2026, Exams ve sınav bazlı puan kontrolü

[Taslak PR70](https://github.com/findandstudy/Find-And-Study-OS/pull/70) / [Kabul notu](EXAM_SCORE_CATALOG_2026-11-30.md). Staging9db45cad/release staging-20261130T185048Z-9db45cad5c61 dağıtıldı. Catalog → Options → Exams ayrı panel;9 resmî ölçek adminUI'dan eklendi. Öğrenci/staff/agent/public/Inbox/AI review/matching/program şartlarında ortak sınav+puan kontrolü, server-side range/step doğrulama. Legacy skor ve türsüz program eşikleri korunur; belirsiz dil kanıtı otomatik ret üretemez. UI IELTS6.5 save/reload,TOEFL121→422/önceki değer aynı,adminstep0disabled/seedidempotent PASS; test puanı geri alındı. Eski5belge birebir aynı;vize38/140/workflow/12+2rapor/ikiPDFhash aynı. Kod2b8f üçCI SUCCESS46488037775/46488037855/46488037918. Build/deploy PASS; production/Next/migration/grant/model/send yok.

---
# Güncel — 30 Kasım 2026, ortak öğrenci belge yükleme ve onay

[Taslak PR69](https://github.com/findandstudy/Find-And-Study-OS/pull/69) / [Kabul notu](STUDENT_AI_DOCUMENT_INTAKE_2026-11-30.md). Staging a2ec1176824a97dc8f35193535b4e1312855b286 / release staging-20261130T182044Z-a2ec1176824a dağıtıldı. My Documents, Course Finder ve Wishlist ortak yükleme/AI rıza/alan bazlı profil onayı kullanır. Yalnız seçilip onaylanan alan atomic self-only transaction ile yazılır; öğrenci eski otomatik education writer'ı onayı atlayamaz. UI gerçek upload/manual fallback/seçilen alan yazımı/seçilmeyen alan korunması ve eski profile geri dönüş PASS. Eski3belge birebir aynı; iki sentetik dosya eklendi. Katalog38/140,workflow,12+2rapor ve ikiPDFhash aynı. Gerçek model staging outbound kapalı olduğu için çağrılmadı; AI extraction doğrulanmış değildir. Kod4acc üçCI SUCCESS(46482692584/46482692674/46482692588). Build/deploy sağlıklı; production/Next/migration/grant/send yok.

---
# Güncel — 30 Kasım 2026, öğrenci profil ve belge navigasyonu

[PR68](https://github.com/findandstudy/Find-And-Study-OS/pull/68) / [Kabul notu](STUDENT_PROFILE_NAVIGATION_2026-11-30.md). Staging68571f10/release staging-20261130T173042Z-68571f10b4e9 dağıtıldı. My Profile kişisel+StudentInfo, My Documents mevcut belgeler/talepler/yükleme/indirme, My Account yalnız Language/Security; footer Settings. Sidebar istenen sırada; Visa Process mevcut access gate'i korunur. 370PASS1DBSKIP/typecheck/build23dil,normalöğrenci18desktop390px/uploadmodal/indirme/settingsPASS. API/katalog/workflow/38rota140kaynak/12+2rapor/ikiPDFhashaynı. Kod b82f8552 üçCI SUCCESS(46473463055/46473462986/46473463117). Production/Next/migration/rolgrant/model/mesaj yok. Aşağıdaki eski menü anlatımları bu kayıtla supersede edilir.

---
# Güncel — 30 Kasım 2026, doğrudan öğrenci başvurusu

[Taslak PR67](https://github.com/findandstudy/Find-And-Study-OS/pull/67) / [Kabul notu](STUDENT_DIRECT_APPLICATION_2026-11-30.md). Staging0166fa9e/release staging-20261130T171624Z-0166fa9eaf6a dağıtıldı. Wishlist ve Course Finder öğrenci Başvur doğrudan mevcut self-profile belge yüklemeyi açar; öğrenci seçme/yeni öğrenci kayıt ara ekranı yok. Kart/liste/Cancel/yeniden açma/eksik belge submit block UI PASS. Mevcut otomatik AI okuma hattı korunur; etkileşimli AI önizleme bu değişikliğin parçası değildir, gerçek model çağrısı yapılmadı. 17yerelPASS/23dil/hostbuild-deployPASS; API/katalog/workflow/38rota140kaynak/12+2rapor ve ikiPDFhashaynı. Kod5e3 için üç CI SUCCESS (46470815206/46470815071/46470815096). Production/Next/migration/grant değişmedi.

---
# Güncel — 30 Kasım 2026, Wishlist Course Finder görünümü ve PDF

[Taslak PR66](https://github.com/findandstudy/Find-And-Study-OS/pull/66) / [Kabul notu](WISHLIST_COURSE_FINDER_PDF_2026-11-30.md). Staging source850fdf46dc97b550c53f32650f250c451cd5ecc2 / release staging-20261130T154159Z-850fdf46dc97 dağıtıldı. Course Finder ortak kart/detay/başvuru diyalogları ve liste sütun düzeni; Wishlist CSV kaldırıldı, aynı logo/markalı program karşılaştırma PDF'si kullanılır.6favoriyle gerçeknormalöğrenciUI/PDF/mobil375 ve öğrenciadı-belgeuploadstepPASS;başvurugönderilmedi.38yerelPDF/Wishlist+369sunucutestPASS,1DBSKIP,APIhashaynı,aynıDB/nonroot/read-only/healthy. Katalog/workflow/38rota140kaynak/app6-12app8-2rapor/ikiPDFhashaynı. Gerçekentegrasyon/email/jobsOFF/JourneyOFF;production/Next/migrationyok. Kod93ce977c Institution/PortalSUCCESS,Convergence4/4jobsSUCCESS. Ayrıntılı kanıt kabul notundadır.

---
# Güncel — 30 Kasım 2026, vize bulk ve Wishlist staging teslimi

PR64+PR65 source5a137a93110d2007a05f9193b6ad45a201fbb6cc / release staging-20261130T151418Z-5a137a93110d dağıtıldı. Mevcut183stagingcommit korunarak exactremotehead doğrulandı;366PASS+1DBSKIP/0FAIL, APIhashaynı, app-only/sameDB/nonroot/read-only/healthy,gerçekentegrasyon-email-jobs kapalı/Journeyoff. Vize admin seçim/onayönizlemesi/bağımsızreviewblock/CSV ve normalstudent18 Wishlist6→4→Undo6/liste-kart/mobil375PASS. Öğrenci vize2belge/16eksik/2rapor/rıza aynı;PDFnormalUIhashaynı. Katalog38rota/140kaynak veapp6 12/app8 2rapor/workflow/twoPDFhashaynı. Kaynakyayını/production/migrationyok. PR65 cc1a2d42 üçCISUCCESS(46446057649/46446057643/46446057693);integrationbuildkanıtıayrı. Ayrıntı: [Wishlist kabulü](STUDENT_WISHLIST_MANAGEMENT_2026-11-30.md), [Vize bulk](VISA_BULK_ACTIONS_2026-11-30.md). Aşağıdaki dağıtılmadı/authbekliyor ifadeleri tarihsel olup bu kayıt supersede eder.

---
# Güncel — 30 Kasım 2026, vize seçimi ve toplu işlemler

[Taslak PR64](https://github.com/findandstudy/Find-And-Study-OS/pull/64) · [Ayrıntılı kabul ve dağıtım notu](VISA_BULK_ACTIONS_2026-11-30.md)

Kod2d5ab984: destinasyon/rota/kaynak/öğrenci seçimi, tüm görünenleri seçme, kısmi seçim, CSV özeti; destinasyon duraklat/aç, bağımsız onay ve kaynak denetimli rota/kaynak yayın/arşiv, seçili öğrencilerin son raporları. Filtre/revision değişimi seçimi temizler; ilk hatada durur, tamamlanan/atlanan/hatalı/işlenmeyenler ayrıdır.23dil. Öğrenci tarafına mutation veya mesaj eklenmedi. Yerel51/51PASS,TypeScript/build/i18nPASS; güvenlik envanterleri0hata. Exactkod2d5ab984 için Convergence46434665995/Institution46434665938/Portal46434665876 üçüSUCCESS.

**Staging henüz uygulanmadı.** Yalnız29frontend/test dosyalı ac125165 adayı ayrı worktree’de derlendi:357PASS+1DBSKIP/0FAIL,build exit0. API dist hash eski image ile aynıdır. Eski staging5fef7020 korunur. Sunucunun eski staging zinciri GitHub’da yok ve push GitHub girişi istiyor; exact remote kapısı nedeniyle deploy yapılmadı. Feature branch’i doğrudan geçirip138ilgisiz dosyayı değiştirme. Katalog/iş akışı hashleri,38rota/140kaynak ve12/2rapor+ikiPDFhash aynı. Kullanıcı GitHub push girişini tamamladıktan sonra aday dağıtımı ve gerçek staging UI kabulü yapılacak.

---
# Güncel — 30 Kasım 2026, Türkiye kaynak taslakları

[Taslak PR63](https://github.com/findandstudy/Find-And-Study-OS/pull/63) · [Kaynak teslim commit’i eb95bf34](https://github.com/findandstudy/Find-And-Study-OS/commit/eb95bf341e40c7276505b73c50db5a2d17ad2910) · [Staging yönetimi](https://staging.findandstudy.com/admin/visa-preparation) · [Ayrıntılı kontrol](VISA_TURKEY_SOURCE_REVIEW_2026-11-30.md) · [İçe aktarılan TEST dosyası](evidence/TEST_TURKEY_REVIEWED_DRAFTS_2026-11-30.xlsx)

135 kaynak ve36 rota taslağı resmî içerikle gözden geçirilerek normal admin Excel akışından kaydedildi. Dokuz NewDelhi/Nepal yetki alanı URL düzeltildi; Myanmar resmî1Ocak2026 listesiyle erişim/tarih belirsizliği kapandı ve beş süreç adımı tamamlandı. 38rota/140kaynak/626gereklilik, vatandaşlık/ikamet kimlikleri ve yayımlı TEST kayıtları korundu. Ulanbator fotoğraf5×6 birimi hâlâ belirsiz;8conflict korunur. Tarihler idari yeniden kontrol tarihidir, hukukî geçerlilik değildir.

UI:140kaynak editörü tek tek/0kod sapması; ilk önizleme1020=836unchanged+182update+2new/0hata; tekrar1020/1020unchanged. Kaydetme sonrası export tam eşleşti. Onaysız Myanmar Preview Approval required; sonuç yok. Students app6:12rapor/v12/95 ve app8:2rapor/v2/1,5/16eksik aynı; iki son PDFhash birebir korundu. Hazırlık14+workflow15=29/29PASS.

**Bağımsız yayın onayı açık:**36rota/135kaynak taslağı yayımlanmadı; düzenlememiş yetkili reviewer gerekir. SekizMoğolistan kaynak birim teyidi bekler. Dünya çapında kapsam tamamlandı iddiası yok;UKVoyaHTML/PDF ayrı açık. Runtime5fef7020/release staging-20261130T112937Z-5fef70208372 aynı;production/migration/model/gerçek mesaj/canlıpilot yok. PR62 son docshead5c9a17fe için Convergence46415817199/Institution46415817273/Portal46415817174 SUCCESS doğrulandı; yeni kaynak branch CI kanıtı değildir.

---
# Güncel — 30 Kasım 2026, eski rol envanteri ve CI

[Taslak PR62](https://github.com/findandstudy/Find-And-Study-OS/pull/62) · [Convergence CI](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46414884888) · [Ayrıntılı kabul notu](LEGACY_ROLE_INVENTORY_RECONCILIATION_2026-11-30.md)

77 eski rol envanteri sapması,37 mevcut+5 yeni dosyanın guard/snapshot incelemesiyle giderildi: **89 dosya /1.016 kaynak rota bildirimi /0 hata**. Eski enforcement/owner/politika ve47 etkilenmeyen kayıt korundu;42 dosya legacy_quarantine durumunda kaldı.88 toplam karantina/1 mevcut corridor/0 public_reviewed; strict87 rota bildiren dosyayı reddetmeye devam eder. Writer239/239,3.076surface,0pilotallow/239quarantine; iki tarayıcı/workflow aynıdır.

CI'nın sonraki aşaması OpenAI/Anthropic read-only credential-check kapatma açığını gösterdi; mevcut deployment gate'e bağlandı, testler gevşetilmedi.10/10 güvenlik testi PASS. Eski başvuru CAS statik beklentisi mevcut exact-microsecond sürüm koşuluna uyarlandı; atomikUPDATE ve precision-truncation reddi ek kontrolleriyle16/16PASS, başvuru runtime değişmedi.11rol+7writer+11Linux gate=29/29PASS; ek23 güvenlik grubu yerelde hatasız tamamlandı.

**Exact kod eccd95b4 CI: Convergence4/4, Institution3/3, Portal3/3 — toplam10/10SUCCESS.** Envanter ve live security regressions dahil geçti. Sonuç merge/rollout/production yetkisi değildir;PRdraft,strictNO-GO/frozenreview sınırları korunur.

Vize kodu/UI/PDF, kaynaklar, belgeler, raporlar, rıza/skor ve DB değiştirilmedi. Tek uygulama kodu farkı entegrasyon credential-check kapatma koşulunu sıkılaştırır ve branch'tedir. Deploy/migration/model/send yok;staging5fef702083729b67b780a9bfd1b94c1e95e99e6f/release staging-20261130T112937Z-5fef70208372 aynıdır. Mevcut untrackedPDF/output korunur;bu görev yeni UI testi iddiası taşımaz.

---
# Güncel — 30 Kasım 2026, 27 writer sınıflandırması

[Taslak PR61](https://github.com/findandstudy/Find-And-Study-OS/pull/61) · [CI run46411363311](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46411363311) · [Ayrıntılı doğrulama](TENANT_WRITER_CLASSIFICATION_2026-11-30.md)

27 eksik kayıt sahiplik/risk/sorumlu/işlem açıklamasıyla eklendi. **239/239 dosya, 3.076 işlem noktası, 0 sınıflandırma hatası; 0 pilot izni, 239 karantina.** Eski212 kayıt/politika/precedence, tarayıcı ve workflow aynıdır. Strict denetim185 yüksek/kritik karantinayı reddetmeye devam eder. Yeni7 negatif/pozitif scanner testi ve11 Linux gate testi: **18/18 PASS**.

Exact kod3de3f421 CI: Windows ve2 PostgreSQL SUCCESS; Linux typecheck/build/i18n ve **writer inventory PASS**, ardından ayrı **legacy role-gate drift FAIL**. Yerelde bu ayrı envanter77 sapma verir; otomatik kabul edilmedi. Genel CI yeşil değildir, PR taslaktır. Eylül frozen review manifesti ve bağımsız review sınırı da değiştirilmedi.

Vize runtime/UI/PDF kodu, DB, kaynaklar, belgeler, raporlar, rıza ve skorlar değiştirilmedi. Deploy/migration/model/send çalıştırılmadı. Staging5fef702083729b67b780a9bfd1b94c1e95e99e6f/release staging-20261130T112937Z-5fef70208372 korunur; önceki PDF/output klasörleri aynıdır. Bu görev yeni UI testi iddiası taşımaz.

---
# Güncel — 30 Kasım 2026, Urduca CI eşliği düzeltmesi

[Urduca programlar](https://staging.findandstudy.com/ur/programs) · [Taslak PR60](https://github.com/findandstudy/Find-And-Study-OS/pull/60) · [Ayrıntılı kabul notu](PUBLIC_LIST_COPY_PARITY_2026-11-30.md)

Urduca ve aynı farkı taşıyan tk/ky/kk/uz/tg sunucu liste başlık/açıklamaları mevcut frontend çevirilerine eşitlendi; yeni çeviri veya CMS başlık değişikliği yok.23 dil parity testi korunur. Staging’de mevcut sanitizer/cache sarmalayıcısına uymayan2 eski test beklentisi güvenlik/cache kontrolleri korunarak uyarlanmıştır. Runtime yalnız6 satır public copy; vize ekranları/backend/skor/PDF/kayıtlar değişmedi.

Kaynak928163c4, test head abfc609b; staging5fef702083729b67b780a9bfd1b94c1e95e99e6f / staging-20261130T112937Z-5fef70208372.414 test PASS+1 DB SKIP;23 dil/typecheck/build PASS. Altı dil ×2 liste sayfası ham SSR12/12 eşlik ve Urduca program/ülke UI PASS. Açık normal öğrenci18/app8 dashboard/vize/sayfalama/Unknown/final engeli/PDF kontrol edildi;3 belge/2 vize belge/2 rapor+rıza/submission/evaluation ve PDFhash aynı. Health/sourceclean/nonroot/read-only/aynı DB geçti; provider ve gerçek gönderimler kapalı, migration/production yok.

**CI:** abfc609b Institution Admissions ve Portal Automation yeşil; Convergence Windows+2 PostgreSQL yeşil. Çeviri, derleme ve i18n geçti. Linux genel kapısı artık ayrı27 sınıflandırılmamış writer dosyasında duruyor (run46409428008/job141816286540). Urduca engeli kapandı; writer gate/allowlist gevşetilmedi, PR taslak kaldı.

---
# Güncel — 30 Kasım 2026, öğrenci hesabında dört UI düzeltmesi

[Öğrenci Vize Hazırlığı](https://staging.findandstudy.com/student/visa-preparation) · [Taslak PR59](https://github.com/findandstudy/Find-And-Study-OS/pull/59) · [Ayrıntılı kabul notu](STUDENT_VISA_UX_FIXES_2026-11-30.md)

Dashboard’da aynı profil aynası bir kez gösterilir; kaynak belgeler korunur. Son rapor eksik belgelerin üstündedir, uzun sorun ayrıntısı kapalıdır.16 belge altışarlı3 sayfada, doğrudan upload ile erişilir. Koşullu belirsizlik Unknown gösterir; final rapor butonu güncel kanıtlar tamamlanana kadar görünür açıklamasıyla pasiftir. Skor/PDF/backend/rıza değişmedi.

Kaynak94b01a7d/3736abc9; staging b2293d4f5f9b16bee684a1cf2b273940e8355bd0 / staging-20261130T110331Z-b2293d4f5f9b.342 PASS+1 DB SKIP,23 dil SSR/typecheck/build PASS. Kullanıcının açık normal öğrenci18/application8 hesabında masaüstü/mobil390px, tüm belge sayfaları/Enter, Unknown, final disabled/açıklama, rapor önizleme/indirme PASS. API’de3 belge, vize dosyasında2 belge/2 rapor ve rıza/gönderim/evaluation hash’leri aynı; PDF SHA-256 aynı. Dashboard2 kart/1 bekleyen gösterir. Viewport resetlendi; vize ekranı açık bırakıldı.

Deploy/health/dbConnected/sourceclean/nonroot/read-only/aynı DB PASS. Provider off, manifest0; üretim, gerçek gönderim, migration veya yeni belge/rapor/rıza yok. Genel CI’daki miras Urduca public SSR/React uyumsuzluğu bu görev kapsamı dışındadır; PR taslaktır.

---
# Güncel — 30 Kasım 2026, vize süreçleri ve içerik değerlendirmesi

[Yönetim](https://staging.findandstudy.com/admin/visa-preparation) · [Öğrenci](https://staging.findandstudy.com/student/visa-preparation) · [Acente](https://staging.findandstudy.com/agent/visa-preparation) · [Taslak PR58](https://github.com/findandstudy/Find-And-Study-OS/pull/58) · [Ayrıntılı teslim ve açık kalanlar](VISA_PROCESS_COMPLETION_2026-11-30.md)

Kaynakla sınırlı sentetik belge okuma, kaynak bakım kuyruğu, eksik belge/rapor hazır test bildirimleri ve güncel sahiplik/kanıt kontrolleri staging’de. Model web kullanmaz; puanları açık kurallar hesaplar. PDF/PNG/JPEG gerçek sağlayıcı benchmark’ı 8/8 geçti. Ayrı TEST alt acente/personel/öğrenci ile normal başvuru → final aşaması → otomatik vize dosyası → UI upload/reuse → öğrenci rızası/gönderimi → sağlayıcı değerlendirmesi → ön rapor/PDF doğrulandı. Belge adları çelişkili yeni dosyada final engellendi; tekrar aynı değerlendirme/raporu kullandı. Acente markası, yetki iptali ve başka öğrencinin erişememesi kontrol edildi.

Kaynak bakımında 10 satırlık sayfalama/etkilenen rotalar/editör; boş rota seçenekleri, yinelenen profil ayna seçenekleri ve yönetici conditional/conflict etiketleri düzeltildi. Eski application6’nın 16 güncel belgesi, 12 raporu ve v12 PDF hash’i korundu. Yeni sentetik application8 / student12 / user18; rapor v2 `46fc15da-e9c4-4cdd-acbc-6b7e7eaba8db`.

Runtime kodu `ef8a78cc`, staging kaynak `3a467ba95df7f8524a0406bc33d3a3584fc68666`, release `staging-20261130T100841Z-3a467ba95df7`. 340 otomatik test PASS +1 disposable DB SKIP; ayrı PostgreSQL HTTP 11/11 PASS, 23 dil/typecheck/build PASS. Health/dbConnected/nonroot/read-only/sourceclean/aynı DB doğrulandı. Disposable test cluster’ı durduruldu. Sağlayıcı test modu kapatıldı, manifest boş; gerçek gönderim, production/Apply ve migration yok.

**Kaynak kapsamı açık:** 19 aktif destinasyonun tamamı ve tüm vatandaşlık/ikamet kombinasyonları hazır değildir. Türkiye’nin mevcut 38 rota/140 kaynağı korundu; 136 kaynak inceleme ister. Nepido/Londra/Ulanbator doğrudan erişim teyidi ve Voya HTML/PDF farkları çözülmeden bu kapsamlar onaylı gösterilmez. New Delhi ve diğer bağımsız teyit bekleyen kayıtlar da kaynak çalışması olarak açık kalır. Teknik süreç teslimi, bütün resmî içeriğin tamamlandığı anlamına gelmez.


Koşullu belge kararı mevcut belge kanıtından da çıkarılır: kaynaklı N/A için gereksiz ek dosya istenmez; bilinmeyen veya çelişkili kanıt finali engeller. V2 sağlayıcı protokolü, dört95→95 tamamlanmış rapor ve eski v1 raporların değişmemesi test edildi. Genel CI’da vize dışı Urduca SSR/React metin uyumsuzluğu açık; tüm kapılar yeşil veya merge-ready iddiası yoktur.

---
# Güncel — 30 Kasım 2026, vize eksik belge alanı

[Vize öğrenci ekranı](https://staging.findandstudy.com/student/visa-preparation) · [Taslak PR57](https://github.com/findandstudy/Find-And-Study-OS/pull/57) · [Ayrıntılı kabul notu](VISA_PORTAL_FOCUSED_CHECKLIST_2026-11-30.md)

Zorunlu eksik/yenilenecek belgeler raporun üstünde doğrudan yükleme alanıyla görünür. Mevcut/opsiyonel/N/A belgeler varsayılan kapalı checklist içinde kompakt, ayrı açılabilen satırlardır. Sağlıklı sıfır-eksik durumu açıkça yazılır; kaynak eski veya metadata başarısızsa yanlış tamamlık gösterilmez. Normal TEST student11/application6:16 belge/0 eksik, kapalı liste, ayrıntı erişimi, Enter aç/kapat,390px mobil ve v12 PDF önizleme UI kontrolü geçti. Eksik/yenileme upload senaryoları23 dil sentetik render fixture'larıyla doğrulandı; tamam dosyası eksik üretmek için değiştirilmedi.

Kod9b2fa80a/3d06bb6e; staging bc358ea8bfffb08b5fc6e28c11ceb4a0f1db5a90 / staging-20261130T075246Z-bc358ea8bfff.327 test PASS,1 disposable DB SKIP; typecheck/build,23 dil parity/render PASS. Deploy exit0; health/dbConnected, nonroot/read-only ve aynı DB korundu. Puanlama, PDF üretimi, rıza, backend, yetki ve önceki başvuru ekranları korunur. Yeni rapor, belge veya değerlendirme oluşturulmadı; üretim ve gerçek gönderim yok.

---
# Güncel — 30 Kasım 2026, başvuru kartları ve eksik belge yanıtı

[My Applications](https://staging.findandstudy.com/student/applications) · [Taslak PR56](https://github.com/findandstudy/Find-And-Study-OS/pull/56) · [Dosyalar ve ayrıntılı test notu](STUDENT_APPLICATION_REQUESTS_2026-11-30.md)

Başvuru kartları bağımsız açılıp kapanır; ilk kart açık, diğerleri kapalı başlar. Kapalı kartta üniversite/program/aşama ve talep sayısı korunur. Eksik belge talepleri ilgili başvuruda, aşama filtresine takılmadan açıklama ve yükleme alanıyla görünür. Öğrenci yüklemesi doğru applicationId'ye ve talebe bağlanır; pending kalır. Özel talepler inceleme bekler. İki farklı özel talep birbirinin other dosyasını silmez; kapalı/yanıtlanmış/yanlış kapsamlı talep ve öğrenci/application çifti reddedilir. Mevcut katalog talebi kapanışındaki SQL ANY parametre hatası inArray ile giderildi; talep kapanması dosya onayı değildir.

Normal TEST student15/student11 ile application6 ve yeni TEST-only application7: masaüstü/mobil390px/Enter aç-kapat, kapalı kart talep sayısı ve üç UI yükleme geçti. Application6 talepleri6/7→belgeler40/42, aynı app/öğrenci ve ayrı aktif/pending kayıtlar olarak admin GET'te doğrulandı. Katalog talep8'in SQL düzeltmesi sonrası yeni TEST belge45 ile kapanması ve application6'nın değişmemesi normal API'den doğrulandı; öğrenci reload'da katalog talebi kalktı, özel talepler awaiting-review kaldı. Yönetici tarayıcı kontrolü yapılmış sayılmaz; yöneticiye ulaşma kanıtı yetkili API okumalarıdır.

Kaynaklar05e36b57/ad9e1bf1/e730734f; staging789f5fa3944e7f0c287fbd47db6efc342beb15c5 / staging-20261130T073009Z-789f5fa3944e. Tam build326 ve yalnız API son guard güncellemesinde104 API PASS; UI/shared değişmezliği doğrulanarak218 frontend+5admin kanıtı korundu, birleşik327 PASS. Typecheck/build ve23 dil parity/SSR PASS. Deploy exit0, healthok/dbConnectedtrue, sourceclean, nonroot/read-only/healthy, DBaynı. Production/Apply/migration/gerçek öğrenci/belge/mesaj/kurum başvurusu yok. Vize PDF ve skor çalışması korundu. Görev tamamlandı; önceki vize kalanları için bu dilim gerçek AI/OCR veya pilot açılışı değildir.

---

# Güncel — 30 Kasım 2026, tutarlı puanlama ve beş renk

[Vize öğrenci ekranı](https://staging.findandstudy.com/student/visa-preparation) · [Taslak PR55](https://github.com/findandstudy/Find-And-Study-OS/pull/55) · [Ayrıntılı teslim/test notu](VISA_SCORE_MEAN95_2026-11-30.md)

**A kararı tamamlandı:** dört bölüm en fazla95; genel puan gösterilen dört bölümün toplamı/4, ikinci kesinti veya yuvarlama yok. Yeni TEST-SCORE-3-AREAS95-MEAN/presentation8; bölüm renkleri sarı, logo kırmızısı, yeşil ve sistem mavisi, overall mor. UI/PDF aynı renk eşlemesini ve 23 dilde yöntem açıklamasını kullanır. Eski raporlar değişmez.

Aynı student11/user15/application6 ile UI'de rıza yenileme, gönderim, bilinen-cevap TEST değerlendirmesi tamamlandı. Yeni **tamamlanmış raporv12**, UUID e76b1a02-6f66-4eac-bb8b-d3c4dc06a367: **95/95/95/95 →95**. UI masaüstü/390px mobil, PDF önizleme/indirme, dört PDF sayfası ve metin assertion'ları PASS. Tekrarlı istek yeni kopya oluşturmadı; tarihçev12→v1. Öncekiv10 yeniden indirildi; hash birebir aynı.

Kaynak tarihi kapısı gevşetilmedi: dört resmî bağlantı gerçekten yeniden okundu; yalnız bu TEST rota/kaynaklarının yeni sürüm2'si mevcut sentetik editör2/yayıncı3 ile normal API'den kaydedildi. Yeni bağlama uygun16 TEST fixture yeni sürüm olarak eklendi; eski dosya, rapor, belge ve hesaplar korundu. Bu sentetik known-answer testi gerçek OCR/AI veya bağımsız insan içerik onayı değildir.

Kaynak6316082f; staging integration f40f0b341ee83aa103b7a06af553b3b3b869dee3; release staging-20261130T065435Z-f40f0b341ee8. Build/deploy exit0; **307 test**, API/UI typecheck/build,23 dil parity/render PASS. Health ok/dbConnected=true, app10042/read-only/healthy, DB aynı, kaynak clean. Production/Apply, migration, gerçek belge/öğrenci/model/mesaj yok; realDelivery=false/test_only. Bu puanlama diliminde kalan kabul adımı yok; gerçek AI/OCR ve canlı pilot ayrı kapalı işlerdir.

---

# Güncel — 30 Kasım 2026, öğrenci vize çalışma alanı

[Vize öğrenci ekranı](https://staging.findandstudy.com/student/visa-preparation) · [Taslak PR #54](https://github.com/findandstudy/Find-And-Study-OS/pull/54) · [Başvuru ekranı PR #53](https://github.com/findandstudy/Find-And-Study-OS/pull/53)

Önce başvuru tasarımı/önizleme kabulü tamamlandı; ardından portal için ortak tasarımlı vize ekranı eklendi. Yüklü belgeler kaynak kayıtlarıyla eşleşen tiklerle, eksik veya süresi geçmiş/okunamayan/çelişkili belgeler doğrudan yükleme ve mevcut dosyayı bağlama alanlarıyla görünür. Geçerli yüklü dosyanın değiştirme alanı kapalı ayrıntıda kalır. Dosyanın mevcut olması, doğrulanmış değerlendirme olarak sunulmaz. Silinmiş/erişilemeyen veya farklı application'a ait kaynak belge tik üretmez; eski sürüm silinmiş en yeni sürümün yerine diriltilmez. Koşullu/isteğe bağlı gereklilikler zorunlu eksik sayımını şişirmez. Yüklenmiş ama artık gerekmeyen koşullu dosya, gerçek dosya sayısında korunur.

Mevcut rıza kaydı checkbox ve tarih ile gösterilir; öğrenci yeniden gönderim için ayrı onay verir. Acente öğrenci rızası kaydedemez. Mevcut notice sürümü ve backend komut/actor sınırları değişmez. Tek dosyada teknik case seçici gizlidir; çoklu dosya seçimi korunur. Son rapor özeti, dört bölüm ve genel skor, eksiklerin özeti, yetkili PDF önizleme/indirme ve v10→v1 kompakt geçmiş bulunur; eski raporlar değişmez.

Kaynak süresi dolduğunda yeni değerlendirme/upload kapıları açılmaz. Son raporun dondurulmuş kontrol listesi yalnız **tarihsel** olarak gösterilir; güncel doğrulama sayılmaz. Kaynak yenilemesi gerektiği açıkça bildirilir. Metadata sorgusu başarısızsa dosyalar yanlışlıkla eksik sayılmaz; retry alanı gösterilir. Kural/rapor bulunmuyorsa uydurma checklist veya sıfır-eksik sonucu üretilmez.

**Staging UI kabulü:** normal TEST student15/application6 ile 16 bağlı belge, 0 eklenecek belge, koşullu not-applicable satırı, mevcut rıza checkbox'ının checked/disabled durumu ve v10→v1 rapor sırası gözlendi. 390px gerçek viewport'ta yatay sayfa taşması yok; özet, belge satırları, rıza ve geçmiş görsel kontrol edildi ve viewport sıfırlandı. Son rapor önizlemesi 1/4→2/4 sayfa geçişiyle açıldı; PDF indirildi. v10 SHA256 **7E299A6E52E589754D196B370D9364002151BBE81CB554D13E676C366D0F51E8**, önceki indirmeyle aynı. Kaynak incelemesi gerektiği için bugün bu ekranda yeni rıza, gönderim, upload veya değerlendirme yapılmadı; bu kapılar UI'de kapalı olarak doğrulandı. Eksik/yenilenecek belge alanı, agent rıza sınırı ve kaynak engeli 23 dilde render testleriyle; belge sayımı/sürüm/silinme/eşleşme durumları 8 model testiyle doğrulandı.

Kaynak commitleri **7d57e98e**, **eb8dae54**, **2afb56f8**; staging integration **e336666969ff598a5b6bbbc3123eea6bcd564e51**; release **staging-20261130T060819Z-e336666969ff**, image **editorial-e3366669**. API/UI typecheck ve build, frontend218/adminUI5/API79 = **302 test**, 23 dil UI render ve key/placeholder parity PASS. Build/deploy exit0; health status=ok/dbConnected=true; app10042:10042/read-only-rootfs/healthy. DB container kimliği/başlama zamanı ve canlı gönderim kapalı bayrakları korundu. Production/Apply, migration, gerçek öğrenci/belge/iletişim yok.

**Açık kalan karar:** TEST-SCORE-2-CAP95 puanlaması değiştirilmedi. Tüm bölüm puanlarını aynı95 ölçeğinde ortalama ile tutarlı sunmak veya bölüm tamamlanma yüzdeleri ile genel hazırlık skorunu ayrı açıklamak seçenekleri kullanıcı yanıtını bekliyor. Tarihsel PDF/hash ve scoring policy aynen korunur. Resmî kaynaklar bugün gözden geçirilmiş gibi işaretlenmedi; kaynak inceleme kapısı gerçek olarak açıktır. Gerçek AI değerlendirmesi/production/pilot açılmadı.

---

# Güncel — 30 Kasım 2026, başvuru tasarımı kabulü

[Dashboard](https://staging.findandstudy.com/student) · [My Applications](https://staging.findandstudy.com/student/applications) · [Taslak PR #53](https://github.com/findandstudy/Find-And-Study-OS/pull/53)

Öğrenci için yedi kamuya açık yolculuk adımı geri getirildi: önceki adımlar mavi, mevcut aşama yeşil, sonraki adımlar nötr. Final kabul beşinci adımdır; bilinmeyen özel aşamaya tahmini sıra atanmaz. Bu görünüm belge/finans doğrulaması veya vize sonucu değildir; CRM state değişmez. My Applications kompakt başlık/not ve düz belge satırları kullanır; güçlü View/Download düğmeleri vardır. Yükleme ve eksik belge izinleri korunur.

TEST student15/application6 ile masaüstü ve gerçek 390px viewport kontrolü yapıldı; sayfa taşması yok, süreç yatay kayar. Final kabul ve offer PDF'leri UI'den indirildi. Final kabul SHA256 önceki dosyayla aynı: FB3685D98D27D47C55CCBA1333F81F3CC967F7E85E15A5A0EBCABB7D9B0F4600. Önizlemede native iframe ve blob-fetch CSP engelleri görüldü; yetkili indirmeden alınan bytes doğrudan lazy PDF.js canvas viewer'a aktarılır. CSP gevşetilmedi. Final kabulün masaüstü/mobil ve offer'ın yeniden açılışı görsel olarak PASS.

Kaynak commitleri e2aa3558, 5545224e, 479c9ee8, 1400d8d9; staging integration 8b379689dc86390bcb5657804fa79d0d91d9c91d; release staging-20261130T054036Z-8b379689dc86, image editorial-8b379689. Build/deploy exit0; API/UI typecheck ve build, frontend210/adminUI5/API79 = 294 test ve 23 dil kontrolü PASS. Health status=ok, dbConnected=true. Yalnız app değişti; DB container korunur. Live integrations kapalı, email disabled, background jobs kapalı, Journey off. Production, migration, gerçek belge/iletişim yok.

**Açık karar:** bölüm100/genel95 mevcut TEST-SCORE-2-CAP95 politikasının toplam tavanından kaynaklanır; aritmetik ortalama değildir. Kullanıcıya tüm alanları aynı 95 ölçeğine alma ile tamamlanma yüzdelerini ayrı gösterme seçenekleri soruldu, yanıt bekleniyor. Puanlama veya tarihsel rapor değiştirilmedi. Sentetik doğrulanmış fixture, gerçek belge incelemesi kanıtı değildir.

**Sıradaki istek:** öğrenci vize ekranında mevcut/eksik belge satırları, izinli upload, açık rıza/gönderim durumu, son rapor özeti ve yeniden eskiye rapor listesi. Önceki admin impersonation preview kararı hâlâ verilmedi; guard'lar değişmez.

---

# Güncel — 30 Kasım 2026, öğrenci ekranları ve kontrol listesi

[Öğrenci dashboard](https://staging.findandstudy.com/student) · [My Applications](https://staging.findandstudy.com/student/applications) · [Vize portalı](https://staging.findandstudy.com/student/visa-preparation) · [Taslak PR #52](https://github.com/findandstudy/Find-And-Study-OS/pull/52)

Kaynak `329d3623ffa9ecd65c72c6c2b75da520e21d81be`; staging entegrasyon `3329bd78631cb1b482ff6eab01823eb5c49715dc`; release `staging-20261129T225230Z-3329bd78631c`. Build/deploy exit0, full API/UI TypeScript/build, frontend206/admin5/API79 PASS, 23 dil parity. Ayrı feature branch/PR; production/migration/gerçek gönderim yok.

- Öğrenci aşama ekranları yetkisi olmayan yönetim pipeline API'sini kullanıyordu. Yeni salt-okunur `/students/me/application-stages`, yalnız sunucunun kendi application ve issued-document kayıtlarından çözdüğü anahtarların görünüm metadata'sını döndürür. Gönderen/şablon, geçiş yetkisi, başka öğrenci veya gelecek aşamalar açılmaz. Staging normal student15 üzerinde yalnız `offer_received` ve `final_acceptance` doğrulandı.
- Dashboard ve My Applications aynı mevcut aşama bileşenini kullanır; `final_acceptance` ham anahtarı yerine **Final Acceptance Letter** gösterilir. Aşama sırasından tamamlanmış milestone veya yüzde uydurulmaz. Öğrenciye tüm gelecekteki yönetim aşamalarını açma kararı alınmadı.
- Belgesi olan kategori, upload ayarı bulunmasa da okunabilir; bilinmeyen kategoride upload yetkisi varsayılmaz. Mevcut aşama ilk sıradadır, async gelen belgelerin grubu açılır. Download düğmeleri hover'a bağlı değildir; authenticated Blob download ve hata toast'u eklendi. Mevcut belge yükleme/silme izinleri API'de korunur. My Applications çerçeve/boşlukları sadeleştirildi.
- Öğrenci düzenlemedeki `educationRecords=[]` yeni referansı, yükleme sırasında formu tekrar tekrar set eden effect bağımlılığıydı. Default boş dizi kaldırıldı; kayıt henüz gelmediyse optional lookup kullanılır. Minified React185 için update-depth döngüsü giderildi. Yönetici API'sinden TEST student11 detail GET başarılıdır; **yönetici düzenleme popup'ının yeni sürümde browser kabulü henüz yapılmadı**, açık normal öğrenci oturumu staff düzenlemesini yetkilendirmez.
- Yeni immutable rapor presentation7: kontrol listesi dondurulmuş assessment findings'den, durum ve kaynak koduyla gelir; web/AI/katalogdan indirme anında yeni bilgi alınmaz. 23 dilde başlık; eski presentation6/v9 bytes değişmez. Uzun örnek önce21 sayfa ile reddedildi; satır özeti kompaktlaştırıldı, tüm ayrıntılar guidance bölümünde korundu; mevcut20 sayfa tavanı değiştirilmeden19 sayfa PASS.

**Staging UI kabulü:** normal TEST user15/student11/application6 ile dashboardda Final Acceptance Letter; My Applications'ta final kabul ve offer grupları, görünür download; final kabul PDF'si UI'den indirildi (1 sayfa). Vize menüsü ve iç sayfası normal hesapta açıldı. Completed report v10 oluşturuldu, PDF UI'den indirildi (4 sayfa), dört sayfa görsel kontrol edildi; 16 gereklilik checkbox/durum/kaynakları ve ayrıntılar var. Skor95 değişmedi; önceki v9 tekrar indirilip SHA256 `39779b1a494457e0ab75a3a9ac724a56a33ca5537bdfa3855b59d03a8adf9230` aynı kaldı. Normal TEST veri ve izin sınırları korundu.

**Karar bekleyen:** kullanıcının screenshot'ındaki turuncu “viewing as” oturumunda vize menüsü yok; `originalSid` vize guard'ında bilinçli deny edilir. Normal öğrenci girişinin menüsü çalışıyor. Salt-okunur yönetici önizleme önerisi kullanıcıya sorulacak; rıza/yükleme/gönderim/evaluation yetkisi açılmadı. Bu politika değiştirilmedi.

---

# Önceki güncel — 30 Kasım 2026, staging süreç zinciri

[Yönetim](https://staging.findandstudy.com/admin/visa-preparation) · [Öğrenci TEST portalı](https://staging.findandstudy.com/student/visa-preparation) · [Taslak PR #51](https://github.com/findandstudy/Find-And-Study-OS/pull/51)

**Dağıtılmış kaynak:** `36031c3ff020a78f37ebeb84a99d45f1f9c195ec`; release `staging-20261129T222825Z-36031c3ff020`; image `findandstudy-staging-app:editorial-36031c3f`. Kaynak feature commit'leri `cbc5400e`, `0d918add`, `7228cc11`. Ayrı branch/PR zinciri korundu; merge yapılmadı. Sunucudaki UTC tarih 29 Kasım, yerel tarih 30 Kasım'dır.

## Çalışan staging kapsamı

- Adminin TEST kabul belgesi/rota/başvuru bağını doğrulayıp kaydetmesinden sonra, yapılandırılan Application, kendi Student/converted Lead veya açıkça seçilen TEST work-card aşaması kalıcı kaydı idempotent açar. Tekil ve toplu stage writer hook'ları commit sonrası çalışır. Bekleyen kayıtta Retry, commit/hook arasındaki kesintiyi telafi eder. Rastgele Lead veya iş kartından öğrenciyi tahmin etmez. Başvuru/final kabul kanıtı olmayan lead'e vize dosyası açılmaz.
- Normal, doğrulanmış TEST öğrenci hesabı sunucunun güncel sahiplik kontrolüyle kendi portalını açar. Acente/alt acente/personel ilişkileri her istekte yeniden okunur; belge yazma yetkisi ayrıca aranır. Acente öğrenci adına rıza/gönderim yapamaz. Sonraki aşamaya geçiş kazanılmış dosyayı kapatmaz; yetki, kabul kanıtı ve açık iptal kontrolleri devam eder.
- Canonical storage ile PDF/JPEG/PNG (2 MiB, içerik/MIME kontrolü) yükleme ve mevcut belgeyi kullanma. Kendi yüklemesi doğrulama sayılmaz. Yeni belge sürümü önceki gönderimi geçersiz kılar; eski kayıt ve PDF korunur. Öğrenci rızasını, kaynak eskimiş olsa bile geri çekebilir. Tekrar rıza/gönderim/evaluation kopya iş veya rapor üretmez.
- `TEST-KNOWN-ANSWER-1` kalıcı pending/completed/cancelled işi yalnız önceden bilinen sentetik PDF byte hash'lerini değerlendirir. Koşul true/false/unknown; doğru, onaylı, tarihli kaynak ve rıza/gönderim hash'i zorunludur. İş sonucu ayrı türev veridir; ham belge receipt'i kendiliğinden verified yapılmaz. Bu adapter gerçek AI/OCR veya vize doğruluğu değildir. Model/web/gerçek taşıyıcı çağrısı yapılmadı.
- Portalda koşullar, değerlendirme bekleyen dosya, kritik eksik ve kaynak engeli ayrıldı; hesap/rol bağlı query cache kullanıldı. Altı yeni metin 23 dilde tamamlandı. Login ekranındaki dayanaksız “95% visa approval success rate” gösterimi kaldırıldı.

## Kabul kanıtı

| Kontrol | Sonuç |
|---|---|
| Yerel TypeScript | API ve arayüz PASS. |
| Unit/render | 57/57; gerçek ağsız Chromium ile EN/TR/AR/ZH ve uzun PDF. |
| İzole PostgreSQL/normal-session HTTP | Son lifecycle 10/10; eşzamanlı aşama açılışı, açık dört pipeline türü, üst/alt acente/staff yetki iptali, güncel ownership, stale-source withdraw, pending iş + listener restart, aynı final report ID ve yetkili PDF. Önceki catalog 7/7 ve workflow 10/10 ayrıca geçti. Yalnız disposable `127.0.0.1:5437/fasos_visa_workflow_test`; cluster test sonunda durduruldu. |
| Birleşik Linux build | API/UI typecheck ve build; frontend 206/206, admin 5/5, API blog/CAS/visa/render 77/77. 23 dil key/placeholder parity PASS. Build/deploy exit0. |
| Staging öğrenci UI | Normal TEST user #15 / student #11 / application #6. Normal OTP doğrulaması; kendi rıza/gönderim actor ID'si 15. Canonical upload, withdraw → gönderim kapalı → tekrar açık rıza → submit → known-answer evaluation. 16 kontrollü TEST belge, 15 applicable verified + 1 not applicable; v9 tamamlanmış rapor 95/100. İkinci evaluation aynı v9; önceki sekiz rapor korundu. Bu sonuç bilinen cevaplı fixture kabulüdür; gerçek kişi değerlendirmesi değildir. |
| PDF | V9 EN ve AR normal öğrenci UI'den indirildi. EN ve AR dört sayfanın tamamı görsel incelendi. Eski v7 ve yeni v9 EN/AR tekrar indirmede aynı SHA-256. Logo/halkalar/alanlar/overall/tarih/sürüm/ref korunur. Hassas veya gerçek öğrenci belgesi yoktur. |
| UI/RTL | EN ve AR masaüstü 1280 px; Arapça yön ve butonlar kontrol edildi, hesap dili EN'e geri alındı. Yeni 390 px viewport isteği bu tarayıcıda uygulanmadı (ölçülen innerWidth 1280); **mobil görsel kabul PASS sayılmadı**. Geçici viewport ayarı sıfırlandı. |
| Runtime | HTTP 200, dbConnected=true, non-root 10042:10042, read-only rootfs, healthy. DB konteyneri yeniden oluşturulmadı. Live integrations=false, email disabled=true, background jobs=false, Journey=off. Migration/production/gerçek mesaj yok. |

## Açık kalan ürün ve kabul kapıları

1. Gerçek belge OCR/extraction/model sağlayıcısı ve doğruluk değerlendirmesi, üretim skor ağırlıkları ve koşulların gerçek evidence doğrulaması. Kontrollü fixture testi bunların yerine geçmez.
2. Tüm vatandaşlık/ikamet/başvuru bölgesi kombinasyonları için bağımsız resmî kaynak onayı. Katalogda 38 rota/140 kaynak korunur; yayımlanmamış veya teyitsiz kapsam hazır sayılmaz, kaynak kontrol tarihi otomatik ileri alınmadı.
3. Gerçek öğrenci/acente kullanımına ve gönderimine açılış. Normal record-bound TEST başvuruda iletişim izni varsayılmaz, contact suppression kaldırılmaz. Mock taşıyıcı/suppression/quiet-hours/dedup testleri unit/izole HTTP'dedir; gerçek sağlayıcı gönderimi kapalıdır.
4. Güncel portalın gerçek dar viewport'ta görsel kabulü ve normal acente tarayıcı kabulü. Agency hierarchy/staff HTTP testleri geçti; bu, tüm cihazlarda gerçek portal pilotu iddiası değildir.

Bu görev staging/sentetik altyapı ve kabul kapsamını ilerletti; yukarıdaki açık kapılar nedeniyle “tüm vize ürünü canlıya hazır” kararı verilmiyor. [İş listesi ve ayrıntılar](VISA_LIFECYCLE_WORKLIST_2026-11-30.md).

Önceki SEO/içerik dönüş noktası `Find-And-Study-OS-Staging-Blog-Seo/STAGING_EDITORIAL_IMPROVEMENTS_2026-11-29.md` / `236065ff`; yeni içerik yayını yapılmadı. Öğrenci hesabı/Course Finder ve önceki PDF tasarımı korunur.

---

# Önceki güncel — 29 Kasım 2026, logolu grafik rapor

**Öğrenciye yönelik açıklamalar:** son release `staging-20261129T205006Z-e523f94242d2`. Kişiye hitap eden özet ve her belge için sonraki adım; 23 dil, kaynak/koşul/durum bağlı içerik, sıcak kart tasarımı. Aynı TEST dosyada v6 PDF UI'den indirildi; dört sayfası kontrol edildi. Puan ve değerlendirme kapıları değişmedi. Eski v4 PDF hash'i aynı. 61 API PASS +1 opt-in DB SKIP, 4 admin PASS; migration/production/gerçek gönderim yok. [Açıklamalı rapor ve kabul kanıtı](VISA_REPORT_STUDENT_GUIDANCE_2026-11-29.md).

**Son tasarım revizyonu:** referanstaki aktivite halkalarından uyarlanan dört iç içe halka, yanında bölüm başlığı/puanı, altında ayrı genel skor. Release `staging-20261129T202841Z-1460ebde894f`; aynı TEST öğrenci için v4 PDF UI'den indirildi ve üç sayfası kontrol edildi. Skor hâlâ 6/100. 59 API PASS +1 opt-in DB SKIP, 4 admin PASS. Önceki PDF'ler korunur. [Halka tasarımı ve kabul kanıtı](VISA_REPORT_BRANDING_2026-11-29.md).

Yeni rapor tasarımı staging'de: mevcut logo, sahibin marka renkleri, toplam puan halkası, dört alan kartı/çubuğu ve kaynak kartları. Aynı TEST öğrenci #11 / başvuru #6 için v3 ön rapor UI'den indirildi; üç sayfa görsel doğrulandı. Skor 6/100 ve eksikler değişmedi; eski v1 PDF hash'i aynı kaldı. Son release `staging-20261129T200626Z-6db5b63d56cc`; migration/production/gerçek gönderim yok. 58 API PASS +1 opt-in SKIP, 4 admin PASS. [Rapor tasarımı ve test kanıtı](VISA_REPORT_BRANDING_2026-11-29.md).

---

# Önceki teslim — başvuru bağlantısı

Normal CRUD ile oluşturulmuş aynı TEST öğrenci #11 / başvuru #6 için ayrı Final Acceptance aşaması ve belge grubu hazır; TEST-APPLICATION-6 vize dosyası staging UI'de açıldı. Aşama geçişindeki mikro/milisaniye CAS hatası düzeltildi. Son release: staging-20261129T190506Z-8d1ec2f84926. Migration ve production değişikliği yok.

**29 Kasım devam testi: değerlendirme ve ön PDF doğrulandı.** Kullanıcının açık test onayıyla, taslak editörü #1 dışında mevcut sentetik admin #3 normal giriş yaptı; dört TEST kaynak, tam kapsamlı Karachi rotası ve TEST-INSTRUCTIONS mevcut yayın API'siyle onaylandı (katalog revizyonları 17–22). Yetki, aktör veya editör kaydı değiştirilmedi; bu otomasyon testi bağımsız insan/hukuk incelemesi iddiası değildir.

Aynı öğrenci #11 / başvuru #6 üzerinde UI ile TEST rıza simülasyonu, kendi final kabul belgesinin yalnız kabul gerekliliğine eşlenmesi ve gönderim yapıldı. `TEST-VISA-TEST-APPLICATION-6-1`, v1, 2026-11-29 tarihli **6/100 ön değerlendirme** oluştu; üç sayfalı PDF UI'den indirildi ve tüm sayfaları görsel incelendi. Tekrarlanan ön rapor talebinde rapor sayısı 1 kaldı. Tamamlanmış rapor isteği HTTP 422 `critical_incomplete` verdi: 13 belge eksik, iki koşullu kontrol belirsiz. Admin Students görünümünde Submitted / 15 açık kontrol / 1 rapor doğrulandı. Eksikler tamamlanmış veya AI ile doğrulanmış sayılmadı.

Bu turda uygulama kodu/migration/deploy yapılmadı; mevcut staging release korundu. Gerçek öğrenci, gerçek mesaj ve production etkisi yok. [Ayrıntılı sonuç ve kalanlar](VISA_APPLICATION_BRIDGE_2026-11-29.md).

---

# Güncel — Ortak kaynaklar ve ölçeklenebilir Excel

29 Kasım 2026 · Staging · [Vize Hazırlığı](https://staging.findandstudy.com/admin/visa-preparation) · [Taslak PR #49](https://github.com/findandstudy/Find-And-Study-OS/pull/49)

- Excel: 20.000 veri satırı / 8 MiB; aynı import/export bütçesi, ZIP/formül/güvenlik kontrolleri, 100 satırlık UI önizleme sayfaları. Mevcut 4 MiB katalog JSON sınırı korunur; sınırsız kapasite iddiası veya migration yok.
- Bir kaynak, açıkça seçilen birden çok rotada kullanılabilir. Aramalı seçim, her rota için dondurulan kaynak kapsamı, bağımsız onay ve sürüm pinleri korunur. Vatandaşlık/ikamet ayrımı otomatik genişlemez.
- Yeni Excel'de Kaynak Bağlantıları sayfası: SourceCode / RouteCode. Tek hücreye uzun kod listesi yazılmaz. Önceki 8/10 sütunlu dosyalar ve ara AdditionalRouteCodes biçimi okunur; PDF ve eski metadata korunur.
- Moğolistan ikametli sekiz kapsam tek resmî kaynak kaydına bağlandı; eski yedi kopya kayıt silinmedi. **37 rota / 139 kaynak / 610 belge / 203 adım / 2 PDF** korunur (seed dahil). Yalnız yedi rotanın sourceCode referansı değişti; kalan alanlar birebir aynı. Teyit engeli ve yayımlanmamış durum korunur; bağımsız onaylı güncel rota 0.
- UI: eski 990/990 Unchanged; 1.191 satırlık sentetik dosya geçerli önizleme aldı, kaydedilmedi. Ortak kaynak aktarımı 141 Update, tekrar 141 Unchanged. Son normalize export/reimport **997/997 Unchanged** (yedi yeni bağlantı satırı), sıfır hata/çakışma.
- Son staging release **staging-20261129T180429Z-ef05b7da5273**, source **ef05b7da527374384d4fdee55b2ce8794cecd362**. Build/deploy exit0, health ok/dbConnected=true. Exact-candidate frontend206 + admin4 + blog/visa/workflow/PDF51 = **261 PASS**. 23 dil parity, TypeScript ve production build geçti.
- Önceki öğrenci portalı/Course Finder işleri ve vize taslakları korunur. Production, migration/backfill, gerçek öğrenci, sağlayıcı, e-posta/WhatsApp veya rota/kaynak yayını yapılmadı.

[Kullanım ve teknik sınırlar](VISA_SHARED_SOURCES_AND_WORKBOOK_2026-11-29.md) · [Doğrulama kanıtı](evidence/VISA_SHARED_SOURCES_VERIFICATION_2026-11-29.json)

---

# Güncel — Moğolistan ikameti için Türkiye kaynak taslakları

29 Kasım 2026 · Staging admin UI · Yayın ve gerçek gönderim yok

- Türkiye'ye yönelik sekiz yeni vatandaşlık/ikamet/başvuru kapsamı kaydedildi: MN, PK, IN, BD, NP, BT, CN, KZ vatandaşları; ikamet ve başvuru ülkesi MN. Ulanbator Büyükelçiliğinin resmî öğrenim vizesi PDF'sinden 8 kaynak, 111 belge maddesi ve 40 süreç adımı hazırlandı. Yabancı vatandaşların Moğolistan ikamet kartı şartı ayrı korundu.
- Seed hariç toplam **36 rota, 138 kaynak kaydı, 609 belge maddesi, 202 süreç adımı**; seed dahil UI 37 rota / 139 kaynak / 610 belge gösterir. Bağımsız onaylı güncel rota **0**. Dünya çapındaki kombinasyonlar tamamlanmış değildir.
- Kaynak PDF erişilebilir ve SHA-256 ile kaydedildi. Onu listeleyen HTML sayfası tarayıcıda 404 verdi; PDF revizyon/güncel uygulanabilirlik teyidi açık. Sekiz kaynak **Conflict=true**, hepsi taslak. İndeks tarihi belge revizyon tarihi sayılmadı; ücret ve fotoğraf ölçü birimi teyitsiz güncel kural yapılmadı. Valid through idari yeniden kontrol tarihidir, resmî hukukî bitiş tarihi değildir.
- UI önizleme: **167 Create, 0 hata/çakışma**. Kaydetme sonrası aynı dosya **167/167 Unchanged**. Tam sistem export'u tekrar UI önizlemesine alındı: **990/990 Unchanged**. Sekiz rota ve sekiz kaynak editörü ayrı ayrı açılarak alanlar kontrol edildi. Kanonik importer testi de geçti.
- **Ölçek sınırı:** tam export 1000 satır tavanına yaklaştı (990). Sonraki kapsam eklemesinden önce ortak kaynak/kural paketleri ve Excel sınırının sürdürülebilir çözümü gerekir; koruma kaldırılmadı, ALL eşleşmesi uydurulmadı.
- Bu teslim yalnız staging kaynak verisidir; kod/deploy/migration yok. Önceki öğrenci portalı işi korundu. Mevcut staging release `staging-20261129T172015Z-63fe2c4d8c69` (kaynak head `63fe2c4d8c69810b9ec8748063aae6d792f3352a`) değişmedi. Production, gerçek öğrenci, AI sağlayıcısı ve e-posta/WhatsApp gönderimi kullanılmadı.

[Kontrol kanıtı](evidence/VISA_TURKEY_MONGOLIA_VERIFICATION_2026-11-29.json) · [Resmî PDF](https://ulanbator-be.mfa.gov.tr/Content/assets/consulate/images/localCache/1/478fffc4-ad10-4eaa-994e-0c33748e9d4e.pdf)

---

# Önceki teslim — Türkiye vatandaşlık / ikamet kapsam genişletmesi

29 Kasım 2026 · **Staging admin UI / yalnız yayımlanmamış taslaklar**

- [Vize Hazırlığı → Destinations → Türkiye](https://staging.findandstudy.com/admin/visa-preparation): **24 yeni tam kapsam**, toplam **28 rota, 130 rotaya bağlı kaynak / 14 farklı resmî veya yetkilendirilmiş URL, 498 belge maddesi, 162 süreç adımı**. Önceden var olan TEST seed bu sayılara dahil değildir ve korunmuştur.
- On vatandaşlık (PK, IN, US, BD, NG, NP, BT, CN, KZ, MN), altı ikamet/başvuru ülkesi (PK, IN, US, BD, NP, NG). Herkesin kendi ülkesinden başvuru yaptığı varsayılmadı: ABD, Hindistan ve Nijerya'daki yabancı ikamet şartları ayrı kayıtlıdır. Kathmandu/Nepal, New Delhi/India ile karıştırılmaz. Bütün dünya veya bu on ülkenin bütün yerel konsoloslukları kapsandı denmez.
- **Yeni Delhi:** canlı resmî Contact, 20 Nisan 2022 VAC/yetki bölgesi ve 3 Mayıs 2024 genel sticker sayfası okundu. Sonuncu öğrenim başvurularını açıkça 22 Ocak 2020 eğitim listesine yönlendirir, Gateway kanalını doğrular. Eski “erişilemedi/kanal/yetki bölgesi bilinmiyor” metni kaldırıldı; kaynak Conflict=false. Bu bir 2026 belge-listesi güncellemesi veya elçilikten şahsi yazılı teyit iddiası değildir; yayın tarihleri kaynak metninde kalır. 2022 ücretleri güncel sayılmadı.
- **Dakka:** resmî eğitim notu, İngilizce belgeler, bir yıllık banka/solvency ve kurumsal kabul iletimi; Şubat 2026 Mosaic tek yetkili merkez duyurusu. **Nijerya:** elçiliğin Haziran 2026 duyurusuyla yetkilendirilmiş Sefa Student Visa listesi, altı aylık banka/son on günde düzenlenme, merkez sigortası ve yabancılarda Nijerya ikameti. Ocak Lagos kapanışı, Haziran açılış duyurusu karşısında güncel kural yapılmadı. TRNC transit hükümleri alınmadı.
- **UI testi:** 28 rota ve 130 gerçek kaynak editörü tek tek açıldı. Vatandaşlık/ikamet/başvuru/hedef, belge koşulları, kaynak rota bağları ve sağlayıcının resmî yetkilendirme bağlantıları kontrol edildi. İlk Excel önizlemesi 722 Create + 7 Update + 16 Unchanged, sıfır hata/çakışma; Save draft sonrası yeniden önizleme **745/745 Unchanged**. Export dosyası kanonik parser ile tekrar karşılaştırıldı. Öğrenci sayısı hâlâ **0**; hepsi taslak/Approval required.
- **Açık sınır:** mevcut model her eşleşmeyi ayrı tutar; her kayıt türünde 200 kayıt, dosyada 1000 satır sınırı vardır. Şu an toplam seed dahil 29 rota/131 kaynak vardır. Tüm dünya çarpımı tamamlanmadı. Bunun için ortak ülke/ikamet/mission kural paketleri ve açık istisnalarla kalıtım gerekir; sahte ALL vatandaşlığı, varsayılan eşleşme veya farklı ülke listesinin kopyası eklenmedi. Zorunlu Valid through alanına girilen gün, yalnız idari tekrar-kontrol günüdür; resmî geçerlilik süresi iddiası değildir.
- Veri UI ile staging'e kaydedildi; uygulama kodu, migration, deploy, production, gerçek öğrenci, model çağrısı veya mesaj gönderimi yok. Bağımsız kaynak/rota onayı verilmedi. Runtime **43027bb6** korunur. Önceki işler ve untracked PDF çıktıları korunur.

[Kapsam ve kanıt](VISA_TURKEY_COVERAGE_EXPANSION_2026-11-29.md) · [Export/tekrar test verisi](evidence/VISA_TURKEY_EXPANSION_VERIFICATION_2026-11-29.json).

---

# Önceki teslim — Türkiye resmî kaynak taslakları

29 Kasım 2026 · **Staging admini / yayımlanmamış kaynaklar**

- [Vize Hazırlığı → Destinations → Türkiye](https://staging.findandstudy.com/admin/visa-preparation): 4 yeni kesin kapsam; PK/PK/Karaçi, IN/IN/Yeni Delhi, US/US/New York ve PK/US/New York. **7 resmî URL, 15 rotaya bağlı kaynak, 56 belge, 21 süreç adımı.** Bütün dünya vatandaşlık/ikamet kapsamı tamamlandı denmez.
- Kayıtlar mevcut Excel UI'sinden taslağa alındı. Dört rota ve 15 kaynak editörü tek tek kontrol edildi. Gereklilik, koşul ve kaynak bağları; pasaport, ebeveyn/sponsor, ikamet statüsü, ABD vatandaşlığına göre harç farkları korundu. Önceden var olan TEST seed kayıtları değişmedi.
- Resmî menüdeki güncel iki sayfalı New York 2026 PDF'si kullanıldı; eski indeks dosyası değiştirildi. **Üç aylık banka dökümü/sponsor alternatifi**, altı aylık sigorta ve ülke vatandaşlığına göre harç ayrımı düzeltildi. İki PDF eki UI'den kaydedildi ve indirme hash'i özgün resmî dosyayla aynı çıktı.
- Tek açık kaynak engeli Yeni Delhi'nin **22 Ocak 2020** listesinin güncel kapsam/kanal teyididir. Diğer kaynakların canlı resmî metinleri tarayıcı/web ile okundu. 14 kaynakta ek Conflict engeli yoktur ama hepsi hâlâ **taslak**; bağımsız onay verilmedi. Dört önizleme Approval required ile bloke oldu.
- Son UI tekrar önizlemesi **96/96 Değişmedi**; sistemden export edilen alanlar hazırlanan paketle birebir aynı. Eski kayıtlar korundu; gerçek dosya sayısı 0. Kod değişikliği/deploy/migration/production, gerçek öğrenci veya gerçek gönderim yok. Runtime son sürümü hâlâ 43027bb6 / staging-20261129T132528Z-43027bb6bc4d.
- Tarihler idari yeniden kontrol tarihi olarak bugün girildi; resmî son geçerlilik tarihi uydurulmadı. Diğer vatandaşlık/ikamet kombinasyonları otomatik kapsama eklenmedi.

[Kaynaklar, kapsam, UI kontrolü ve teyit bekleyenler](VISA_TURKEY_OFFICIAL_SOURCES_2026-11-29.md).

---

# Güncel — Katalog bağlantılı Vize Hazırlığı admini

29 Kasım 2026 · **Staging / yalnız TEST**

- [Vize Hazırlığı](https://staging.findandstudy.com/admin/visa-preparation) üst menüsü **Overview · Destinations · Students** oldu. Destinasyon seçilince ülkeye ait iç kenar menüsü açılır. Rota, belge ve süreç tek tam düzenleme formundan da yönetilebilir; öğrenci/acente portalı bu teslimin kapsamı değildir.
- Destinasyonlar ayrı ülke kaydından değil **aktif katalog ülkesi + aktif/açık okul + en az bir aktif ve kontenjanı dolmamış program** üzerinden okunur. Bilinmeyen kontenjan sıfır kabul edilmez. Mevcut kanonik ülke eşleştiricisi kullanılır; katalog kopyalanmaz/değiştirilmez. UI kontrolünde **19 uygun ülke** vardı. Bu sayı sabit değildir. Katalog kullanılabilirliği ile onaylı/güncel vize rota kapsamı ayrı gösterilir.
- **Students** yetkili TEST dosyaları için salt okunur arama, rıza/gönderim, kaynak engeli, belge eksikleri ve sürümlü/tarihli rapor görünümüdür. Şu anda mevcut TEST dosya sayısı **0**; gerçek öğrenci listesi veya portalı açılmadı. Gerçek öğrenci/acente erişimi, otomatik araştırma ve sağlayıcı çağrısı bu çalışmada eklenmedi.
- AI talimatları ve Excel aktarımı ortak kapsamlarını korur ve arayüzde açıkça belirtilir. Ortak TEST simülatörü Overview altında kapalı bir açıklama alanındadır. Ülke içindeki Preparation workflow işleyiş açıklamasıdır. Kaynak/onay, tenant/CSRF, sürümleme, 95 tavanlı TEST skoru ve önceki pipeline kontrolleri korunur.
- [Taslak PR #47](https://github.com/findandstudy/Find-And-Study-OS/pull/47), runtime kaynak commitleri: **034d5438 + c4d61816 + 99766496**. Staging integration: **43027bb6bc4d31bea06520f2dd200887ae29dba0**; release **staging-20261129T132528Z-43027bb6bc4d**; image **findandstudy-staging-app:editorial-43027bb6**. Deploy exit=0, source clean, public health/dbConnected=true, runtime 10042:10042 ve read-only rootfs doğrulandı. DB konteyneri korunur; migration/backfill yok. Apply production ve eski çalışmalar değiştirilmedi; PR merge edilmedi.
- **Testler:** 48/48 yerel odaklı test, son ek unavailable-country HTTP/PostgreSQL kontrolünde 7/7, API/UI TypeScript ve 23 dil parity PASS. Son birleşik staging build: **190/190 frontend + 4/4 admin + 46/46 blog/vize domain/PDF**, sıfır test hatası. Disposable PostgreSQL durduruldu.
- **UI kanıtı:** İngilizce/Türkçe üç sekme ve ülke içindeki yedi bölüm ziyaret edildi. Destinasyon kilitli TR idi; mevcut ayar değişmeden kaydedildi. Onaysız rota önizlemesi Approval required ile bloke oldu. Mobil 390×844'te sayfa genişliği 375–390 px, taşma yok; menü/tablo kendi alanında kayıyor. Excel export indirildi ve aynı dosya UI üzerinden önizlendi: beş satırın hepsi Değişmedi, import commit edilmedi. Arapça testte tespit edilen Radix varsayılan LTR kusuru i18n dir aktarımıyla düzeltildi; son sürümde iki sekme kökü rtl, iç menü sağda ve mobil görünüm doğrulandı. Dil tercihi başlangıçtaki İngilizceye döndürüldü; viewport resetlendi.

Ayrıntı: [Admin navigasyon teslim notu](VISA_ADMIN_NAVIGATION_2026-11-29.md).

---

# Güncel — Aşama erişimi / otomatik rota ayrımı

29 Kasım 2026 · **Staging / yalnız TEST**

- Pipeline stage editöründeki Route code seçimi kaldırıldı. Aşama, hedef ülke seçmeden mevcut uygun başvurular için erişim kuralıdır; Recipient ve merkezi e-posta/WhatsApp seçimleri korunur. Eski aşama routeCode verisi yeni kayıtta elenir ve rota seçiminde kullanılmaz.
- Kurallar vatandaşlık + ikamet + başvuru ülkesi + hedef ülke + vize türü + konsolosluk bölgesi ile tek yayımlanmış rotadan otomatik çözülür. Kaynak yok/çakışmalı ise dosya erişimi açık olabilir; değerlendirme/AI/rapor üretimi bloke kalır. Sonradan kaynak onayında aynı dosya devam eder, izinli ilk komutta binding receipt kaydedilir. Önceden bağlanmış dosya rotası ve raporları sessizce değiştirilmez. Access-link bildirimi değerlendirme hazır olduğu anlamına gelmez.
- [Taslak PR #46](https://github.com/findandstudy/Find-And-Study-OS/pull/46), runtime kaynaklar `6ad73794` + `694726fd`. Staging integration `b8997cdd7d27594013a771f4a65bc45723337b47`; release `staging-20261129T121232Z-b8997cdd7d27`; imaj `findandstudy-staging-app:editorial-b8997cdd`. Deploy exit=0, source clean, public HTTP health/dbConnected=true. DB konteyneri korunmuştur; migration/backfill yok. PR’lar merge edilmedi.
- **Test:** 46/46 yerel odaklı katalog/Excel/HTTP/PostgreSQL/workflow/PDF/admin, API/UI TypeScript ve 23 dil parity PASS. Son birleşik staging build’inde 190/190 ön yüz, 3/3 admin ve 46/46 blog+vize domain/PDF testi PASS. Türkiye/Kanada aynı stage, eksik/çelişkili rota, altı kriterde tam eşleşme, eski stage routeCode’un etkisizliği ve kaynak onayından sonra aynı dosyada consent testleri vardır. Disposable DB iş sonunda kapatıldı.
- **UI:** Yeni ayrı Settings sekmesinde Application / Visa OK açıldı. Etkin durumda Route code alanı sayısı 0; Recipient, Email ve WhatsApp görünür. Rota seçmeden Save başarılı oldu; reload sonrası etkinlik korundu. Test öncesi kaydedilmiş durum false idi; yeniden false yapılıp Save ve reload ile geri döndüğü doğrulandı. Orijinal kullanıcı sekmesinin düzenleme durumuna müdahale edilmedi. Kaynak/rota yayınlama, gerçek öğrenci dosyası veya mesaj oluşturulmadı.
- Gerçek application/lead/student/work-card writer, öğrenci pilotu, model sağlayıcısı ve gerçek gönderimler hâlâ kapalıdır. Başvuru-kabul/depozito uygunluğu, öğrenci consent/submission, rol ve tenant sınırları korunur. Kaynak eksikliği değerlendirmeyi durdurur; bu yeni davranış eski “kaynak yoksa access dosyası da açılmaz” TEST davranışını supersede eder.

Ayrıntı: [Aşama erişimi ve otomatik rota notu](VISA_STAGE_ACCESS_AUTO_ROUTE_2026-11-29.md).

---

# Güncel — Tüm pipeline aşamalarında Vize Hazırlığı

29 Kasım 2026 · **Staging / yalnız TEST**

- [Settings → Pipeline Stages](https://staging.findandstudy.com/admin/settings): Lead, Student ve Application için her kayıtlı aşamada görünür Vize Hazırlığı aç/kapat anahtarı. [Bağımsız pipeline’lar](https://staging.findandstudy.com/staff/pipelines): Pipeline settings → Stages bölümünde her kayıtlı aşamada aynı kontrol. Birden fazla aşama seçilebilir. Vize ayarının ayrı Save düğmesi olduğu ekranda belirtilir.
- [Taslak PR #45](https://github.com/findandstudy/Find-And-Study-OS/pull/45), runtime kod kaynakları `267667a7` + `4cdf998f`. Staging entegrasyon commit’i `f3de21d7ccf94833da08a1ad4c9273e85ae3cb5c`, release `staging-20261129T115602Z-f3de21d7ccf9`, imaj `findandstudy-staging-app:editorial-f3de21d7`. Deploy exit=0; public health yeni sürüm ve dbConnected=true; kaynak temiz. DB konteyneri aynı kaldı; migration/backfill yok. PR’lar merge edilmedi.
- Ayar kimliği pipeline türü + bağımsız board kimliği + aşama anahtarıdır. Eski türsüz ayarlar Application olarak okunur. Eski Application davet dedup anahtarı korunur. E-posta/WhatsApp seçimi mevcut merkezi kütüphanede doğrulanır. Pasifleştirme, kullanılamayan bir gönderici yüzünden engellenmez. Geçersiz/başka tenant/arşivlenmiş bağımsız aşama yeni aktivasyonu ve mock taşıyıcıyı engeller.
- **Test:** 43/43 odaklı yerel test ve son pasifleştirme düzeltmesinde 9/9 HTTP/PostgreSQL tekrarı geçti. API/UI TypeScript ve 23 dil parity PASS. Son staging build’inde 190/190 ön yüz, 3/3 admin ve 44/44 blog+vize domain/PDF testi PASS. Disposable PostgreSQL test sonunda durduruldu. Guard’lı scope-fixture SQL yalnız bu disposable DB’de kullanıldı; staging’e uygulanmadı.
- **UI kanıtı:** Lead/New, Student/Active ve Application/Inquiry kontrolleri ayrı ayrı açılıp Save ile kaydedildi. Reload sonrası üçü de açıktı. Lead kapatıldıktan sonra Student hâlâ açıktı. Sentetik “TEST — UI ve çeviri kontrolü” bağımsız pipeline’ında ilk iki aşama birlikte açıldı; reload sonrası [true,true,false] okundu. İlkini kapatınca ikincisi açık kaldı. İş bitiminde denenmiş üç core kontrol ve üç bağımsız kontrol reload sonrası [false,false,false] olarak doğrulandı. Kayıt/öğrenci taşınmadı, stage adı/renk/akış değiştirilmedi. Kullanıcı için Visa OK aşama editörü açık bırakıldı.
- **Sınır:** Bu teslim aşama yapılandırması ve sentetik yürütmedir. Gerçek Lead/Student/Application/work-card writer’ları gerçek öğrenci dosyası açmaya bağlanmış değildir. Gerçek öğrenci pilotu, model sağlayıcısı ve gerçek e-posta/WhatsApp gönderimleri kapalıdır. Onaylı rota, kabul/depozito uygunluğu ve öğrenci rızası/gönderimi koşulları atlanmaz. Eski rapor ve belgeler korunur.
- Yeni iki açıklama 23 dilde eklendi. Kaynak branch’teki geliştirme amaçlı i18n üreticisi ayrıca mevcut ek anahtarları silmeden koruyacak şekilde düzeltildi; bu utility runtime’da çalıştırılmıyor.

Ayrıntı: [Tüm pipeline aşamaları notu](VISA_ALL_PIPELINE_STAGES_2026-11-29.md). Önceki admin workspace ve içerik/SEO işleri aşağıdaki kanıtlarıyla korunur.

---

# Güncel — Vize Hazırlığı

29 Kasım 2026 · Destinasyon ve rota odaklı yönetim · **Staging / yalnız TEST**

- [Yönetim ekranı](https://staging.findandstudy.com/admin/visa-preparation): Genel bakış, Destinasyonlar, Rotalar ve Kurallar, Belge gereklilikleri, Süreç adımları, Kaynak Kütüphanesi, AI Talimatları ve Test, Excel, Hazırlık akışı. Mevcut ortak admin bileşenleri ve 23 dil kullanıldı.
- [Taslak PR #44](https://github.com/findandstudy/Find-And-Study-OS/pull/44), kod kaynağı `20c3c5e47073ef20ecc79475cf16c9e215a4f181`; PR #43 üzerine ayrı branch. Hiçbir PR merge edilmedi.
- Staging entegrasyon commit’i `8cbc6b1631396cbaaf31662fced7c0aca3e4e3b0`; release `staging-20261129T112501Z-8cbc6b163139`; imaj `findandstudy-staging-app:editorial-8cbc6b16`. Sağlık yanıtı HTTP 200, `dbConnected=true`; kaynak ağacı temiz. Dağıtım exit=0. Yalnız app konteyneri güncellendi, DB konteyneri aynı kaldı. Migration/backfill yok; önceki 152/152 schema korundu.
- **Windows 41/41 odaklı test**, API/UI TypeScript, 23 dil key/placeholder, olağan frontend build ve **189/189** ön yüz regresyonu geçti. Birleşik staging build’inde **190/190** ön yüz, **3/3** admin ve **43/43** blog+vize domain/PDF testleri geçti. İzole yerel test PostgreSQL’i iş sonunda durduruldu; mevcut başka DB’ye dokunulmadı.
- **Staging UI:** Genel bakış gerçek katalogda 1 destinasyon, 0 onaylı/güncel rota, 1 gereklilik ve 1 kaynak inceleme ihtiyacı gösterdi. Türkiye metadata kaydına yalnız TEST notu UI üzerinden kaydedildi ve reload sonrası korundu. Kural/kaynak onayı veya canlı öğrenci kaydı yaratılmadı. Belge ve adım editörleri diğer rota alanlarını göstermeden odaklı açıldı. Yetkili sağlayıcı seçilince resmî yetkilendirme URL alanı göründü; bu deneme kaydedilmeden kapatıldı.
- **Görsel:** Masaüstü genel bakış, sekmeler ve pencereler incelendi. 390 px mobilde belge genişliği 375 px; yatay taşma/ham `visaAdmin.*` anahtarı yok. Görünüm override’ı sıfırlandı. Tüm 23 dilde otomatik metin/placeholder kontrolü vardır; 23 dilin her biri için ayrı manuel UI turu yapıldığı iddia edilmez.
- **Yeni TEST skor politikası:** toplam puan tavanı 95/100. Bu bir vize alma olasılığı değildir. Kritik eksik tamamlanmayı engeller; eski rapor bytes/snapshot’ları değiştirilmez.
- **Devam eden sınırlar:** gerçek final-kabul/application writer bağlantısı, gerçek öğrenci portalı/consent/OCR ingest’i, partner logolu rapor çözümleyicisi ve gerçek model/gönderim pilotu açık değildir. Partner logosu desteği UI’de bekliyor olarak görünür. Gerçek e-posta/WhatsApp ve arka plan işleri kapalıdır; Apply production’a dokunulmadı.
- **Küresel kapsam:** kaynaklar henüz 30–40 destinasyon için toplanmadı. Bir ülke kaydı tüm vatandaşlık/ikamet/başvuru rotalarını onaylamaz. Temel kural paketi + rota istisnası kalıtım motoru sonraki veri modelidir; mevcut 200 rota / 4 MiB pilot sınırı kaldırılmadı.

Ürün kurgusu, Excel uyumluluğu ve kalan ölçekleme işleri: [Yönetim uygulama notu](VISA_ADMIN_WORKSPACE_2026-11-29.md).

Önceki içerik/SEO işi tamamlanmış durumda korunur; dönüş noktası `Find-And-Study-OS-Staging-Blog-Seo/STAGING_EDITORIAL_IMPROVEMENTS_2026-11-29.md`, kaynak `236065ff`. Bu yönetim işi içerik üretimi veya blog yayın durumu değiştirmedi.

---

# Önceki ikinci dilim teslimi

# Güncel — Vize Hazırlığı

29 Kasım 2026 · İkinci dilim · **Staging / yalnız TEST**

- [Yönetim ekranı](https://staging.findandstudy.com/admin/visa-preparation): beşinci **Preparation workflow / Hazırlık akışı** sekmesi eklendi. Application aşama editörü aynı kural bileşenini kullanır.
- [Taslak PR #43](https://github.com/findandstudy/Find-And-Study-OS/pull/43), kaynak `7df3c94758f2f2f048af75b3c6608d7780384da9`; ilk dilim PR #41 ayrı kaldı. PR’lar merge edilmedi.
- Staging entegrasyon commit’i `0c1f6c1cd45ba9b25d030eb8dfa5c2752c192aaf`; release `staging-20261129T092410Z-0c1f6c1cd45b`; imaj `findandstudy-staging-app:editorial-0c1f6c1c`. `/api/health` yeni release ve `dbConnected=true` döndürdü. Kaynak ağacı temiz; DB konteyneri yeniden başlatılmadı.
- `0151` yetkili `fas_migrator` çalıştırıcısıyla uygulandı: **152/152 ledger**, altı visa tablosunda FORCE RLS. Yeni tablo dışında mevcut kayıt backfill’i veya veri aktarımı yok.
- Migration öncesi `staging-backup-20261129T091253Z-0c1f6c1cd45b` checksum doğrulandı ve ayrı, ağ erişimi kapalı PostgreSQL’e geri yüklenip 151 kayıtlık ledger doğrulandı. Geçici geri yükleme/test konteynerleri kapandı; migration için geçici secret kopyası kaldırıldı.
- Gerçek e-posta/WhatsApp kapalı, arka plan işleri kapalı, Journey off, non-root `10042:10042` ve read-only rootfs korundu. Apply production’a dokunulmadı.

## Son kabul kanıtı

| Kontrol | Sonuç |
| --- | --- |
| Windows, ayrı disposable PostgreSQL 16 / HTTP / gerçek PDF | **34/34 PASS**. Yetki, CSRF, tenant RLS, Excel hata/çakışma/tekrar/roundtrip, bağımsız kaynak onayı, consent/submission, kritik eksik, mock bildirim, yarış/rollback, immutable PDF, eksik artefakt üretimi ve HTTP listener restart sonrası aynı SHA-256. |
| Linux, VPS’te ağ erişimsiz sentetik PostgreSQL ve HTTP | Aynı **34/34 PASS**. Gerçek staging kullanıcı/öğrenci tablosu veya gerçek gönderim kullanılmadı. Test HTTP harness’i session/CSRF kullandı; tam uygulamadaki tüm gerçek rol/grant varyasyonlarının pilot kabulü olduğu iddia edilmez. |
| Birleşik staging build | **190/190** ön yüz regresyonu ve **40/40** blog+vize odaklı test PASS; API/UI TypeScript, build, 23 dil key/placeholder ve bundle kontrolleri PASS. |
| Staging UI | Beşinci sekme açıldı. TEST aşama kuralı kaydedildi ve yeniden yüklemede korundu. Mevcut merkezi e-posta/WhatsApp seçimleri gösterildi; eksik seçimde Save kapalı ve automatic delivery disabled uyarısı görüldü. Onaysız rota ile aktivasyon **Source review required** gösterdi; dosya oluşmadı. Test kuralı pasife döndürüldü ve tekrar yüklemede pasif olduğu doğrulandı. |
| Mobil UI | 390 px viewport’ta 375 px belge genişliği; yatay taşma ve ham çeviri anahtarı yok. Masaüstü görünümü tekrar kontrol edildi. |
| PDF görsel | EN/TR/AR/ZH örnekleri bir sayfa; uzun ön değerlendirme 11 sayfa. Arapça RTL ve Çince glifler, satır/sayfa taşması kontrol edildi. Tüm 23 dilde aynı değerlendirme snapshot’ı kontrol edildi; resmî kural içerikleri kaynak dilinde açıkça korunur. |

**Açık sınır:** Staging ana katalogdaki TEST rota/kaynak/talimat taslakları bağımsız onay bekler; bu kapı atlanmadı. Bu nedenle ana staging UI’de pozitif öğrenci dosyası/PDF örneği yaratılmadı; pozitif onay→belge→rapor→download ve tekrar/izolasyon senaryoları izole sentetik HTTP/PostgreSQL’de kanıtlandı. Gerçek application writer’ı, gerçek belge/OCR ingest’i, gerçek öğrenci onayı/pilotu ve sağlayıcı gönderimi bağlı değildir. Model sağlayıcısı yolu hazırlanmış fakat etkinleştirilmemiştir; varsayılan sentetik açıklama simülasyonudur. TEST skoru gerçek ürün ağırlık onayı değildir. Bunlar tamamlanmış canlı yetenek olarak sunulamaz.

Önceki SEO/içerik işine dönüş noktası: `Find-And-Study-OS-Staging-Blog-Seo/STAGING_EDITORIAL_IMPROVEMENTS_2026-11-29.md`, kaynak `236065ff`, önceki staging `d96fe6ad`; içerik/okuma araçları bu vize release’inde korunmuştur. Bu işte yeniden içerik üretimi veya yayın durumu değişikliği yapılmadı.

---

# Önceki teslim ve uygulama kaydı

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

## 29 Kasım ikinci dilim — yerel uygulama, dağıtım öncesi

Önceki SEO/içerik işi staging’de `d96fe6ad3ad4f147d271f58b72c7089cd077aece` / `staging-20261129T081013Z-d96fe6ad3ad4` ile bitirildi. Vize işi ayrı `codex/staging-visa-workflow-20261129` branch’indedir; önceki işin dosyaları üzerine yazılmaz.

### Uygulanan ikinci dilim

- Application aşama editörüne rota, bireysel/acente/ikisi kapsamı ve ayrı e-posta/WhatsApp seçimleri eklendi. Şablon ve gönderenler mevcut merkezi yönetimden gelir; yeni şablon editörü yok. İstemci seçimi sunucuda tekrar doğrulanır.
- Yalnız TEST kimlikleri ve sabit sentetik fixture’lar ile aşama + Final Kabul kanıtı (veya ayrı doğrulanmış ödeme) kapısı; Final Kabul varken yeniden depozito istenmez. Bir başvuruya bir dosya, bir öğrenciye bir aktif seçim, on sentetik öğrenci sınırı vardır.
- Öğrencinin onayı ve gönderimi değerlendirmeden önce gereklidir. Acente onay/gönderim yapamaz; yalnız kendi TEST öğrencisinin belge receipt’ini ekler. Adminin simülasyon düğmesi gerçek öğrenci onayı değildir ve gerçek operatör audit kaydında kalır.
- Belge tekrar kullanımı aynı receipt’i korur; değişiklik sürüm ekler ve önceki gönderimi geçersiz kılar. Eksik, okunamayan, eski, çelişkili ve koşulu bilinmeyen zorunlu belgeler tamamlanmayı engeller.
- İngilizce asıl ve 23 dilde sunum PDF’si aynı dondurulmuş değerlendirmeden çıkar. Tarih, sürüm, referans, TEST kimliği, dört değerlendirme alanı, eksikler, kaynaklar ve kaynaklı süreç adımları içerir. Banka/pasaport numarası, ham belge, iletişim bilgisi veya imza içermez. Resmî kural metni onaylı kaynak dilinde korunur; çeviri ile yeni kural üretilmez.
- PDF ağ erişimsiz Chromium/shared renderer ile üretilir. İlk indirmede eksik artefakt oluşturulur; byte/hash değiştirilemez. Her indirmede yetki ve SHA-256 doğrulanır. Eski rapor ve dosyası korunur; güncelliği ayrı sorgulanır. HTTP listener yeniden başlatıldığında aynı PDF hash’i kontrol edilir.
- Test taşıyıcısı aşama/kanal tekrarını engeller; güncel kaynak, ayar, izin, suppression, sessiz saat ve gönderen/şablonu tekrar kontrol eder. Yalnız `delivered_mock` receipt ve özel portal yolu kaydeder; gerçek kuyruğa veya sağlayıcıya mesaj yazmaz.
- Kaynak açıklaması varsayılan `simulation` modundadır. İsteğe bağlı `synthetic_provider` yolu mevcut AI entegrasyonunu kullanır; etkinleştirilmedi. Onaysız/gönderilmemiş dosyada çalışmaz. Yalnız ilgili onaylı kaynak ve gereklilik verilir; araç/web, kişi bilgisi ve ham belge yoktur. Çıktı kaynak kodu ve gerçek alıntıya bağlıdır; skor veya vize sonucu üretemez. Idempotency, süre ve günlük deneme sınırları vardır.
- Yeni üç tablo ve FORCE RLS içeren `0151_visa_preparation_synthetic_workflow.sql` yalnız ayrı disposable PostgreSQL’de uygulandı. Zaten staging’de olan blog `0150` migration’ı yalnız migration prefix’i korumak için kaynak branch’e eklendi.

### Üçüncü gözde kapatılan bulgular

1. Kaynak yayını ile son değerlendirme arasında yarış: katalog ve dosya kararları kısa transaction-local tenant advisory lock paylaşır. PDF/model bu kilit dışında çalışır; sonuç kaydında yetki ve bağlam yeniden doğrulanır.
2. Yeni öğrenci onayından sonra eski raporun yanlış güncel görünmesi: güncellik artık geçerli onay ve güncel gönderim hash’ini de gerektirir.
3. Aşama değişiminin dosya geçmişine yansımaması: ayrı stage_changed receipt ve dosya revision’ı eklendi.
4. Kaynak engeli varken arayüzde etkin işlem düğmeleri: değerlendirme ve belge düğmeleri engellendi; API kapıları ayrıca korunur.
5. PDF hata yanıtında sayfadan çıkma: indirme aynı sayfada bounded Blob + hata/yeniden deneme akışına alındı.
6. Test fixture import’unun testleri iki kez çalıştırması: fixture ayrı dosyaya alındı; test sayıları tekrarları içermez.
7. Uzun PDF’nin taşması ve gereksiz ikinci sayfa: EN/TR/AR/ZH bir sayfa, uzun sentetik örnek 11 sayfa olarak render/görsel kontrol edildi.

### Açık canlı olmayan sınırlar

Bu kod gerçek application writer’ına, gerçek belge/OCR ingest’ine veya gerçek bildirim worker’ına bağlanmaz. Gerçek kişilerle aktivasyon, öğrenci onayı, gönderim, model sağlayıcısı ve canlı pilot açılmadı. Gerçek eşleşme ve belge doğruluk testi bu sentetik kabulün yerine geçmez. `TEST-SCORE-1` geçici eşit ağırlıklı demonstrasyondur; onaylanmış ürün skoru değildir. Aynı gün kaynak gözlemi zorunlu; otomatik resmî site değişiklik monitörü yoktur. Staging dağıtımının tamamlandığı ancak aşağıdaki sonraki kayıtla doğrulanabilir.
