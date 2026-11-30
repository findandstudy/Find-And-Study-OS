# Exams kataloğu ve ortak sınav puanı — 30 Kasım 2026

[Taslak PR70](https://github.com/findandstudy/Find-And-Study-OS/pull/70). Feature kodu `2b8f550fb4ab66a60ce5b803f1b55c19e778f9cb`; staging integration `9db45cad5c61d29890f6598c767ab1a08089257b`; dağıtılan release `staging-20261130T185048Z-9db45cad5c61`.

## Davranış ve veri sözleşmesi

Catalog → Options altında **Exams**, Language kategorisinden ayrı bir paneldir. Sınav adı, kalıcı kod, sayısal minimum/maksimum/adım veya izinli seviyeler, seçim listesi/sınırlı sayı girişi, HTTPS resmî kaynak ve kontrol tarihi yönetilir. Kod değiştirilemez. Tarihsel ölçek silinmez, pasifleştirilir. Yeni sınav ve default seed aynı transaction advisory lock'unu kullanarak aynı kodu iki kez oluşturmaz; seed yalnız eksikleri ekler ve mevcut admin düzenlemesini geri almaz. Aynı mevcut catalog manager role guard'ı korunur; yeni role grant veya public writer açılmadı.

`ExamScoreInput` telefon girişi gibi solda sınav, sağda o sınavın puan kontrolünü gösterir. Öğrenci My Profile, staff/agent öğrenci oluşturma/düzenleme ve akademik kayıtlar, lead eğitim alanları, Inbox, public başvuru, ortak AI review aynı bileşeni kullanır. Student matching ve üniversite/program kabul şartları mevcut structured JSON alanlarına ortak pair adapter ile bağlanır. Public embed kendi browser kontrolünde aynı katalogdan kural okur; API son otoritedir.

Yeni puanlar kalıcı exam-code + score olarak mevcut text kolonlarında tutulur. Schema migration veya eski verileri toplu dönüştürme yoktur. Serbest metin eski değer görünür ve kendi kaydında değiştirilmeden korunur; yeni/değiştirilen puan aktif katalog ölçeğine uymalıdır. Öğrenci/staff/agent/create/bulk/self/academic/public/embed/AI approval yollarında sunucu doğrulaması vardır. AI'nin tanımsız veya belirsiz skorları otomatik profil/education yazımında canonical skor yapılmaz; inceleme gerektirir. Öğrenci AI profile update onayı aynen korunur.

Türü belirtilmemiş eski program minLanguageScore değeri korunur ve UI'da tarihsel eşik olarak gösterilir; yeni şartlar sınav bazlı languageRequirements alanından düzenlenir. IELTS/TOEFL gibi farklı ölçekler birbirine sayısal olarak kıyaslanmaz. Eksik, legacy veya belirsiz dil kanıtı otomatik toplu ret sebebi değildir; exam-specific review gerekir. Kesin ret yalnız karşılaştırılabilir, geçerli ve aynı sınav türündeki şart üzerinden üretilir. Mevcut program kabul şartları yeniden yazılmadı.

## Admin UI'dan eklenen resmî başlangıç ölçekleri

| Sınav | Aralık/adım | Kaynak |
| --- | --- | --- |
| IELTS Academic / General Training | 0–9 / 0.5 | [IELTS](https://ielts.org/take-a-test/your-results/ielts-scoring-in-detail) |
| TOEFL iBT 2026 | 1–6 / 0.5 | [ETS](https://www.ets.org/toefl/test-takers/ibt/scores/understand-scores.html) |
| TOEFL iBT 0–120 | 0–120 / 1 | [ETS](https://www.ets.org/toefl/test-takers/ibt/scores/understand-scores.html) |
| PTE Academic | 10–90 / 1 | [Pearson](https://www.pearsonpte.com/pte-academic/scoring/understand-your-score) |
| Duolingo English Test | 10–160 / 5 | [Duolingo](https://blog.englishtest.duolingo.com/how-is-the-duolingo-english-test-scored/) |
| Cambridge B2 First | 122–190 / 1 | [Cambridge](https://www.cambridgeenglish.org/exams-and-tests/qualifications/results/) |
| Cambridge C1 Advanced | 142–210 / 1 | [Cambridge result specimen](https://www.cambridgeenglish.org/Images/183468-cambridge-english-advanced-sample-statement-of-results.pdf) |
| TOEFL ITP Level 1 | 310–677 / 1 | [ETS ITP](https://www.ets.org/toefl/itp/test-content.html) |

Dokuz kayıt, kontrol tarihi 2026-11-30. Cambridge alt puanları sonuç belgesinde raporlanan aralığı kapsar; sertifika/kabul kazanıldığı anlamına gelmez. Minimum admission barajı veya sınavlar arası eşdeğerlik eklenmedi. TOEFL 2026 ve 0–120 ayrı kodlardır.

## Kanıt

- Yerel 6 exam-contract/persistence testi + 6 mevcut intake testi, 35 seçili Course Finder/Wishlist/Inbox/matching regresyonu, exam SSR render, typecheck ve 23 dil key/placeholder parity PASS. Yeni metinler TR/EN; diğer paketlerde İngilizce fallback metinler bulunur.
- Feature exact-head CI SUCCESS: [Convergence 46488037775](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46488037775), [Portal 46488037855](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46488037855), [Institution 46488037918](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46488037918).
- İzole network-none, non-root build: API ve Edcons typecheck/build, mevcut frontend/visa/ownership/evaluation/score regressions ve yeni SSR/policy testleri PASS; mevcut DB gerektiren bir test SKIP. Exact source/clean worktree, explicit 18 backend/shared-path allowlist, unchanged dependency graph, same DB container, non-root/read-only runtime, app-only deploy, health/release ve rollback kapıları korundu.
- Gerçek staging admin Chrome oturumunda Options → Exams(0) açıldı; default ekleme ile Exams(9), Language(7) görüldü. Aynı seed tekrarında kayıt sayısı9 kaldı. IELTS step0 denemesinde Save kapalıydı; step0.5 eski değeriyle kaydetme geçti.
- Aynı normal student18/student12 hesabında IELTS puan listesi0,0.5,…,9 görüldü;19 seçeneği yoktu. 6.5 kaydedilip reload sonrası korundu. TOEFL 0–120 için121 ile Save denemesi HTTP422 + alan uyarısı üretti; reload sonrası önceki IELTS6.5 aynıydı. Test puanı eski boş değerine UI ile döndürüldü; bütün görünür profile input/textarea/select değerleri başlangıç snapshot'ıyla eşleşti. Görsel kontrol split sınav/puan düzenini doğruladı.
- Önceki **beş canonical belge** JSON kayıtları tüm alanlarıyla aynı; yeni belge yüklenmedi. Vize38rota/140kaynak, katalog/workflow hash, app6 12/app8 2rapor ve mevcut ikiPDF hash'i değişmedi. Son sayfa console error yok; bilinçli sınır denemesi422 hata yoluydu.
- Staging entegrasyon/email/jobs kapalı, Journey off. Production, Next, migration, role grant, model çağrısı, dış mesaj, başvuru submit veya admission kararı çalıştırılmadı. PR draft kalır.

Integration security envanteri eksik eski sınıflandırmaları mevcut feature registry ile tamamladı; iki integration-only writer da quarantine_required olarak açıkça sınıflandırıldı. 242writer/0external allow ve 91route dosyası/1028registration;90legacy quarantine/1mevcut corridor. Strict quarantine/authorization sınırları gevşetilmedi. Feature envanteri240writer/1019registration olup runtime integration denominator'ıyla karıştırılmamalıdır.
