# Vize puanlaması — 30 Kasım 2026

Kullanıcının A kararı uygulandı: dört bölüm 0–95 ölçeğinde hesaplanır; genel puan, gösterilen dört tamsayı bölüm puanının toplamının 4'e bölünmesidir. Genel puana ikinci bir tavan veya yuvarlama uygulanmaz. Örnek: 71/24/24/24 → 35,75. Tam TEST dosya: 95/95/95/95 → 95.

Yeni politika `TEST-SCORE-3-AREAS95-MEAN`, immutable rapor sunumu8. Önceki raporlar yeniden hesaplanmaz; yeni rapor idempotency anahtarı yeni policy/input ve sunumu içerir. Bölüm95 üstü veya toplamla tutarsız snapshot PDF'de reddedilir. Kritik eksik tamamlanmış raporu engellemeyi sürdürür.

Renk eşlemesi UI/PDF'de aynıdır: belge tamamlığı sarı `#eab308`, güncellik logo kırmızısı `#ed1c24`, tutarlılık yeşil `#16a34a`, gereklilikler sistem mavisi `#2563eb`, overall mor `#7c3aed`. Metinler okunabilir koyu renkte kalır. Eski sunumların renkleri değişmez.

## Kaynak ve staging

- [Taslak PR55](https://github.com/findandstudy/Find-And-Study-OS/pull/55), önceki öğrenci çalışma alanı PR54 üzerine.
- Kod `6316082f4e861d38012817703fa38f9aeb3d8c69`.
- Staging integration `f40f0b341ee83aa103b7a06af553b3b3b869dee3`.
- Release `staging-20261130T065435Z-f40f0b341ee8`, image `editorial-f40f0b34`.
- Build/deploy exit0; health HTTP200/status=ok/dbConnected=true. Kaynak clean; non-root10042:10042/read-only-rootfs/healthy. DB kimliği/başlama zamanı korunur; migration yok.

## Aynı öğrenciyle UI/PDF kabulü

Öğrenci11/user15/application6/`TEST-APPLICATION-6` korundu. Kaynak tarihi kapısı dolduğu için yeni değerlendirme başlangıçta engellendi; kapı gevşetilmedi. Karachi Contact ve Info Notes → Visa Checklist (20 Ekim 2025 öğrenci bölümü), MFA genel eğitim hükümleri ve Göç İdaresi öğrenci ikamet bölümü gerçekten yeniden okundu. Yalnız bu TEST rotasının dört kaynak kaydı güncel idari kontrol tarihiyle yeni sürüm2 olarak kaydedildi; rota reviewOn güncellenerek sürüm2 yayımlandı. Hukukî geçerlilik veya konsolosluktan kişisel teyit iddiası yoktur. Editör mevcut sentetik Super Admin2, yayıncı mevcut sentetik Admin3; rol, password, grant veya editor kaydı değiştirilmedi. Bu otomatik TEST onayı bağımsız insan içerik onayı değildir.

Yeni route/source context'ine bağlı 16 açıkça TEST ONLY/NO LEGAL EFFECT known-answer PDF üretildi ve aynı öğrencinin dosyasına yeni belge sürümleri olarak yüklendi; eski kayıtlar silinmedi. Ham documents kaydı verified yapılmadı. Öğrenci UI'sinde eski rıza ile gönderim reddedildi; normal withdraw → yeni TEST rıza → gönderim akışı kullanıldı. Rıza ve gönderim actor15. Ön raporv11 oluştu; UI'den bilinen-cevap değerlendirmesi tamamlanmış raporv12 üretti. 15 uygulanabilir kontrol verified, parental-consent koşulu N/A; eksik0. Gerçek OCR/AI doğruluğu veya vize olasılığı iddiası değildir; dış model/web değerlendirme sırasında kullanılmadı.

- Son rapor UUID `e76b1a02-6f66-4eac-bb8b-d3c4dc06a367`, ref `TEST-VISA-TEST-APPLICATION-6-12`, tarih2026-11-30, presentation8.
- UI ve indirilen PDF: dört alan95/100, genel95/100, açık aritmetik ortalama açıklaması ve beş renk PASS.
- Masaüstü, gerçek390px mobil (scrollWidth375/viewport390), PDF modal1/4→2/4, mobil önizleme PASS. Viewport sıfırlandı.
- Tamamlanmış rapor isteği UI'den tekrarlandı: rapor sayısı12, aynıv12; kopya yok. Geçmiş v12→v1 sıralı.
- PDF dört A4 sayfa raster olarak tek tek incelendi: grafik, metin, kaynaklar, checklist ve sayfa numaraları okunabilir; taşma/kesilme yok. Metin assertion'ları beş adet95/100, yöntem, checklist, ref ve tarihi doğruladı.
- Yeni PDF SHA256 `CC1A21E44933277B51D52D09712700F11D08F94E7CB3353A0516707938CD7A44`.
- Eski v10 UI'den tekrar indirildi: SHA256 `7E299A6E52E589754D196B370D9364002151BBE81CB554D13E676C366D0F51E8`; önceki dosyayla birebir aynı.

## Değişen dosyalar ve testler

- `lib/api-zod/src/visaWorkflow.ts`: policy, ortak renkler, sunum8 tipi; `visaWorkflowLabels.ts`:23 dil yöntem metni.
- API `workflow.ts`: bölüm ölçeği ve tam ortalama, yeni snapshot; `reportPdf.ts`: yeni sürümün bütünlük kontrolü/renkleri/yerelleştirilmiş skor; `reportGuidance.ts`: sunum8 uyumluluğu.
- UI `VisaPortalCase.tsx`, `VisaWorkflowPanel.tsx`: aynı skor biçimi ve yöntem; öğrenci özetinde ortak renkler.
- 23 çeviri JSON'u ve `add-visa-score-method-i18n.mjs`.
- `test-visa-score-mean.ts`:5 regresyon (tam, kısmi/küsuratlı, eksik, tarihçe/idempotency, bütünlük/renkler). PDF testleri ve23 dil portal SSR genişletildi.
- Yerel API/UI typecheck, i18n parity ve23 dil render PASS. İzole Chromium EN/TR/AR/ZH/uzun çok sayfa PDF PASS.
- Son staging build: frontend218 + adminUI5 + API84 = **307 PASS,0 FAIL**; typecheck/build ve23 dil key/placeholder/render PASS.

Bu dilimin kabulü tamamlandı. Gerçek AI/OCR, global Türkiye kapsamının insan onayı, production ve canlı pilot açılmadı. `realDelivery=false`, `test_only`; live integrations/email/background/Journey kapıları korunur. Apply production, gerçek belge/öğrenci, gerçek e-posta/WhatsApp ve migration yok.
