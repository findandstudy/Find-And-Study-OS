# GPA ve Language Score rol denetimi — 30 Kasım 2026

Feature code `d1b3d3b70b40e77b6b2e733c3f4fc481ebd29122`, draft [PR73](https://github.com/findandstudy/Find-And-Study-OS/pull/73).
Staging source `42973364a94dce933911c07b61c76203a2e064ee`, release `staging-20261130T194930Z-42973364a94d`, image `findandstudy-staging-app:editorial-42973364`.

## Kaynak ve düzeltmeler

Öğrenci My Profile, staff/admin ve agent öğrenci ekleme/düzenleme, akademik kayıtlar, lead eğitim alanları, Inbox, public başvuru, AI review ve matching/typed admission alanları ortak GpaInput/GpaPairInput/GradeValueInput ve ExamScoreInput/ExamPairInput kullanır. Bunlar Catalog Options grading_systems ve exams tanımlarını okur. Form mount ve window focus üzerinde güncel katalog yeniden istenir; genel beş dakikalık query cache varsayımı bu alanlara uygulanmaz. API kayıtta güncel katalogdan aralık/adım/aktiflik kontrol eder.

Denetimde kalan iki eski davranış giderildi: e-posta doğrulaması sonrası registration profile → student projection GPA paydasını kaybediyor ve sınavı farklı `test:score` biçiminde yazıyordu. Artık kaynak ölçeği ve canonical exam code korunur, gecikmiş aktivasyon anında güncel katalog yeniden doğrulanır. Geçersiz, belirsiz veya pasifleştirilmiş skor yeni student puanı olarak yazılmaz; mevcut declaration geçmişi korunur. Public ve Inbox AI review da eski tahmini yüzdelik yerine gpaRaw kaynak değerini önceler; ölçek uydurmaz. Öğrenci onayı veya AI yetkileri genişletilmedi.

Self PUT, staff/agent PATCH/POST/bulk, akademik kayıt, lead/public/embed ve AI approval sunucu kapıları kontrol edildi. University/program minimumları da mevcut normalizeLanguageRequirements ve typed GPA doğrulamasına bağlıdır. Eski değiştirilmeyen tarihsel puanlar korunur; yeni/değişen puan aktif katalog kuralına uymalıdır. Veri topluca çevrilmedi.

## Test kanıtı

- Yeni activation snapshot testi: source scale, canonical exam code, 4/5/100 üst sınırı, belirsiz ölçek, yanlış sınav puanı, pasif ve değişmiş katalog kuralı. Seçili GPA/exam/matching24 test PASS; mevcut SSR/API/UI typecheck PASS.
- Code d1b3d3b7 exact-head CI: Convergence46498952061, Portal46498952055, Institution46498951886 SUCCESS.
- Staging network-none/non-root typecheck/build ve regression grupları237+35+32+22+115 PASS;1 mevcut DB testi SKIP. Exact source/clean worktree, açık üç backend/test path allowlist, aynı DB container, app-only/read-only runtime ve rollback kapıları korundu.
- Gerçek normal student, agent, subagent, agent_staff ve admin oturumlarıyla45 negatif HTTP denemesi: 4.01/4,5.01/5,100.01/100,3.755/4,tanımsız7 ölçeği,IELTS19/6.1,TOEFL121,tanımsız sınav. Hepsi422 GPA_INVALID/EXAM_SCORE_INVALID; her rolde eski puanlar aynı.
- Gerçek öğrenci UI: katalog3grade/9exam; geçersiz GPA/TOEFL reddi, geçerli3.75/4 +IELTS6.5 kaydı ve reload persistence. Sonra başlangıçtaki boş değerlere dönüldü; bütün profile input/select/textarea snapshot'ı exact aynı.
- Gerçek Super Admin UI, aynı student12 Edit Profile: aynı katalog seçenekleri; yanlış GPA/TOEFL kayıt hatası ve alan uyarısı; Cancel ile kapandı. Formdaki telefon kontrolünü geçmek için kullanılan geçici sentetik giriş kaydedilmedi.
- Normal sentetik alt acente UI: Students → Edit aynı student12; aynı3grade/9exam,101/100 veTOEFL121 kayıt hatası ve alan uyarısı. Cancel; veri yazılmadı. Test sonunda alt acente çıkışı ve aynı student18 normal girişi tamamlandı, profil snapshot'ı yeniden exact eşleşti.
- Tüm catalog_options grouped JSON ve student12 beş canonical document JSON exact aynı. Vize38route/140source,14rapor, catalog/workflowhash ve ikiPDFhash aynı. Yeni belge/rapor/başvuru oluşturulmadı.

Production, Next, migration, role grant, dış mesaj/model, gerçek başvuru submit veya admission kararı çalıştırılmadı. Entegrasyon/email/jobs kapalı, Journey off kaldı. PR draft. Host kanıtları `/tmp/staging-score-role-audit-20261130`: build/deploy, role-scores ve preservation snapshot'ları. Test hesap şifreleri repo/kanıt belgesine yazılmaz.
