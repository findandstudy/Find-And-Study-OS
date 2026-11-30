# Öğrenci başvuruları: aç/kapat ve belge talepleri

30 Kasım 2026. Yalnız staging/sentetik veri; production, migration, gerçek kişi, mesaj veya kurum başvurusu yok.

## Davranış

- My Applications kartlarında klavye ile kullanılabilen, `aria-expanded`/`aria-controls` içeren aç/kapat düğmesi vardır. İlk başvuru açık, kalanlar kapalı başlar. Kartlar bağımsızdır; kapalı kartta üniversite/program, aşama ve açık talep sayısı kalır. Kapalı içerikte belge sorgu/panelleri mount edilmez.
- Talepler öğrencinin mevcut `/students/me/missing-docs` endpoint'inden bir kez alınır, sunucu oturumuna ve istemcide tam applicationId'ye bağlıdır. Gelecek aşama veya uploadPermissionLevel filtresi açıkça istenmiş evrakı gizlemez. İzinler, kabul mektuplarına yükleme yetkisi veya aşama değişikliği olarak genişletilmez.
- Katalog belgesi ve serbest başlıklı talep, açıklaması ve doğrudan dosya alanıyla gösterilir. Canonical upload/finalize/document registration kullanılır. Hata retry ve upload busy durumu vardır. Eski StageDocumentsPanel talep gösterimi bu sayfada kapatılır; aynı talep iki kere görünmez.
- Öğrencinin yüklemesi `pending` kalır. Özel talepler “Uploaded, awaiting review” olur; yükleme kontrolü gizlenir, personel incelemesi gerekir. Katalog taleplerinin mevcut eşleşme/kapanış davranışı korunur; talebin kapanması dosyanın approved olması değildir.

## Kalıcı düzeltmeler

- POST documents öğrenci/acentenin açık applicationId'sini daha önce profile-level/null olarak kaydediyordu. Yetki kontrolünden geçmiş açık başvuru bağı artık korunur. applicationId+studentId birlikte gönderilmişse aynı çifte ait olmak zorundadır. Profil düzeyi yükleme, applicationId verilmediğinde devam eder.
- Açık talep için id/type/application kontrolü, transaction row lock ve respondedDocumentId kaydı vardır. Yanıtlanmış/kapanmış/yanlış kapsamlı talebe ikinci kayıt reddedilir. Sahiplik/grant/CSRF ve pending sınırları korunur.
- İki farklı özel talep `other` türünü kullandığında ikinci yanıt ilk belgeyi silmez. Katalog türü için mevcut aynı kapsamda sürüm değiştirme ve varsa profil kopyası davranışı korunur.
- Gerçek staging testinde legacy fulfillment SQL'inde `ANY(($n))` tekil parametre hatası bulundu. ID ve stage listeleri Drizzle `inArray` ile bağlı scalar IN ifadelerine taşındı. Eşleşen katalog talebi güncel yanıt belge ID'sini tutar; unrelated başvuru/aşama ilerletilmez. Ad hoc SQL veri düzeltmesi yapılmaz.

## Kaynak dosyalar

- UI: `StudentApplicationCard.tsx`, `StudentApplicationRequests.tsx`, `student/Applications.tsx`, `StageDocumentsPanel.tsx`.
- API: `routes/documents.ts`, `lib/missingDocsFulfillment.ts`.
- Test: 23 dil kart/talep SSR runner'ı, mevcut ownership route handler testine kapsam/yanıt/mismatch testleri, yeni gerçek helper SQL parametre regresyonu. Yeni UI metinleri mevcut 23 dil anahtarlarını kullanır.

## Kanıt

- Kod kaynakları `05e36b57`, `ad9e1bf1`, `e730734f`; [taslak PR56](https://github.com/findandstudy/Find-And-Study-OS/pull/56), PR55 üzerine. Merge yapılmadı.
- Aynı normal TEST öğrenci user15/student11: mevcut application6 ve bu test için açılmış TEST-only application7. Mevcut sentetik Admin3'ün create-application isteği branch guard'ında reddedildi; grant/branch değişmedi. Mevcut sentetik Super Admin2 ile application7 normal API'den açıldı.
- Masaüstünde ilk kart açık/ikinci kapalı; iki kartın ayrı açılıp kapanması, kapalı kartta talep2, talep bulunmayan kartın boş alan üretmemesi ve eski final/offer View/Download kontrolleri doğrulandı.
- Öğrenci UI'sinden iki özel talebe iki sentetik PDF yüklendi. Talep6→belge40, talep7→belge42; admin normal GET documents ve missing-doc-notes ile iki aktif/pending belgeyi student11/application6 kapsamında görebildi. İkinci yükleme birincisini silmedi. Gerçek yönetici tarayıcı oturumu kullanılmadı; yöneticiye ulaşma kanıtı yetkili API okumalarıdır.
- 390px mobilde açık talepler ve kapalı iki kart görsel kontrol edildi, scrollWidth=viewport390; geçici viewport sıfırlandı.
- Application7 katalog passport talebi8, kaynak aşaması final_acceptance olmasına rağmen kendi kartında gösterildi ve UI'den sentetik PDF yüklendi; belge43 application7/pending. Otomatik kapanış SQL hatası bu negatif kabulde ortaya çıktı; düzeltme sonrası doğrulama aşağıda kaydedilir.

Son yayın ve kapanış testi sonucu `VISA_PREPARATION_GUNCEL.md` başında tutulur. PDF/vize skor politikasında değişiklik yapılmadı; önceki çıktı ve diğer işler korundu.

## Son yayın ve kabul

- Staging integration789f5fa3944e7f0c287fbd47db6efc342beb15c5; release staging-20261130T073009Z-789f5fa3944e; image editorial-789f5fa3. Build/deploy exit0, HTTP200/statusok/dbConnectedtrue, app10042:10042/read-only/healthy, sourceclean, DB container aynı.
- SQL düzeltmeli tam build326 test: frontend218/admin5/API103. Son student/application guard değişikliği yalnız API'dedir; git diff ile UI/shared birebir eşliği doğrulandı, o build'in frontend çıktısı korundu. Son API typecheck/build ve104 test geçti. Birleşik kanıt218+5+104=327 PASS;23 dil parity ve yeni kart/talep SSR PASS.
- Normal TEST student15 ile application7'ye yeni canonical TEST belge sürümü API'den eklendi (belge45). Katalog talep8 otomatik fulfilled oldu ve respondedDocumentId45'e bağlandı; belgepending kaldı. Eski application7 belge43 normal aynı-tür sürüm değişimiyle soft-delete oldu; eski bytes silinmedi. Application6 belgeleri40/42 aktif/pending ve iki özel talep ayrı awaiting-review kaldı. Yetkili admin GET ile kontrol edildi; SQL ad hoc veri tamiri yapılmadı.
- Son öğrenci UI reload: application7 talebi artık listede yok, application6 iki awaiting-review talebi korunuyor. Kartlar Enter tuşuyla da ayrı açılıp kapanıyor. Eski final/offer ve vize PDF/skor akışı değiştirilmedi.
- Görevde kalan kabul adımı yok. Canlı pilot veya gerçek belge/provider/send yetkisi verilmiş sayılmaz.
