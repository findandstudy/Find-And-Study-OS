# Catalog üzerinden GPA not sistemleri — 30 Kasım 2026

Feature: `codex/staging-gpa-catalog-20261130`, code `bbae0532d22ee18d521f3083e038d20155ff6047`, draft PR [71](https://github.com/findandstudy/Find-And-Study-OS/pull/71).
Staging integration candidate: `a783a357f4bce7bd15ec70dca431b69c71c905d8`, base `9db45cad5c61d29890f6598c767ab1a08089257b`.

Catalog Options → Grading Systems / Not Sistemleri bağımsız başlığı eklendi. Başlangıç ölçekleri 4, 5 ve 100; min0, max ölçek, step0.01. Admin adı, minimumu, adımı ve etkinliği yönetir; yeni bir tam sayı ölçeği ekleyebilir. Mevcut ölçeğin paydası geçmiş verilerin anlamını korumak için değiştirilemez. Kayıt silinmez, pasifleştirilir. Varsayılan ekleme idempotenttir ve mevcut tanımları yeniden yazmaz.

Ortak GPA kontrolü solda not sistemi, sağda sayısal puan gösterir. Öğrenci profili, staff/agent öğrenci formları, akademik kayıtlar, lead, Inbox, public başvuru, ortak AI review, matching ve typed admission thresholds aynı katalog kuralını kullanır. Embed aynı katalogdan kural okuyarak uygun alan sınırları uygular; sunucu son otoritedir.

Yeni notlar kaynak ölçeğiyle korunur (`3.75 / 4`). Serbest metin eski veriler aynen gösterilir; ölçek tahmin edilmez veya yüzdelik değere topluca çevrilmez. Yeni/değişen puan aktif katalog aralığı/adımına uymalıdır; API aksi halde422 GPA_INVALID döner. AI'nin belirsiz/ölçeksiz notu otomatik canonical GPA yazımına geçmez ve bilinen eski notu silmez. Mevcut öğrenci onayı ve belge yetki sınırları korunur. Migration, role grant, production veya Next değişikliği yoktur.

## Doğrulama

- Yeni GPA sözleşmesi6, mevcut exam6/intake6/Inbox5 ve education extraction32 testleri PASS. Eski GPA normalization compatibility testleri17 PASS; yalnız geçmiş compatibility helper'ının davranışını kanıtlar, yeni girişe ölçek tahmini uygulamaz.
- Paylaşılan GPA SSR render, API/Edcons typecheck, 23dil key/placeholder eşliği PASS. Yeni metinler TR/EN, diğer paketlerde İngilizce fallback.
- Feature exact-head CI: [Convergence](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46493348982), [Portal](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46493348440), [Institution](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46493348267) SUCCESS.
- Integration writer242/3097surface/classified242/externalallow0; role91dosya/1029registration/errors0. Karantina ve authorization politikaları gevşetilmedi.

Staging runtime ve UI kabul kanıtı dağıtımdan sonra aşağıya eklenecektir.
## Staging kabulü — tamamlandı

Runtime: `a783a357f4bce7bd15ec70dca431b69c71c905d8`, release `staging-20261130T192314Z-a783a357f4bc`, image `findandstudy-staging-app:editorial-a783a357`.

- Network-none/non-root izole build; API/UI typecheck/build ve test grupları237+34+32+22+115 PASS,1 mevcut DB testi SKIP. Education import testi yalnız DB client initialization için kapalı127.0.0.1:1 test URL'siyle çalıştırıldı; bağlantı veya provider çağrısı yapılmadı.
- Exact reviewed source/clean worktree, explicit12 backend/shared-path, unchanged dependency graph, sameDBcontainer, read-only/non-root runtime, app-only deploy, health/release ve rollback kapıları korundu. Staging liveintegrations/email/jobs kapalı, Journey off.
- Admin Chrome Catalog Options içinde Grading Systems(0) → default3. İkinci seed sonrası3 kaldı. Exams9 ve Language7 yerinde. Edit4-point paydası disabled; step0 ile Save disabled; eski0.01 değeriyle kaydetme geçti.
- Normal öğrenci user18/student12 hesabında selector4/5/100 görüldü. 3.75/4 Save ve reload PASS.4.5/4,5.01/5,101/100 ve3.755/4 geçersiz; alan uyarısı ve API422 hata yolu doğrulandı. Reload önceki3.75/4 değerini korudu.
- Test notu UI ile başlangıçtaki boş değerine döndürüldü. Reload sonrası GPA/scale boş; diğer bütün input/textarea/select değerleri başlangıç snapshot'ıyla exact eşleşti. Desktop split alan görsel kontrolü PASS.
- Beş canonical belge tüm JSON alanlarıyla; dokuz sınav tanımı tüm JSON alanlarıyla aynı. Vize38route/140source, catalog/workflowhash, app6 12/app8 2rapor ve mevcut ikiPDF hash'i aynı. Yeni application/report/document oluşturulmadı.
- Production, Next, migration, role grant ve dış iletişim değiştirilmedi. PR draft.
