# Exams ve Grading Systems görünüm eşliği — 30 Kasım 2026

Feature `codex/staging-catalog-scale-style-20261130`, code `7398d5c596f0a597a09409469e2bb6050859bbd2`, draft [PR72](https://github.com/findandstudy/Find-And-Study-OS/pull/72).
Staging adayı `b26761ac12a83fefa193bf7258d6fd517cc3baca`, taban `a783a357f4bce7bd15ec70dca431b69c71c905d8`.

Exams ve Grading Systems, Catalog Options içindeki Degree/Language görsel düzenine uyarlandı: aynı küçük başlık/açıklama, sağda + Add, numaralı kompakt satırlar, küçük düzenleme ve etkinlik ikonları. İşlemler desktop hover/focus ve küçük ekranda görünür; ikonların erişilebilir adları vardır. Aralık/adım ve sınav resmî kaynak linkleri korunur. Varsayılan tanım ekleme ikincil üç nokta menüsündedir. Ekle/düzenle alanları standart Dialog içinde açılır; sınav alanlarının etiket ilişkileri tamamlandı.

Değişiklik yalnız iki panel ve mevcut SSR beklentisini uyarlayan test dosyasındadır. API, yetki, puan sınırı, katalog veri tanımı veya öğrenci kayıtları değiştirilmez. Yeni işlev testi eklenmedi; mevcut SSR, typecheck ve build kontrolleri çalıştırılır.

Staging kabul kanıtı dağıtımdan sonra eklenir.

## Staging kabulü

Runtime `b26761ac12a83fefa193bf7258d6fd517cc3baca`, release `staging-20261130T193505Z-b26761ac12a8`, image `findandstudy-staging-app:editorial-b26761ac`. Exact source/clean worktree, yalnız üç frontend dosyası, sıfır backend/shared diff, network-none/non-root build ve app-only/read-only deploy kapıları korundu. İlk deploy denemesi feature/integration branch kimliği eşleşmediği için mutation öncesi durdu; doğru integration ref exact b26761ac ile pinlenerek tekrar geçti. DB container ve dış entegrasyon bayrakları değişmedi.

API/UI typecheck/build, mevcut SSR ve regression grupları PASS; mevcut DB gerektiren1test SKIP. Code7398d5c5 exact-head CI Convergence46496105505, Portal46496105500, Institution46496105737 SUCCESS.

Gerçek staging admin UI: Grading Systems3 ve Exams9 kompakt numaralı satır/+Add/üç nokta/ikon düzeniyle görsel kontrol edildi. Edit4-point ve IELTS penceresi açıldı; grade/exam step0 Save disabled; Cancel veri yazmadan kapandı. Exams Edit klavye Enter ile açıldı; Actions menüsünde Add official defaults erişilebilir kaldı, seed çalıştırılmadı. Yeni kayıt veya katalog update yapılmadı. Son console error boştu.

Bütün catalog_options grouped JSON ve student12 beş belge JSON'u exact aynı; vize38route/140source,14rapor, catalog/workflowhash ve2PDFhash aynı. Student profile, belgeler, raporlar, backend, yetki/puan kuralı, production, Next ve migration değişmedi. PRdraft.
